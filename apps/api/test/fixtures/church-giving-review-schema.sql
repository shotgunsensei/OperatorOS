-- Disposable integration fixture only. Not part of the OperatorOS DB plan.
CREATE SCHEMA church_giving_pilot;
CREATE TABLE church_giving_pilot.members (
  tenant_id text NOT NULL, user_id text NOT NULL, role text NOT NULL CHECK (role IN ('preparer','reviewer')),
  active boolean NOT NULL DEFAULT true, PRIMARY KEY (tenant_id,user_id)
);
CREATE TABLE church_giving_pilot.batches (
  tenant_id text NOT NULL, batch_id uuid NOT NULL, prepared_by text NOT NULL,
  prepare_request_id uuid NOT NULL, allocations jsonb NOT NULL CHECK (jsonb_typeof(allocations)='array'),
  PRIMARY KEY (tenant_id,batch_id), UNIQUE (tenant_id,prepared_by,prepare_request_id),
  UNIQUE (tenant_id,batch_id,prepared_by),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES church_giving_pilot.members (tenant_id,user_id)
);
CREATE TABLE church_giving_pilot.reviews (
  tenant_id text NOT NULL, batch_id uuid NOT NULL, prepared_by text NOT NULL, reviewed_by text NOT NULL,
  review_request_id uuid NOT NULL, cash_cents integer NOT NULL CHECK (cash_cents >= 0),
  check_cents integer NOT NULL CHECK (check_cents >= 0), recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (tenant_id,batch_id), UNIQUE (tenant_id,reviewed_by,review_request_id),
  CHECK (prepared_by <> reviewed_by),
  FOREIGN KEY (tenant_id,batch_id,prepared_by) REFERENCES church_giving_pilot.batches (tenant_id,batch_id,prepared_by),
  FOREIGN KEY (tenant_id,reviewed_by) REFERENCES church_giving_pilot.members (tenant_id,user_id)
);
