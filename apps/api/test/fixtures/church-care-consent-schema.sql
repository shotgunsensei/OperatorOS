-- Disposable CH-16 pilot only; not registered in the deployment contract.
-- Opaque identifiers only. No prayer content, attachments or communication history.
CREATE SCHEMA church_care_pilot;
REVOKE ALL ON SCHEMA church_care_pilot FROM PUBLIC;

CREATE TABLE church_care_pilot.recipients (
  tenant_id text NOT NULL,
  id text NOT NULL,
  recipient_id text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  valid_until timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, recipient_id)
);

CREATE TABLE church_care_pilot.cases (
  tenant_id text NOT NULL,
  id text NOT NULL,
  subject_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','withdrawn','closed')),
  retention_until timestamptz NOT NULL,
  intake_request_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  assignment_id text,
  assignment_roster_id text,
  assignment_request_id text,
  assignment_version integer CHECK (assignment_version > 0),
  assignee_id text CHECK (assignee_id <> subject_id),
  assigned_at timestamptz,
  assignment_until timestamptz CHECK (assignment_until > assigned_at),
  assignment_active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, subject_id, intake_request_id),
  FOREIGN KEY (tenant_id, assignment_roster_id) REFERENCES church_care_pilot.recipients(tenant_id, id),
  CHECK ((assignment_roster_id IS NULL) = (assignment_request_id IS NULL)),
  CHECK (assignment_roster_id IS NULL OR assignment_id IS NOT NULL),
  CHECK (
    (assignment_id IS NULL AND assignment_version IS NULL AND assignee_id IS NULL
      AND assigned_at IS NULL AND assignment_until IS NULL AND NOT assignment_active)
    OR
    (assignment_id IS NOT NULL AND assignment_version IS NOT NULL AND assignee_id IS NOT NULL
      AND assigned_at IS NOT NULL AND assignment_until IS NOT NULL)
  )
);

CREATE TABLE church_care_pilot.consent_events (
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
  FOREIGN KEY (tenant_id, case_id) REFERENCES church_care_pilot.cases (tenant_id, id),
  UNIQUE (tenant_id, case_id, request_id),
  UNIQUE (tenant_id, case_id, case_version, assignment_id, assignment_version, action),
  CHECK (expires_at > recorded_at)
);
