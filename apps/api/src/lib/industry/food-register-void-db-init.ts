import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterVoids(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(`
    ALTER TABLE food_register_orders
      ADD COLUMN IF NOT EXISTS voided_at timestamptz,
      ADD COLUMN IF NOT EXISTS void_actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS void_reason varchar(240);
    DO $food_void$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_orders'::regclass
        AND conname='food_register_order_void_check') THEN
        ALTER TABLE food_register_orders ADD CONSTRAINT food_register_order_void_check CHECK (
          (voided_at IS NULL AND void_actor_id IS NULL AND void_reason IS NULL) OR
          (voided_at IS NOT NULL AND void_reason IS NOT NULL AND length(btrim(void_reason))>0
            AND remaining_cents=total_cents AND remaining_cents>0 AND version>=2)
        );
      END IF;
    END $food_void$;
    CREATE INDEX IF NOT EXISTS food_register_void_actor_idx ON food_register_orders(void_actor_id)
      WHERE void_actor_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS food_register_open_order_idx ON food_register_orders(tenant_id,drawer_id,id)
      WHERE remaining_cents>0 AND voided_at IS NULL;
  `);
}

export async function verifyFoodRegisterVoids(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('food_register_orders')
      AND conname='food_register_order_void_check' AND contype='c' AND convalidated)
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('food_register_orders')
      AND conname='food_register_orders_void_actor_id_fkey' AND contype='f' AND confdeltype='n' AND convalidated)
    AS present`);
  if (result.rows[0]?.present !== true) throw new Error('Database release verification failed: missing register void constraints');
}
