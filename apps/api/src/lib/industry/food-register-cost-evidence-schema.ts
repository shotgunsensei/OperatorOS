import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodRegisterCostEvidence(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_receipt_cost_evidence (
      tenant_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,
      receipt_id varchar(36) NOT NULL,ingredient_id uuid NOT NULL,command_id uuid NOT NULL,
      purchase_date date NOT NULL,source_ref varchar(48) NOT NULL,unit text NOT NULL,
      net_cents integer NOT NULL,net_quantity integer NOT NULL,
      recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,station_id,drawer_id,receipt_id,ingredient_id),
      CONSTRAINT food_receipt_cost_command_uq UNIQUE(tenant_id,station_id,drawer_id,receipt_id,command_id),
      CONSTRAINT food_receipt_cost_component_fk FOREIGN KEY(tenant_id,station_id,drawer_id,receipt_id,ingredient_id)
        REFERENCES food_register_sale_stock_components(tenant_id,station_id,drawer_id,receipt_id,ingredient_id) ON DELETE CASCADE,
      CONSTRAINT food_receipt_cost_input_ck CHECK (
        char_length(source_ref) BETWEEN 1 AND 48 AND source_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' AND
        purchase_date BETWEEN DATE '2000-01-01' AND DATE '2099-12-31' AND
        unit IN ('g','mL','each') AND net_cents BETWEEN 0 AND 999999999 AND net_quantity BETWEEN 1 AND 999999999)
    );
    CREATE INDEX IF NOT EXISTS food_receipt_cost_actor_idx ON food_register_receipt_cost_evidence(recorded_by) WHERE recorded_by IS NOT NULL;
  `);
}
export async function verifyFoodRegisterCostEvidence(pool:Pick<Pool,'query'>=databasePool){
  const checked=await pool.query<{present:boolean}>(`SELECT NOT EXISTS (
    SELECT 1 FROM (VALUES
      ('food_register_receipt_cost_evidence_pkey','p',NULL),('food_receipt_cost_command_uq','u',NULL),
      ('food_receipt_cost_component_fk','f','c'),('food_receipt_cost_input_ck','c',NULL)
    ) expected(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_receipt_cost_evidence')
      AND c.conname=expected.name AND c.contype::text=expected.kind AND c.convalidated
      AND (expected.delete_action IS NULL OR c.confdeltype::text=expected.delete_action)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_receipt_cost_actor_idx')
    AND indrelid=to_regclass('food_register_receipt_cost_evidence') AND indisvalid) AS present`);
  if(!checked.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck purchase evidence');
}
