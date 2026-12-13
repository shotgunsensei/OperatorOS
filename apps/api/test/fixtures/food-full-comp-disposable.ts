import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db,databasePool} from '../../src/db.js';
import {disposablePilotDatabase} from '../../src/lib/industry/food-register-offline.js';

const id=z.string().uuid().transform(value=>value.toLowerCase());
const evidence=z.object({expectedVersion:z.number().int().min(1).max(2147483646),
  intent:z.literal('full_comp_proposal_only'),reference:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/)}).strict();
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('propose'),key:id,proposalId:id,evidence}).strict(),
  z.object({action:z.literal('approve'),key:id,proposalId:id,basis:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
]);
type Scope={tenant:string;actor:string;station:string;drawer:string;order:string};
const typedQuote=z.object({
  totalCents:z.number().int().positive(),taxCents:z.number().int().min(0),tipCents:z.literal(0),
  discountCents:z.literal(0).optional(),
  lines:z.array(z.object({itemId:z.string(),variantId:z.string(),name:z.string().min(1).max(200),variantName:z.string(),
    quantity:z.number().int().positive().max(100),lineCents:z.number().int().min(0),prepLane:z.enum(['hot','cold']).optional(),
    modifiers:z.array(z.object({name:z.string(),cents:z.number().int().min(0)})).max(64)})).min(1).max(50),
});
const flags={kind:'full_comp_proposal_only',taxDisposition:'unknown',prep:'not_dispatched',
  inventory:'unchanged',cashAppliedCents:0,receiptIssued:false} as const;

export async function ensureDisposableFullComp(tenant:string){
  const name=process.env.OPERATOROS_FOOD_FULL_COMP_PROOF==='1'?disposablePilotDatabase(tenant):null;
  if(!name)throw new Error('Full comp proof requires the exact selected disposable test database');
  const check=await databasePool.query<{ok:boolean}>(`SELECT current_database()=$1 AND
    (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS ok`,[name]);
  if(!check.rows[0]?.ok)throw new Error('Full comp proof database is not disposable and local');
  await databasePool.query(`CREATE TABLE IF NOT EXISTS food_test_full_comp_proposals (
    tenant_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,order_id varchar(36) NOT NULL,
    id uuid NOT NULL,command_id uuid NOT NULL,actor_id varchar(36) NOT NULL,
    version int NOT NULL,basis char(64) NOT NULL,source_ref varchar(40) NOT NULL,frozen_lines jsonb NOT NULL,
    original_total int NOT NULL,original_tax int NOT NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,drawer_id,order_id),UNIQUE(tenant_id,id),UNIQUE(tenant_id,command_id),
    FOREIGN KEY(tenant_id,drawer_id,order_id) REFERENCES food_register_orders(tenant_id,drawer_id,id) ON DELETE CASCADE,
    CHECK(version>0 AND original_total>0 AND original_tax>=0 AND original_tax<=original_total AND jsonb_typeof(frozen_lines)='array')
  );
  CREATE TABLE IF NOT EXISTS food_test_full_comp_reviews (
    tenant_id varchar(36) NOT NULL,proposal_id uuid NOT NULL,command_id uuid NOT NULL,actor_id varchar(36) NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,proposal_id),UNIQUE(tenant_id,command_id),
    FOREIGN KEY(tenant_id,proposal_id) REFERENCES food_test_full_comp_proposals(tenant_id,id) ON DELETE CASCADE
  )`);
}
type Proposal={id:string;actorId:string;key:string;basis:string;reference:string;version:number;frozenLines:unknown;
  originalTotalCents:number;originalTaxCents:number};
const columns=sql`id,actor_id AS "actorId",command_id AS "key",basis,source_ref AS reference,version,frozen_lines AS "frozenLines",
  original_total AS "originalTotalCents",original_tax AS "originalTaxCents"`;
const publicProposal=(p:Proposal)=>({id:p.id,basis:p.basis,version:p.version,originalTotalCents:p.originalTotalCents,
  originalTaxCents:p.originalTaxCents,frozenLines:p.frozenLines,reference:p.reference,...flags});
export async function disposableFullComp(s:Scope,raw:unknown){
  const database=process.env.OPERATOROS_FOOD_FULL_COMP_PROOF==='1'?disposablePilotDatabase(s.tenant):null;
  const input=command.safeParse(raw);
  if(!database||!input.success)return {status:'unavailable' as const};
  const action=input.data;
  return db.transaction(async tx=>{
    const allowed=(await tx.execute<{ok:boolean}>(sql`SELECT current_database()=${database} AND
      (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS ok`)).rows[0]?.ok;
    if(!allowed)return {status:'unavailable' as const};
    const d=(await tx.execute<{open:boolean;role:string}>(sql`SELECT d.closed_at IS NULL AS open,m.role FROM food_register_drawers d
      JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id=${s.station}
      AND m.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF m,u`)).rows[0];
    if(!d)return {status:'unavailable' as const};
    if(d.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
        AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)return {status:'unavailable' as const};
    const original=(await tx.execute<{version:number;total:number;remaining:number;voided:boolean;menu:string;quote:unknown;frozen:string}>(sql`
      SELECT version,total_cents AS total,remaining_cents AS remaining,voided_at IS NOT NULL AS voided,
        menu_id AS menu,quote,quote::text AS frozen FROM food_register_orders
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND station_id=${s.station} AND id=${s.order}
      AND menu_id IS NOT NULL FOR UPDATE`)).rows[0];
    if(!original)return {status:'unavailable' as const};
    const prior=(await tx.execute<Proposal>(sql`SELECT ${columns} FROM food_test_full_comp_proposals
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND order_id=${s.order}`)).rows[0];
    if(action.action==='approve'&&prior?.id===action.proposalId){
      const previous=(await tx.execute<{key:string;actor:string;recordedAt:Date|string}>(sql`SELECT command_id AS "key",
        actor_id AS actor,recorded_at AS "recordedAt" FROM food_test_full_comp_reviews
        WHERE tenant_id=${s.tenant} AND proposal_id=${prior.id}::uuid`)).rows[0];
      if(previous)return previous.key===action.key&&previous.actor===s.actor&&prior.basis===action.basis
        ?{status:'replay' as const,proof:publicProposal(prior),approvedAt:new Date(previous.recordedAt).toISOString()}
        :{status:'conflict' as const};
    }
    if(action.action==='propose'&&prior){
      return prior.id===action.proposalId&&prior.actorId===s.actor&&prior.key===action.key&&prior.reference===action.evidence.reference
        &&prior.version===action.evidence.expectedVersion
        ?{status:'replay' as const,proof:publicProposal(prior)}:{status:'conflict' as const};
    }
    const postings=(await tx.execute(sql`SELECT 1 FROM food_register_cash_postings WHERE tenant_id=${s.tenant}
      AND drawer_id=${s.drawer} AND order_id=${s.order} LIMIT 1`)).rows.length;
    if(!d.open||original.voided||original.remaining!==original.total||postings)return {status:'not-untouched' as const};
    const q=typedQuote.safeParse(original.quote);
    if(!q.success||q.data.totalCents!==original.total||q.data.taxCents>q.data.totalCents)return {status:'ambiguous-basis' as const};
    const basis=createHash('sha256').update(JSON.stringify([s.tenant,s.station,s.drawer,s.order,original.menu,original.version,original.frozen])).digest('hex');
    if(action.action==='approve'){
      if(!prior||prior.id!==action.proposalId)return {status:'unavailable' as const};
      if(prior.actorId===s.actor)return {status:'independent-required' as const};
      if(prior.version!==original.version||prior.basis!==basis||prior.basis!==action.basis)return {status:'stale' as const};
      const saved=(await tx.execute<{recordedAt:Date|string}>(sql`INSERT INTO food_test_full_comp_reviews(tenant_id,proposal_id,command_id,actor_id)
        VALUES(${s.tenant},${prior.id}::uuid,${action.key}::uuid,${s.actor}) ON CONFLICT DO NOTHING RETURNING recorded_at AS "recordedAt"`)).rows[0];
      return saved?{status:'approved_proposal' as const,proof:publicProposal(prior),approvedAt:new Date(saved.recordedAt).toISOString()}
        :{status:'conflict' as const};
    }
    if(action.evidence.expectedVersion!==original.version)return {status:'stale' as const};
    const saved=(await tx.execute<Proposal>(sql`INSERT INTO food_test_full_comp_proposals
      (tenant_id,drawer_id,order_id,id,command_id,actor_id,version,basis,source_ref,frozen_lines,original_total,original_tax)
      VALUES(${s.tenant},${s.drawer},${s.order},${action.proposalId}::uuid,${action.key}::uuid,${s.actor},${original.version},${basis},
        ${action.evidence.reference},${JSON.stringify(q.data.lines)}::jsonb,${q.data.totalCents},${q.data.taxCents})
      ON CONFLICT DO NOTHING RETURNING ${columns}`)).rows[0];
    return saved?{status:'proposed' as const,proof:publicProposal(saved)}:{status:'conflict' as const};
  });
}
