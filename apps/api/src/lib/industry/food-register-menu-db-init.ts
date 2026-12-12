import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterMenus(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_menus (
      tenant_id varchar(36) NOT NULL,
      station_id varchar(36) NOT NULL,
      id varchar(36) NOT NULL,
      definition jsonb NOT NULL CHECK (jsonb_typeof(definition)='object'),
      effective_at timestamptz NOT NULL,
      published_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      published_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id,station_id,id),
      CONSTRAINT food_register_menu_schedule_key UNIQUE (tenant_id,station_id,effective_at),
      CONSTRAINT food_register_menu_station_fkey FOREIGN KEY (tenant_id,station_id)
        REFERENCES food_register_stations(tenant_id,id)
    );
    CREATE INDEX IF NOT EXISTS food_register_menu_actor_idx ON food_register_menus(published_by);
  `);
}

export async function verifyFoodRegisterMenus(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES ('food_register_menus_pkey','p',NULL), ('food_register_menu_schedule_key','u',NULL),
        ('food_register_menu_station_fkey','f','a'), ('food_register_menus_published_by_fkey','f','n')
      ) AS required(name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_menus') AND c.conname=required.name
        AND c.contype::text=required.kind AND c.convalidated
        AND (required.delete_action IS NULL OR c.confdeltype::text=required.delete_action)
      WHERE c.oid IS NULL
    ) AS present`);
  if (result.rows[0]?.present !== true) {
    throw new Error('OperatorOS database release verification failed: missing register menu scope or schedule');
  }
}
