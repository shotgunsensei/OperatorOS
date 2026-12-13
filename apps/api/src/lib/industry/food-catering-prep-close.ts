import type {Pool} from 'pg';
import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {findBrief} from './food-catering-readiness.js';

type Scope={tenant:string;actor:string;inquiry:string;quote:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const cateringCloseInput=z.object({basisDigest:z.string().regex(/^[a-f0-9]{64}$/),countedInternally:z.literal(true),
  shortageAcknowledged:z.boolean(),reference:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/)}).strict();
type Input=z.infer<typeof cateringCloseInput>;
type Evidence={lineNo:number;item:string;lane:string;planned:number;stationLabel:string|null;ready:number|null;shortfall:number|null;
  state:'counted'|'missing_handoff'|'changed_readiness'|'unconfirmed_handoff'};
type Saved={id:string;basisDigest:string;actor:string|null;supervisor:string;reference:string;shortageAcknowledged:boolean;
  snapshot:Evidence[];at:Date|string};
const owner=(s:Scope)=>sql`tenant_id=${s.tenant} AND inquiry_id=${s.inquiry}::uuid AND quote_id=${s.quote}::uuid`;
const fields=sql`command_id AS id,basis_digest AS "basisDigest",actor_id AS actor,supervisor,reference,
  shortage_acknowledged AS "shortageAcknowledged",snapshot,recorded_at AS at`;
const receipt=({actor:_,...saved}:Saved)=>({...saved,at:new Date(saved.at).toISOString(),internalOnly:true as const});
export class CateringCloseError extends Error{
  constructor(readonly code:'PREP_CLOSE_BLOCKED'|'PREP_CLOSE_CHANGED'|'PREP_CLOSE_INDEPENDENT'|'PREP_CLOSE_CONFLICT'){super(code);}
}
const fail=(code:CateringCloseError['code'])=>new CateringCloseError(code);

export async function ensureFoodCateringPrepClose(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_catering_prep_closes (
    tenant_id varchar(36) NOT NULL,inquiry_id uuid NOT NULL,quote_id uuid NOT NULL,command_id uuid NOT NULL,
    actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,supervisor varchar(100) NOT NULL,
    basis_digest char(64) NOT NULL, reference varchar(40) NOT NULL, shortage_acknowledged boolean NOT NULL,
    snapshot jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    CONSTRAINT food_catering_prep_close_pk PRIMARY KEY(tenant_id,inquiry_id),
    CONSTRAINT food_catering_prep_close_id UNIQUE(tenant_id,command_id),
    CONSTRAINT food_catering_prep_close_inquiry_fk FOREIGN KEY(tenant_id,inquiry_id)
      REFERENCES food_catering_quotes(tenant_id,inquiry_id) ON DELETE CASCADE,
    CONSTRAINT food_catering_prep_close_quote_fk FOREIGN KEY(tenant_id,quote_id)
      REFERENCES food_catering_quotes(tenant_id,command_id) ON DELETE CASCADE,
    CONSTRAINT food_catering_prep_close_values CHECK(basis_digest ~ '^[a-f0-9]{64}$'
      AND reference ~ '^[A-Z0-9][A-Z0-9-]{5,39}$' AND length(trim(supervisor)) BETWEEN 1 AND 100
      AND CASE WHEN jsonb_typeof(snapshot)='array' THEN jsonb_array_length(snapshot) BETWEEN 1 AND 20 ELSE false END)
  )`);
}
export async function verifyFoodCateringPrepClose(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{ok:boolean}>(`SELECT (SELECT count(*)=6 FROM pg_constraint c
    WHERE c.conrelid=to_regclass('food_catering_prep_closes') AND c.convalidated
      AND (c.conname,c.contype::text) IN (
        ('food_catering_prep_close_pk','p'),('food_catering_prep_close_id','u'),
        ('food_catering_prep_close_inquiry_fk','f'),('food_catering_prep_close_quote_fk','f'),
        ('food_catering_prep_closes_actor_id_fkey','f'),('food_catering_prep_close_values','c'))
      AND (c.contype<>'f' OR c.confdeltype=CASE WHEN c.conname='food_catering_prep_closes_actor_id_fkey' THEN 'n'::"char" ELSE 'c'::"char" END))
    AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=to_regclass('food_catering_prep_closes')
      AND c.conname='food_catering_prep_close_quote_fk' AND c.confrelid=to_regclass('food_catering_quotes'))
    AS ok`);
  if(!result.rows[0]?.ok)throw new Error('Catering prep close schema incomplete');
}
type Source={lineNo:number;revision:number;state:'ready'|'shortage'|'needs_review';expectedShortfall:number|null;reviewer:string|null;
  stationId:string|null;stationLabel:string|null;handoffId:string|null;handoffActor:string|null;handoffRevision:number|null;
  ready:number|null;shortfall:number|null;handoffAt:string|null};
async function readEvidence(tx:Tx,s:Scope,brief:Awaited<ReturnType<typeof findBrief>>){
  const rows=(await tx.execute<Source>(sql`
    WITH current AS (SELECT DISTINCT ON (line_no) * FROM food_catering_prep_reviews WHERE ${owner(s)} ORDER BY line_no,revision DESC)
    SELECT r.line_no AS "lineNo",r.revision,r.state,r.shortfall AS "expectedShortfall",r.actor_id AS reviewer,
      h.station_id AS "stationId",h.station_label AS "stationLabel",h.command_id AS "handoffId",h.actor_id AS "handoffActor",
      h.readiness_revision AS "handoffRevision",h.ready_units AS ready,h.shortfall,
      to_char(h.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS "handoffAt"
    FROM current r LEFT JOIN food_catering_prep_handoffs h ON h.tenant_id=r.tenant_id AND h.inquiry_id=r.inquiry_id
      AND h.quote_id=r.quote_id AND h.line_no=r.line_no ORDER BY r.line_no`)).rows;
  const stationIds=JSON.stringify([...new Set(rows.flatMap(row=>row.stationId?[row.stationId]:[]))]);
  const stations=new Set((await tx.execute<{id:string}>(sql`SELECT id FROM food_register_stations
    WHERE tenant_id=${s.tenant} AND id IN(SELECT jsonb_array_elements_text(${stationIds}::jsonb))
    ORDER BY id FOR SHARE`)).rows.map(row=>row.id));
  const evidence:Evidence[]=brief.lines.map(line=>{
    const row=rows.find(r=>r.lineNo===line.lineNo);
    const expected=row?.state==='ready'?0:row?.state==='shortage'?row.expectedShortfall:null;
    const state:Evidence['state']=!row?.handoffId?'missing_handoff':row.handoffRevision!==row.revision?'changed_readiness':
      !row.reviewer||!row.handoffActor||row.reviewer===row.handoffActor||!row.stationId||!stations.has(row.stationId)||expected===null||
      row.ready===null||row.shortfall!==expected||row.ready<1||row.ready+expected!==line.quantity?'unconfirmed_handoff':'counted';
    return {lineNo:line.lineNo,item:line.item,lane:line.lane,planned:line.quantity,stationLabel:row?.stationLabel??null,
      ready:row?.ready??null,shortfall:row?.shortfall??null,state};
  });
  const complete=evidence.every(x=>x.state==='counted'),hasShortage=evidence.some(x=>x.state==='counted'&&(x.shortfall??0)>0);
  const basisDigest=createHash('sha256').update(JSON.stringify(['food-catering-prep-close-v1',s.tenant,s.inquiry,s.quote,brief.dueAt,
    brief.serviceAt,evidence,rows])).digest('hex');
  return {basisDigest,lines:evidence,hasShortage,complete,independent:rows.every(row=>row.handoffActor!==s.actor)};
}
export async function readCateringPrepClose(s:Scope){
  return db.transaction(async tx=>{
    const brief=await findBrief(tx,s,true);
    const report=await readEvidence(tx,s,brief);
    const saved=(await tx.execute<Saved>(sql`SELECT ${fields} FROM food_catering_prep_closes WHERE ${owner(s)}`)).rows[0];
    return {...report,canClose:!saved&&report.complete&&report.independent,receipt:saved?receipt(saved):null,
      status:saved?(saved.basisDigest===report.basisDigest?'reconciled':'reconciled_evidence_changed'):
        report.complete&&report.independent?'ready_to_reconcile':'blocked'};
  });
}
export async function recordCateringPrepClose(s:Scope,command:string,input:Input){
  return db.transaction(async tx=>{
    // Shared exact approved row mutex with every readiness and handoff writer.
    const brief=await findBrief(tx,s,true);
    const previous=(await tx.execute<Saved>(sql`SELECT ${fields} FROM food_catering_prep_closes WHERE ${owner(s)}`)).rows[0];
    if(previous){
      if(previous.actor!==s.actor||previous.id!==command||previous.basisDigest!==input.basisDigest||
        previous.reference!==input.reference||previous.shortageAcknowledged!==input.shortageAcknowledged)throw fail('PREP_CLOSE_CONFLICT');
      return {created:false,value:receipt(previous)};
    }
    const report=await readEvidence(tx,s,brief);
    if(report.basisDigest!==input.basisDigest)throw fail('PREP_CLOSE_CHANGED');
    if(!report.complete||report.hasShortage!==input.shortageAcknowledged)throw fail('PREP_CLOSE_BLOCKED');
    if(!report.independent)throw fail('PREP_CLOSE_INDEPENDENT');
    const actor=(await tx.execute<{name:string}>(sql`SELECT trim(name) AS name FROM users WHERE id=${s.actor}
      AND status='active' FOR SHARE`)).rows[0];
    if(!actor?.name||actor.name.length>100)throw fail('PREP_CLOSE_BLOCKED');
    const saved=(await tx.execute<Saved>(sql`INSERT INTO food_catering_prep_closes
      (tenant_id,inquiry_id,quote_id,command_id,actor_id,supervisor,basis_digest,reference,shortage_acknowledged,snapshot)
      VALUES(${s.tenant},${s.inquiry}::uuid,${s.quote}::uuid,${command}::uuid,${s.actor},${actor.name},${report.basisDigest},
        ${input.reference},${input.shortageAcknowledged},${JSON.stringify(report.lines)}::jsonb)
      ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
    if(!saved)throw fail('PREP_CLOSE_CONFLICT');
    return {created:true,value:receipt(saved)};
  });
}
