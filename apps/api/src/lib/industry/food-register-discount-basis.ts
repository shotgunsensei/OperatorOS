/** Exact native manager-approved initial repricing, never a client assertion.
 * The food register's first version is one and the only repricing increments
 * that version once before any tender. All users of this static expression
 * correlate to the selected food_register_orders row aliased as o.
 */
export const exactRegisterDiscountBasisSQL = `EXISTS (
  SELECT 1 FROM food_register_order_discounts disc
  WHERE disc.tenant_id=o.tenant_id AND disc.drawer_id=o.drawer_id AND disc.order_id=o.id
    AND disc.station_id=o.station_id AND disc.actor_id IS NOT NULL AND disc.original_version=1
    AND disc.amount_cents>0 AND disc.original_quote->'discountCents'='0'::jsonb
    AND disc.discounted_quote=o.quote AND disc.discounted_quote->'discountCents'=to_jsonb(disc.amount_cents)
    AND disc.discounted_quote->'totalCents'=to_jsonb(o.total_cents)
    AND o.version>=2 AND NOT EXISTS (
      SELECT 1 FROM food_register_cash_postings cash
      WHERE cash.tenant_id=o.tenant_id AND cash.drawer_id=o.drawer_id AND cash.order_id=o.id
        AND (cash.expected_version<=disc.original_version OR cash.posted_at<disc.approved_at)
    )
)`;
