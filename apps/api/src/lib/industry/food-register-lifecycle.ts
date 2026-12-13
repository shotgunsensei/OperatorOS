import { sql } from 'drizzle-orm';
import type { db } from '../../db.js';

const registerTables = [
  'food_register_offline_cash_batches',
  'food_register_offline_grants',
  'food_register_availability',
  'food_register_kitchen_actions',
  'food_register_kitchen_staff',
  'food_register_kitchen_tickets',
  'food_register_pickup_display',
  'food_cash_refund_splits',
  'food_register_cash_refunds',
  'food_register_sale_stock_components',
  'food_register_sale_stock_usage',
  'food_register_sale_recipe_snapshots',
  'food_register_cash_postings',
  'food_safe_drop_receipts',
  'food_register_movements',
  'food_register_order_discounts',
  'food_register_orders',
  'food_register_stop_drawer_events',
  'food_register_stop_reviews',
  'food_register_closes',
  'food_register_drawers',
  'food_register_recipe_ingredients',
  'food_register_recipes',
  'food_register_stock_movements',
  'food_register_ingredients',
  'food_register_menus',
  'food_register_stations',
] as const;

/** Only called inside the existing authorized tenant hard-delete transaction. */
export async function deleteFoodRegisterTenantData(
  executor: Pick<typeof db, 'execute'>,
  tenantId: string,
): Promise<void> {
  const existing = await executor.execute(sql`
    SELECT tablename FROM pg_catalog.pg_tables
    WHERE schemaname = current_schema() AND tablename IN (
      'food_register_offline_cash_batches', 'food_register_offline_grants', 'food_register_availability', 'food_register_kitchen_actions', 'food_register_kitchen_staff', 'food_register_kitchen_tickets', 'food_register_pickup_display', 'food_cash_refund_splits', 'food_register_cash_refunds', 'food_register_sale_stock_components', 'food_register_sale_stock_usage',
      'food_register_sale_recipe_snapshots', 'food_register_cash_postings', 'food_safe_drop_receipts', 'food_register_movements', 'food_register_order_discounts', 'food_register_orders', 'food_register_stop_drawer_events', 'food_register_stop_reviews', 'food_register_closes', 'food_register_drawers', 'food_register_recipe_ingredients', 'food_register_recipes',
      'food_register_stock_movements', 'food_register_ingredients', 'food_register_menus', 'food_register_stations'
    )
  `);
  const present = new Set(existing.rows.map(row => row.tablename));
  // The release is additive; the deletion route still works before v70.
  // These identifiers are code-owned, never sourced from the database or caller.
  for (const table of registerTables) {
    if (present.has(table)) {
      await executor.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
  }
}
