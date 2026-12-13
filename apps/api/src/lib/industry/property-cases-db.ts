import type { PoolClient } from 'pg';

/** Additive HOA-only schema; root allocates this an ordered release step. */
export async function applyPropertyCasesSchema(db: Pick<PoolClient, 'query'>) {
  await db.query(`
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
