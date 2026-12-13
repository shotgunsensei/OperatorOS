import type { FastifyInstance,FastifyReply,FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { and,desc,eq,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';
import { parseStoredChurchContributionBatch,validateChurchContributionBatch } from '../lib/industry/church-manual-contribution.js';

const scopeName='church-finance-authority-pilot',base='/v1/modules/church-ops/finance-authority-pilot/batches';
const batchKind='synthetic-manual-batch',decisionKind='synthetic-batch-decision',reconcileKind='synthetic-batch-net-witness';
const uuid=z.string().uuid(),idSchema=z.object({id:uuid}).strict();
const digestSchema=z.string().regex(/^[a-f0-9]{64}$/);
const reconcile=z.object({acceptanceId:uuid,digest:digestSchema,depositRef:z.string().regex(/^DEPOSIT-SYN[0-9]{4,16}$/),
  observedNetCents:z.number().int().positive().max(50_000_000_000),confirmed:z.literal(true)}).strict();
const change=z.object({expectedVersion:z.literal(1),digest:digestSchema,decision:z.enum(['accept','decline'])}).strict();
const scope=(tenantId:string,itemType:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,scopeName),eq(items.itemType,itemType),isNull(items.deletedAt),
];
const nowDate=()=>new Date().toISOString().slice(0,10);
const digest=(input:string)=>createHash('sha256').update(input).digest('hex');
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string;role:'recorder'|'reviewer';designationId?:string};
type Row=typeof items.$inferSelect;
type Policy=(tx:Tx,request:FastifyRequest)=>Promise<Actor|null>;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const denied=()=>new Refusal(404,'No private synthetic batch is available to this account.');
const conflict=()=>new Refusal(409,'The exact evidence or decision changed. Review the current batch again.');
function failure(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact synthetic batch and expected version.'});
  return reply.code(503).send({error:'The synthetic finance evidence could not be verified.'});
}
async function decision(tx:Tx,actor:Actor,id:string) {
  const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,decisionKind),eq(items.status,'recorded'),
    sql`${items.data}->>'batchId' = ${id}`)).limit(2);
  if(rows.length>1)throw conflict();
  return rows[0];
}
async function netWitness(tx:Tx,actor:Actor,id:string) {
  const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,reconcileKind),eq(items.status,'recorded'),
    sql`${items.data}->>'batchId' = ${id}`)).limit(2);
  if(rows.length>1)throw conflict();
  return rows[0];
}
async function project(tx:Tx,actor:Actor,row:Row) {
  const payload=String(row.data.payload),savedDigest=row.data.digest;
  if(row.status!=='prepared'||row.version!==1||savedDigest!==digest(payload))throw conflict();
  const released=await decision(tx,actor,row.id);
  if(released&&(released.data.digest!==savedDigest||released.data.expectedVersion!==row.version||
    !['accept','decline'].includes(String(released.data.decision))))throw conflict();
  const evidence=parseStoredChurchContributionBatch(payload,nowDate(),false),witness=await netWitness(tx,actor,row.id);
  if(witness&&(!released||released.data.decision!=='accept'||witness.data.acceptanceId!==released.id||
    witness.data.digest!==savedDigest||witness.data.observedNetCents!==evidence.totals.netCents||
    witness.createdByUserId===released.createdByUserId||witness.createdByUserId===row.createdByUserId))throw conflict();
  return {id:row.id,version:row.version,digest:savedDigest,status:released?(released.data.decision==='accept'?'accepted':'declined'):'pending',
    evidence,netWitness:witness?{id:witness.id,observedNetCents:witness.data.observedNetCents,recordedAt:witness.createdAt.toISOString()}:null,
    receipt:released?{id:released.id,recordedAt:released.createdAt.toISOString()}:null,
    limits:{syntheticOnly:true,fundsMoved:false}};
}

/** Only called by the verified disposable authority registrar. The policy must acquire the same tenant lock used to revoke that designation. */
export function registerChurchFinanceBatchPilot(app:FastifyInstance,policy:Policy,knownFunds:ReadonlySet<string>) {
  const opts={onRequest:async (_:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},
    preHandler:requireTenantMember,bodyLimit:32768};
  async function allowed(tx:Tx,request:FastifyRequest,role?:Actor['role']){
    const actor=await policy(tx,request);
    if(!actor||(role&&actor.role!==role))throw denied();
    return actor;
  }
  app.get(base,opts,async(request,reply)=>{
    try{return await db.transaction(async tx=>{
      const actor=await allowed(tx,request);
      const rows=await tx.select({id:items.id,reference:items.data}).from(items).where(and(...scope(actor.tenantId,batchKind),
        actor.role==='recorder'?eq(items.createdByUserId,actor.userId):undefined)).orderBy(desc(items.createdAt)).limit(30);
      // Inbox intentionally lists only opaque batch handles and references, not entry or fund details.
      return {batches:rows.map(row=>({id:row.id,reference:row.reference.reference})),limits:{syntheticOnly:true,recentOnly:true}};
    });}catch(e){return failure(reply,e);}
  });
  app.get(base+'/:id',opts,async(request,reply)=>{
    try{return await db.transaction(async tx=>{
      const actor=await allowed(tx,request),{id}=idSchema.parse(request.params);
      const [row]=await tx.select().from(items).where(and(...scope(actor.tenantId,batchKind),eq(items.id,id),
        actor.role==='recorder'?eq(items.createdByUserId,actor.userId):undefined)).limit(1);
      if(!row)throw denied();
      return {batch:await project(tx,actor,row)};
    });}catch(e){return failure(reply,e);}
  });
  app.post(base,opts,async(request,reply)=>{
    try{
      const result=await db.transaction(async tx=>{
      const actor=await allowed(tx,request,'recorder');
      let batch;
      try{
        batch=validateChurchContributionBatch(request.body,nowDate());
        if(!/^BATCH-SYN[0-9]{4,16}$/.test(batch.batchRef)||batch.entries.some(entry=>
          !/^ENTRY-SYN[0-9]{4,16}$/.test(entry.entryRef)||entry.allocations.some(fund=>!knownFunds.has(fund.code))))
          throw new Error();
      }catch{throw new Refusal(400,'Use synthetic references, prior dates, exact integer cents and configured synthetic funds only.');}
      const payload=JSON.stringify(batch),pin=digest(payload);
      const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,batchKind),
        sql`${items.data}->>'reference' = ${batch.batchRef}`)).limit(2);
      if(rows.length){
        if(rows.length===1&&rows[0].createdByUserId===actor.userId&&rows[0].data.digest===pin&&rows[0].data.payload===payload)
          return {statusCode:200,payload:{batch:await project(tx,actor,rows[0])}};
        throw conflict();
      }
      const duplicates=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,batchKind),
        sql`exists (select 1 from jsonb_array_elements((${items.data}->>'payload')::jsonb->'entries') AS entry_rows(entry_json)
              where entry_json->>'entryRef' in (${sql.join(batch.entries.map(entry=>sql`${entry.entryRef}`),sql`, `)}))`,
      )).limit(1);
      if(duplicates.length)throw conflict();
      const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:scopeName,itemType:batchKind,
        createdByUserId:actor.userId,title:'Synthetic prepared batch',status:'prepared',data:{reference:batch.batchRef,payload,digest:pin}}).returning();
      return {statusCode:201,payload:{batch:await project(tx,actor,saved)}};
      });
      return reply.code(result.statusCode).send(result.payload);
    }catch(e){return failure(reply,e);}
  });
  // Exact internal closeout evidence: a separate currently designated reviewer witnesses an accepted net.
  // A mismatch never changes the batch, decision, or any ledger/balance.
  app.post(base+'/:id/reconcile',opts,async(request,reply)=>{
    try{return await db.transaction(async tx=>{
      const actor=await allowed(tx,request,'reviewer'),{id}=idSchema.parse(request.params),input=reconcile.parse(request.body);
      if(!actor.designationId)throw denied();
      const [row]=await tx.select().from(items).where(and(...scope(actor.tenantId,batchKind),eq(items.id,id))).limit(1);
      if(!row||row.createdByUserId===actor.userId)throw denied();
      const accepted=await decision(tx,actor,id);
      if(!accepted||accepted.data.decision!=='accept'||accepted.id!==input.acceptanceId||row.data.digest!==input.digest)throw conflict();
      if(accepted.createdByUserId===actor.userId)throw denied();
      const report=await project(tx,actor,row);
      if(input.observedNetCents!==report.evidence.totals.netCents)
        throw new Refusal(409,'The entered synthetic net does not match the accepted batch; nothing was recorded.');
      const prior=await netWitness(tx,actor,id);
      if(prior){
        if(prior.createdByUserId!==actor.userId||prior.data.designationId!==actor.designationId||
          prior.data.depositRef!==input.depositRef||prior.data.acceptanceId!==input.acceptanceId||
          prior.data.digest!==input.digest||prior.data.observedNetCents!==input.observedNetCents)throw conflict();
        return {batch:report};
      }
      const duplicate=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,reconcileKind),
        eq(items.status,'recorded'),sql`${items.data}->>'depositRef' = ${input.depositRef}`)).limit(1);
      if(duplicate.length)throw new Refusal(409,'This synthetic deposit reference already witnesses a different batch.');
      await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:scopeName,itemType:reconcileKind,
        createdByUserId:actor.userId,title:'Independent synthetic net witness',status:'recorded',data:{batchId:id,
          acceptanceId:accepted.id,digest:input.digest,depositRef:input.depositRef,observedNetCents:input.observedNetCents,
          designationId:actor.designationId}});
      return {batch:await project(tx,actor,row)};
    });}catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/review',opts,async(request,reply)=>{
    try{return await db.transaction(async tx=>{
      const actor=await allowed(tx,request,'reviewer'),{id}=idSchema.parse(request.params),input=change.parse(request.body);
      if(!actor.designationId)throw denied();
      const [row]=await tx.select().from(items).where(and(...scope(actor.tenantId,batchKind),eq(items.id,id))).limit(1);
      if(!row||row.createdByUserId===actor.userId)throw denied();
      if(row.version!==input.expectedVersion||row.data.digest!==input.digest)throw conflict();
      await project(tx,actor,row);
      const known=await decision(tx,actor,id);
      if(known){
        if(known.createdByUserId!==actor.userId||known.data.designationId!==actor.designationId||
          known.data.decision!==input.decision||known.data.digest!==input.digest)throw conflict();
        return {batch:await project(tx,actor,row)};
      }
      await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:scopeName,itemType:decisionKind,
        createdByUserId:actor.userId,title:'Independent synthetic batch decision',status:'recorded',
        data:{batchId:id,expectedVersion:input.expectedVersion,decision:input.decision,digest:input.digest,designationId:actor.designationId}});
      return {batch:await project(tx,actor,row)};
    });}catch(e){return failure(reply,e);}
  });
}
