import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

/**
 * Nullable additions preserve all existing online tickets. Do not backfill
 * earlier offline commits: some of those lane tickets may have been cooked.
 * Apply through the ordered OperatorOS release, before starting new API code.
 */
export async function ensureFoodRegisterKitchenRecovery(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    ALTER TABLE food_register_kitchen_tickets
      ADD COLUMN IF NOT EXISTS offline_recovery_state text,
      ADD COLUMN IF NOT EXISTS offline_receipt_id varchar(36),
      ADD COLUMN IF NOT EXISTS offline_recovery_actor_id varchar(36),
      ADD COLUMN IF NOT EXISTS offline_recovery_command_id uuid,
      ADD COLUMN IF NOT EXISTS offline_recovery_at timestamptz;
    DO $food_recovery$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_kitchen_tickets'::regclass
        AND conname='food_kitchen_recovery_state_ck') THEN
        ALTER TABLE food_register_kitchen_tickets ADD CONSTRAINT food_kitchen_recovery_state_ck CHECK (
          CASE offline_recovery_state
            WHEN 'pending' THEN offline_receipt_id IS NOT NULL AND offline_recovery_actor_id IS NULL
              AND offline_recovery_command_id IS NULL AND offline_recovery_at IS NULL AND revision=0 AND ready_at IS NULL
            WHEN 'sent' THEN offline_receipt_id IS NOT NULL AND offline_recovery_command_id IS NOT NULL
              AND offline_recovery_at IS NOT NULL AND revision>=1
            WHEN 'fulfilled' THEN offline_receipt_id IS NOT NULL AND offline_recovery_command_id IS NOT NULL
              AND offline_recovery_at IS NOT NULL AND revision=1 AND ready_at IS NULL
            ELSE offline_recovery_state IS NULL AND offline_receipt_id IS NULL AND offline_recovery_actor_id IS NULL
              AND offline_recovery_command_id IS NULL AND offline_recovery_at IS NULL
          END
        );
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_kitchen_tickets'::regclass
        AND conname='food_kitchen_recovery_receipt_fk') THEN
        ALTER TABLE food_register_kitchen_tickets ADD CONSTRAINT food_kitchen_recovery_receipt_fk
          FOREIGN KEY (tenant_id,offline_receipt_id) REFERENCES food_register_cash_postings(tenant_id,receipt_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_kitchen_tickets'::regclass
        AND conname='food_kitchen_recovery_actor_fk') THEN
        ALTER TABLE food_register_kitchen_tickets ADD CONSTRAINT food_kitchen_recovery_actor_fk
          FOREIGN KEY (offline_recovery_actor_id) REFERENCES users(id) ON DELETE SET NULL;
      END IF;
    END $food_recovery$;
    CREATE INDEX IF NOT EXISTS food_kitchen_recovery_pending_idx ON food_register_kitchen_tickets
      (tenant_id,station_id,lane,queued_at,drawer_id,order_id) WHERE offline_recovery_state='pending';
    CREATE INDEX IF NOT EXISTS food_kitchen_recovery_actor_idx ON food_register_kitchen_tickets
      (offline_recovery_actor_id) WHERE offline_recovery_actor_id IS NOT NULL;
  `);
}

export async function verifyFoodRegisterKitchenRecovery(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_kitchen_recovery_state_ck','c',NULL,NULL),
        ('food_kitchen_recovery_receipt_fk','f','a','food_register_cash_postings'),
        ('food_kitchen_recovery_actor_fk','f','n','users')
      ) AS expected(name,kind,delete_action,parent_table)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_kitchen_tickets')
        AND c.conname=expected.name AND c.contype::text=expected.kind AND c.convalidated
        AND (expected.delete_action IS NULL OR c.confdeltype::text=expected.delete_action)
        AND (expected.parent_table IS NULL OR c.confrelid=to_regclass(expected.parent_table))
      WHERE c.oid IS NULL
    ) AND (
      SELECT count(*)=2 FROM pg_index WHERE indrelid=to_regclass('food_register_kitchen_tickets') AND indisvalid
        AND indexrelid IN (to_regclass('food_kitchen_recovery_pending_idx'),to_regclass('food_kitchen_recovery_actor_idx'))
    ) AS present
  `);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete offline kitchen recovery');
}
