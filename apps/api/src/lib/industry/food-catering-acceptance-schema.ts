import type {Pool} from 'pg';
import {databasePool} from '../../db.js';
export async function ensureFoodCateringAcceptance(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_catering_acceptance (
    tenant_id varchar(36) NOT NULL, quote_id uuid NOT NULL, command_id uuid NOT NULL,
    source_ref varchar(40) NOT NULL, received_at timestamptz NOT NULL,
    term varchar(32) NOT NULL, approved_subtotal_cents integer NOT NULL,
    attested_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,quote_id),
    CONSTRAINT food_catering_acceptance_v_ref_fk FOREIGN KEY(tenant_id,quote_id)
      REFERENCES food_catering_quotes(tenant_id,command_id) ON DELETE CASCADE,
    CONSTRAINT food_catering_acceptance_command_uq UNIQUE(tenant_id,command_id),
    CONSTRAINT food_catering_acceptance_fields_ck CHECK (
      source_ref ~ '^[A-Z0-9][A-Z0-9-]{7,39}$' AND received_at<=recorded_at AND approved_subtotal_cents BETWEEN 1 AND 100000000
      AND term='as_quoted_no_changes')
  )`);
}
export async function verifyFoodCateringAcceptance(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{valid:boolean}>(`SELECT count(*)=5 AS valid FROM pg_constraint
    WHERE conrelid=to_regclass('food_catering_acceptance') AND convalidated AND
      (conname,contype::text,CASE WHEN contype='f' THEN confdeltype::text ELSE ' ' END) IN (
        ('food_catering_acceptance_pkey','p',' '),
        ('food_catering_acceptance_v_ref_fk','f','c'),
        ('food_catering_acceptance_command_uq','u',' '),
        ('food_catering_acceptance_fields_ck','c',' '),
        ('food_catering_acceptance_attested_by_fkey','f','n')
      )`);
  if(!result.rows[0]?.valid)throw new Error('Catering acceptance evidence schema missing');
}
