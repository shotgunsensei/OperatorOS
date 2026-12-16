import { sql } from 'drizzle-orm';

// Subtract from physical drawer balance; never rewrite posted cash or movement facts.
export function registerRefundTotal(tenant:string,drawer:string) {
  return sql`(SELECT coalesce(sum(amount_cents),0)::bigint FROM food_register_cash_refunds
    WHERE tenant_id=${tenant} AND drawer_id=${drawer})`;
}
