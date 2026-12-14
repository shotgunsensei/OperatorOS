import type { Pool } from 'pg';
import { databasePool } from '../../db.js';
import { FOOD_REGISTER_TABLES_SQL } from './food-register-schema.js';

/** One additive, unseeded step in the root release. PostgreSQL applies this batch atomically. */
export async function ensureFoodRegisterTables(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(FOOD_REGISTER_TABLES_SQL);
}

export async function verifyFoodRegisterTables(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1
      FROM (VALUES
        ('food_register_drawers', 'food_register_drawers_pkey', 'p', NULL),
        ('food_register_drawers', 'food_register_drawers_cashier_id_fkey', 'f', 'n'),
        ('food_register_drawers', 'food_register_drawers_tenant_id_fkey', 'f', 'a'),
        ('food_register_orders', 'food_register_orders_pkey', 'p', NULL),
        ('food_register_orders', 'food_register_orders_tenant_id_drawer_id_fkey', 'f', 'a'),
        ('food_register_cash_postings', 'food_register_cash_postings_pkey', 'p', NULL),
        ('food_register_cash_postings', 'food_register_cash_postings_actor_id_fkey', 'f', 'n'),
        ('food_register_cash_postings', 'food_register_posting_order_fkey', 'f', 'a'),
        ('food_register_cash_postings', 'food_register_posting_order_version_key', 'u', NULL),
        ('food_register_cash_postings', 'food_register_cash_postings_tenant_id_receipt_id_key', 'u', NULL)
      ) AS required(table_name, constraint_name, kind, delete_action)
      LEFT JOIN pg_constraint actual
        ON actual.conrelid = to_regclass(format('%I.%I', current_schema(), required.table_name))
        AND actual.conname = required.constraint_name
        AND actual.contype::text = required.kind
        AND (required.delete_action IS NULL OR actual.confdeltype::text = required.delete_action)
        AND actual.convalidated
      WHERE actual.oid IS NULL
    ) AND EXISTS (
      SELECT 1 FROM pg_index
      WHERE indexrelid = to_regclass(format('%I.food_register_one_receipt_per_order', current_schema()))
        AND indrelid = to_regclass(format('%I.food_register_cash_postings', current_schema()))
        AND indisunique AND indisvalid AND indpred IS NOT NULL
    ) AS present
  `);
  if (result.rows[0]?.present !== true) {
    throw new Error('OperatorOS database release verification failed: missing food register constraints or receipt index');
  }
}
