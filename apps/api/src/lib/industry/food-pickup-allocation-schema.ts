import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodPickupAllocation(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_pickup_allocations (
      tenant_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,order_id varchar(36) NOT NULL,
      stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,plan_revision integer NOT NULL,
      revision integer NOT NULL,operation_id uuid NOT NULL,action varchar(10) NOT NULL,order_version integer NOT NULL,
      slot_start timestamptz NOT NULL,slot_end timestamptz NOT NULL,local_start varchar(5) NOT NULL,
      recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,drawer_id,order_id,revision),
      CONSTRAINT food_pickup_allocation_operation_uq UNIQUE(tenant_id,operation_id),
      CONSTRAINT food_pickup_allocation_order_fk FOREIGN KEY(tenant_id,drawer_id,order_id)
        REFERENCES food_register_orders(tenant_id,drawer_id,id) ON DELETE CASCADE,
      CONSTRAINT food_pickup_allocation_plan_fk FOREIGN KEY(tenant_id,stop_id,station_id,plan_revision)
        REFERENCES food_pickup_capacity_plans(tenant_id,stop_id,station_id,revision) ON DELETE CASCADE,
      CONSTRAINT food_pickup_allocation_facts_ck CHECK (
        revision>0 AND order_version>0 AND plan_revision>0 AND action IN ('allocate','release') AND slot_start<slot_end
        AND local_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    );
    CREATE INDEX IF NOT EXISTS food_pickup_allocation_window_idx ON food_pickup_allocations(tenant_id,station_id,stop_id,drawer_id,order_id,revision DESC);
  `);
}
export async function verifyFoodPickupAllocation(pool:Pick<Pool,'query'>=databasePool){
  const rows=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES ('food_pickup_allocations_pkey','p',NULL),('food_pickup_allocation_operation_uq','u',NULL),
      ('food_pickup_allocation_order_fk','f','c'),('food_pickup_allocation_plan_fk','f','c'),
      ('food_pickup_allocation_facts_ck','c',NULL)) e(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_pickup_allocations') AND c.conname=e.name
      AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR e.delete_action=c.confdeltype::text)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_pickup_allocation_window_idx')
    AND indrelid=to_regclass('food_pickup_allocations') AND indisvalid) AS present`);
  if(!rows.rows[0]?.present)throw new Error('Database release verification failed: incomplete pickup slot allocation');
}
