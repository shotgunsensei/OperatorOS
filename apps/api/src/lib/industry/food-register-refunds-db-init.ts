import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterCashRefunds(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS food_register_refund_original_receipt_idx
      ON food_register_cash_postings(tenant_id,drawer_id,receipt_id);
    CREATE TABLE IF NOT EXISTS food_register_cash_refunds (
      tenant_id varchar(36) NOT NULL,
      drawer_id varchar(36) NOT NULL,
      receipt_id varchar(36) NOT NULL,
      operation_id uuid NOT NULL,
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      amount_cents integer NOT NULL,
      reason text NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY (tenant_id,drawer_id,operation_id),
      CONSTRAINT food_register_refund_amount_ck CHECK (amount_cents BETWEEN 1 AND 999999999),
      CONSTRAINT food_register_refund_reason_ck CHECK (char_length(reason) BETWEEN 1 AND 240 AND btrim(reason)=reason),
      CONSTRAINT food_register_refund_receipt_fk FOREIGN KEY (tenant_id,drawer_id,receipt_id)
        REFERENCES food_register_cash_postings (tenant_id,drawer_id,receipt_id)
    );
    CREATE INDEX IF NOT EXISTS food_register_refund_receipt_history_idx ON food_register_cash_refunds
      (tenant_id,drawer_id,receipt_id,recorded_at,operation_id);
    CREATE INDEX IF NOT EXISTS food_register_refund_actor_idx ON food_register_cash_refunds(actor_id)
      WHERE actor_id IS NOT NULL;
    ALTER TABLE food_register_closes ADD COLUMN IF NOT EXISTS refunded_cash_cents bigint NOT NULL DEFAULT 0;
    DO $cash_refund$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_closes'::regclass
        AND conname='food_register_close_refund_ck') THEN
        ALTER TABLE food_register_closes ADD CONSTRAINT food_register_close_refund_ck
          CHECK (refunded_cash_cents BETWEEN 0 AND applied_cash_cents);
      END IF;
    END $cash_refund$;
  `);
}

export async function verifyFoodRegisterCashRefunds(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_register_cash_refunds','food_register_cash_refunds_pkey','p',NULL,NULL),
        ('food_register_cash_refunds','food_register_refund_amount_ck','c',NULL,NULL),
        ('food_register_cash_refunds','food_register_refund_reason_ck','c',NULL,NULL),
        ('food_register_cash_refunds','food_register_refund_receipt_fk','f','a','food_register_cash_postings'),
        ('food_register_cash_refunds','food_register_cash_refunds_actor_id_fkey','f','n','users'),
        ('food_register_closes','food_register_close_refund_ck','c',NULL,NULL)
      ) AS e(table_name,name,kind,delete_action,parent_name)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(e.table_name) AND c.conname=e.name
        AND c.contype::text=e.kind AND c.convalidated
        AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
        AND (e.parent_name IS NULL OR c.confrelid=to_regclass(e.parent_name))
      WHERE c.oid IS NULL
    ) AND EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_register_refund_original_receipt_idx')
        AND indrelid=to_regclass('food_register_cash_postings') AND indisvalid AND indisunique
    ) AND (
      SELECT count(*)=2 FROM pg_index WHERE indrelid=to_regclass('food_register_cash_refunds')
        AND indisvalid AND indexrelid IN (to_regclass('food_register_refund_receipt_history_idx'),to_regclass('food_register_refund_actor_idx'))
    ) AS present
  `);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck cash refund accounting');
}
