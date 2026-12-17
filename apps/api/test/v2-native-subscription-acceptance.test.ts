import { test } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import {
  activityFeed, moduleWorkflowItems, subscriptionPlans, subscriptions, tenantUserModuleAccess, tenantUsers,
} from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

// Use the six actual registered workflow contracts, not the generic work-item adapter.
const SAMPLES = [
  { slug: 'church-ops', kind: 'service', initial: 'planned', data: { date: '2027-01-03', time: '10:00', location: 'Fixture hall', handoff: '' } },
  { slug: 'consignment', kind: 'consignor', initial: 'active', data: { reference: 'fixture-consignor-001' } },
  { slug: 'permit-warranty', kind: 'project', initial: 'active', data: { site: 'Fixture site', owner: 'Fixture client', targetDate: '2027-01-03' } },
  { slug: 'food-truck-ops', kind: 'service_event', initial: 'planned', data: { date: '2027-01-03', startTime: '11:00', location: 'Fixture stop', lead: 'Fixture cashier', brief: '', ordersServed: null, closeout: '' } },
  { slug: 'hoa-property-management', kind: 'unit', initial: 'active', data: { propertyName: 'Fixture property', unitCode: 'FIX-UNIT' } },
  { slug: 'pet-service-manager', kind: 'household', initial: 'active', data: { handoff: '' } },
] as const;
const nativePath = (slug: string) => '/v1/modules/' + slug + '/industry-operations';

test('an owned v2 subscription grants exactly the right tenant and seat access to all six native workflows', async (t) => {
  // Existing harness validates the actual PostgreSQL pool's captured connection before DDL or data setup.
  await ensureSchemaReady();
  const priorAccess = process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS;
  const priorSecret = process.env.SESSION_SECRET;
  process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS = '1';
  process.env.SESSION_SECRET ||= 'operatoros-v2-native-subscription-test-only';
  t.after(() => {
    if (priorAccess === undefined) delete process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS;
    else process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS = priorAccess;
    if (priorSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = priorSecret;
  });
  const owners: Awaited<ReturnType<typeof createTestUser>>[] = [];
  const fixtureModules: Awaited<ReturnType<typeof createTestModule>>[] = [];
  const foreignMembership = new Set<string>();
  let planId: string | undefined;
  let subId: string | undefined;
  let app: import('fastify').FastifyInstance | undefined;
  try {
    owners.push(await createTestUser());
    owners.push(await createTestUser());
    owners.push(await createTestUser());
    const [owner, isolated, extra] = owners;
    const tenantId = owner.currentTenantId;
    await db.insert(tenantUsers).values({ tenantId, userId: extra.id, role: 'member' });
    foreignMembership.add(tenantId);
    // No tenant module grants: requests must resolve via the actual subscription reader.
    const [plan] = await db.insert(subscriptionPlans).values({
      slug: 'operatoros-v2-solo-month', name: 'V2 Solo disposable acceptance',
      price: 1000, interval: 'month', isActive: true,
    }).returning({ id: subscriptionPlans.id });
    planId = plan.id;
    const [sub] = await db.insert(subscriptions).values({
      userId: owner.id, tenantId, planId, scopeType: 'operatoros-v2',
      status: 'active', currentPeriodStart: new Date(Date.now() - 86_400_000),
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
    }).returning({ id: subscriptions.id });
    subId = sub.id;

    for (const { slug } of SAMPLES) fixtureModules.push(await createTestModule(slug));
    const { signToken } = await import('../src/lib/auth.js');
    const Fastify = (await import('fastify')).default;
    const cookie = (await import('@fastify/cookie')).default;
    const { registerModuleShellRoutes } = await import('../src/routes/module-shell-routes.js');
    const { canReserveV2SubscriptionSeat } = await import('../src/lib/v2-subscription-seat-guard.js');
    app = Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    await app.ready();
    const headers = (user: typeof owner, activeTenant: string) => ({
      authorization: 'Bearer ' + signToken({
        userId: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion, sessionType: 'platform',
      }),
      'x-tenant-id': activeTenant,
    });

    for (const sample of SAMPLES) {
      const url = nativePath(sample.slug);
      const create = await app.inject({
        method: 'POST', url, headers: headers(owner, tenantId),
        payload: { kind: sample.kind, title: 'Disposable ' + sample.slug, data: sample.data },
      });
      assert.equal(create.statusCode, 201, create.body);
      const created = create.json();
      assert.equal(created.tenantId, tenantId);
      assert.equal(created.status, sample.initial);
      assert.equal(created.kind, sample.kind);
      assert.ok(created.id);
      const reopen = await app.inject({ method: 'GET', url, headers: headers(owner, tenantId) });
      assert.equal(reopen.statusCode, 200, reopen.body);
      const readback = reopen.json().records.find((item: { id: string }) => item.id === created.id);
      assert.equal(readback?.kind, sample.kind);
      assert.equal(readback?.status, sample.initial);
      for (const [field, value] of Object.entries(sample.data)) assert.deepEqual(readback.data[field], value, sample.slug + ' ' + field);
      const overCap = await app.inject({ method: 'GET', url, headers: headers(extra, tenantId) });
      assert.equal(overCap.statusCode, 403, overCap.body);
      assert.equal(overCap.json().code, 'TENANT_SEAT_LIMIT_EXCEEDED');
      const unpaid = await app.inject({ method: 'GET', url, headers: headers(isolated, isolated.currentTenantId) });
      assert.equal(unpaid.statusCode, 403, unpaid.body);
      const deniedCreate = { kind: sample.kind, title: 'Denied fixture record', data: sample.data };
      const overCapWrite = await app.inject({ method: 'POST', url, headers: headers(extra, tenantId), payload: deniedCreate });
      const unpaidWrite = await app.inject({ method: 'POST', url, headers: headers(isolated, isolated.currentTenantId), payload: deniedCreate });
      assert.equal(overCapWrite.statusCode, 403, sample.slug + ': ' + overCapWrite.body);
      assert.equal(overCapWrite.json().code, 'TENANT_SEAT_LIMIT_EXCEEDED');
      assert.equal(unpaidWrite.statusCode, 403, sample.slug + ': ' + unpaidWrite.body);
      for (const response of [overCap, unpaid, overCapWrite, unpaidWrite]) assert.ok(!response.body.includes(created.id));
    }

    // A positive subscription must not override an explicit module denial.
    await db.insert(tenantUserModuleAccess).values({
      tenantId, userId: owner.id, moduleId: fixtureModules[0].id, accessLevel: 'none',
    });
    const route = nativePath('church-ops');
    const denied = await app.inject({ method: 'GET', url: route, headers: headers(owner, tenantId) });
    assert.equal(denied.statusCode, 403, denied.body);
    await db.delete(tenantUserModuleAccess).where(and(
      eq(tenantUserModuleAccess.tenantId, tenantId), eq(tenantUserModuleAccess.moduleId, fixtureModules[0].id),
    ));

    // Existing member already consumes the single seat; the shared issue/accept gate refuses another.
    const fits = await db.transaction(tx => canReserveV2SubscriptionSeat(tx, tenantId, 'new-seat@test.local'));
    assert.equal(fits, false);
    await db.update(subscriptions).set({ currentPeriodEnd: new Date(Date.now() - 1000) })
      .where(eq(subscriptions.id, subId));
    for (const sample of SAMPLES) {
      const expired = await app.inject({ method: 'GET', url: nativePath(sample.slug), headers: headers(owner, tenantId) });
      assert.equal(expired.statusCode, 403, sample.slug + ': ' + expired.body);
    }
  } finally {
    await app?.close();
    const tenantIds = owners.map(u => u.currentTenantId);
    if (tenantIds.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId, tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId, tenantIds));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId, tenantIds));
    }
    if (foreignMembership.size) await db.delete(tenantUsers).where(and(
      inArray(tenantUsers.tenantId, [...foreignMembership]), eq(tenantUsers.userId, owners[2].id),
    ));
    if (subId) await db.delete(subscriptions).where(eq(subscriptions.id, subId));
    if (planId) await db.delete(subscriptionPlans).where(eq(subscriptionPlans.id, planId));
    for (const user of owners) await cleanupUser(user.id);
    for (const module of fixtureModules) await cleanupModule(module.id);
  }
});
