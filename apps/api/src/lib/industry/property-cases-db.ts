import type { PoolClient } from 'pg';

/** Additive HOA-only schema; root allocates this an ordered release step. */
export async function applyPropertyCasesSchema(db: Pick<PoolClient, 'query'>) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_case_portal_principals (
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id varchar(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      limited_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      limited_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS hoa_case_residents (
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      unit_id varchar(36) NOT NULL REFERENCES module_workflow_items(id) ON DELETE CASCADE,
      user_id varchar(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      changed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      changed_at timestamptz NOT NULL DEFAULT now(),
      active boolean NOT NULL DEFAULT true,
      PRIMARY KEY (tenant_id, unit_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS hoa_private_cases (
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      case_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      reporter_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      reviewer_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      description text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 2000),
      public_note text CHECK (char_length(public_note) BETWEEN 1 AND 300),
      internal_note text CHECK (char_length(internal_note) BETWEEN 1 AND 2000),
      status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'under_review', 'closed')),
      version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, case_id),
      CHECK (reviewer_id IS NULL OR reviewer_id IS DISTINCT FROM reporter_id)
    );
    CREATE INDEX IF NOT EXISTS idx_hoa_case_reporter ON hoa_private_cases (tenant_id, reporter_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_hoa_case_reviewer ON hoa_private_cases (tenant_id, reviewer_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS hoa_case_audit (
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      event_id uuid NOT NULL DEFAULT gen_random_uuid(),
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      case_id uuid,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      event text NOT NULL CHECK (event IN ('resident_granted','resident_revoked','submitted','reviewer_assigned','reviewer_removed','review_updated')),
      case_version integer,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, event_id),
      FOREIGN KEY (tenant_id, case_id) REFERENCES hoa_private_cases (tenant_id, case_id) ON DELETE CASCADE
    );
  `);
}

/** Read-only schema gate: do not register the route if the release is incomplete. */
export async function verifyPropertyCasesSchema(db: Pick<PoolClient, 'query'>) {
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_case_portal_principals','hoa_case_portal_principals_pkey','p',NULL),
        ('hoa_case_portal_principals','hoa_case_portal_principals_tenant_id_fkey','f','c'),
        ('hoa_case_portal_principals','hoa_case_portal_principals_user_id_fkey','f','c'),
        ('hoa_case_portal_principals','hoa_case_portal_principals_limited_by_fkey','f','n'),
        ('hoa_case_residents','hoa_case_residents_pkey','p',NULL),
        ('hoa_case_residents','hoa_case_residents_tenant_id_fkey','f','c'),
        ('hoa_case_residents','hoa_case_residents_unit_id_fkey','f','c'),
        ('hoa_case_residents','hoa_case_residents_user_id_fkey','f','c'),
        ('hoa_case_residents','hoa_case_residents_changed_by_fkey','f','n'),
        ('hoa_private_cases','hoa_private_cases_pkey','p',NULL),
        ('hoa_private_cases','hoa_private_cases_tenant_id_fkey','f','c'),
        ('hoa_private_cases','hoa_private_cases_unit_id_fkey','f','n'),
        ('hoa_private_cases','hoa_private_cases_reporter_id_fkey','f','n'),
        ('hoa_private_cases','hoa_private_cases_reviewer_id_fkey','f','n'),
        ('hoa_private_cases','hoa_private_cases_description_check','c',NULL),
        ('hoa_private_cases','hoa_private_cases_public_note_check','c',NULL),
        ('hoa_private_cases','hoa_private_cases_internal_note_check','c',NULL),
        ('hoa_private_cases','hoa_private_cases_status_check','c',NULL),
        ('hoa_private_cases','hoa_private_cases_version_check','c',NULL),
        ('hoa_private_cases','hoa_private_cases_check','c',NULL),
        ('hoa_case_audit','hoa_case_audit_pkey','p',NULL),
        ('hoa_case_audit','hoa_case_audit_tenant_id_fkey','f','c'),
        ('hoa_case_audit','hoa_case_audit_actor_id_fkey','f','n'),
        ('hoa_case_audit','hoa_case_audit_unit_id_fkey','f','n'),
        ('hoa_case_audit','hoa_case_audit_tenant_id_case_id_fkey','f','c'),
        ('hoa_case_audit','hoa_case_audit_event_check','c',NULL)
      ) AS required(table_name,constraint_name,constraint_type,on_delete)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name)
        AND c.conname=required.constraint_name AND c.contype::text=required.constraint_type AND c.convalidated
        AND (required.on_delete IS NULL OR c.confdeltype::text=required.on_delete)
      WHERE c.oid IS NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM (VALUES ('idx_hoa_case_reporter'),('idx_hoa_case_reviewer')) AS required(name)
      LEFT JOIN pg_index i ON i.indexrelid=to_regclass(required.name)
        AND i.indrelid=to_regclass('hoa_private_cases') AND i.indisvalid AND i.indisready
      WHERE i.indexrelid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready) throw new Error('Database release verification failed: HOA private case schema is incomplete');
}

/** Separate ordered addition: the first private-case release does not require this table. */
export async function applyPropertyCaseFollowupSchema(db: Pick<PoolClient, 'query'>) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_case_followups (
      tenant_id varchar(36) NOT NULL,
      case_id uuid NOT NULL,
      followup_id uuid NOT NULL,
      note text NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT hoa_case_followups_pkey PRIMARY KEY (tenant_id,case_id,followup_id),
      CONSTRAINT hoa_case_followups_case_fk FOREIGN KEY (tenant_id,case_id)
        REFERENCES hoa_private_cases (tenant_id,case_id) ON DELETE CASCADE,
      CONSTRAINT hoa_case_followups_note_length CHECK (char_length(note) BETWEEN 1 AND 1500)
    );
  `);
}

export async function verifyPropertyCaseFollowupSchema(db: Pick<PoolClient, 'query'>) {
  const result=await db.query<{ready:boolean}>(`
    SELECT count(*)=3 AS ready
    FROM pg_constraint
    WHERE conrelid=to_regclass('hoa_case_followups') AND convalidated
      AND ((conname='hoa_case_followups_pkey' AND contype='p')
        OR (conname='hoa_case_followups_case_fk' AND contype='f' AND confdeltype='c'
            AND confrelid=to_regclass('hoa_private_cases'))
        OR (conname='hoa_case_followups_note_length' AND contype='c'))
  `);
  if(!result.rows[0]?.ready) throw new Error('Database release verification failed: HOA follow-up schema is incomplete');
}
