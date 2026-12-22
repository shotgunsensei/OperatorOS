-- Disposable fixture, never part of the database release plan.
CREATE SCHEMA property_journal_pilot;
CREATE TABLE property_journal_pilot.members (
  tenant_id text NOT NULL, user_id text NOT NULL, role text NOT NULL CHECK (role IN ('preparer','reviewer')),
  active boolean NOT NULL DEFAULT true, PRIMARY KEY (tenant_id,user_id)
);
CREATE TABLE property_journal_pilot.evidence (
  tenant_id text NOT NULL, packet_id uuid NOT NULL, revision integer NOT NULL CHECK (revision>0),
  fund_id text NOT NULL CHECK(fund_id IN ('operating','reserve')), period_id text NOT NULL,
  chart_version integer NOT NULL CHECK(chart_version>0), chart jsonb NOT NULL, current boolean NOT NULL DEFAULT true,
  PRIMARY KEY(tenant_id,packet_id,revision)
);
CREATE UNIQUE INDEX journal_one_current_packet ON property_journal_pilot.evidence(tenant_id,packet_id) WHERE current;
CREATE TABLE property_journal_pilot.proposals (
  tenant_id text NOT NULL, proposal_id uuid NOT NULL, packet_id uuid NOT NULL, revision integer NOT NULL,
  prepared_by text NOT NULL, request_id uuid NOT NULL, lines jsonb NOT NULL, balanced_cents integer NOT NULL CHECK(balanced_cents>0),
  PRIMARY KEY(tenant_id,proposal_id), UNIQUE(tenant_id,prepared_by,request_id),
  UNIQUE(tenant_id,proposal_id,prepared_by), UNIQUE(tenant_id,packet_id,revision),
  FOREIGN KEY(tenant_id,packet_id,revision) REFERENCES property_journal_pilot.evidence(tenant_id,packet_id,revision),
  FOREIGN KEY(tenant_id,prepared_by) REFERENCES property_journal_pilot.members(tenant_id,user_id)
);
CREATE TABLE property_journal_pilot.reviews (
  tenant_id text NOT NULL, proposal_id uuid NOT NULL, prepared_by text NOT NULL,
  reviewed_by text NOT NULL, request_id uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(tenant_id,proposal_id), UNIQUE(tenant_id,reviewed_by,request_id),
  CHECK(prepared_by<>reviewed_by),
  FOREIGN KEY(tenant_id,proposal_id,prepared_by) REFERENCES property_journal_pilot.proposals(tenant_id,proposal_id,prepared_by),
  FOREIGN KEY(tenant_id,reviewed_by) REFERENCES property_journal_pilot.members(tenant_id,user_id)
);
CREATE FUNCTION property_journal_pilot.preserve_review_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='evidence' AND TG_OP='UPDATE' THEN
    IF OLD.current AND NOT NEW.current AND (to_jsonb(OLD)-'current')=(to_jsonb(NEW)-'current') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Pilot evidence and review records are append-only' USING ERRCODE='55000';
END;
$$;
CREATE TRIGGER preserve_evidence BEFORE UPDATE OR DELETE ON property_journal_pilot.evidence
  FOR EACH ROW EXECUTE FUNCTION property_journal_pilot.preserve_review_evidence();
CREATE TRIGGER preserve_proposal BEFORE UPDATE OR DELETE ON property_journal_pilot.proposals
  FOR EACH ROW EXECUTE FUNCTION property_journal_pilot.preserve_review_evidence();
CREATE TRIGGER preserve_review BEFORE UPDATE OR DELETE ON property_journal_pilot.reviews
  FOR EACH ROW EXECUTE FUNCTION property_journal_pilot.preserve_review_evidence();
