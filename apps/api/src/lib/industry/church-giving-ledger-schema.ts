import type {Pool,PoolClient} from 'pg';
// Isolated pilot migration. Do not add to the ordered release manifest without
// the agreed tenant-deletion and finance role/retention acceptance review.
type Executor=Pick<Pool,'query'>|Pick<PoolClient,'query'>;
export const CHURCH_GIVING_LEDGER_DDL=String.raw`
CREATE TABLE IF NOT EXISTS church_giving_finance_grants (
 tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 user_id varchar(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 membership_id varchar(36),
 role text NOT NULL CHECK (role IN ('prepare','review','both','none')),
 changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,user_id)
);
-- The original pilot schema did not bind a grant to a membership incarnation.
-- Null legacy bindings are intentionally inactive; do not infer authority by
-- backfilling them from today's membership. An authorized admin must regrant.
ALTER TABLE church_giving_finance_grants ADD COLUMN IF NOT EXISTS membership_id varchar(36);
DO $church_giving_membership$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='church_giving_finance_grants'::regclass
   AND conname='church_giving_grant_membership_fk') THEN
  ALTER TABLE church_giving_finance_grants ADD CONSTRAINT church_giving_grant_membership_fk
   FOREIGN KEY(membership_id) REFERENCES tenant_users(id) ON DELETE CASCADE;
 END IF;
END;
$church_giving_membership$;
CREATE INDEX IF NOT EXISTS church_giving_grants_membership
 ON church_giving_finance_grants(membership_id);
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
CREATE INDEX IF NOT EXISTS church_giving_events_actor_retention ON church_giving_events(actor_id);
CREATE INDEX IF NOT EXISTS church_giving_events_grant_target_retention
 ON church_giving_events((command->>'targetUserId')) WHERE kind='grant';
`;
export async function ensureChurchGivingLedgerSchema(db:Executor){
 await db.query(CHURCH_GIVING_LEDGER_DDL);
}
export async function verifyChurchGivingLedgerSchema(db:Executor){
 await db.query('select tenant_id,user_id,membership_id,role,changed_at from church_giving_finance_grants limit 0');
 const binding=await db.query<{bound:boolean}>(`
  SELECT EXISTS (
   SELECT 1 FROM pg_constraint c
   JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='membership_id' AND NOT a.attisdropped
   JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attname='id' AND NOT b.attisdropped
   WHERE c.conrelid='church_giving_finance_grants'::regclass AND c.confrelid='tenant_users'::regclass
    AND c.contype='f' AND c.confdeltype='c' AND c.convalidated
    AND c.conkey=ARRAY[a.attnum]::smallint[] AND c.confkey=ARRAY[b.attnum]::smallint[]
  ) AS bound
 `);
 if(binding.rows[0]?.bound!==true)throw new Error('Church giving grant membership binding is unavailable.');
 await db.query('select tenant_id,fund_code,created_at from church_giving_funds limit 0');
 await db.query('select sequence,tenant_id,event_id,batch_id,actor_id,command_hash,kind,command,occurred_at from church_giving_events limit 0');
}
