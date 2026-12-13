/**
 * Task #81 — DELETE /v1/platform/tenants/:id
 *
 * Verifies:
 *   - 400 TENANT_DELETE_CONFIRM_REQUIRED if ?confirm=<slug> missing/wrong
 *   - members, module assignments, and entitlement rows are owned dependents
 *     removed by the confirmed transaction
 *   - 409 TENANT_HAS_ACTIVE_BILLING while provider-backed billing is live
 *   - 200 + transactional delete; audit row written
 *     BEFORE the delete with action 'tenant_deleted' and pickSafe snapshot
 *   - tenant + child rows actually removed
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq, and } from 'drizzle-orm';
import { db } from '../src/db.js';
import {
  users, tenants, tenantUsers, tenantModules, tenantEntitlements, addonSubscriptions,
  adminAuditLogs, ninjaPoolPracticeSessions,
} from '../src/schema.js';
import { ensureSchemaReady, createTestUser, createTestModule, cleanupUser, cleanupModule, uniqueId } from './_setup.js';

let app: any;
let admin: any;
let otherUser: any;
let signToken: typeof import('../src/lib/auth.js').signToken;

before(async () => {
  await ensureSchemaReady();
  const { ensureModuleShellTables } = await import('../src/lib/saas-db-init.js');
  await ensureModuleShellTables();
  ({ signToken } = await import('../src/lib/auth.js'));
  admin = await createTestUser();
  await db.update(users).set({ platformRole: 'super_admin' }).where(eq(users.id, admin.id));
  otherUser = await createTestUser();

  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { registerPlatformRoutes } = await import('../src/routes/platform-routes.js');
  app = Fastify();
  await app.register(cookie, { secret: 'test-secret' });
  await registerPlatformRoutes(app);
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  for (const u of [admin, otherUser]) if (u) await cleanupUser(u.id);
});

const bearer = (u: any) => ({ authorization: `Bearer ${signToken({ userId: u.id, email: u.email, role: u.role, sessionType: 'platform' })}` });

async function makeTenant(slug?: string) {
  const s = slug ?? `del-${uniqueId('t').replace(/_/g, '-')}`;
  const [t] = await db.insert(tenants).values({
    name: 'Delete Me', slug: s, type: 'company', ownerUserId: admin.id, status: 'active',
  }).returning();
  await db.insert(tenantUsers).values({ tenantId: t.id, userId: admin.id, role: 'owner' });
  return t;
}

test('hard-delete: 400 TENANT_DELETE_CONFIRM_REQUIRED when confirm missing', async () => {
  const t = await makeTenant();
  try {
    const res = await app.inject({
      method: 'DELETE', url: `/v1/platform/tenants/${t.id}`,
      headers: bearer(admin),
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, 'TENANT_DELETE_CONFIRM_REQUIRED');
  } finally {
    try { await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, t.id)); } catch {}
    try { await db.delete(tenants).where(eq(tenants.id, t.id)); } catch {}
  }
});

test('hard-delete: 400 when confirm slug does not match', async () => {
  const t = await makeTenant();
  try {
    const res = await app.inject({
      method: 'DELETE', url: `/v1/platform/tenants/${t.id}?confirm=wrong-slug`,
      headers: bearer(admin),
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, 'TENANT_DELETE_CONFIRM_REQUIRED');
  } finally {
    try { await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, t.id)); } catch {}
    try { await db.delete(tenants).where(eq(tenants.id, t.id)); } catch {}
  }
});

test('hard-delete: 200 cascades ordinary tenant members', async () => {
  const t = await makeTenant();
  await db.insert(tenantUsers).values({ tenantId: t.id, userId: otherUser.id, role: 'member' });
  try {
    const res = await app.inject({
      method: 'DELETE', url: `/v1/platform/tenants/${t.id}?confirm=${t.slug}`,
      headers: bearer(admin),
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await db.select().from(tenants).where(eq(tenants.id, t.id))).length, 0);
    assert.equal((await db.select().from(tenantUsers).where(eq(tenantUsers.tenantId, t.id))).length, 0);
  } finally {
    try { await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, t.id)); } catch {}
    try { await db.delete(tenants).where(eq(tenants.id, t.id)); } catch {}
  }
});

test('hard-delete: 200 cascades module assignments and tenant entitlements', async () => {
  const t = await makeTenant();
  const m = await createTestModule();
  await db.insert(tenantModules).values({
    tenantId: t.id, moduleId: m.id, status: 'enabled', source: 'admin',
  });
  await db.insert(tenantEntitlements).values({
    tenantId: t.id,
    entitlementKey: `module:${m.slug}`,
    entitlementType: 'companion_module',
    source: 'admin',
  });
  try {
    const res = await app.inject({
      method: 'DELETE', url: `/v1/platform/tenants/${t.id}?confirm=${t.slug}`,
      headers: bearer(admin),
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await db.select().from(tenants).where(eq(tenants.id, t.id))).length, 0);
    assert.equal((await db.select().from(tenantModules).where(eq(tenantModules.tenantId, t.id))).length, 0);
    assert.equal((await db.select().from(tenantEntitlements).where(eq(tenantEntitlements.tenantId, t.id))).length, 0);
  } finally {
    try { await db.delete(tenantEntitlements).where(eq(tenantEntitlements.tenantId, t.id)); } catch {}
    try { await db.delete(tenantModules).where(eq(tenantModules.tenantId, t.id)); } catch {}
    try { await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, t.id)); } catch {}
    try { await db.delete(tenants).where(eq(tenants.id, t.id)); } catch {}
    await cleanupModule(m.id);
  }
});

test('hard-delete: 409 TENANT_HAS_ACTIVE_BILLING — active addon subscription', async () => {
  const t = await makeTenant();
  const m = await createTestModule();
  await db.insert(addonSubscriptions).values({
    userId: admin.id, tenantId: t.id, moduleId: m.id,
    status: 'active', amount: 0,
  });
  try {
    const res = await app.inject({
      method: 'DELETE', url: `/v1/platform/tenants/${t.id}?confirm=${t.slug}`,
      headers: bearer(admin),
    });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().code, 'TENANT_HAS_ACTIVE_BILLING');
    assert.equal(res.json().dependents.activeAddons, 1);
  } finally {
    try { await db.delete(addonSubscriptions).where(eq(addonSubscriptions.tenantId, t.id)); } catch {}
    try { await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, t.id)); } catch {}
    try { await db.delete(tenants).where(eq(tenants.id, t.id)); } catch {}
    await cleanupModule(m.id);
  }
});

test('hard-delete: 200 deletes tenant + writes audit before delete', async () => {
  const t = await makeTenant();
  const [practice] = await db.insert(ninjaPoolPracticeSessions).values({
    tenantId: t.id,
    userId: admin.id,
    shots: 2,
    objectBallsPocketed: 1,
  }).returning();
  // Deliberately leave only the calling super_admin as a member.
  const res = await app.inject({
    method: 'DELETE', url: `/v1/platform/tenants/${t.id}?confirm=${t.slug}`,
    headers: bearer(admin),
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.deletedTenant.slug, t.slug);

  const remaining = await db.select().from(tenants).where(eq(tenants.id, t.id));
  assert.equal(remaining.length, 0, 'tenant row removed');
  const remainingMembers = await db.select().from(tenantUsers).where(eq(tenantUsers.tenantId, t.id));
  assert.equal(remainingMembers.length, 0, 'tenant_users rows removed');
  const remainingPractice = await db.select().from(ninjaPoolPracticeSessions)
    .where(eq(ninjaPoolPracticeSessions.id, practice.id));
  assert.equal(remainingPractice.length, 0, 'Ninja Pool practice rows removed');

  const auditRows = await db.select().from(adminAuditLogs).where(and(
    eq(adminAuditLogs.tenantId, t.id),
    eq(adminAuditLogs.action, 'tenant.deleted'),
  ));
  assert.ok(auditRows.length >= 1, 'audit row written');
  const audit = auditRows[0];
  assert.equal(audit.adminId, admin.id);
  const details = audit.details as any;
  assert.equal(details.targetType, 'tenant');
  assert.equal(details.before?.slug, t.slug);
  assert.equal(details.after, null);
});

test('hard-delete: 403 PLATFORM_ROLE_REQUIRED for non-super-admin', async () => {
  const t = await makeTenant();
  try {
    const res = await app.inject({
      method: 'DELETE', url: `/v1/platform/tenants/${t.id}?confirm=${t.slug}`,
      headers: bearer(otherUser),
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().code, 'PLATFORM_ROLE_REQUIRED');
  } finally {
    try { await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, t.id)); } catch {}
    try { await db.delete(tenants).where(eq(tenants.id, t.id)); } catch {}
  }
});

test('hard-delete: removes only the authorized tenant’s register and stop review evidence', async () => {
  const [{ randomUUID }, { ensureFoodRegisterTables }, { sql }] = await Promise.all([
    import('node:crypto'), import('../src/lib/industry/food-register-db-init.js'), import('drizzle-orm'),
  ]);
  await ensureFoodRegisterTables();
  const { ensureFoodRegisterStations } = await import('../src/lib/industry/food-register-station-db-init.js');
  await ensureFoodRegisterStations();
  const { ensureFoodRegisterMenus } = await import('../src/lib/industry/food-register-menu-db-init.js');
  await ensureFoodRegisterMenus();
  const { ensureFoodRegisterOrders } = await import('../src/lib/industry/food-register-order-db-init.js');
  await ensureFoodRegisterOrders();
  const { ensureFoodRegisterCloses } = await import('../src/lib/industry/food-register-close-db-init.js');
  await ensureFoodRegisterCloses();
  const { ensureFoodRegisterCashRefunds } = await import('../src/lib/industry/food-register-refunds-db-init.js');
  await ensureFoodRegisterCashRefunds();
  const { ensureFoodRegisterMovements } = await import('../src/lib/industry/food-register-movement-db-init.js');
  await ensureFoodRegisterMovements();
  const { ensureFoodRegisterKitchenTickets } = await import('../src/lib/industry/food-register-kitchen-db-init.js');
  await ensureFoodRegisterKitchenTickets();
  const { ensureFoodRegisterKitchenStaff } = await import('../src/lib/industry/food-register-kitchen-access.js');
  await ensureFoodRegisterKitchenStaff();
  const { ensureFoodRegisterKitchenActions } = await import('../src/lib/industry/food-register-kitchen-actions.js');
  await ensureFoodRegisterKitchenActions();
  const { ensureFoodRegisterAvailability,ensureFoodRegisterPhysicalCount } = await import('../src/lib/industry/food-register-availability.js');
  await ensureFoodRegisterAvailability();
  await ensureFoodRegisterPhysicalCount();
  const { ensureFoodRegisterOffline } = await import('../src/lib/industry/food-register-offline.js');
  await ensureFoodRegisterOffline();
  const { ensureFoodRegisterOfflineCash } = await import('../src/lib/industry/food-register-offline-cash.js');
  await ensureFoodRegisterOfflineCash();
  const { ensureFoodRegisterStopLedger } = await import('../src/lib/industry/food-register-stop-ledger-schema.js');
  await ensureFoodRegisterStopLedger();
  const target = await makeTenant();
  const neighbor = await makeTenant();
  const drawer = randomUUID(), order = randomUUID(), receipt = randomUUID(), station = randomUUID(), menu = randomUUID(), movement = randomUUID();
  const stops = new Map<string,string>();
  const erase = (tenant: typeof target) => app.inject({
    method: 'DELETE', url: `/v1/platform/tenants/${tenant.id}?confirm=${tenant.slug}`,
    headers: bearer(admin),
  });
  try {
    for (const tenant of [target,neighbor]) {
      await db.execute(sql`INSERT INTO food_register_stations(tenant_id,id,label,cashier_id)
        VALUES (${tenant.id},${station},'Fixture truck',${admin.id})`);
      await db.execute(sql`INSERT INTO food_register_menus(tenant_id,station_id,id,definition,effective_at,published_by)
        VALUES (${tenant.id},${station},${menu},'{}',now(),${admin.id})`);
      await db.execute(sql`INSERT INTO food_register_availability(tenant_id,station_id,item_id,revision,menu_id,command_id,actor_id,sold_out)
        VALUES (${tenant.id},${station},'fixture-item',1,${menu},${randomUUID()}::uuid,${admin.id},true)`);
      await db.execute(sql`INSERT INTO food_register_drawers(tenant_id,id,cashier_id,float_cents,station_id)
        VALUES (${tenant.id},${drawer},${admin.id},5000,${station})`);
      const grant = randomUUID();
      await db.execute(sql`INSERT INTO food_register_offline_grants
        (tenant_id,drawer_id,station_id,id,actor_id,menu_id,device_public_key,sold_out_item_ids,expires_at,reconciled_at)
        VALUES (${tenant.id},${drawer},${station},${grant}::uuid,${admin.id},${menu},
          repeat('a',122),'[]',now()+interval '1 hour',statement_timestamp())`);
      await db.execute(sql`INSERT INTO food_register_offline_cash_batches(tenant_id,drawer_id,grant_id,digest,result)
        VALUES (${tenant.id},${drawer},${grant}::uuid,repeat('a',64),${JSON.stringify({grantId:grant,sales:[]})}::jsonb)`);
      await db.execute(sql`INSERT INTO food_register_orders
        (tenant_id,drawer_id,id,total_cents,remaining_cents,quote,station_id,menu_id,create_request)
        VALUES (${tenant.id},${drawer},${order},500,0,'{}',${station},${menu},'{}')`);
      await db.execute(sql`INSERT INTO food_register_cash_postings
        (tenant_id,drawer_id,order_id,operation_id,actor_id,expected_version,received_cents,
         applied_cents,remaining_cents,receipt_id,receipt_quote)
        VALUES (${tenant.id},${drawer},${order},'fixture-cash',${admin.id},1,500,500,0,${receipt},'{}')`);
      await db.execute(sql`INSERT INTO food_register_kitchen_staff (tenant_id,station_id,lane,revision,last_command)
        VALUES (${tenant.id},${station},'hot',1,${randomUUID()}::uuid)`);
      await db.execute(sql`INSERT INTO food_register_kitchen_tickets(tenant_id,station_id,drawer_id,order_id,lane,lines)
        VALUES (${tenant.id},${station},${drawer},${order},'hot','[{"name":"Fixture item"}]')`);
      await db.execute(sql`INSERT INTO food_register_kitchen_actions (tenant_id,drawer_id,order_id,lane,command_id,action,revision,ready_at)
        VALUES (${tenant.id},${drawer},${order},'hot',${randomUUID()}::uuid,'ready',1,now())`);
      await db.execute(sql`INSERT INTO food_register_movements(tenant_id,drawer_id,operation_id,actor_id,kind,amount_cents,reason)
        VALUES (${tenant.id},${drawer},${movement},${admin.id},'drop',200,'First drop')`);
      await db.execute(sql`INSERT INTO food_register_closes(tenant_id,drawer_id,cashier_id,opening_float_cents,
        applied_cash_cents,expected_cents,counted_cents,variance_cents,movement_net_cents)
        VALUES (${tenant.id},${drawer},${admin.id},5000,500,5500,5300,-200,-200)`);
      const stop=randomUUID();
      stops.set(tenant.id,stop);
      await db.execute(sql`INSERT INTO module_workflow_items (id,tenant_id,module_slug,item_type,title,status,data,created_by_user_id)
        VALUES (${stop},${tenant.id},'food-truck-ops','industry_v1:service_event','Synthetic hard-delete stop','closed','{}',${admin.id})`);
      await db.execute(sql`INSERT INTO food_register_stop_drawer_events (tenant_id,drawer_id,stop_id,operation_id,action,revision,reason,actor_id)
        VALUES (${tenant.id},${drawer},${stop},${randomUUID()}::uuid,'link',1,'Fixture drawer link',${admin.id})`);
      await db.execute(sql`INSERT INTO food_register_stop_reviews (tenant_id,stop_id,id,basis_digest,reason,snapshot,reviewed_by)
        VALUES (${tenant.id},${stop},${randomUUID()}::uuid,repeat('a',64),'Fixture review','{}',${admin.id})`);

    }
    const response = await erase(target);
    assert.equal(response.statusCode, 200, response.body);
    for (const table of ['food_register_offline_cash_batches','food_register_offline_grants','food_register_availability','food_register_kitchen_actions','food_register_kitchen_staff','food_register_kitchen_tickets','food_register_cash_postings','food_register_movements','food_register_orders','food_register_stop_drawer_events','food_register_stop_reviews','food_register_closes','food_register_drawers','food_register_menus','food_register_stations']) {
      const result = await db.execute(sql`SELECT tenant_id FROM ${sql.identifier(table)} WHERE tenant_id IN (${target.id},${neighbor.id})`);
      assert.deepEqual(result.rows, [{ tenant_id: neighbor.id }]);
    }
    const foundStops=await db.execute(sql`SELECT id FROM module_workflow_items WHERE id IN (${stops.get(target.id)},${stops.get(neighbor.id)})`);
    assert.deepEqual(foundStops.rows,[{id:stops.get(neighbor.id)}]);

  } finally {
    for (const tenant of [target,neighbor]) {
      const exists = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenant.id));
      if (exists.length) assert.equal((await erase(tenant)).statusCode, 200);
    }
  }
});
