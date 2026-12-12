import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterCloses(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_closes (
      tenant_id varchar(36) NOT NULL,
      drawer_id varchar(36) NOT NULL,
      cashier_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      closed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      opening_float_cents integer NOT NULL CHECK (opening_float_cents BETWEEN 0 AND 999999999),
      applied_cash_cents bigint NOT NULL CHECK (applied_cash_cents BETWEEN 0 AND 9000000000000000),
      expected_cents bigint NOT NULL,
      counted_cents integer NOT NULL CHECK (counted_cents BETWEEN 0 AND 999999999),
      variance_cents bigint NOT NULL,
      PRIMARY KEY (tenant_id,drawer_id),
      CONSTRAINT food_register_close_drawer_fkey FOREIGN KEY (tenant_id,drawer_id)
        REFERENCES food_register_drawers(tenant_id,id),
      CONSTRAINT food_register_close_reconciliation_check CHECK (
        expected_cents = opening_float_cents + applied_cash_cents AND variance_cents = counted_cents - expected_cents
      )
    );
    CREATE INDEX IF NOT EXISTS food_register_close_cashier_idx ON food_register_closes(cashier_id);
  `);
}

export async function verifyFoodRegisterCloses(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES ('food_register_closes_pkey','p',NULL), ('food_register_close_drawer_fkey','f','a'),
        ('food_register_closes_cashier_id_fkey','f','n'), ('food_register_close_reconciliation_check','c',NULL)
      ) AS required(name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_closes') AND c.conname=required.name
        AND c.contype::text=required.kind AND c.convalidated
        AND (required.delete_action IS NULL OR c.confdeltype::text=required.delete_action)
      WHERE c.oid IS NULL
    ) AS present`);
  if (result.rows[0]?.present !== true) {
    throw new Error('OperatorOS database release verification failed: missing register close scope or reconciliation');
  }
}
