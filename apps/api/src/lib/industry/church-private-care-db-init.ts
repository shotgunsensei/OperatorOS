import { sql } from 'drizzle-orm';
import {db} from '../../db.js';

// Add this initializer to the central ordered release contract only after review.
export const churchPrivateCareSchema = `-- CH-16 additive candidate; root must assign the ordered migration version.
-- Deliberately no tenant policy seed, provider, key, or purge-worker activation.
CREATE SCHEMA IF NOT EXISTS church_private_care;
REVOKE ALL ON SCHEMA church_private_care FROM PUBLIC;

CREATE TABLE IF NOT EXISTS church_private_care.policies (
  tenant_id text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  retention_hours integer NOT NULL CHECK (retention_hours BETWEEN 24 AND 168),
  roster_hours integer NOT NULL CHECK (roster_hours BETWEEN 24 AND 720),
  purge_expired_content boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS church_private_care.recipients (
  tenant_id text NOT NULL REFERENCES church_private_care.policies(tenant_id),
  id text NOT NULL,
  recipient_id text NOT NULL,
  request_id text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  active boolean NOT NULL DEFAULT false,
  volunteered_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  approved_at timestamptz, approved_by text, approved_membership_id text,
  valid_until timestamptz, withdrawn_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,recipient_id,request_id),
  CHECK (approved_by IS NULL OR approved_by<>recipient_id),
  CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CHECK (NOT active OR (withdrawn_at IS NULL AND approved_at IS NOT NULL AND approved_membership_id IS NOT NULL AND valid_until IS NOT NULL AND valid_until>approved_at))
);
CREATE UNIQUE INDEX IF NOT EXISTS church_private_care_one_current_roster
  ON church_private_care.recipients (tenant_id,recipient_id) WHERE withdrawn_at IS NULL;

CREATE TABLE IF NOT EXISTS church_private_care.cases (
  tenant_id text NOT NULL REFERENCES church_private_care.policies(tenant_id),
  id text NOT NULL,
  subject_id text NOT NULL,
  subject_membership_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','withdrawn','closed')),
  retention_until timestamptz NOT NULL,
  intake_request_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  assignment_id text,
  assignment_roster_id text,
  assignment_request_id text,
  assignment_version integer CHECK (assignment_version > 0),
  assignee_id text CHECK (assignee_id <> subject_id),
  assigned_at timestamptz,
  assignment_until timestamptz CHECK (assignment_until > assigned_at),
  assignment_active boolean NOT NULL DEFAULT false,
  ciphertext bytea, iv bytea, tag bytea, content_digest bytea, key_version text,
  withdrawn_at timestamptz, withdrawal_request_id text, purged_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,subject_id,intake_request_id),
  FOREIGN KEY (tenant_id,assignment_roster_id) REFERENCES church_private_care.recipients(tenant_id,id),
  CHECK (retention_until>created_at),
  CHECK ((withdrawn_at IS NULL) = (withdrawal_request_id IS NULL)),
  CHECK ((ciphertext IS NULL AND iv IS NULL AND tag IS NULL AND content_digest IS NULL AND key_version IS NULL)
      OR (ciphertext IS NOT NULL AND iv IS NOT NULL AND tag IS NOT NULL AND content_digest IS NOT NULL AND octet_length(iv)=12 AND octet_length(tag)=16 AND octet_length(content_digest)=32 AND key_version IS NOT NULL)),
  CHECK (status='open' OR ciphertext IS NULL),
  CHECK (
    (assignment_id IS NULL AND assignment_version IS NULL AND assignee_id IS NULL
      AND assigned_at IS NULL AND assignment_until IS NULL AND assignment_roster_id IS NULL
      AND assignment_request_id IS NULL AND NOT assignment_active)
    OR
    (assignment_id IS NOT NULL AND assignment_version IS NOT NULL AND assignee_id IS NOT NULL
      AND assigned_at IS NOT NULL AND assignment_until IS NOT NULL AND assignment_roster_id IS NOT NULL
      AND assignment_request_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS church_private_care_subject ON church_private_care.cases (tenant_id,subject_id,created_at DESC);
CREATE INDEX IF NOT EXISTS church_private_care_recipient ON church_private_care.cases (tenant_id,assignee_id,created_at DESC);
CREATE INDEX IF NOT EXISTS church_private_care_expiry ON church_private_care.cases (retention_until) WHERE ciphertext IS NOT NULL;

CREATE TABLE IF NOT EXISTS church_private_care.consent_events (
  ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  case_id text NOT NULL,
  case_version integer NOT NULL CHECK (case_version > 0),
  assignment_id text NOT NULL,
  assignment_version integer NOT NULL CHECK (assignment_version > 0),
  assignee_id text NOT NULL,
  subject_id text NOT NULL,
  request_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('grant','revoke')),
  recorded_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id,case_id) REFERENCES church_private_care.cases(tenant_id,id),
  UNIQUE (tenant_id,case_id,request_id),
  UNIQUE (tenant_id,case_id,case_version,assignment_id,assignment_version,action),
  CHECK (expires_at>recorded_at)
);
`;
export async function ensureChurchPrivateCareTables():Promise<void>{
 await db.execute(sql.raw(churchPrivateCareSchema));
}

export async function verifyChurchPrivateCareTables():Promise<void>{
 // Read-only schema verification; no policy, encryption key, or recipient seed.
 const result=await db.execute(sql`SELECT
  to_regclass('church_private_care.policies') IS NOT NULL AS policies,
  to_regclass('church_private_care.recipients') IS NOT NULL AS recipients,
  to_regclass('church_private_care.cases') IS NOT NULL AS cases,
  to_regclass('church_private_care.consent_events') IS NOT NULL AS consent_events,
  to_regclass('church_private_care.church_private_care_one_current_roster') IS NOT NULL AS current_roster,
  to_regclass('church_private_care.church_private_care_expiry') IS NOT NULL AS expiry_index
 `);
 const row=result.rows[0];
 if(!row||Object.values(row).some(present=>present!==true))throw new Error('Church private-care schema is unavailable.');
 await db.execute(sql`SELECT tenant_id,subject_id,subject_membership_id,ciphertext,iv,tag,content_digest,key_version,retention_until,status FROM church_private_care.cases LIMIT 0`);
 await db.execute(sql`SELECT tenant_id,recipient_id,active,approved_at,valid_until FROM church_private_care.recipients LIMIT 0`);
 await db.execute(sql`SELECT tenant_id,case_id,assignment_id,assignment_version,action,expires_at FROM church_private_care.consent_events LIMIT 0`);
}
