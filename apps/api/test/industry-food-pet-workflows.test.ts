import { test } from 'node:test';
import assert from 'node:assert/strict';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

const food = 'food-truck-ops', pet = 'pet-service-manager';
const endpoint = (slug: string) => '/v1/modules/' + slug + '/industry-operations';

test('Food Truck and Pet Service workflows persist using authenticated tenant-scoped APIs', async () => {
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'operatoros-industry-food-pet-integration-test';
  const fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { signToken } = await import('../src/lib/auth.js');
  const { registerIndustryOperationsRoutes } = await import('../src/routes/industry-operations-routes.js');
  const users: Awaited<ReturnType<typeof createTestUser>>[] = [];
  const modules: Awaited<ReturnType<typeof createTestModule>>[] = [];
  const app = fastify();
  try {
    const owner = await createTestUser(); users.push(owner);
    const other = await createTestUser(); users.push(other);
    for (const slug of [food, pet]) {
      const m = await createTestModule(slug); modules.push(m);
      await db.insert(tenantModules).values(users.map(u => ({
        tenantId: u.currentTenantId, moduleId: m.id, status: 'enabled' as const,
        source: 'admin' as const, allowAllMembers: true,
      })));
    }
    const headers = (u: typeof owner) => ({
      authorization: 'Bearer ' + signToken({ userId: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion, sessionType: 'platform' }),
      'x-tenant-id': u.currentTenantId,
    });
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post = (slug: string, payload: Record<string, unknown>, u = owner) =>
      app.inject({ method: 'POST', url: endpoint(slug), headers: headers(u), payload });
    const patch = (slug: string, row: { id: string; version: number }, payload: Record<string, unknown>, u = owner) =>
      app.inject({ method: 'PATCH', url: endpoint(slug) + '/' + row.id, headers: headers(u), payload: { ...payload, expectedVersion: row.version } });
    const list = (slug: string, u = owner) => app.inject({ method: 'GET', url: endpoint(slug), headers: headers(u) });
    function check(r: { statusCode: number; body: string; json: () => any }, status: number) {
      assert.equal(r.statusCode, status, r.body);
      return r.json();
    }

    const stop = check(await post(food, { kind: 'service_event', title: 'Community market', data: {
      date: '2027-04-09', startTime: '11:30', location: 'Fictional green', lead: 'Ash', brief: 'Use north loading bay.', ordersServed: null, closeout: '',
    } }), 201);
    const prep = check(await patch(food, stop, { status: 'prepping' }), 200);
    assert.equal(check(await patch(food, stop, { title: 'Stale stop' }), 409).code, 'INDUSTRY_VERSION_CONFLICT');
    check(await patch(food, prep, { status: 'serving' }), 409);
    const line = { kind: 'prep_item', title: 'Corn portions', data: { eventId: stop.id, quantity: 48, unit: 'portions', assignedTo: 'Lee', handoff: '' } };
    check(await post(food, line, other), 404);
    const item = check(await post(food, line), 201);
    check(await patch(food, item, { status: 'blocked' }), 409);
    const blocked = check(await patch(food, item, { status: 'blocked', data: { handoff: 'Waiting for trays' } }), 200);
    check(await patch(food, prep, { status: 'serving' }), 409);
    const ready = check(await patch(food, blocked, { status: 'ready', data: { handoff: 'Trays packed' } }), 200);
    const serving = check(await patch(food, prep, { status: 'serving' }), 200);
    check(await patch(food, ready, { status: 'pending' }), 409);
    check(await patch(food, serving, { status: 'closed' }), 409);
    const closed = check(await patch(food, serving, { status: 'closed', data: { ordersServed: 46, closeout: 'Restock two trays.' } }), 200);
    const saved = check(await list(food), 200).records;
    assert.equal(saved.find((r: { id: string }) => r.id === closed.id)?.data.ordersServed, 46);
    assert.equal(saved.find((r: { id: string }) => r.id === ready.id)?.status, 'ready');
    assert.deepEqual(check(await list(food, other), 200).records, []);

    const house = check(await post(pet, { kind: 'household', title: 'Fictional Willow Household', data: { handoff: '' } }), 201);
    const profile = check(await post(pet, { kind: 'pet_profile', title: 'Moss', data: { householdId: house.id, species: 'Dog', handling: 'Use the quiet entrance.' } }), 201);
    const visit = { kind: 'service_booking', title: 'Private session', data: {
      petId: profile.id, date: '2027-04-09', startTime: '13:00', duration: 45, staff: 'Nina', location: 'Studio', instruction: 'Bring familiar lead.', followUp: '',
    } };
    check(await post(pet, visit, other), 404);
    const booking = check(await post(pet, visit), 201);
    check(await post(pet, { ...visit, data: { ...visit.data, startTime: '13:30' } }), 409);
    const moved = check(await patch(pet, booking, { data: { startTime: '14:00' } }), 200);
    const arrived = check(await patch(pet, moved, { status: 'arrived' }), 200);
    check(await patch(pet, arrived, { data: { startTime: '15:00' } }), 409);
    check(await patch(pet, arrived, { status: 'completed' }), 409);
    const done = check(await patch(pet, arrived, { status: 'completed', data: { followUp: 'Review loose lead handling next time.' } }), 200);
    assert.equal(check(await list(pet), 200).records.find((r: { id: string }) => r.id === done.id)?.data.followUp,
      'Review loose lead handling next time.');
    assert.deepEqual(check(await list(pet, other), 200).records, []);
  } finally {
    await app.close();
    const ids = users.map(u => u.currentTenantId);
    if (ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId, ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId, ids));
      if (modules.length) await db.delete(tenantModules).where(and(
        inArray(tenantModules.tenantId, ids), inArray(tenantModules.moduleId, modules.map(m => m.id)),
      ));
    }
    for (const u of users) await cleanupUser(u.id);
    for (const m of modules) await cleanupModule(m.id);
  }
});
