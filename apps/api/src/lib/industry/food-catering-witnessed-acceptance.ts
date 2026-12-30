import type {Pool} from 'pg';
import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {isCateringQuoteWithdrawn,authorizeFoodCatering,FoodCateringError} from './food-catering.js';
import {cateringApproval,cateringSubtotal,cateringId} from './food-catering-shape.js';

type Scope={tenant:string;actor:string;inquiry:string;quote:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const iso=(x:Date|string)=>new Date(x).toISOString();
const reference=z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/);
const method=z.enum(['in_person','phone']);
const cents=z.number().int().min(1).max(100000000);
const instant=z.string().datetime({precision:3}).refine(v=>{const d=new Date(v);return Number.isFinite(d.valueOf())&&d.toISOString()===v;});
export const cateringWitnessInput=z.object({
  expectedSubtotalCents:cents,expectedApprovedAt:instant,expectedActorId:cateringId,reference,method,witnessedExactQuote:z.literal(true)
}).strict();
type Input=z.infer<typeof cateringWitnessInput>;
type Stored={quoteId:string;commandId:string;quoteSubtotalCents:number;quoteApprovedAt:Date|string;quoteFingerprint:string;
  witnessActorId:string|null;reference:string;method:Input['method'];recordedAt:Date|string};
export class CateringWitnessError extends Error{
  constructor(readonly code:'WITNESS_NOT_FOUND'|'WITNESS_CHANGED'|'WITNESS_CONFLICT'|'WITNESS_PAST_SERVICE'|'INVOICE_DRAFT_NOT_READY'|'INVOICE_DRAFT_CHANGED'){super(code);}
}
const fail=(code:CateringWitnessError['code'])=>new CateringWitnessError(code);
const cols=sql`quote_id AS "quoteId",command_id AS "commandId",quote_subtotal_cents AS "quoteSubtotalCents",
  quote_approved_at AS "quoteApprovedAt",quote_fingerprint AS "quoteFingerprint",witness_actor_id AS "witnessActorId",
  reference,method,recorded_at AS "recordedAt"`;
const scope=(s:Scope)=>sql`tenant_id=${s.tenant} AND quote_id=${s.quote}::uuid`;
const toWire=({quoteFingerprint:_,...r}:Stored)=>({...r,quoteApprovedAt:iso(r.quoteApprovedAt),recordedAt:iso(r.recordedAt),witnessedOnly:true as const});

export async function ensureFoodCateringWitnessedAcceptance(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_catering_witnessed_acceptances (
    tenant_id varchar(36) NOT NULL,quote_id uuid NOT NULL,command_id uuid NOT NULL,
    quote_subtotal_cents integer NOT NULL,quote_approved_at timestamptz NOT NULL,quote_fingerprint varchar(64) NOT NULL,
    witness_actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
    reference varchar(40) NOT NULL,method varchar(12) NOT NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,quote_id),UNIQUE(tenant_id,command_id),UNIQUE(tenant_id,reference),
    CONSTRAINT food_catering_witness_quote_fk FOREIGN KEY(tenant_id,quote_id)
      REFERENCES food_catering_quotes(tenant_id,command_id) ON DELETE CASCADE,
    CONSTRAINT food_catering_witness_values_ck CHECK(quote_subtotal_cents BETWEEN 1 AND 100000000
      AND quote_fingerprint ~ '^[0-9a-f]{64}$' AND reference ~ '^[A-Z0-9][A-Z0-9-]{5,39}$'
      AND method IN ('in_person','phone') AND recorded_at>=quote_approved_at)
  )`);
}
export async function verifyFoodCateringWitnessedAcceptance(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{valid:boolean}>(`SELECT count(*)=6 AS valid FROM pg_constraint
    WHERE conrelid=to_regclass('public.food_catering_witnessed_acceptances') AND convalidated
      AND ((contype='p' AND conname='food_catering_witnessed_acceptances_pkey')
      OR (contype='u' AND conname IN ('food_catering_witnessed_acceptances_tenant_id_command_id_key','food_catering_witnessed_acceptances_tenant_id_reference_key'))
      OR (contype='f' AND conname='food_catering_witnessed_acceptances_witness_actor_id_fkey' AND confrelid=to_regclass('public.users') AND confdeltype='n')
      OR (contype='f' AND conname='food_catering_witness_quote_fk' AND confrelid=to_regclass('public.food_catering_quotes') AND confdeltype='c')
      OR (contype='c' AND conname='food_catering_witness_values_ck'))`);
  if(!result.rows[0]?.valid)throw new Error('Catering witnessed acceptance schema incomplete');
}
async function exactQuote(tx:Tx,s:Scope,write:boolean){
  try{await authorizeFoodCatering(tx,s);}catch(e){if(e instanceof FoodCateringError)throw fail('WITNESS_NOT_FOUND');throw e;}
  const row=(await tx.execute<{subtotal:number;lines:unknown;approvedAt:Date|string;dueAt:Date|string;serviceAt:Date|string;headcount:number;asOf:Date|string;inquiryReference:string}>(sql`
    SELECT q.subtotal_cents AS subtotal,q.line_snapshot AS lines,q.approved_at AS "approvedAt",q.prep_due_at AS "dueAt",
      i.service_at AS "serviceAt",i.headcount,i.reference AS "inquiryReference",statement_timestamp() AS "asOf"
    FROM food_catering_quotes q JOIN food_catering_inquiries i ON i.tenant_id=q.tenant_id AND i.id=q.inquiry_id
    WHERE q.tenant_id=${s.tenant} AND q.inquiry_id=${s.inquiry}::uuid AND q.command_id=${s.quote}::uuid
    ${write?sql`FOR NO KEY UPDATE OF q FOR SHARE OF i`:sql`FOR SHARE OF q,i`}`)).rows[0];
  if(!row||await isCateringQuoteWithdrawn(tx,s.tenant,s.quote))throw fail('WITNESS_NOT_FOUND');
  const parsed=cateringApproval.safeParse({requestId:s.quote,prepDueAt:iso(row.dueAt),managerApproved:true,lines:row.lines});
  if(!parsed.success||cateringSubtotal(parsed.data.lines)!==row.subtotal)throw fail('WITNESS_CHANGED');
  const fingerprint=createHash('sha256').update(JSON.stringify({inquiry:s.inquiry,quote:s.quote,subtotal:row.subtotal,
    approvedAt:iso(row.approvedAt),serviceAt:iso(row.serviceAt),headcount:row.headcount,approval:parsed.data})).digest('hex');
  return {...row,fingerprint,approval:parsed.data};
}
function confirmSnapshot(r:Stored,q:Awaited<ReturnType<typeof exactQuote>>){
  if(r.quoteFingerprint!==q.fingerprint||r.quoteSubtotalCents!==q.subtotal||iso(r.quoteApprovedAt)!==iso(q.approvedAt))
    throw fail('WITNESS_CHANGED');
}
export async function readCateringWitnessedAcceptance(s:Scope){
  return db.transaction(async tx=>{
    const q=await exactQuote(tx,s,false);
    const prior=(await tx.execute<Stored>(sql`SELECT ${cols} FROM food_catering_witnessed_acceptances WHERE ${scope(s)}`)).rows[0];
    if(prior)confirmSnapshot(prior,q);
    return {quoteId:s.quote,quoteSubtotalCents:q.subtotal,quoteApprovedAt:iso(q.approvedAt),currentWitnessActorId:s.actor,
      state:prior?'witnessed' as const:iso(q.asOf)>=iso(q.serviceAt)?'service_passed' as const:'awaiting_witness' as const,
      receipt:prior?toWire(prior):null,recordedReceivedCents:null,actualOutstandingCents:null};
  });
}

/** Internal finance handoff only. No invoice, tax, payment or balance record is created. */
export async function readCateringInvoiceDraft(s:Scope,depositPlanEnabled:boolean,reviewDigest?:string){
  return db.transaction(async tx=>{
    const q=await exactQuote(tx,s,false);
    const prior=(await tx.execute<Stored>(sql`SELECT ${cols} FROM food_catering_witnessed_acceptances WHERE ${scope(s)}`)).rows[0];
    if(!prior||!prior.witnessActorId)throw fail('INVOICE_DRAFT_NOT_READY');
    confirmSnapshot(prior,q);
    if(!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(q.inquiryReference)||!reference.safeParse(prior.reference).success||
      !method.safeParse(prior.method).success||iso(prior.recordedAt)<iso(q.approvedAt)||iso(prior.recordedAt)>=iso(q.serviceAt))
      throw fail('INVOICE_DRAFT_CHANGED');
    let deposit:{revision:number;targetCents:number;dueAt:string;reference:string;recordedAt:string}|null=null;
    if(depositPlanEnabled){
      const row=(await tx.execute<{revision:number;quoteSubtotalCents:number;targetCents:number;dueAt:Date|string;reference:string;recordedAt:Date|string}>(sql`
        SELECT revision,quote_subtotal_cents AS "quoteSubtotalCents",deposit_target_cents AS "targetCents",due_at AS "dueAt",reference,recorded_at AS "recordedAt"
        FROM food_catering_deposit_plan WHERE ${scope(s)} ORDER BY revision DESC LIMIT 1`)).rows[0];
      if(row){
        if(!Number.isSafeInteger(row.revision)||row.revision<1||row.quoteSubtotalCents!==q.subtotal||!cents.safeParse(row.targetCents).success||row.targetCents>q.subtotal||
          !reference.safeParse(row.reference).success||iso(row.dueAt)<=iso(row.recordedAt)||iso(row.dueAt)>=iso(q.serviceAt))throw fail('INVOICE_DRAFT_CHANGED');
        deposit={revision:row.revision,targetCents:row.targetCents,dueAt:iso(row.dueAt),reference:row.reference,recordedAt:iso(row.recordedAt)};
      }
    }
    const basis={tenantId:s.tenant,inquiryId:s.inquiry,quoteId:s.quote,inquiryReference:q.inquiryReference,
      serviceAt:iso(q.serviceAt),approvedAt:iso(q.approvedAt),headcount:q.headcount,subtotalCents:q.subtotal,
      lines:q.approval.lines.map(({item,quantity,unitCents})=>({item,quantity,unitCents,lineCents:quantity*unitCents})),
      acceptance:{receiptId:prior.commandId,reference:prior.reference,method:prior.method,recordedAt:iso(prior.recordedAt)},
      depositState:deposit? 'planning_only' as const:depositPlanEnabled?'not_recorded' as const:'unavailable' as const,deposit,
      taxCents:null,feeCents:null,recordedReceivedCents:null,actualOutstandingCents:null,finalInvoiceCents:null,
      disposition:'internal_finance_draft_not_issued' as const};
    const digest=createHash('sha256').update(JSON.stringify({basis,reviewer:s.actor,quoteFingerprint:q.fingerprint,witnessActor:prior.witnessActorId})).digest('hex');
    if(reviewDigest!==undefined&&reviewDigest!==digest)throw fail('INVOICE_DRAFT_CHANGED');
    return {...basis,reviewDigest:digest,sourceRechecked:reviewDigest!==undefined};
  },{isolationLevel:'repeatable read'});
}
export async function recordCateringWitnessedAcceptance(s:Scope,key:string,input:Input){
  return db.transaction(async tx=>{
    const q=await exactQuote(tx,s,true);
    if(s.actor!==input.expectedActorId)throw fail('WITNESS_NOT_FOUND');
    const prior=(await tx.execute<Stored>(sql`SELECT ${cols} FROM food_catering_witnessed_acceptances WHERE ${scope(s)}`)).rows[0];
    if(q.subtotal!==input.expectedSubtotalCents||iso(q.approvedAt)!==input.expectedApprovedAt)throw fail('WITNESS_CHANGED');
    if(prior){
      confirmSnapshot(prior,q);
      if(prior.commandId!==key||prior.witnessActorId!==s.actor||prior.reference!==input.reference||prior.method!==input.method)
        throw fail('WITNESS_CONFLICT');
      return {created:false,value:toWire(prior)};
    }
    if(iso(q.asOf)>=iso(q.serviceAt))throw fail('WITNESS_PAST_SERVICE');
    const saved=(await tx.execute<Stored>(sql`INSERT INTO food_catering_witnessed_acceptances
      (tenant_id,quote_id,command_id,quote_subtotal_cents,quote_approved_at,quote_fingerprint,witness_actor_id,reference,method)
      SELECT ${s.tenant},${s.quote}::uuid,${key}::uuid,${q.subtotal},${iso(q.approvedAt)}::timestamptz,${q.fingerprint},${s.actor},${input.reference},${input.method}
      WHERE statement_timestamp()<${iso(q.serviceAt)}::timestamptz
      ON CONFLICT DO NOTHING RETURNING ${cols}`)).rows[0];
    if(!saved)throw fail('WITNESS_CONFLICT');
    return {created:true,value:toWire(saved)};
  });
}

// Signed internal observations only; no money is collected or applied.
const receiptKind='private_food_catering_deposit_receipt_v1';
const depositScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${receiptKind} AND deleted_at IS NULL`;
export const cateringDepositReceiptInput=z.object({expectedActorId:cateringId,basis:z.string().regex(/^[a-f0-9]{64}$/),
  reference,observedCents:cents,observedAt:instant,method:z.enum(['external_bank','external_processor','external_cash_receipt']),
  witnessedExternalReceipt:z.literal(true)}).strict();
type DepositInput=z.infer<typeof cateringDepositReceiptInput>;
const depositRecord=cateringDepositReceiptInput.omit({expectedActorId:true,witnessedExternalReceipt:true}).extend({
  inquiryId:cateringId,quoteId:cateringId,actorId:cateringId,acceptanceId:cateringId,planRevision:z.number().int().positive(),
  planTargetCents:cents,quoteSubtotalCents:cents,recordedAt:instant}).strict();
type DepositRow={id:string;actorId:string;status:string;version:number;data:unknown};
const depositFields=sql`id,created_by_user_id AS "actorId",status,version,data`;
function depositWire(row:DepositRow){
  const r=depositRecord.safeParse(row.data);
  if(!r.success||r.data.actorId!==row.actorId||row.status!=='recorded'||row.version!==1)throw fail('INVOICE_DRAFT_CHANGED');
  return {id:row.id,...r.data};
}
async function depositDesk(tx:Tx,s:Scope,write:boolean){
 const q=await exactQuote(tx,s,write);
 const accepted=(await tx.execute<Stored>(sql`SELECT ${cols} FROM food_catering_witnessed_acceptances WHERE ${scope(s)}`)).rows[0];
 if(!accepted?.witnessActorId)throw fail('INVOICE_DRAFT_NOT_READY');
 confirmSnapshot(accepted,q);
 const plan=(await tx.execute<{revision:number;targetCents:number;subtotal:number;reference:string;actorId:string|null;dueAt:Date|string;recordedAt:Date|string}>(sql`
  SELECT revision,deposit_target_cents AS "targetCents",quote_subtotal_cents AS subtotal,reference,actor_id AS "actorId",due_at AS "dueAt",recorded_at AS "recordedAt"
  FROM food_catering_deposit_plan WHERE ${scope(s)} ORDER BY revision DESC LIMIT 1`)).rows[0];
 if(!plan?.actorId||plan.subtotal!==q.subtotal||!cents.safeParse(plan.targetCents).success||plan.targetCents>q.subtotal||
   !reference.safeParse(plan.reference).success||!Number.isInteger(plan.revision)||plan.revision<1||
   iso(plan.dueAt)<=iso(plan.recordedAt)||iso(plan.dueAt)>=iso(q.serviceAt))throw fail('INVOICE_DRAFT_NOT_READY');
 const entries=(await tx.execute<DepositRow>(sql`SELECT ${depositFields} FROM module_workflow_items WHERE ${depositScope(s)}
  AND data->>'quoteId'=${s.quote} ORDER BY created_at,id LIMIT 101`)).rows.map(depositWire);
 if(entries.length>100||entries.some(r=>r.inquiryId!==s.inquiry||r.quoteId!==s.quote||r.acceptanceId!==accepted.commandId||
   r.planRevision!==plan.revision||r.planTargetCents!==plan.targetCents||r.quoteSubtotalCents!==q.subtotal||
   r.actorId===accepted.witnessActorId||r.observedAt<iso(accepted.recordedAt)||r.observedAt>r.recordedAt))throw fail('INVOICE_DRAFT_CHANGED');
 const observedCents=entries.reduce((n,r)=>n+r.observedCents,0);
 if(observedCents>plan.targetCents||new Set(entries.map(r=>r.reference)).size!==entries.length)throw fail('INVOICE_DRAFT_CHANGED');
 const basis=createHash('sha256').update(JSON.stringify([s.inquiry,s.quote,q.fingerprint,accepted.commandId,accepted.witnessActorId,plan.revision,
  plan.targetCents,plan.reference,iso(plan.dueAt),iso(plan.recordedAt),entries.map(r=>r.id).sort()])).digest('hex');
 return {inquiryId:s.inquiry,quoteId:s.quote,actorId:s.actor,acceptanceId:accepted.commandId,basis,
  quoteSubtotalCents:q.subtotal,planRevision:plan.revision,planTargetCents:plan.targetCents,acceptedAt:iso(accepted.recordedAt),asOf:iso(q.asOf),
  observedCents,unobservedTargetCents:plan.targetCents-observedCents,subtotalLessObservedCents:q.subtotal-observedCents,
  actualOutstandingCents:null,canRecord:s.actor!==accepted.witnessActorId&&entries.length<100&&observedCents<plan.targetCents,entries};
}
export async function readCateringDepositReceipts(s:Scope){return db.transaction(tx=>depositDesk(tx,s,false),{isolationLevel:'repeatable read'});}
export async function recordCateringDepositReceipt(s:Scope,key:string,input:DepositInput){return db.transaction(async tx=>{
 if(s.actor!==input.expectedActorId)throw fail('WITNESS_NOT_FOUND');
 // Same tenant external reference is exclusive, and quote lock serializes all plan/witness changes.
 await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${s.tenant+':catering-deposit-receipts'},0))`);
 const desk=await depositDesk(tx,s,true);
 const prior=(await tx.execute<DepositRow>(sql`SELECT ${depositFields} FROM module_workflow_items WHERE ${depositScope(s)} AND id=${key}`)).rows[0];
 if(prior){const r=depositWire(prior);if(r.actorId!==s.actor||r.inquiryId!==s.inquiry||r.quoteId!==s.quote||r.basis!==input.basis||
   r.reference!==input.reference||r.observedCents!==input.observedCents||r.observedAt!==input.observedAt||r.method!==input.method)throw fail('WITNESS_CONFLICT');
  return {created:false,value:r};}
 if(!desk.canRecord||desk.basis!==input.basis||input.observedCents>desk.unobservedTargetCents||
   input.observedAt<desk.acceptedAt||input.observedAt>desk.asOf)throw fail('INVOICE_DRAFT_CHANGED');
 if((await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE ${depositScope(s)} AND data->>'reference'=${input.reference} LIMIT 1`)).rows.length)
   throw fail('WITNESS_CONFLICT');
 const data=depositRecord.parse({basis:input.basis,reference:input.reference,observedCents:input.observedCents,observedAt:input.observedAt,
   method:input.method,inquiryId:s.inquiry,quoteId:s.quote,actorId:s.actor,acceptanceId:desk.acceptanceId,
   planRevision:desk.planRevision,planTargetCents:desk.planTargetCents,quoteSubtotalCents:desk.quoteSubtotalCents,recordedAt:desk.asOf});
 const row=(await tx.execute<DepositRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
  VALUES(${key},${s.tenant},${s.actor},'food-truck-ops',${receiptKind},'Private external catering deposit observation','recorded',${JSON.stringify(data)}::jsonb,1)
  ON CONFLICT DO NOTHING RETURNING ${depositFields}`)).rows[0];
 if(!row)throw fail('WITNESS_CONFLICT');
 return {created:true,value:depositWire(row)};
});}
