import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { SESSION_COOKIE_NAME } from '../../../packages/auth/index.js';
import { db } from '../src/db.js';
import { tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { ensureFoodRegisterVoids } from '../src/lib/industry/food-register-void-db-init.js';
import { ensureFoodRegisterTables } from '../src/lib/industry/food-register-db-init.js';
import { deleteFoodRegisterTenantData } from '../src/lib/industry/food-register-lifecycle.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type FixtureUser = Awaited<ReturnType<typeof createTestUser>>;
const food = 'food-truck-ops';

test('Food Truck register API settles once and enforces signed-in tenant, module and drawer scope', async () => {
  await ensureSchemaReady();
  await ensureFoodRegisterTables();
  await ensureFoodRegisterVoids();
  const { default: Fastify } = await import('fastify');
  const { default: cookie } = await import('@fastify/cookie');
  const { signToken } = await import('../src/lib/auth.js');
  const { registerModuleShellRoutes } = await import('../src/routes/module-shell-routes.js');
  const app = Fastify();
  const actors: FixtureUser[] = [];
  const createActor = async () => {
    const user = await createTestUser();
    actors.push(user);
    return user;
  };
  const drawer = randomUUID(), order = randomUUID(), otherDrawer = randomUUID();
  let moduleId: string | undefined, tenantId: string | undefined;
  try {
    const assigned = await createActor(), outsider = await createActor(), coworker = await createActor();
    tenantId = assigned.currentTenantId;
    const id = tenantId;
    moduleId = (await createTestModule(food)).id;
    const feature = moduleId;
    await db.insert(tenantUsers).values({ tenantId: id, userId: coworker.id, role: 'member' });
    await db.insert(tenantModules).values([id, outsider.currentTenantId].map(tenantId => ({
      tenantId, moduleId: feature, status: 'enabled' as const, source: 'admin' as const, allowAllMembers: true,
    })));
    await db.insert(tenantUserModuleAccess).values({ tenantId: id, userId: coworker.id, moduleId: feature, accessLevel: 'user' });
    await db.execute(sql`INSERT INTO food_register_drawers (tenant_id,id,cashier_id,float_cents)
      VALUES (${id},${drawer},${assigned.id},5000),(${id},${otherDrawer},${coworker.id},5000)`);
    await db.execute(sql`INSERT INTO food_register_orders (tenant_id,drawer_id,id,total_cents,remaining_cents,quote)
      VALUES (${id},${drawer},${order},500,500,'{}')`);
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    await app.ready();
    const path = (drawerId = drawer, orderId = order) =>
      `/v1/modules/${food}/register/drawers/${drawerId}/orders/${orderId}/cash`;
    const headers = (u: FixtureUser, tenant = u.currentTenantId) => ({
      authorization: 'Bearer ' + signToken({ userId: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion, sessionType: 'platform' }),
      'x-tenant-id': tenant,
    });
    const moduleCookie = (moduleId: string, tenantId = id) => ({
      cookie: SESSION_COOKIE_NAME + '=' + signToken({ userId: assigned.id, email: assigned.email, role: assigned.role,
        tokenVersion: assigned.tokenVersion, sessionType: 'module', tenantId, moduleId }),
      'x-tenant-id': id,
    });
    const cashier = moduleCookie(food);
    const command = { operationId: 'first-part', receivedCents: 200, expectedVersion: 1 };
    const post = (payload: Record<string, unknown>, h: Record<string, string> = cashier, url = path()) =>
      app.inject({ method: 'POST', url, headers: h, payload });
    const expect = (r: Awaited<ReturnType<typeof post>>, code: number) => {
      assert.equal(r.statusCode, code, r.body);
      assert.equal(r.headers['cache-control'], 'no-store');
      return r.json();
    };
    expect(await post(command, {}), 401);
    assert.equal(expect(await post(command, moduleCookie('pet-service-manager')), 403).code, 'SESSION_SCOPE_DENIED');
    assert.equal(expect(await post(command, moduleCookie(food, outsider.currentTenantId)), 403).code, 'SESSION_TENANT_MISMATCH');
    expect(await post({ ...command, receivedCents: '200' }), 400);
    expect(await post({ ...command, tenantId: id, actorId: assigned.id, priceCents: 17 }), 400);
    expect(await post(command, cashier, path(drawer, 'bad-id')), 400);
    expect(await post(command, cashier, path() + '?tenantId=foreign'), 400);
    const denied = expect(await post(command, headers(coworker, id)), 404);
    assert.equal(denied.code, 'REGISTER_ORDER_NOT_FOUND');
    assert.deepEqual(expect(await post(command, headers(coworker, id), path(otherDrawer)), 404), denied);
    assert.deepEqual(expect(await post(command, headers(outsider)), 404), denied);
    expect(await post(command, headers(outsider, id)), 404);
    const partial = expect(await post(command), 200);
    assert.deepEqual(partial, { receivedCents: 200, appliedCents: 200, changeCents: 0,
      remainingCents: 300, version: 2, receiptId: null, drawerId: drawer, orderId: order, operationId: command.operationId });
    const final = { operationId: 'final-cash', receivedCents: 500, expectedVersion: 2 };
    const responses = await Promise.all([post(final),post(final)]);
    const [one,two] = responses.map(r => expect(r, 200));
    assert.deepEqual(one,two);
    assert.match(one.receiptId,/^[0-9a-f-]{36}$/);
    assert.deepEqual({ ...one, receiptId: null }, { receivedCents: 500, appliedCents: 300, changeCents: 200,
      remainingCents: 0, version: 3, receiptId: null, drawerId: drawer, orderId: order, operationId: final.operationId });
    assert.equal(expect(await post({ ...final, receivedCents: 501 }), 409).code, 'CASH_REPLAY_CONFLICT');
    assert.equal(expect(await post({ ...final, operationId: 'different' }), 409).code, 'REGISTER_VERSION_CONFLICT');
    assert.equal(expect(await post({ ...final, operationId: 'already-paid', expectedVersion: 3 }), 409).code, 'REGISTER_ORDER_SETTLED');
    const ledger = await db.execute(sql`SELECT count(*)::int AS postings, sum(applied_cents)::int AS cash,
      count(receipt_id)::int AS receipts FROM food_register_cash_postings WHERE tenant_id=${id} AND drawer_id=${drawer}`);
    assert.deepEqual(ledger.rows,[{ postings: 2, cash: 500, receipts: 1 }]);
    await db.update(tenantUserModuleAccess).set({ accessLevel: 'viewer' }).where(and(
      eq(tenantUserModuleAccess.tenantId,id),eq(tenantUserModuleAccess.userId,coworker.id),eq(tenantUserModuleAccess.moduleId,feature)));
    assert.equal(expect(await post(final, headers(coworker, id), path(otherDrawer)), 403).code, 'TENANT_MODULE_WRITE_ACCESS_REQUIRED');
    await db.update(tenantModules).set({ status: 'disabled' }).where(and(
      eq(tenantModules.tenantId,id),eq(tenantModules.moduleId,feature)));
    expect(await post(final), 403);
  } finally {
    await app.close();
    if (tenantId) {
      const id = tenantId;
      await db.transaction(tx => deleteFoodRegisterTenantData(tx, id));
      await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, id));
    }
    for (const user of actors.reverse()) await cleanupUser(user.id);
    if (moduleId) await cleanupModule(moduleId);
  }
});
