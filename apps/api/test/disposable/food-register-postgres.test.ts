import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { deleteFoodRegisterTenantData } from '../../src/lib/industry/food-register-lifecycle.js';
import { ensureFoodRegisterVoids } from '../../src/lib/industry/food-register-void-db-init.js';
import { ensureFoodRegisterTables, verifyFoodRegisterTables } from '../../src/lib/industry/food-register-db-init.js';
import { ensureFoodRegisterStations } from '../../src/lib/industry/food-register-station-db-init.js';
import { ensureFoodRegisterMenus } from '../../src/lib/industry/food-register-menu-db-init.js';
import { ensureFoodRegisterOrders } from '../../src/lib/industry/food-register-order-db-init.js';
import { ensureFoodRegisterDiscounts } from '../../src/lib/industry/food-register-discount-schema.js';
import { registerCashInDatabase } from '../../src/lib/industry/food-register-postgres.js';

// This isolated database probe runs only by explicit opt-in, separate from the
// broad suite until API and menu/shift setup are wired. It never points at the
// main application database or uses that pool's credentials.
const target = process.env.FOOD_REGISTER_DISPOSABLE_PG_URL;
test('PostgreSQL cash command atomically locks, replays and isolates scope', async () => {
  assert.ok(target, 'Provide FOOD_REGISTER_DISPOSABLE_PG_URL for this isolated test');
  const url = new URL(target);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /^\/food_register_test_[a-z0-9_]+$/);
  assert.equal(url.search, '');
  const pool = new Pool({ connectionString: target, max: 4, connectionTimeoutMillis: 3000 });
  const schema = 'food_register_test_' + randomUUID().replaceAll('-', '');
  const scopedPool = new Pool({
    connectionString: target, max: 4, options: '-c search_path=' + schema,
    connectionTimeoutMillis: 3000,
  });
  const t = randomUUID(), t2 = randomUUID(), a = randomUUID(), b = randomUUID();
  const d = randomUUID(), d2 = randomUUID(), order = randomUUID(), otherOrder = randomUUID(), rollBackOrder = randomUUID();
  const scope = { tenantId: t, drawerId: d, actorId: a };
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    await scopedPool.query(`CREATE TABLE users (id varchar(36) PRIMARY KEY); CREATE TABLE tenants (id varchar(36) PRIMARY KEY); CREATE TABLE tenant_users (tenant_id varchar(36) NOT NULL, user_id varchar(36) NOT NULL, role text NOT NULL DEFAULT 'member', PRIMARY KEY (tenant_id,user_id));`);
    // The same tenant-deletion hook must tolerate a release before v70.
    await drizzle(scopedPool).transaction(tx => deleteFoodRegisterTenantData(tx, t));
    await assert.rejects(verifyFoodRegisterTables(scopedPool), /missing food register/);
    await ensureFoodRegisterTables(scopedPool);
    await ensureFoodRegisterTables(scopedPool);
    await ensureFoodRegisterVoids(scopedPool);
    await verifyFoodRegisterTables(scopedPool);
    // Cash admission now verifies the current native discount audit when
    // present. Install its real additive schema, retaining pre-station rows.
    await ensureFoodRegisterStations(scopedPool);
    await ensureFoodRegisterMenus(scopedPool);
    await ensureFoodRegisterOrders(scopedPool);
    await ensureFoodRegisterDiscounts(scopedPool);
    await scopedPool.query('INSERT INTO users VALUES ($1),($2)', [a,b]);
    await scopedPool.query('INSERT INTO tenants VALUES ($1),($2)', [t,t2]);
    await scopedPool.query('INSERT INTO tenant_users(tenant_id,user_id) VALUES ($1,$2),($1,$3),($4,$3)', [t,a,b,t2]);
    await scopedPool.query('INSERT INTO food_register_drawers(tenant_id,id,cashier_id,float_cents) VALUES ($1,$2,$3,5000),($1,$4,$5,5000)', [t,d,a,d2,b]);
    await scopedPool.query("INSERT INTO food_register_orders(tenant_id,drawer_id,id,total_cents,remaining_cents,quote) VALUES ($1,$2,$3,500,500,'{}'),($1,$2,$4,500,500,'{}'),($1,$2,$5,500,500,'{}')", [t,d,order,otherOrder,rollBackOrder]);
    const request = { orderId: order, operationId: 'same-key', receivedCents: 700, expectedVersion: 1 };
    const [left, right] = await Promise.all([
      registerCashInDatabase(scopedPool, scope, request), registerCashInDatabase(scopedPool, scope, request),
    ]);
    assert.deepEqual(left, right);
    assert.equal(left.changeCents, 200);
    assert.ok(left.receiptId);
    const query = await scopedPool.query<{ count: number; drawer: number; receipts: number }>(
      'SELECT COUNT(*)::int AS count, (5000+SUM(applied_cents))::int AS drawer, COUNT(receipt_id)::int AS receipts FROM food_register_cash_postings WHERE tenant_id=$1 AND drawer_id=$2', [t,d]);
    assert.deepEqual(query.rows[0], { count: 1, drawer: 5500, receipts: 1 });
    const fresh = new Pool({ connectionString: target, options: '-c search_path=' + schema });
    try { assert.deepEqual(await registerCashInDatabase(fresh, scope, request), left); }
    finally { await fresh.end(); }
    await assert.rejects(registerCashInDatabase(scopedPool, scope, { ...request, receivedCents: 701 }), { code: 'CASH_REPLAY_CONFLICT' });
    for (const attempt of [{ actorId: b }, { tenantId: t2, actorId: b }, { drawerId: d2, actorId: b }]) {
      await assert.rejects(registerCashInDatabase(scopedPool, { ...scope, ...attempt }, request), { code: 'REGISTER_ORDER_NOT_FOUND' });
    }
    const different = await Promise.allSettled(['alt-a','alt-b'].map(operationId =>
      registerCashInDatabase(scopedPool, scope, { ...request, orderId: otherOrder, operationId })));
    assert.equal(different.filter(r=>r.status==='fulfilled').length, 1);
    const refused = different.find(r=>r.status==='rejected');
    assert.equal(refused?.reason?.code, 'REGISTER_VERSION_CONFLICT');
    await scopedPool.query("CREATE FUNCTION reject_test_posting() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation_id = 'force-rollback' THEN RAISE EXCEPTION 'synthetic write failure'; END IF; RETURN NEW; END; $$");
    await scopedPool.query("CREATE TRIGGER reject_test_posting BEFORE INSERT ON food_register_cash_postings FOR EACH ROW EXECUTE FUNCTION reject_test_posting()");
    await assert.rejects(registerCashInDatabase(scopedPool, scope, {
      ...request, orderId: rollBackOrder, operationId: 'force-rollback',
    }), /synthetic write failure/);
    assert.deepEqual((await scopedPool.query('SELECT version,remaining_cents FROM food_register_orders WHERE id=$1', [rollBackOrder])).rows[0],
      { version: 1, remaining_cents: 500 });
    await scopedPool.query('UPDATE food_register_drawers SET closed_at=now() WHERE tenant_id=$1 AND id=$2', [t,d]);
    assert.deepEqual(await registerCashInDatabase(scopedPool, scope, request), left);
    await assert.rejects(registerCashInDatabase(scopedPool, scope, { ...request, operationId: 'new-closed' }), { code: 'REGISTER_DRAWER_CLOSED' });
    await scopedPool.query("UPDATE tenant_users SET role='viewer' WHERE tenant_id=$1 AND user_id=$2", [t,a]);
    await assert.rejects(registerCashInDatabase(scopedPool, scope, request), { code: 'REGISTER_ORDER_NOT_FOUND' });
    assert.equal((await scopedPool.query('SELECT COUNT(*)::int AS count FROM food_register_cash_postings')).rows[0].count, 2);
    await scopedPool.query('DELETE FROM users WHERE id=$1', [a]);
    const anonymized = await scopedPool.query('SELECT actor_id,receipt_id,receipt_quote FROM food_register_cash_postings WHERE tenant_id=$1 AND order_id=$2', [t,order]);
    assert.deepEqual(anonymized.rows[0], { actor_id: null, receipt_id: left.receiptId, receipt_quote: {} });
    assert.equal((await scopedPool.query('SELECT cashier_id FROM food_register_drawers WHERE tenant_id=$1 AND id=$2', [t,d])).rows[0].cashier_id, null);
    await assert.rejects(registerCashInDatabase(scopedPool, scope, request), { code: 'REGISTER_ORDER_NOT_FOUND' });
    await scopedPool.query('INSERT INTO food_register_drawers(tenant_id,id,cashier_id,float_cents) VALUES ($1,$2,$3,5000)', [t2,d,b]);
    await drizzle(scopedPool).transaction(async tx => {
      await deleteFoodRegisterTenantData(tx, t);
      await tx.execute(sql`DELETE FROM tenants WHERE id = ${t}`);
    });
    assert.deepEqual((await scopedPool.query('SELECT tenant_id FROM food_register_drawers')).rows, [{ tenant_id: t2 }]);
    assert.equal((await scopedPool.query('SELECT COUNT(*)::int AS count FROM food_register_cash_postings')).rows[0].count, 0);
    assert.equal((await scopedPool.query('SELECT COUNT(*)::int AS count FROM food_register_orders')).rows[0].count, 0);
  } finally {
    await scopedPool.end();
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
