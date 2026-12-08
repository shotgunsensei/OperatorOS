import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

test('manager-only industry rows are excluded before pagination and cannot be patched by staff', async () => {
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'operatoros-industry-manager-policy-disposable-only';
  const { signToken } = await import('../src/lib/auth.js');
  const { registerIndustryOperationsRoutes } = await import('../src/routes/industry-operations-routes.js');
  const app = (await import('fastify')).default();
  const actors: Awaited<ReturnType<typeof createTestUser>>[] = [];
  let createdModule: Awaited<ReturnType<typeof createTestModule>> | undefined;
  const slug = 'food-truck-ops';
  const path = '/v1/modules/' + slug + '/industry-operations';
  try {
    const owner = await createTestUser(); actors.push(owner);
    const staff = await createTestUser(); actors.push(staff);
    const tenantId = owner.currentTenantId;
    // Use a launchable fixture instead of the disabled-by-default release catalog.
    const module = createdModule = await createTestModule(slug);
    await db.insert(tenantUsers).values({ tenantId, userId: staff.id, role: 'member' });
    await db.insert(tenantModules).values({ tenantId, moduleId: module.id, source: 'admin', allowAllMembers: true, status: 'enabled' });
    await db.insert(tenantUserModuleAccess).values({ tenantId, userId: staff.id, moduleId: module.id, accessLevel: 'user' });
    const common = { tenantId, moduleSlug: slug, createdByUserId: owner.id };
    const [privateRow] = await db.insert(moduleWorkflowItems)
      .values({ ...common, id: '00000000-0000-4000-8000-000000000001', itemType: 'industry_v1:event_actuals',
        title: 'Owner-only accounting fixture', status: 'recorded', data: { netSales: 7600 } }).returning();
    await db.insert(moduleWorkflowItems).values(Array.from({ length: 201 }, (_, index) => ({
      ...common, id: '88888888-aaaa-4000-8000-' + String(index).padStart(12, '0'),
      itemType: 'industry_v1:service_event', title: 'Public fictional stop ' + index, status: 'closed', data: {},
    })));
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const headers = (u: typeof owner) => ({ authorization: 'Bearer ' + signToken({
      userId: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion, sessionType: 'platform',
    }), 'x-tenant-id': tenantId });
    const manager = await app.inject({ method: 'GET', url: path, headers: headers(owner) });
    assert.equal(manager.statusCode, 200, manager.body);
    assert.equal(manager.json().capabilities.manager, true);
    assert.equal(manager.json().records[0].id, privateRow.id);
    const first = await app.inject({ method: 'GET', url: path, headers: headers(staff) });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().capabilities.manager, false);
    assert.equal(first.json().records.length, 200);
    assert.equal(first.json().records[0].kind, 'service_event');
    assert.ok(!first.body.includes(privateRow.id));
    const second = await app.inject({ method: 'GET', url: path + '?after=' + first.json().nextCursor, headers: headers(staff) });
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(second.json().records.length, 1);
    assert.equal(second.json().nextCursor, null);
    const patch = await app.inject({ method: 'PATCH', url: path + '/' + privateRow.id, headers: headers(staff),
      payload: { expectedVersion: 1, title: 'Staff cannot update private record' } });
    assert.equal(patch.statusCode, 404, patch.body);
    const create = await app.inject({ method: 'POST', url: path, headers: headers(staff),
      payload: { kind: 'event_actuals', title: 'Staff cannot create private record', data: {} } });
    assert.equal(create.statusCode, 403, create.body);
  } finally {
    await app.close();
    const ids = actors.map(x => x.currentTenantId);
    if (ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId, ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId, ids));
    }
    if (createdModule) {
      const testTenantId = actors[0]?.currentTenantId;
      const staffId = actors[1]?.id;
      if (testTenantId) {
        if (staffId) await db.delete(tenantUserModuleAccess).where(and(
          eq(tenantUserModuleAccess.tenantId, testTenantId),
          eq(tenantUserModuleAccess.moduleId, createdModule.id),
          eq(tenantUserModuleAccess.userId, staffId),
        ));
        await db.delete(tenantModules).where(and(
          eq(tenantModules.tenantId, testTenantId),
          eq(tenantModules.moduleId, createdModule.id),
        ));
      }
      await cleanupModule(createdModule.id);
    }
    for (const actor of actors.reverse()) await cleanupUser(actor.id);
  }
});
