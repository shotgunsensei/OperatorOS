import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterStations(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_stations (
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id),
      id varchar(36) NOT NULL,
      label varchar(100) NOT NULL CHECK (length(btrim(label)) > 0),
      cashier_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id,id)
    );
    ALTER TABLE food_register_drawers ADD COLUMN IF NOT EXISTS station_id varchar(36);
    DO $food_station$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_drawers'::regclass
        AND conname='food_register_drawer_station_fkey') THEN
        ALTER TABLE food_register_drawers ADD CONSTRAINT food_register_drawer_station_fkey
          FOREIGN KEY (tenant_id,station_id) REFERENCES food_register_stations(tenant_id,id);
      END IF;
    END $food_station$;
    CREATE UNIQUE INDEX IF NOT EXISTS food_register_station_open_drawer_key
      ON food_register_drawers(tenant_id,station_id) WHERE station_id IS NOT NULL AND closed_at IS NULL;
    CREATE INDEX IF NOT EXISTS food_register_station_cashier_idx ON food_register_stations(cashier_id,tenant_id,id);
  `);
}

export async function verifyFoodRegisterStations(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid=to_regclass('food_register_stations') AND conname='food_register_stations_cashier_id_fkey'
        AND contype='f' AND confdeltype='n' AND convalidated)
      AND EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid=to_regclass('food_register_drawers') AND conname='food_register_drawer_station_fkey'
        AND confrelid=to_regclass('food_register_stations') AND contype='f' AND convalidated)
      AND EXISTS (SELECT 1 FROM pg_index
      WHERE indexrelid=to_regclass('food_register_station_open_drawer_key')
        AND indrelid=to_regclass('food_register_drawers') AND indisunique AND indisvalid AND indpred IS NOT NULL)
      AS present
  `);
  if (result.rows[0]?.present !== true) {
    throw new Error('OperatorOS database release verification failed: missing station scope or open-drawer index');
  }
}
