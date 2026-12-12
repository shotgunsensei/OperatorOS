import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterMovements(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_movements (
      tenant_id varchar(36) NOT NULL,
      drawer_id varchar(36) NOT NULL,
      operation_id uuid NOT NULL,
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      kind varchar(7) NOT NULL CHECK (kind IN ('pay-in','pay-out','drop')),
      amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 1 AND 999999999),
      reason varchar(240) NOT NULL CHECK (length(btrim(reason)) > 0),
      moved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY (tenant_id,drawer_id,operation_id),
      CONSTRAINT food_register_movement_drawer_fkey FOREIGN KEY (tenant_id,drawer_id)
        REFERENCES food_register_drawers(tenant_id,id)
    );
    CREATE INDEX IF NOT EXISTS food_register_movement_actor_idx ON food_register_movements(actor_id);
    ALTER TABLE food_register_closes ADD COLUMN IF NOT EXISTS movement_net_cents bigint NOT NULL DEFAULT 0;
    DO $food_movement$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_closes'::regclass
        AND conname='food_register_close_movement_check') THEN
        ALTER TABLE food_register_closes ADD CONSTRAINT food_register_close_movement_check CHECK (
          expected_cents + movement_net_cents BETWEEN 0 AND 9007199254740991
        );
      END IF;
    END $food_movement$;
  `);
}

export async function verifyFoodRegisterMovements(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_register_closes','food_register_close_movement_check','c',NULL),
        ('food_register_movements','food_register_movements_pkey','p',NULL),
        ('food_register_movements','food_register_movement_drawer_fkey','f','a'),
        ('food_register_movements','food_register_movements_actor_id_fkey','f','n')
      ) AS required(table_name,name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.conname=required.name
        AND c.contype::text=required.kind AND c.convalidated
        AND (required.delete_action IS NULL OR c.confdeltype::text=required.delete_action)
      WHERE c.oid IS NULL
    ) AS present`);
  if (result.rows[0]?.present !== true) throw new Error('Database release verification failed: missing register cash movement constraints');
}
