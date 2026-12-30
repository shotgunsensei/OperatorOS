import { and, eq, sql } from 'drizzle-orm';
import type { db } from '../db.js';
import { fixtureCheckoutEnabled } from './v2-checkout-fixture-policy.js';

import { subscriptions, tenants } from '../schema.js';
import { getTenantV2Subscription } from './v2-subscription-access.js';
import {pendingOwnerTestSeatCap} from './v2-owner-test-checkout.js';
import {pendingLiveSeatCap} from './v2-live-checkout.js';

type Executor = Pick<typeof db, 'execute' | 'select'>;

// Issue and acceptance both use this guard inside their membership write transaction.
export async function canReserveV2SubscriptionSeat(executor: Executor, tenantId: string, targetEmail: string): Promise<boolean> {
  const fixture = fixtureCheckoutEnabled(process.env) && process.env.OPERATOROS_V2_FIXTURE_TENANT_ID === tenantId;
  const enabled = process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS === '1';
  if (!enabled && !fixture) return true;
  // Every invite issue/accept must hold the same lock through its write.
  await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'operatoros-v2-seat:' + tenantId}))`);
  let cap: number | null = null;
  if (enabled) {
    const [tenant] = await executor.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!tenant || tenant.status !== 'active') return false;
    const plan = await getTenantV2Subscription(tenant, executor);
    if (plan) cap = plan.seatLimit;
    else {
      const [v2History] = await executor.select({ id: subscriptions.id }).from(subscriptions)
        .where(and(eq(subscriptions.tenantId, tenantId), eq(subscriptions.scopeType, 'operatoros-v2'))).limit(1);
      if (v2History) return false;
      cap=await pendingLiveSeatCap(executor,tenantId);
      if(cap===null)cap=await pendingOwnerTestSeatCap(executor,tenantId);
      if (cap===null&&!fixture) return true;
    }
  }
  const result = await executor.execute(sql`
    WITH scope AS (
      SELECT id, owner_user_id, COALESCE(${cap}::integer, seat_limit) AS seat_limit
      FROM tenants WHERE id = ${tenantId} AND status = 'active'
    ), occupied AS (
      SELECT lower(u.email) AS email FROM scope t JOIN users u ON u.id = t.owner_user_id
      UNION
      SELECT lower(u.email) FROM scope t JOIN tenant_users m ON m.tenant_id = t.id
      JOIN users u ON u.id = m.user_id
      UNION
      SELECT lower(i.email) FROM scope t JOIN tenant_invites i ON i.tenant_id = t.id
      WHERE i.accepted_at IS NULL AND i.declined_at IS NULL AND i.expires_at > now()
      UNION
      SELECT lower(${targetEmail}::text)
    )
    SELECT seat_limit IN (1, 10, 25, 50) AND (SELECT count(*) FROM occupied) <= seat_limit AS fits
    FROM scope
  `);
  return result.rows[0]?.fits === true;
}
