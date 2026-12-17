import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterKitchenTickets(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_kitchen_tickets (
      tenant_id varchar(36) NOT NULL,
      station_id varchar(36) NOT NULL,
      drawer_id varchar(36) NOT NULL,
      order_id varchar(36) NOT NULL,
      lane varchar(4) NOT NULL,
      lines jsonb NOT NULL,
      queued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY (tenant_id,drawer_id,order_id,lane),
      CONSTRAINT food_register_kitchen_lane_check CHECK (lane IN ('hot','cold')),
      CONSTRAINT food_register_kitchen_lines_check CHECK (CASE WHEN jsonb_typeof(lines) = 'array'
        THEN jsonb_array_length(lines) BETWEEN 1 AND 50 ELSE false END),
      CONSTRAINT food_register_kitchen_order_fkey FOREIGN KEY (tenant_id,drawer_id,order_id)
        REFERENCES food_register_orders(tenant_id,drawer_id,id),
      CONSTRAINT food_register_kitchen_drawer_fkey FOREIGN KEY (tenant_id,drawer_id,station_id)
        REFERENCES food_register_drawers(tenant_id,id,station_id)
    );
    CREATE INDEX IF NOT EXISTS food_register_kitchen_queue_idx
      ON food_register_kitchen_tickets(tenant_id,station_id,lane,queued_at,drawer_id,order_id);
  `);
}

export async function verifyFoodRegisterKitchenTickets(pool: Pick<Pool, 'query'> = databasePool): Promise<void> {
  const result = await pool.query<{ present: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_register_kitchen_tickets_pkey','p'),
        ('food_register_kitchen_lane_check','c'),
        ('food_register_kitchen_lines_check','c'),
        ('food_register_kitchen_order_fkey','f'),
        ('food_register_kitchen_drawer_fkey','f')
      ) AS required(name,kind)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_kitchen_tickets')
        AND c.conname=required.name AND c.contype::text=required.kind AND c.convalidated
        AND (required.kind<>'f' OR c.confdeltype='a')
      WHERE c.oid IS NULL
    ) AND EXISTS (SELECT 1 FROM pg_index WHERE
      indexrelid=to_regclass('food_register_kitchen_queue_idx') AND
      indrelid=to_regclass('food_register_kitchen_tickets') AND indisvalid) AS present
  `);
  if (result.rows[0]?.present !== true) throw new Error('Database release verification failed: missing register kitchen scope or queue index');
}
