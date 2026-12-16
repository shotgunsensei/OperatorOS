import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterPickupDisplay(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_pickup_display (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, drawer_id varchar(36) NOT NULL,
      receipt_id varchar(36) NOT NULL, code varchar(6) NOT NULL,
      admitted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      admitted_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      terminal_action text, terminal_command uuid, terminal_at timestamptz,
      terminal_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY (tenant_id,station_id,receipt_id),
      CONSTRAINT food_pickup_code_uq UNIQUE (tenant_id,station_id,code),
      CONSTRAINT food_pickup_drawer_fk FOREIGN KEY (tenant_id,drawer_id,station_id)
        REFERENCES food_register_drawers(tenant_id,id,station_id),
      CONSTRAINT food_pickup_receipt_fk FOREIGN KEY (tenant_id,drawer_id,receipt_id)
        REFERENCES food_register_cash_postings(tenant_id,drawer_id,receipt_id),
      CONSTRAINT food_pickup_display_code_ck CHECK (code ~ '^[2-9A-HJKMNP-Z]{6}$'),
      CONSTRAINT food_pickup_terminal_ck CHECK (
        CASE WHEN terminal_action IS NULL THEN terminal_command IS NULL AND terminal_at IS NULL AND terminal_by IS NULL
          ELSE terminal_action IN ('collected','dismissed') AND terminal_command IS NOT NULL
            AND terminal_at IS NOT NULL AND terminal_at>=admitted_at END)
    );
    CREATE INDEX IF NOT EXISTS food_pickup_visible_idx ON food_register_pickup_display
      (tenant_id,station_id,admitted_at,receipt_id) WHERE terminal_action IS NULL;
    CREATE INDEX IF NOT EXISTS food_pickup_admitter_idx ON food_register_pickup_display(admitted_by) WHERE admitted_by IS NOT NULL;
    CREATE INDEX IF NOT EXISTS food_pickup_operator_idx ON food_register_pickup_display(terminal_by) WHERE terminal_by IS NOT NULL;
  `);
}

export async function verifyFoodRegisterPickupDisplay(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_register_pickup_display_pkey','p',NULL),
        ('food_pickup_code_uq','u',NULL),
        ('food_pickup_drawer_fk','f','a'),
        ('food_pickup_receipt_fk','f','a'),
        ('food_pickup_display_code_ck','c',NULL),
        ('food_pickup_terminal_ck','c',NULL),
        ('food_register_pickup_display_admitted_by_fkey','f','n'),
        ('food_register_pickup_display_terminal_by_fkey','f','n')
      ) AS e(name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_pickup_display')
        AND c.conname=e.name AND c.contype::text=e.kind AND c.convalidated
        AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
      WHERE c.oid IS NULL
    ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_pickup_visible_idx')
      AND indrelid=to_regclass('food_register_pickup_display') AND indisvalid AND indpred IS NOT NULL) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck pickup display scope');
}
