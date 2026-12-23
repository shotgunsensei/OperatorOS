import type {PoolClient} from 'pg';
type Query=Pick<PoolClient,'query'>;
// Isolated additive pilot only. No seed, provider, production migration or policy
// preapproval. Existing populated legacy actor identifiers cannot be remapped
// without changing the immutable chain: deliberately stop before migration.
export async function applyPropertyJournalClosePilotSchema(db:Query){
 await db.query(`CREATE SCHEMA IF NOT EXISTS hoa_journal_close_pilot;
 DO $$BEGIN
  IF to_regclass('hoa_journal_close_pilot.events') IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('hoa_journal_close_pilot.events')
    AND attname='actor_ref' AND NOT attisdropped
  ) THEN
   IF EXISTS(SELECT 1 FROM hoa_journal_close_pilot.events LIMIT 1) THEN
    RAISE EXCEPTION 'Legacy journal actor attribution requires a separately approved migration' USING ERRCODE='55000';
   END IF;
   ALTER TABLE hoa_journal_close_pilot.events RENAME COLUMN actor_id TO actor_ref;
   ALTER TABLE hoa_journal_close_pilot.events ALTER COLUMN actor_ref TYPE uuid USING actor_ref::uuid;
  END IF;
 END;$$;
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.members(
  tenant_id varchar(36) NOT NULL,user_id varchar(36) NOT NULL,role text NOT NULL CHECK(role IN('preparer','reviewer')),
  actor_ref uuid NOT NULL DEFAULT gen_random_uuid(),membership_id uuid,active boolean NOT NULL DEFAULT true,PRIMARY KEY(tenant_id,user_id));
 ALTER TABLE hoa_journal_close_pilot.members ADD COLUMN IF NOT EXISTS actor_ref uuid DEFAULT gen_random_uuid();
 ALTER TABLE hoa_journal_close_pilot.members ALTER COLUMN actor_ref SET NOT NULL;
 -- Existing grants are deliberately not backfilled; each must be reapproved.
 ALTER TABLE hoa_journal_close_pilot.members ADD COLUMN IF NOT EXISTS membership_id uuid;
 CREATE UNIQUE INDEX IF NOT EXISTS hoa_journal_member_actor_ref ON hoa_journal_close_pilot.members(tenant_id,actor_ref);
 DO $$BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='hoa_journal_close_pilot.members'::regclass AND conname='hoa_journal_actor_ref_not_user') THEN
  ALTER TABLE hoa_journal_close_pilot.members ADD CONSTRAINT hoa_journal_actor_ref_not_user CHECK(actor_ref::text<>user_id);
 END IF; END;$$;
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.periods(
  tenant_id varchar(36) NOT NULL,fund text NOT NULL CHECK(fund IN('operating','reserve')),
  period text NOT NULL CHECK(period~'^20[0-9][0-9]-(0[1-9]|1[0-2])$'),
  PRIMARY KEY(tenant_id,fund,period));
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.events(
  tenant_id varchar(36) NOT NULL,fund text NOT NULL,period text NOT NULL,seq integer NOT NULL CHECK(seq>0 AND seq<=5000),
  event_id uuid NOT NULL,actor_ref uuid NOT NULL,role text NOT NULL CHECK(role IN('preparer','reviewer')),
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object'),event_digest text NOT NULL CHECK(event_digest~'^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,fund,period,seq),UNIQUE(tenant_id,fund,period,event_id),
  FOREIGN KEY(tenant_id,fund,period) REFERENCES hoa_journal_close_pilot.periods(tenant_id,fund,period));
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.retention_policy(
  tenant_id varchar(36) PRIMARY KEY,legal_hold boolean NOT NULL DEFAULT true,
  unlink_approval_digest text CHECK(unlink_approval_digest~'^[a-f0-9]{64}$'),unlink_valid_until timestamptz,
  purge_approval_digest text CHECK(purge_approval_digest~'^[a-f0-9]{64}$'),
  purge_snapshot_digest text CHECK(purge_snapshot_digest~'^[a-f0-9]{64}$'),purge_valid_until timestamptz,
  CHECK((unlink_approval_digest IS NULL)=(unlink_valid_until IS NULL)),
  CHECK((purge_approval_digest IS NULL)=(purge_snapshot_digest IS NULL) AND (purge_snapshot_digest IS NULL)=(purge_valid_until IS NULL)));
 -- Only the validated purge procedure may create a normal transaction permit;
 -- application credentials must not own or modify this table in general release.
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.purge_permits(
  tenant_id varchar(36) NOT NULL,transaction_id bigint NOT NULL,snapshot_digest text NOT NULL,
  PRIMARY KEY(tenant_id,transaction_id));
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.unlink_permits(
  user_id varchar(36) NOT NULL,transaction_id bigint NOT NULL,PRIMARY KEY(user_id,transaction_id));
 REVOKE ALL ON hoa_journal_close_pilot.retention_policy,hoa_journal_close_pilot.purge_permits,hoa_journal_close_pilot.unlink_permits FROM PUBLIC;
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.protect_member() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hoa_journal_close_pilot AS $$
 BEGIN
  IF TG_OP='DELETE' THEN
   IF (current_setting('operatoros.tenant_hard_delete',true)='on' AND EXISTS(
    SELECT 1 FROM hoa_journal_close_pilot.purge_permits WHERE tenant_id=OLD.tenant_id AND transaction_id=txid_current()
   )) OR (current_setting('operatoros.hoa_journal_user_erase',true)=OLD.user_id AND EXISTS(
    SELECT 1 FROM hoa_journal_close_pilot.unlink_permits WHERE user_id=OLD.user_id AND transaction_id=txid_current()
   )) THEN RETURN OLD; END IF;
   RAISE EXCEPTION 'Journal actor mapping requires approved lifecycle unlink' USING ERRCODE='55000';
  END IF;
  IF TG_OP='UPDATE' AND (NEW.tenant_id<>OLD.tenant_id OR NEW.user_id<>OLD.user_id OR NEW.actor_ref<>OLD.actor_ref) THEN
   RAISE EXCEPTION 'Journal actor reference is immutable' USING ERRCODE='55000';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('hoa-journal-user:'||NEW.user_id,0));
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('hoa-journal-close:'||NEW.tenant_id,0));
  IF TG_OP='INSERT' THEN
   -- Allocate independent audit attribution at the database, never from a
   -- caller-supplied identity or previously unlinked historical reference.
   NEW.actor_ref:=gen_random_uuid();
   IF EXISTS(SELECT 1 FROM hoa_journal_close_pilot.events WHERE tenant_id=NEW.tenant_id AND actor_ref=NEW.actor_ref) THEN
    RAISE EXCEPTION 'Journal actor reference collision' USING ERRCODE='55000';
   END IF;
  END IF;
  RETURN NEW;
 END;$$;
 DROP TRIGGER IF EXISTS protect_journal_member ON hoa_journal_close_pilot.members;
 CREATE TRIGGER protect_journal_member BEFORE INSERT OR UPDATE OR DELETE ON hoa_journal_close_pilot.members
 FOR EACH ROW EXECUTE FUNCTION hoa_journal_close_pilot.protect_member();
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.protect_period() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hoa_journal_close_pilot AS $$
 BEGIN
  IF TG_OP='INSERT' THEN PERFORM pg_advisory_xact_lock_shared(hashtextextended('hoa-journal-close:'||NEW.tenant_id,0));RETURN NEW; END IF;
  IF TG_OP='DELETE' AND current_setting('operatoros.tenant_hard_delete',true)='on' AND EXISTS(
   SELECT 1 FROM hoa_journal_close_pilot.purge_permits WHERE tenant_id=OLD.tenant_id AND transaction_id=txid_current()
  ) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Journal period scope is immutable' USING ERRCODE='55000';
 END;$$;
 DROP TRIGGER IF EXISTS protect_journal_period ON hoa_journal_close_pilot.periods;
 CREATE TRIGGER protect_journal_period BEFORE INSERT OR UPDATE OR DELETE ON hoa_journal_close_pilot.periods
 FOR EACH ROW EXECUTE FUNCTION hoa_journal_close_pilot.protect_period();
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.no_truncate() RETURNS trigger LANGUAGE plpgsql AS
 $$BEGIN RAISE EXCEPTION 'Journal preview cannot be truncated' USING ERRCODE='55000'; END;$$;
 DROP TRIGGER IF EXISTS no_journal_event_truncate ON hoa_journal_close_pilot.events;
 CREATE TRIGGER no_journal_event_truncate BEFORE TRUNCATE ON hoa_journal_close_pilot.events FOR EACH STATEMENT EXECUTE FUNCTION hoa_journal_close_pilot.no_truncate();
 DROP TRIGGER IF EXISTS no_journal_member_truncate ON hoa_journal_close_pilot.members;
 CREATE TRIGGER no_journal_member_truncate BEFORE TRUNCATE ON hoa_journal_close_pilot.members FOR EACH STATEMENT EXECUTE FUNCTION hoa_journal_close_pilot.no_truncate();
 DROP TRIGGER IF EXISTS no_journal_period_truncate ON hoa_journal_close_pilot.periods;
 CREATE TRIGGER no_journal_period_truncate BEFORE TRUNCATE ON hoa_journal_close_pilot.periods FOR EACH STATEMENT EXECUTE FUNCTION hoa_journal_close_pilot.no_truncate();
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.tenant_snapshot(target text) RETURNS text
 LANGUAGE sql STABLE SET search_path=pg_catalog,hoa_journal_close_pilot AS $$
 SELECT encode(sha256(convert_to(jsonb_build_object(
   'tenant',target,
   'periods',coalesce((SELECT jsonb_agg(jsonb_build_array(fund,period) ORDER BY fund,period) FROM hoa_journal_close_pilot.periods WHERE tenant_id=target),'[]'::jsonb),
   'events',coalesce((SELECT jsonb_agg(jsonb_build_array(fund,period,seq,event_digest) ORDER BY fund,period,seq) FROM hoa_journal_close_pilot.events WHERE tenant_id=target),'[]'::jsonb),
   'actors',coalesce((SELECT jsonb_agg(jsonb_build_array(user_id,actor_ref,membership_id,role,active) ORDER BY user_id) FROM hoa_journal_close_pilot.members WHERE tenant_id=target),'[]'::jsonb)
 )::text,'UTF8')),'hex')
 $$;
 REVOKE ALL ON FUNCTION hoa_journal_close_pilot.tenant_snapshot(text) FROM PUBLIC;
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.lock_policy() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hoa_journal_close_pilot AS $$
 BEGIN
  IF TG_OP='DELETE' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('hoa-journal-close:'||OLD.tenant_id,0));
   RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND NEW.tenant_id<>OLD.tenant_id THEN RAISE EXCEPTION 'Journal retention scope is immutable' USING ERRCODE='55000'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hoa-journal-close:'||NEW.tenant_id,0));
  RETURN NEW;
 END;$$;
 DROP TRIGGER IF EXISTS lock_journal_retention_policy ON hoa_journal_close_pilot.retention_policy;
 CREATE TRIGGER lock_journal_retention_policy BEFORE INSERT OR UPDATE OR DELETE ON hoa_journal_close_pilot.retention_policy
 FOR EACH ROW EXECUTE FUNCTION hoa_journal_close_pilot.lock_policy();
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.immutable_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hoa_journal_close_pilot AS
 $$BEGIN
  IF TG_OP='INSERT' THEN
   PERFORM pg_advisory_xact_lock_shared(hashtextextended('hoa-journal-close:'||NEW.tenant_id,0));
   IF NOT EXISTS(SELECT 1 FROM hoa_journal_close_pilot.members WHERE tenant_id=NEW.tenant_id
     AND actor_ref=NEW.actor_ref AND role=NEW.role AND active AND membership_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Journal actor mapping unavailable' USING ERRCODE='55000';
   END IF;
   RETURN NEW;
  END IF;
  IF TG_OP='DELETE' AND current_setting('operatoros.tenant_hard_delete',true)='on' AND EXISTS(
   SELECT 1 FROM hoa_journal_close_pilot.purge_permits
   WHERE tenant_id=OLD.tenant_id AND transaction_id=txid_current()
  ) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Journal preview events are immutable' USING ERRCODE='55000';
 END;$$;
 DROP TRIGGER IF EXISTS immutable_journal_event ON hoa_journal_close_pilot.events;
 CREATE TRIGGER immutable_journal_event BEFORE INSERT OR UPDATE OR DELETE ON hoa_journal_close_pilot.events
 FOR EACH ROW EXECUTE FUNCTION hoa_journal_close_pilot.immutable_event();
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.purge_tenant(target text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hoa_journal_close_pilot AS $$
 DECLARE policy hoa_journal_close_pilot.retention_policy%ROWTYPE; snapshot text; has_events boolean;
 BEGIN
  IF current_setting('operatoros.tenant_hard_delete',true) IS DISTINCT FROM 'on' OR
     current_setting('operatoros.hoa_journal_purge_target',true) IS DISTINCT FROM target OR
     target IS NULL OR target!~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hoa-journal-close:'||target,0));
  SELECT * INTO policy FROM hoa_journal_close_pilot.retention_policy WHERE tenant_id=target FOR UPDATE;
  IF policy.legal_hold IS TRUE THEN RETURN false; END IF;
  SELECT EXISTS(SELECT 1 FROM hoa_journal_close_pilot.events WHERE tenant_id=target) INTO has_events;
  snapshot:=hoa_journal_close_pilot.tenant_snapshot(target);
  IF has_events THEN
   IF policy.legal_hold IS DISTINCT FROM false OR policy.purge_approval_digest IS NULL OR
      policy.purge_valid_until IS NULL OR policy.purge_valid_until<=clock_timestamp() OR
      policy.purge_snapshot_digest IS DISTINCT FROM snapshot THEN RETURN false; END IF;
  END IF;
  INSERT INTO hoa_journal_close_pilot.purge_permits(tenant_id,transaction_id,snapshot_digest)
   VALUES(target,txid_current(),snapshot);
  DELETE FROM hoa_journal_close_pilot.events WHERE tenant_id=target;
  DELETE FROM hoa_journal_close_pilot.periods WHERE tenant_id=target;
  DELETE FROM hoa_journal_close_pilot.members WHERE tenant_id=target;
  DELETE FROM hoa_journal_close_pilot.purge_permits WHERE tenant_id=target AND transaction_id=txid_current();
  DELETE FROM hoa_journal_close_pilot.retention_policy WHERE tenant_id=target;
  RETURN true;
 END;$$;
 REVOKE ALL ON FUNCTION hoa_journal_close_pilot.purge_tenant(text) FROM PUBLIC;
 -- Mapping-only erasure is independent of full tenant purge. Historical
 -- pseudonymous actor/event hashes remain exactly unchanged. The policy
 -- must affirmatively permit unlinking historical attribution, no hold.
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.unlink_user(target text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hoa_journal_close_pilot AS $$
 DECLARE m record; policy hoa_journal_close_pilot.retention_policy%ROWTYPE;
 BEGIN
  IF current_setting('operatoros.hoa_journal_user_erase',true) IS DISTINCT FROM target OR
     target IS NULL OR target!~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RETURN false; END IF;
  -- Precheck all mappings before the first deletion. Lock the tenant gates
  -- consistently so an in-flight signed append either precedes or follows.
  PERFORM pg_advisory_xact_lock(hashtextextended('hoa-journal-user:'||target,0));
  FOR m IN SELECT tenant_id,actor_ref FROM hoa_journal_close_pilot.members WHERE user_id=target ORDER BY tenant_id LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('hoa-journal-close:'||m.tenant_id,0));
   SELECT * INTO policy FROM hoa_journal_close_pilot.retention_policy WHERE tenant_id=m.tenant_id FOR UPDATE;
   IF policy.legal_hold IS TRUE THEN RETURN false; END IF;
   IF EXISTS(SELECT 1 FROM hoa_journal_close_pilot.events WHERE tenant_id=m.tenant_id AND actor_ref=m.actor_ref) AND
      (policy.legal_hold IS DISTINCT FROM false OR policy.unlink_approval_digest IS NULL OR
       policy.unlink_valid_until IS NULL OR policy.unlink_valid_until<=clock_timestamp()) THEN RETURN false; END IF;
  END LOOP;
  INSERT INTO hoa_journal_close_pilot.unlink_permits(user_id,transaction_id) VALUES(target,txid_current());
  DELETE FROM hoa_journal_close_pilot.members WHERE user_id=target;
  DELETE FROM hoa_journal_close_pilot.unlink_permits WHERE user_id=target AND transaction_id=txid_current();
  RETURN true;
 END;$$;
 REVOKE ALL ON FUNCTION hoa_journal_close_pilot.unlink_user(text) FROM PUBLIC;
 `);
}
