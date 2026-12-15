import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodShiftDiscrepancy(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_shift_discrepancy_reviews(
      tenant_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,
      revision integer NOT NULL,command_id uuid NOT NULL,basis_digest varchar(64) NOT NULL,
      frozen_close jsonb NOT NULL,outcome varchar(20) NOT NULL,reason varchar(240) NOT NULL,source_ref varchar(48),
      cashier_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      reviewed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,drawer_id,revision),
      CONSTRAINT food_shift_discrepancy_command_uq UNIQUE(tenant_id,command_id),
      CONSTRAINT food_shift_discrepancy_close_fk FOREIGN KEY(tenant_id,drawer_id)
        REFERENCES food_register_closes(tenant_id,drawer_id) ON DELETE CASCADE,
      CONSTRAINT food_shift_discrepancy_station_fk FOREIGN KEY(tenant_id,drawer_id,station_id)
        REFERENCES food_register_drawers(tenant_id,id,station_id) ON DELETE CASCADE,
      CONSTRAINT food_shift_discrepancy_review_ck CHECK(
        revision>0 AND basis_digest ~ '^[a-f0-9]{64}$' AND jsonb_typeof(frozen_close)='object'
        AND outcome IN ('explained','followup_required') AND char_length(reason) BETWEEN 5 AND 240 AND reason=btrim(reason)
        AND (source_ref IS NULL OR source_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$')
      )
    );
  `);
}
export async function verifyFoodShiftDiscrepancy(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES ('food_shift_discrepancy_reviews_pkey','p',NULL),('food_shift_discrepancy_command_uq','u',NULL),
      ('food_shift_discrepancy_close_fk','f','c'),('food_shift_discrepancy_station_fk','f','c'),
      ('food_shift_discrepancy_review_ck','c',NULL)) e(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_shift_discrepancy_reviews')
      AND c.conname=e.name AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR e.delete_action=c.confdeltype::text)
    WHERE c.oid IS NULL
  ) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete blind-close discrepancy review');
}
