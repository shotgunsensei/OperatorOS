import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodCateringReadiness(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_catering_prep_reviews(
      tenant_id varchar(36) NOT NULL,inquiry_id uuid NOT NULL,quote_id uuid NOT NULL,line_no smallint NOT NULL,
      revision integer NOT NULL,command_id uuid NOT NULL,state varchar(14) NOT NULL,shortfall integer,
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,inquiry_id,line_no,revision),
      CONSTRAINT food_catering_prep_parent_fk FOREIGN KEY(tenant_id,inquiry_id)
        REFERENCES food_catering_quotes(tenant_id,inquiry_id) ON DELETE CASCADE,
      CONSTRAINT food_catering_prep_command_uq UNIQUE(tenant_id,command_id),
      CONSTRAINT food_catering_prep_values_ck CHECK(line_no BETWEEN 1 AND 20 AND revision>0 AND
        ((state='shortage' AND shortfall IS NOT NULL AND shortfall BETWEEN 1 AND 5000) OR
         (state IN ('ready','needs_review') AND shortfall IS NULL)))
    );
  `);
}
export async function verifyFoodCateringReadiness(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES ('food_catering_prep_reviews_pkey','p',NULL),('food_catering_prep_parent_fk','f','c'),
      ('food_catering_prep_command_uq','u',NULL),('food_catering_prep_values_ck','c',NULL)) e(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_catering_prep_reviews')
      AND c.conname=e.name AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR e.delete_action=c.confdeltype::text)
    WHERE c.oid IS NULL
  ) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck catering readiness');
}
