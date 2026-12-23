import type {Pool,PoolClient} from 'pg';
// Isolated pilot migration. Do not add to the ordered release manifest without
// the agreed tenant-deletion and finance role/retention acceptance review.
type Executor=Pick<Pool,'query'>|Pick<PoolClient,'query'>;
export const CHURCH_GIVING_LEDGER_DDL=String.raw`
CREATE TABLE IF NOT EXISTS church_giving_finance_grants (
 tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 user_id varchar(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role text NOT NULL CHECK (role IN ('prepare','review','both','none')),
 changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,user_id)
);
CREATE TABLE IF NOT EXISTS church_giving_funds (
 tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 fund_code text NOT NULL CHECK (fund_code ~ '^[A-Z][A-Z0-9_-]{1,31}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,fund_code)
);
CREATE TABLE IF NOT EXISTS church_giving_events (
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 event_id varchar(36) NOT NULL,
 batch_id varchar(36),
 actor_id varchar(36) NOT NULL,
 command_hash char(64) NOT NULL CHECK(command_hash ~ '^[a-f0-9]{64}$'),
 kind text NOT NULL CHECK(kind IN ('grant','fund','create','correct','review','reconcile')),
 command jsonb NOT NULL CHECK(jsonb_typeof(command)='object'),
 occurred_at timestamptz NOT NULL DEFAULT now(),
 CHECK((batch_id IS NULL)=(kind IN ('grant','fund'))),
 UNIQUE(tenant_id,event_id)
);
CREATE INDEX IF NOT EXISTS church_giving_events_tenant_batch_seq
 ON church_giving_events(tenant_id,batch_id,sequence);
`;
export async function ensureChurchGivingLedgerSchema(db:Executor){
 await db.query(CHURCH_GIVING_LEDGER_DDL);
}
export async function verifyChurchGivingLedgerSchema(db:Executor){
 await db.query('select tenant_id,user_id,role,changed_at from church_giving_finance_grants limit 0');
 await db.query('select tenant_id,fund_code,created_at from church_giving_funds limit 0');
 await db.query('select sequence,tenant_id,event_id,batch_id,actor_id,command_hash,kind,command,occurred_at from church_giving_events limit 0');
}
