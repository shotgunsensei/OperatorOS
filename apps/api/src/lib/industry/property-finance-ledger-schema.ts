import type {PoolClient} from 'pg';
type Query=Pick<PoolClient,'query'>;

/** Additive, default-off; no seed or runtime DDL. Explicit approved operator
 * provisioning and separate retention/erasure integration are required.
 * Populated finance history may not silently cascade away with a tenant. */
export async function applyPropertyFinanceLedgerSchema(db:Query){
 await db.query(`
 CREATE SCHEMA IF NOT EXISTS hoa_finance_ledger;
 CREATE TABLE IF NOT EXISTS hoa_finance_ledger.approved_scope(
  tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  fund text NOT NULL CHECK(fund IN('operating','reserve')),
  enabled boolean NOT NULL DEFAULT false,
  policy_ref text NOT NULL CHECK(policy_ref~'^REF-[A-Z0-9][A-Z0-9_.-]{3,55}$'),
  policy_digest text NOT NULL CHECK(policy_digest~'^[a-f0-9]{64}$'),
  chart_digest text NOT NULL CHECK(chart_digest~'^[a-f0-9]{64}$'),
  chart_version integer NOT NULL CHECK(chart_version>0),
  PRIMARY KEY(tenant_id,fund));
 CREATE TABLE IF NOT EXISTS hoa_finance_ledger.grants(
  tenant_id varchar(36) NOT NULL,fund text NOT NULL,
  user_id varchar(36) NOT NULL,membership_id uuid NOT NULL,
  actor_ref uuid NOT NULL DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK(role IN('preparer','reviewer')),
  active boolean NOT NULL DEFAULT false,
  PRIMARY KEY(tenant_id,fund,user_id),UNIQUE(tenant_id,fund,actor_ref),
  FOREIGN KEY(tenant_id,fund) REFERENCES hoa_finance_ledger.approved_scope(tenant_id,fund) ON DELETE RESTRICT,
  CHECK(actor_ref::text<>user_id));
 CREATE TABLE IF NOT EXISTS hoa_finance_ledger.events(
  tenant_id varchar(36) NOT NULL,fund text NOT NULL,
  period text NOT NULL CHECK(period~'^20[0-9][0-9]-(0[1-9]|1[0-2])$'),
  seq integer NOT NULL CHECK(seq BETWEEN 1 AND 5000),event_id uuid NOT NULL,
  actor_ref uuid NOT NULL,role text NOT NULL CHECK(role IN('preparer','reviewer')),
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object'),
  source jsonb CHECK(source IS NULL OR jsonb_typeof(source)='object'),
  request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),
  prior_digest text CHECK(prior_digest IS NULL OR prior_digest~'^[a-f0-9]{64}$'),
  event_digest text NOT NULL CHECK(event_digest~'^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,fund,period,seq),UNIQUE(tenant_id,event_id),
  FOREIGN KEY(tenant_id,fund) REFERENCES hoa_finance_ledger.approved_scope(tenant_id,fund) ON DELETE RESTRICT);
 CREATE TABLE IF NOT EXISTS hoa_finance_ledger.posted_sources(
  tenant_id varchar(36) NOT NULL,source_key text NOT NULL CHECK(char_length(source_key) BETWEEN 5 AND 160),
  fund text NOT NULL,period text NOT NULL,event_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,source_key),
  FOREIGN KEY(tenant_id,event_id) REFERENCES hoa_finance_ledger.events(tenant_id,event_id) ON DELETE RESTRICT,
  FOREIGN KEY(tenant_id,fund) REFERENCES hoa_finance_ledger.approved_scope(tenant_id,fund) ON DELETE RESTRICT);
 CREATE OR REPLACE FUNCTION hoa_finance_ledger.protect_event() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,hoa_finance_ledger AS $$
 BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Internal finance history is immutable; approved retention workflow required' USING ERRCODE='55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hoa_finance_ledger.grants g
   JOIN hoa_finance_ledger.approved_scope s USING(tenant_id,fund)
   WHERE g.tenant_id=NEW.tenant_id AND g.fund=NEW.fund AND g.actor_ref=NEW.actor_ref AND g.role=NEW.role AND g.active AND s.enabled)
  THEN RAISE EXCEPTION 'Explicit finance authority unavailable' USING ERRCODE='55000'; END IF;
  RETURN NEW;
 END; $$;
 CREATE OR REPLACE FUNCTION hoa_finance_ledger.no_mutate() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'Internal finance history cannot be altered' USING ERRCODE='55000'; END; $$;
 DROP TRIGGER IF EXISTS finance_event_guard ON hoa_finance_ledger.events;
 CREATE TRIGGER finance_event_guard BEFORE INSERT OR UPDATE OR DELETE ON hoa_finance_ledger.events
 FOR EACH ROW EXECUTE FUNCTION hoa_finance_ledger.protect_event();
 DROP TRIGGER IF EXISTS finance_event_truncate ON hoa_finance_ledger.events;
 CREATE TRIGGER finance_event_truncate BEFORE TRUNCATE ON hoa_finance_ledger.events
 FOR EACH STATEMENT EXECUTE FUNCTION hoa_finance_ledger.no_mutate();
 DROP TRIGGER IF EXISTS finance_sources_guard ON hoa_finance_ledger.posted_sources;
 CREATE TRIGGER finance_sources_guard BEFORE UPDATE OR DELETE ON hoa_finance_ledger.posted_sources
 FOR EACH ROW EXECUTE FUNCTION hoa_finance_ledger.no_mutate();
 DROP TRIGGER IF EXISTS finance_sources_truncate ON hoa_finance_ledger.posted_sources;
 CREATE TRIGGER finance_sources_truncate BEFORE TRUNCATE ON hoa_finance_ledger.posted_sources
 FOR EACH STATEMENT EXECUTE FUNCTION hoa_finance_ledger.no_mutate();
 CREATE OR REPLACE FUNCTION hoa_finance_ledger.protect_actor() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Finance actor attribution requires separately approved unlink' USING ERRCODE='55000'; END IF;
  IF NEW.tenant_id<>OLD.tenant_id OR NEW.fund<>OLD.fund OR NEW.actor_ref<>OLD.actor_ref OR NEW.user_id<>OLD.user_id
  THEN RAISE EXCEPTION 'Finance actor attribution is immutable' USING ERRCODE='55000'; END IF;
  RETURN NEW;
 END; $$;
 DROP TRIGGER IF EXISTS finance_actor_guard ON hoa_finance_ledger.grants;
 CREATE TRIGGER finance_actor_guard BEFORE UPDATE OR DELETE ON hoa_finance_ledger.grants
 FOR EACH ROW EXECUTE FUNCTION hoa_finance_ledger.protect_actor();
 DROP TRIGGER IF EXISTS finance_actor_truncate ON hoa_finance_ledger.grants;
 CREATE TRIGGER finance_actor_truncate BEFORE TRUNCATE ON hoa_finance_ledger.grants
 FOR EACH STATEMENT EXECUTE FUNCTION hoa_finance_ledger.no_mutate();
 REVOKE ALL ON SCHEMA hoa_finance_ledger FROM PUBLIC;
 REVOKE ALL ON ALL TABLES IN SCHEMA hoa_finance_ledger FROM PUBLIC;
 `);
}
export async function verifyPropertyFinanceLedgerSchema(db:Query){
 const result=await db.query<{ready:boolean}>(`
 SELECT to_regclass('hoa_finance_ledger.approved_scope') IS NOT NULL
  AND to_regclass('hoa_finance_ledger.grants') IS NOT NULL
  AND to_regclass('hoa_finance_ledger.events') IS NOT NULL
  AND to_regclass('hoa_finance_ledger.posted_sources') IS NOT NULL
  AND to_regclass('hoa_assessment_reviews') IS NOT NULL
  AND to_regclass('hoa_unit_ownership_events') IS NOT NULL
  AND to_regclass('hoa_vendor_historical_refs') IS NOT NULL
  AND to_regclass('hoa_governance_budget_revisions') IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM (VALUES
    ('approved_scope','approved_scope_pkey','p'),('grants','grants_pkey','p'),
    ('grants','grants_tenant_id_fund_actor_ref_key','u'),('events','events_pkey','p'),
    ('events','events_tenant_id_event_id_key','u'),('posted_sources','posted_sources_pkey','p')
   ) AS required(tbl,name,kind)
   LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_finance_ledger.'||required.tbl)
    AND c.conname=required.name AND c.contype::text=required.kind AND c.convalidated
   WHERE c.oid IS NULL)
  AND NOT EXISTS(SELECT 1 FROM (VALUES
    ('events','finance_event_guard'),('events','finance_event_truncate'),
    ('posted_sources','finance_sources_guard'),('posted_sources','finance_sources_truncate'),
    ('grants','finance_actor_guard'),('grants','finance_actor_truncate')
   ) AS required(tbl,name)
   LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass('hoa_finance_ledger.'||required.tbl)
    AND t.tgname=required.name AND t.tgenabled='O' AND NOT t.tgisinternal
   WHERE t.oid IS NULL) AS ready
 `);
 if(!result.rows[0]?.ready)throw Error('Private HOA finance ledger schema is incomplete');
}
