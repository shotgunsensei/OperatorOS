import {z} from 'zod';
import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {cateringApproval,cateringSubtotal,cateringInquiry,cateringId,type CateringApproval,type CateringInquiry} from './food-catering-shape.js';

type Scope={tenant:string;actor:string};
type Tx=Pick<typeof db,'execute'>;
type Inquiry=CateringInquiry & {id:string;createdBy:string|null;createdAt:string|Date};
type Quote=CateringApproval & {approvedBy:string|null;approvedAt:Date|string;subtotalCents:number};
type Failure='CATERING_UNAVAILABLE'|'CATERING_CONFLICT'|'CATERING_TIMING'|'CATERING_TOTAL'|'CATERING_WITHDRAWAL_BLOCKED';
export class FoodCateringError extends Error{
  constructor(readonly code:Failure){super(code);}
}
const unavailable=()=>new FoodCateringError('CATERING_UNAVAILABLE');
const conflict=()=>new FoodCateringError('CATERING_CONFLICT');
async function authorize(tx:Tx,s:Scope){
  const membership=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m
    JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member')
    FOR SHARE OF m,u`)).rows[0];
  if(!membership)throw unavailable();
  if(membership.role==='member'){
    const grant=await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops'
        AND mod.archived_at IS NULL AND a.access_level IN ('manager','module_admin') FOR SHARE OF a,mod`);
    if(!grant.rows.length)throw unavailable();
  }
}
export const authorizeFoodCatering=authorize;
const inquiryColumns=sql`id,reference,service_at AS "serviceAt",headcount,created_by AS "createdBy",created_at AS "createdAt"`;
const quoteColumns=sql`command_id AS "requestId",prep_due_at AS "prepDueAt",true AS "managerApproved",line_snapshot AS lines,
  subtotal_cents AS "subtotalCents",approved_at AS "approvedAt",approved_by AS "approvedBy"`;
const iso=(value:string|Date)=>new Date(value).toISOString();
const closeKind='private_food_catering_inquiry_disposition_v1';
export const cateringInquiryClosureInput=z.object({reference:z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/),
  serviceAt:z.string().datetime(),headcount:z.number().int().min(1).max(5000),
  reason:z.enum(['customer_withdrew','capacity_unavailable','outside_service_area','duplicate_inquiry','not_proceeding']),
  confirmed:z.literal(true)}).strict();
type ClosureInput=z.infer<typeof cateringInquiryClosureInput>;
const closureShape=cateringInquiryClosureInput.extend({inquiryId:z.string().uuid(),actorId:z.string().min(1),recordedAt:z.string().datetime(),
  reason:cateringInquiryClosureInput.shape.reason.or(z.literal('inquiry_revised')),replacementId:cateringId.optional()})
  .refine(v=>(v.reason==='inquiry_revised')===!!v.replacementId);
export const cateringInquiryRevisionInput=z.object({original:cateringInquiry,replacement:cateringInquiry,replacementId:cateringId,confirmed:z.literal(true)}).strict();
type ClosureRow={id:string;actorId:string|null;status:string;version:number;data:unknown};
const closureFields=sql`id,created_by_user_id AS "actorId",status,version,data`;
const closeScope=(s:Scope,id:string)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${closeKind}
  AND data->>'inquiryId'=${id} AND deleted_at IS NULL`;
function closureWire(row:ClosureRow){
  const value=closureShape.safeParse(row.data);
  if(!value.success||value.data.actorId!==row.actorId||row.status!=='recorded'||row.version!==1)throw conflict();
  return {id:row.id,...value.data};
}
async function readClosure(tx:Tx,s:Scope,id:string){
  const rows=(await tx.execute<ClosureRow>(sql`SELECT ${closureFields} FROM module_workflow_items WHERE ${closeScope(s,id)} LIMIT 2`)).rows;
  if(rows.length>1)throw conflict();return rows[0]?closureWire(rows[0]):null;
}
export async function closeFoodCateringInquiry(s:Scope,id:string,commandId:string,input:ClosureInput){
  return db.transaction(async tx=>{
    await authorize(tx,s);
    const inquiry=(await tx.execute<Inquiry>(sql`SELECT ${inquiryColumns} FROM food_catering_inquiries
      WHERE tenant_id=${s.tenant} AND id=${id}::uuid FOR UPDATE`)).rows[0];
    if(!inquiry)throw unavailable();
    if(inquiry.reference!==input.reference||iso(inquiry.serviceAt)!==input.serviceAt||inquiry.headcount!==input.headcount)throw conflict();
    const prior=await readClosure(tx,s,id);
    if(prior){
      if(prior.id!==commandId||prior.actorId!==s.actor||prior.reason!==input.reason||prior.reference!==input.reference||
        prior.serviceAt!==input.serviceAt||prior.headcount!==input.headcount)throw conflict();
      return {created:false,value:prior};
    }
    if((await tx.execute(sql`SELECT 1 FROM food_catering_quotes WHERE tenant_id=${s.tenant} AND inquiry_id=${id}::uuid`)).rows.length)throw conflict();
    const data={...input,inquiryId:id,actorId:s.actor,recordedAt:new Date().toISOString()};
    const saved=(await tx.execute<ClosureRow>(sql`INSERT INTO module_workflow_items
      (id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${closeKind},'Private unquoted catering inquiry disposition','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING ${closureFields}`)).rows[0];
    if(!saved)throw conflict();return {created:true,value:closureWire(saved)};
  });
}
export async function reviseFoodCateringInquiry(s:Scope,id:string,commandId:string,input:z.infer<typeof cateringInquiryRevisionInput>){
  return db.transaction(async tx=>{
    await authorize(tx,s);
    const original=(await tx.execute<Inquiry>(sql`SELECT ${inquiryColumns} FROM food_catering_inquiries
      WHERE tenant_id=${s.tenant} AND id=${id}::uuid FOR UPDATE`)).rows[0];
    if(!original)throw unavailable();
    const exact=(row:Inquiry,expected:CateringInquiry)=>row.reference===expected.reference&&iso(row.serviceAt)===expected.serviceAt&&row.headcount===expected.headcount;
    if(!exact(original,input.original)||id===input.replacementId||original.reference===input.replacement.reference||
      (original.headcount===input.replacement.headcount&&iso(original.serviceAt)===input.replacement.serviceAt))throw conflict();
    const prior=await readClosure(tx,s,id);
    if(prior){
      if(prior.id!==commandId||prior.actorId!==s.actor||prior.reason!=='inquiry_revised'||prior.replacementId!==input.replacementId)throw conflict();
      const replacement=(await tx.execute<Inquiry>(sql`SELECT ${inquiryColumns} FROM food_catering_inquiries
        WHERE tenant_id=${s.tenant} AND id=${input.replacementId}::uuid`)).rows[0];
      if(!replacement||replacement.createdBy!==s.actor||!exact(replacement,input.replacement))throw conflict();
      return {created:false,value:{closure:prior,replacement:inquiryView(replacement)}};
    }
    if((await tx.execute(sql`SELECT 1 FROM food_catering_quotes WHERE tenant_id=${s.tenant} AND inquiry_id=${id}::uuid`)).rows.length)throw conflict();
    const replacement=(await tx.execute<Inquiry>(sql`INSERT INTO food_catering_inquiries(tenant_id,id,reference,service_at,headcount,created_by)
      SELECT ${s.tenant},${input.replacementId}::uuid,${input.replacement.reference},${input.replacement.serviceAt}::timestamptz,${input.replacement.headcount},${s.actor}
      WHERE ${input.replacement.serviceAt}::timestamptz>statement_timestamp()
      ON CONFLICT DO NOTHING RETURNING ${inquiryColumns}`)).rows[0];
    if(!replacement)throw conflict();
    const data={...input.original,reason:'inquiry_revised',confirmed:true,inquiryId:id,replacementId:input.replacementId,actorId:s.actor,recordedAt:new Date().toISOString()};
    const saved=(await tx.execute<ClosureRow>(sql`INSERT INTO module_workflow_items
      (id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${closeKind},'Private catering inquiry superseded','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING ${closureFields}`)).rows[0];
    if(!saved)throw conflict();
    return {created:true,value:{closure:closureWire(saved),replacement:inquiryView(replacement)}};
  });
}
const withdrawnKind='private_food_catering_quote_withdrawal_v1';
export const cateringQuoteWithdrawalInput=z.object({expectedSubtotalCents:z.number().int().min(1).max(100000000),
 expectedApprovedAt:z.string().datetime(),reason:z.enum(['customer_withdrew','service_changed','capacity_unavailable','quote_not_proceeding']),confirmedNoCommitment:z.literal(true)}).strict();
const withdrawalRecord=cateringQuoteWithdrawalInput.extend({inquiryId:cateringId,quoteId:cateringId,actorId:cateringId,commandId:cateringId,recordedAt:z.string().datetime()});
const withdrawnScope=(tenant:string,quote:string)=>sql`tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${withdrawnKind}
 AND data->>'quoteId'=${quote} AND deleted_at IS NULL`;
async function readWithdrawal(tx:Tx,tenant:string,quote:string){
 const rows=(await tx.execute<ClosureRow>(sql`SELECT ${closureFields} FROM module_workflow_items WHERE ${withdrawnScope(tenant,quote)} LIMIT 2`)).rows;
 if(!rows.length)return null;
 const r=withdrawalRecord.safeParse(rows[0].data);
 if(rows.length!==1||!r.success||r.data.actorId!==rows[0].actorId||r.data.commandId!==rows[0].id||rows[0].status!=='recorded'||rows[0].version!==1)throw conflict();
 return r.data;
}
export async function isCateringQuoteWithdrawn(tx:Tx,tenant:string,quote:string){return !!await readWithdrawal(tx,tenant,quote);}
export async function withdrawFoodCateringQuote(s:Scope,inquiry:string,quote:string,commandId:string,input:z.infer<typeof cateringQuoteWithdrawalInput>){
 return db.transaction(async tx=>{
  await authorize(tx,s);
  const q=(await tx.execute<Quote>(sql`SELECT ${quoteColumns} FROM food_catering_quotes WHERE tenant_id=${s.tenant} AND inquiry_id=${inquiry}::uuid AND command_id=${quote}::uuid FOR UPDATE`)).rows[0];
  if(!q)throw unavailable();
  const prior=await readWithdrawal(tx,s.tenant,quote);
  if(prior){
   if(prior.inquiryId!==inquiry||prior.quoteId!==quote||prior.commandId!==commandId||prior.actorId!==s.actor||
    prior.expectedSubtotalCents!==input.expectedSubtotalCents||prior.expectedApprovedAt!==input.expectedApprovedAt||prior.reason!==input.reason)throw conflict();
   return {created:false,value:prior};
  }
  if(q.subtotalCents!==input.expectedSubtotalCents||iso(q.approvedAt)!==input.expectedApprovedAt)throw conflict();
  // A quote row is the common write lock for every downstream native prep,
  // witness and finance-planning operation. Never revoke an accepted/started job.
  const dependentTables=['food_catering_prep_reviews','food_catering_prep_handoffs','food_catering_witnessed_acceptances','food_catering_deposit_plan','food_catering_cost_estimates'] as const;
  for(const table of dependentTables){
   const exists=(await tx.execute<{present:boolean}>(sql`SELECT to_regclass(${'public.'+table}) IS NOT NULL AS present`)).rows[0]?.present;
   if(exists&&(await tx.execute(sql`SELECT 1 FROM ${sql.identifier(table)} WHERE tenant_id=${s.tenant} AND quote_id=${quote}::uuid LIMIT 1`)).rows.length)throw new FoodCateringError('CATERING_WITHDRAWAL_BLOCKED');
  }
  if((await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops'
     AND item_type='private_food_catering_internal_dispatch_v1' AND data->>'quoteId'=${quote} AND deleted_at IS NULL`)).rows.length)throw new FoodCateringError('CATERING_WITHDRAWAL_BLOCKED');
  const data=withdrawalRecord.parse({...input,inquiryId:inquiry,quoteId:quote,actorId:s.actor,commandId,recordedAt:new Date().toISOString()});
  const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${withdrawnKind},'Private uncommitted catering quote withdrawal','recorded',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING id`);
  if(!saved.rows.length)throw conflict();
  return {created:true,value:data};
 });
}
const inquiryView=(row:Inquiry)=>({...row,serviceAt:iso(row.serviceAt),createdAt:iso(row.createdAt)});
function quoteView(row:Quote){
  const approved=cateringApproval.parse({requestId:row.requestId,prepDueAt:iso(row.prepDueAt),managerApproved:row.managerApproved,lines:row.lines});
  if(cateringSubtotal(approved.lines)!==row.subtotalCents)throw new Error('Catering snapshot does not reconcile');
  return {...approved,subtotalCents:row.subtotalCents,approvedAt:iso(row.approvedAt),approvedBy:row.approvedBy};
}

export async function listFoodCatering(s:Scope,after?:string){
  return db.transaction(async tx=>{
    await authorize(tx,s);
    const marker=after??null;
    const rows=await tx.execute<Inquiry & {approved:boolean;closed:boolean;withdrawn:boolean}>(sql`
      WITH anchor AS (SELECT created_at,id FROM food_catering_inquiries WHERE tenant_id=${s.tenant} AND id=${marker}::uuid)
      SELECT i.id,i.reference,i.service_at AS "serviceAt",i.headcount,i.created_by AS "createdBy",i.created_at AS "createdAt",
        EXISTS(SELECT 1 FROM food_catering_quotes q WHERE q.tenant_id=i.tenant_id AND q.inquiry_id=i.id) AS approved,
        EXISTS(SELECT 1 FROM module_workflow_items m WHERE m.tenant_id=i.tenant_id AND m.module_slug='food-truck-ops'
          AND m.item_type=${closeKind} AND m.data->>'inquiryId'=i.id::text AND m.deleted_at IS NULL) AS closed,
        EXISTS(SELECT 1 FROM module_workflow_items w WHERE w.tenant_id=i.tenant_id AND w.module_slug='food-truck-ops' AND w.item_type=${withdrawnKind}
          AND w.data->>'inquiryId'=i.id::text AND w.deleted_at IS NULL) AS withdrawn
      FROM food_catering_inquiries i WHERE i.tenant_id=${s.tenant}
        AND (${marker}::uuid IS NULL OR (i.created_at,i.id)<(SELECT created_at,id FROM anchor))
      ORDER BY i.created_at DESC,i.id DESC LIMIT 26
    `);
    if(marker&&!rows.rows.length){
      const found=await tx.execute(sql`SELECT 1 FROM food_catering_inquiries WHERE tenant_id=${s.tenant} AND id=${marker}::uuid`);
      if(!found.rows.length)throw unavailable();
    }
    const entries=rows.rows.slice(0,25).map(({closed,withdrawn,...entry})=>({...inquiryView(entry),...(closed?{closed:true as const}:{}),...(withdrawn?{withdrawn:true as const}:{})}));
    return {entries,nextCursor:rows.rows.length>25?entries.at(-1)?.id??null:null};
  });
}
export async function readFoodCatering(s:Scope,id:string){
  return db.transaction(async tx=>{
    await authorize(tx,s);
    const inquiry=(await tx.execute<Inquiry>(sql`SELECT ${inquiryColumns} FROM food_catering_inquiries
      WHERE tenant_id=${s.tenant} AND id=${id}::uuid`)).rows[0];
    if(!inquiry)throw unavailable();
    const quote=(await tx.execute<Quote>(sql`SELECT ${quoteColumns} FROM food_catering_quotes
      WHERE tenant_id=${s.tenant} AND inquiry_id=${id}::uuid`)).rows[0];
    const approved=quote?quoteView(quote):null;
    const withdrawal=approved?await readWithdrawal(tx,s.tenant,approved.requestId):null;
    const prepBrief=approved&&!withdrawal?{reference:inquiry.reference,headcount:inquiry.headcount,serviceAt:iso(inquiry.serviceAt),
      dueAt:approved.prepDueAt,lines:approved.lines.map(({item,lane,quantity})=>({item,lane,quantity}))}:null;
    const closure=await readClosure(tx,s,id);
    if(closure&&approved)throw conflict();
    return {inquiry:inquiryView(inquiry),quote:approved,prepBrief,...(closure?{closure}:{}),...(withdrawal?{withdrawal}:{})};
  });
}
export async function recordFoodCateringInquiry(s:Scope,id:string,input:CateringInquiry){
  return db.transaction(async tx=>{
    await authorize(tx,s);
    const saved=(await tx.execute<Inquiry>(sql`INSERT INTO food_catering_inquiries(tenant_id,id,reference,service_at,headcount,created_by)
      SELECT ${s.tenant},${id}::uuid,${input.reference},${input.serviceAt}::timestamptz,${input.headcount},${s.actor}
      WHERE ${input.serviceAt}::timestamptz>statement_timestamp()
      ON CONFLICT DO NOTHING RETURNING ${inquiryColumns}`)).rows[0];
    if(saved)return {created:true,value:inquiryView(saved)};
    const prior=(await tx.execute<Inquiry>(sql`SELECT ${inquiryColumns} FROM food_catering_inquiries
      WHERE tenant_id=${s.tenant} AND id=${id}::uuid`)).rows[0];
    if(prior){
      if(prior.createdBy!==s.actor||prior.reference!==input.reference||iso(prior.serviceAt)!==input.serviceAt||prior.headcount!==input.headcount)throw conflict();
      return {created:false,value:inquiryView(prior)};
    }
    if((await tx.execute<{future:boolean}>(sql`SELECT ${input.serviceAt}::timestamptz>statement_timestamp() AS future`)).rows[0]?.future===false)
      throw new FoodCateringError('CATERING_TIMING');
    throw conflict();
  });
}
export async function approveFoodCatering(s:Scope,id:string,input:CateringApproval){
  return db.transaction(async tx=>{
    await authorize(tx,s);
    const inquiry=(await tx.execute<Inquiry>(sql`SELECT ${inquiryColumns} FROM food_catering_inquiries
      WHERE tenant_id=${s.tenant} AND id=${id}::uuid FOR UPDATE`)).rows[0];
    if(!inquiry)throw unavailable();
    const prior=(await tx.execute<Quote>(sql`SELECT ${quoteColumns} FROM food_catering_quotes
      WHERE tenant_id=${s.tenant} AND inquiry_id=${id}::uuid`)).rows[0];
    if(prior){
      const old=quoteView(prior);
      if(old.approvedBy!==s.actor||old.requestId!==input.requestId||old.prepDueAt!==input.prepDueAt||
        JSON.stringify(old.lines)!==JSON.stringify(input.lines))throw conflict();
      return {created:false,value:old};
    }
    if(await readClosure(tx,s,id))throw conflict();
    const subtotal=cateringSubtotal(input.lines);
    if(subtotal===null)throw new FoodCateringError('CATERING_TOTAL');
    const valid=(await tx.execute<{allowed:boolean}>(sql`SELECT ${input.prepDueAt}::timestamptz>statement_timestamp()
      AND ${input.prepDueAt}::timestamptz<${iso(inquiry.serviceAt)}::timestamptz AS allowed`)).rows[0]?.allowed;
    if(!valid)throw new FoodCateringError('CATERING_TIMING');
    const saved=(await tx.execute<Quote>(sql`INSERT INTO food_catering_quotes
      (tenant_id,inquiry_id,command_id,prep_due_at,line_snapshot,subtotal_cents,approved_by)
      VALUES (${s.tenant},${id}::uuid,${input.requestId}::uuid,${input.prepDueAt}::timestamptz,
        ${JSON.stringify(input.lines)}::jsonb,${subtotal},${s.actor}) ON CONFLICT DO NOTHING RETURNING ${quoteColumns}`)).rows[0];
    if(!saved)throw conflict();
    return {created:true,value:quoteView(saved)};
  });
}
