import { test } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import {
  activityFeed, moduleWorkflowItems, subscriptionPlans, subscriptions, tenantUserModuleAccess, tenantUsers,
} from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

const SAMPLES = [
  { slug: 'church-ops', initial: 'planning', data: { serviceDate: '2027-01-03', roleCoverage: 'One usher needed' } },
  { slug: 'consignment', initial: 'received', data: { consignorReference: 'sample-001', askingPriceCents: 2500 } },
  { slug: 'permit-warranty', initial: 'open', data: { reference: 'sample permit', scheduledDate: '2027-01-03' } },
  { slug: 'food-truck-ops', initial: 'planned', data: { reference: 'sample event', scheduledDate: '2027-01-03' } },
  { slug: 'hoa-property-management', initial: 'reported', data: { reference: 'sample unit', scheduledDate: '2027-01-03' } },
  { slug: 'pet-service-manager', initial: 'requested', data: { reference: 'sample booking', scheduledDate: '2027-01-03' } },
] as const;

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
      const url = '/v1/modules/' + sample.slug + '/work-items';
      const create = await app.inject({
        method: 'POST', url, headers: headers(owner, tenantId),
        payload: { title: 'Disposable ' + sample.slug, data: sample.data },
      });
      assert.equal(create.statusCode, 201, create.body);
      const created = create.json();
      assert.equal(created.tenantId, tenantId);
      assert.equal(created.status, sample.initial);
      assert.equal(created.moduleSlug, sample.slug);
      const reopen = await app.inject({ method: 'GET', url, headers: headers(owner, tenantId) });
      assert.equal(reopen.statusCode, 200, reopen.body);
      assert.deepEqual(reopen.json().items.find((item: { id: string }) => item.id === created.id)?.data, sample.data);
      const overCap = await app.inject({ method: 'GET', url, headers: headers(extra, tenantId) });
      assert.equal(overCap.statusCode, 403, overCap.body);
      assert.equal(overCap.json().code, 'TENANT_SEAT_LIMIT_EXCEEDED');
      const unpaid = await app.inject({ method: 'GET', url, headers: headers(isolated, isolated.currentTenantId) });
      assert.equal(unpaid.statusCode, 403, unpaid.body);
    }

    // A positive subscription must not override an explicit module denial.
    await db.insert(tenantUserModuleAccess).values({
      tenantId, userId: owner.id, moduleId: fixtureModules[0].id, accessLevel: 'none',
    });
    const route = '/v1/modules/church-ops/work-items';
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
    const expired = await app.inject({ method: 'GET', url: route, headers: headers(owner, tenantId) });
    assert.equal(expired.statusCode, 403, expired.body);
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
