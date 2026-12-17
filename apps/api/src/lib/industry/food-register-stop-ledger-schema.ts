import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterStopLedger(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_stop_drawer_events (
      tenant_id varchar(36) NOT NULL, drawer_id varchar(36) NOT NULL, stop_id varchar(36) NOT NULL,
      operation_id uuid NOT NULL, action text NOT NULL, revision integer NOT NULL,
      reason text NOT NULL, actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,drawer_id,operation_id),
      CONSTRAINT food_stop_drawer_revision_uq UNIQUE(tenant_id,drawer_id,revision),
      CONSTRAINT food_stop_event_drawer_fk FOREIGN KEY(tenant_id,drawer_id)
        REFERENCES food_register_closes(tenant_id,drawer_id),
      CONSTRAINT food_stop_event_parent_fk FOREIGN KEY(stop_id) REFERENCES module_workflow_items(id) ON DELETE CASCADE,
      CONSTRAINT food_stop_drawer_event_ck CHECK (
        action IN ('link','unlink') AND revision>0 AND char_length(reason) BETWEEN 1 AND 240 AND reason=btrim(reason))
    );
    CREATE INDEX IF NOT EXISTS food_stop_drawer_stop_idx ON food_register_stop_drawer_events(tenant_id,stop_id,drawer_id);
    CREATE INDEX IF NOT EXISTS food_stop_drawer_actor_idx ON food_register_stop_drawer_events(actor_id) WHERE actor_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS food_register_stop_reviews (
      tenant_id varchar(36) NOT NULL, stop_id varchar(36) NOT NULL, id uuid NOT NULL,
      basis_digest text NOT NULL, reason text NOT NULL, snapshot jsonb NOT NULL,
      reviewed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,stop_id,id),
      CONSTRAINT food_stop_review_parent_fk FOREIGN KEY(stop_id) REFERENCES module_workflow_items(id) ON DELETE CASCADE,
      CONSTRAINT food_stop_review_payload_ck CHECK (basis_digest ~ '^[a-f0-9]{64}$'
        AND char_length(reason) BETWEEN 1 AND 240 AND reason=btrim(reason) AND jsonb_typeof(snapshot)='object')
    );
    CREATE INDEX IF NOT EXISTS food_stop_review_basis_idx ON food_register_stop_reviews(tenant_id,stop_id,basis_digest,reviewed_at);
    CREATE INDEX IF NOT EXISTS food_stop_review_actor_idx ON food_register_stop_reviews(reviewed_by) WHERE reviewed_by IS NOT NULL;
  `);
}
export async function verifyFoodRegisterStopLedger(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS (
    SELECT 1 FROM (VALUES
      ('food_register_stop_drawer_events','food_register_stop_drawer_events_pkey','p',NULL),
      ('food_register_stop_drawer_events','food_stop_drawer_revision_uq','u',NULL),
      ('food_register_stop_drawer_events','food_stop_event_drawer_fk','f','a'),
      ('food_register_stop_drawer_events','food_stop_event_parent_fk','f','c'),
      ('food_register_stop_drawer_events','food_stop_drawer_event_ck','c',NULL),
      ('food_register_stop_reviews','food_register_stop_reviews_pkey','p',NULL),
      ('food_register_stop_reviews','food_stop_review_parent_fk','f','c'),
      ('food_register_stop_reviews','food_stop_review_payload_ck','c',NULL)
    ) AS e(tab,name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(e.tab) AND c.conname=e.name
      AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_stop_drawer_stop_idx')
    AND indrelid=to_regclass('food_register_stop_drawer_events') AND indisvalid)
    AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_stop_review_basis_idx')
      AND indrelid=to_regclass('food_register_stop_reviews') AND indisvalid) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck stop ledger');
}
