import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodPickupCapacity(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_pickup_capacity_plans (
      tenant_id varchar(36) NOT NULL,stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,
      revision integer NOT NULL,command_id uuid NOT NULL,stop_version integer NOT NULL,
      local_date date NOT NULL,timezone varchar(64) NOT NULL,paused boolean NOT NULL,slots jsonb NOT NULL,
      reviewed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,stop_id,station_id,revision),
      CONSTRAINT food_pickup_capacity_command_uq UNIQUE(tenant_id,command_id),
      CONSTRAINT food_pickup_capacity_stop_fk FOREIGN KEY(stop_id) REFERENCES module_workflow_items(id) ON DELETE CASCADE,
      CONSTRAINT food_pickup_capacity_station_fk FOREIGN KEY(tenant_id,station_id)
        REFERENCES food_register_stations(tenant_id,id) ON DELETE CASCADE,
      CONSTRAINT food_pickup_capacity_values_ck CHECK (revision>0 AND stop_version>0 AND char_length(timezone)>0 AND
        local_date BETWEEN DATE '2000-01-01' AND DATE '2099-12-31' AND
        CASE WHEN jsonb_typeof(slots)='array' THEN jsonb_array_length(slots) BETWEEN 1 AND 16 ELSE false END)
    );
    CREATE INDEX IF NOT EXISTS food_pickup_capacity_stop_idx ON food_pickup_capacity_plans(stop_id);
  `);
}
export async function verifyFoodPickupCapacity(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES
      ('food_pickup_capacity_plans_pkey','p',NULL),('food_pickup_capacity_command_uq','u',NULL),
      ('food_pickup_capacity_stop_fk','f','c'),('food_pickup_capacity_station_fk','f','c'),
      ('food_pickup_capacity_values_ck','c',NULL)
    ) e(name,kind,delete_action) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_pickup_capacity_plans')
      AND c.conname=e.name AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_pickup_capacity_stop_idx')
    AND indrelid=to_regclass('food_pickup_capacity_plans') AND indisvalid) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck pickup planning');
}
