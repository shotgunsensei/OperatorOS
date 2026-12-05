import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { getV2PlanQuote } from '@operatoros/sdk';
import { databasePool, db } from '../db.js';
import { subscriptionPlans, subscriptions, tenants } from '../schema.js';
import { disposableSandboxDbName, verifiedSandboxSettlement } from './v2-stripe-sandbox-policy.js';

const scope = 'operatoros-v2';

export async function persistV2SandboxSettlement(tenantId: string, ownerId: string,
  quote: NonNullable<ReturnType<typeof getV2PlanQuote>>,
  settlement: NonNullable<ReturnType<typeof verifiedSandboxSettlement>>) {
  const expected = disposableSandboxDbName(process.env, databasePool.options.connectionString);
  if (!expected || tenantId !== process.env.OPERATOROS_V2_FIXTURE_TENANT_ID) return 'database_unavailable';
  const planSlug = scope + '-' + quote.key + '-' + quote.interval;
  const marker = 'v2-fixture:' + createHash('sha256').update(settlement.providerSubscriptionId).digest('hex');
  return db.transaction(async tx => {
    const check = await tx.execute<{ db_name: string; server_addr: string | null; client_addr: string | null }>(
      sql`SELECT current_database() AS db_name, host(inet_server_addr()) AS server_addr, host(inet_client_addr()) AS client_addr`,
    );
    const target = check.rows[0];
    if (!target || target.db_name !== expected || target.server_addr !== '127.0.0.1' || target.client_addr !== '127.0.0.1')
      return 'database_unavailable';
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'operatoros-v2-sandbox-settlement'}))`);
    const owned = await tx.select({ id: tenants.id }).from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.ownerUserId, ownerId), eq(tenants.status, 'active'))).limit(1);
    if (owned.length !== 1) return 'owner_conflict';
    const existing = await tx.select({
      id: subscriptions.id, userId: subscriptions.userId, marker: subscriptions.stripeSubscriptionId,
      planSlug: subscriptionPlans.slug, planPrice: subscriptionPlans.price, planInterval: subscriptionPlans.interval,
      status: subscriptions.status, start: subscriptions.currentPeriodStart, end: subscriptions.currentPeriodEnd,
    }).from(subscriptions).innerJoin(subscriptionPlans, eq(subscriptionPlans.id, subscriptions.planId))
      .where(and(eq(subscriptions.tenantId, tenantId), eq(subscriptions.scopeType, scope))).limit(2);
    if (existing.length > 0) {
      const row = existing[0];
      if (existing.length !== 1 || row.userId !== ownerId || row.marker !== marker || row.status !== 'active' ||
          row.planSlug !== planSlug || row.planPrice !== quote.amountCents || row.planInterval !== quote.interval ||
          row.start.getTime() !== settlement.periodStart * 1000 || row.end?.getTime() !== settlement.periodEnd * 1000)
        return 'fixture_conflict';
      return 'unchanged';
    }
    await tx.insert(subscriptionPlans).values({
      name: 'V2 sandbox ' + quote.label + ' ' + quote.interval, slug: planSlug,
      price: quote.amountCents, interval: quote.interval, isActive: true,
    }).onConflictDoNothing({ target: subscriptionPlans.slug });
    const [plan] = await tx.select({
      id: subscriptionPlans.id, price: subscriptionPlans.price, interval: subscriptionPlans.interval,
      active: subscriptionPlans.isActive, providerPrice: subscriptionPlans.stripePriceId,
    }).from(subscriptionPlans).where(eq(subscriptionPlans.slug, planSlug)).limit(1);
    if (!plan || !plan.active || plan.price !== quote.amountCents || plan.interval !== quote.interval || plan.providerPrice)
      throw new Error('V2_SANDBOX_FIXTURE_PLAN_CONFLICT');
    await tx.insert(subscriptions).values({
      tenantId, userId: ownerId, planId: plan.id, scopeType: scope, status: 'active',
      currentPeriodStart: new Date(settlement.periodStart * 1000), currentPeriodEnd: new Date(settlement.periodEnd * 1000),
      cancelAtPeriodEnd: settlement.cancelAtPeriodEnd, stripeSubscriptionId: marker,
    });
    return 'created';
  });
}
