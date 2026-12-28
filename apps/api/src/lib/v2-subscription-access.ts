import { and, asc, eq, sql } from 'drizzle-orm';
import { getEcosystemModule, getV2PlanQuote, isIndependentToolModuleSlug, V2_PLAN_KEYS } from '@operatoros/sdk';
import { db,databasePool } from '../db.js';
import {V2_OWNER_TEST_SUB_MARKER,ownerTestDatabaseName} from './v2-owner-test-checkout-policy.js';
import { subscriptions, subscriptionPlans, tenantUsers, type TenantRow } from '../schema.js';

const v2NativeSlugs = new Set([
  'church-ops', 'consignment', 'permit-warranty', 'food-truck-ops',
  'hoa-property-management', 'pet-service-manager',
]);
const v2SubscriptionScope = 'operatoros-v2';
const v2Slugs = V2_PLAN_KEYS.flatMap(key =>
  (['month', 'year'] as const).filter(interval => getV2PlanQuote(key, interval))
    .map(interval => v2SubscriptionScope + '-' + key + '-' + interval));

/** Include the managed application catalog, never separate tools or public/free applications. */
export function isV2SubscribedModule(slug: string) {
  if (isIndependentToolModuleSlug(slug)) return false;
  if (v2NativeSlugs.has(slug)) return true;
  const item = getEcosystemModule(slug);
  return !!item && item.status !== 'planned' && item.billingMode === 'operatoros' &&
    item.authMode === 'sso' && item.launchMode !== 'external' &&
    (item.commercialType === 'core' || item.commercialType === 'addon');
}

/** Legacy subscriptions, unscoped rows, and stale or ambiguous matches cannot grant V2. */
export async function getTenantV2Subscription(tenant: Pick<TenantRow, 'id' | 'ownerUserId'>, reader: Pick<typeof db, 'select'> = db,
) {
  if (process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS !== '1' || !tenant.ownerUserId) return null;
  const rows = await reader.select({
    planSlug: subscriptionPlans.slug, interval: subscriptionPlans.interval,
    amountCents: subscriptionPlans.price, currentPeriodEnd: subscriptions.currentPeriodEnd,
    cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd, providerMarker: subscriptions.stripeSubscriptionId,
  }).from(subscriptions).innerJoin(subscriptionPlans, eq(subscriptionPlans.id, subscriptions.planId))
    .where(and(
      eq(subscriptions.tenantId, tenant.id), eq(subscriptions.userId, tenant.ownerUserId),
      eq(subscriptions.scopeType, v2SubscriptionScope),
      eq(subscriptions.status, 'active'), eq(subscriptionPlans.isActive, true),
      // Legacy subscription columns store UTC wall-clock timestamps without a zone.
      // Compare them with UTC explicitly, not the database session's local clock.
      sql`${subscriptions.currentPeriodStart} <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,
      sql`${subscriptions.currentPeriodEnd} > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,
    )).limit(2);
  if (rows.length !== 1) return null;
  const row = rows[0];
  if (row.providerMarker?.startsWith(V2_OWNER_TEST_SUB_MARKER) && !ownerTestDatabaseName(process.env,databasePool.options.connectionString)) return null;
  if (!v2Slugs.includes(row.planSlug)) return null;
  for (const key of V2_PLAN_KEYS) {
    if (row.planSlug !== v2SubscriptionScope + '-' + key + '-' + row.interval) continue;
    const quote = getV2PlanQuote(key, row.interval);
    return quote && quote.amountCents === row.amountCents && row.currentPeriodEnd
      ? { ...quote, planSlug: row.planSlug, currentPeriodEnd: row.currentPeriodEnd, cancelAtPeriodEnd: row.cancelAtPeriodEnd } : null;
  }
  return null;
}

export async function isWithinV2SubscriptionSeats(
  tenant: Pick<TenantRow, 'id' | 'ownerUserId'>, userId: string, cap: number,
): Promise<boolean> {
  if (!tenant.ownerUserId || !Number.isInteger(cap) || cap < 1) return false;
  const members = await db.select({ userId: tenantUsers.userId })
    .from(tenantUsers).where(eq(tenantUsers.tenantId, tenant.id))
    .orderBy(asc(tenantUsers.joinedAt), asc(tenantUsers.id));
  // The tenant owner always consumes one slot even if a legacy membership row is absent.
  const eligible = [...new Set([tenant.ownerUserId, ...members.map(member => member.userId)])];
  return eligible.slice(0, cap).includes(userId);
}
