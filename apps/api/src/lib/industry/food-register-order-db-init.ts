import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterOrders(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(`
    ALTER TABLE food_register_orders ADD COLUMN IF NOT EXISTS station_id varchar(36),
      ADD COLUMN IF NOT EXISTS menu_id varchar(36), ADD COLUMN IF NOT EXISTS create_request jsonb;
    DO $food_order$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_drawers'::regclass
        AND conname='food_register_drawer_station_scope_key') THEN
        ALTER TABLE food_register_drawers ADD CONSTRAINT food_register_drawer_station_scope_key UNIQUE (tenant_id,id,station_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_orders'::regclass
        AND conname='food_register_order_menu_fkey') THEN
        ALTER TABLE food_register_orders ADD CONSTRAINT food_register_order_menu_fkey
          FOREIGN KEY (tenant_id,station_id,menu_id) REFERENCES food_register_menus(tenant_id,station_id,id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_orders'::regclass
        AND conname='food_register_order_drawer_station_fkey') THEN
        ALTER TABLE food_register_orders ADD CONSTRAINT food_register_order_drawer_station_fkey
          FOREIGN KEY (tenant_id,drawer_id,station_id) REFERENCES food_register_drawers(tenant_id,id,station_id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_orders'::regclass
        AND conname='food_register_order_menu_snapshot_check') THEN
        ALTER TABLE food_register_orders ADD CONSTRAINT food_register_order_menu_snapshot_check CHECK (
          (station_id IS NULL AND menu_id IS NULL AND create_request IS NULL) OR
          (station_id IS NOT NULL AND menu_id IS NOT NULL AND create_request IS NOT NULL AND jsonb_typeof(create_request)='object')
        );
      END IF;
    END $food_order$;
    CREATE INDEX IF NOT EXISTS food_register_pending_order_idx ON food_register_orders(tenant_id,drawer_id,id)
      WHERE menu_id IS NOT NULL AND remaining_cents > 0;
    CREATE INDEX IF NOT EXISTS food_register_order_menu_idx ON food_register_orders(tenant_id,station_id,menu_id);
  `);
}

export async function verifyFoodRegisterOrders(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_register_drawers','food_register_drawer_station_scope_key','u'),
        ('food_register_orders','food_register_order_menu_fkey','f'),
        ('food_register_orders','food_register_order_drawer_station_fkey','f'),
        ('food_register_orders','food_register_order_menu_snapshot_check','c')
      ) AS required(table_name,name,kind)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.conname=required.name
        AND c.contype::text=required.kind AND c.convalidated
      WHERE c.oid IS NULL
    ) AS present`);
  if (result.rows[0]?.present !== true) {
    throw new Error('OperatorOS database release verification failed: missing register order menu scope');
  }
}
