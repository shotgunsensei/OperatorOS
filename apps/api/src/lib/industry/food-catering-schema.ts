import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodCatering(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_catering_inquiries (
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      id uuid NOT NULL, reference varchar(40) NOT NULL, service_at timestamptz NOT NULL, headcount integer NOT NULL,
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,id),
      CONSTRAINT food_catering_inquiry_ref_uq UNIQUE(tenant_id,reference),
      CONSTRAINT food_catering_inquiry_input_ck CHECK (reference ~ '^[A-Z0-9][A-Z0-9-]{1,39}$' AND headcount BETWEEN 1 AND 5000)
    );
    CREATE INDEX IF NOT EXISTS food_catering_inquiry_recent_idx ON food_catering_inquiries(tenant_id,created_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS food_catering_quotes (
      tenant_id varchar(36) NOT NULL,inquiry_id uuid NOT NULL,command_id uuid NOT NULL,
      prep_due_at timestamptz NOT NULL,line_snapshot jsonb NOT NULL,subtotal_cents integer NOT NULL,
      approved_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,inquiry_id),
      CONSTRAINT food_catering_quote_inquiry_fk FOREIGN KEY(tenant_id,inquiry_id)
        REFERENCES food_catering_inquiries(tenant_id,id) ON DELETE CASCADE,
      CONSTRAINT food_catering_quote_command_uq UNIQUE(tenant_id,command_id),
      CONSTRAINT food_catering_quote_input_ck CHECK (subtotal_cents BETWEEN 1 AND 100000000 AND
        CASE WHEN jsonb_typeof(line_snapshot)='array' THEN jsonb_array_length(line_snapshot) BETWEEN 1 AND 20 ELSE false END)
    );
  `);
}
export async function verifyFoodCatering(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES
      ('food_catering_inquiries','food_catering_inquiries_pkey','p',NULL),
      ('food_catering_inquiries','food_catering_inquiries_tenant_id_fkey','f','c'),
      ('food_catering_inquiries','food_catering_inquiry_ref_uq','u',NULL),
      ('food_catering_inquiries','food_catering_inquiry_input_ck','c',NULL),
      ('food_catering_quotes','food_catering_quotes_pkey','p',NULL),
      ('food_catering_quotes','food_catering_quote_inquiry_fk','f','c'),
      ('food_catering_quotes','food_catering_quote_command_uq','u',NULL),
      ('food_catering_quotes','food_catering_quote_input_ck','c',NULL)
    ) e(tab,name,kind,delete_action) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(e.tab) AND c.conname=e.name
      AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_catering_inquiry_recent_idx')
    AND indrelid=to_regclass('food_catering_inquiries') AND indisvalid) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck private catering');
}
