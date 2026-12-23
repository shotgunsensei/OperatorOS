import type {PoolClient} from 'pg';
type Query=Pick<PoolClient,'query'>;
// Proposed additive, dedicated synthetic pilot. No seed, provider operation,
// production startup registration or ordered release contract allocation.
export async function applyPropertyJournalClosePilotSchema(db:Query){
 await db.query(`CREATE SCHEMA IF NOT EXISTS hoa_journal_close_pilot;
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.members(
  tenant_id varchar(36) NOT NULL,user_id varchar(36) NOT NULL,role text NOT NULL CHECK(role IN('preparer','reviewer')),
  active boolean NOT NULL DEFAULT true,PRIMARY KEY(tenant_id,user_id));
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.periods(
  tenant_id varchar(36) NOT NULL,fund text NOT NULL CHECK(fund IN('operating','reserve')),
  period text NOT NULL CHECK(period~'^20[0-9][0-9]-(0[1-9]|1[0-2])$'),
  PRIMARY KEY(tenant_id,fund,period));
 CREATE TABLE IF NOT EXISTS hoa_journal_close_pilot.events(
  tenant_id varchar(36) NOT NULL,fund text NOT NULL,period text NOT NULL,seq integer NOT NULL CHECK(seq>0 AND seq<=5000),
  event_id uuid NOT NULL,actor_id varchar(36) NOT NULL,role text NOT NULL CHECK(role IN('preparer','reviewer')),
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object'),event_digest text NOT NULL CHECK(event_digest~'^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,fund,period,seq),UNIQUE(tenant_id,fund,period,event_id),
  FOREIGN KEY(tenant_id,fund,period) REFERENCES hoa_journal_close_pilot.periods(tenant_id,fund,period));
 CREATE OR REPLACE FUNCTION hoa_journal_close_pilot.immutable_event() RETURNS trigger LANGUAGE plpgsql AS
 $$BEGIN RAISE EXCEPTION 'Journal preview events are immutable' USING ERRCODE='55000'; END;$$;
 DROP TRIGGER IF EXISTS immutable_journal_event ON hoa_journal_close_pilot.events;
 CREATE TRIGGER immutable_journal_event BEFORE UPDATE OR DELETE ON hoa_journal_close_pilot.events
 FOR EACH ROW EXECUTE FUNCTION hoa_journal_close_pilot.immutable_event();`);
}
