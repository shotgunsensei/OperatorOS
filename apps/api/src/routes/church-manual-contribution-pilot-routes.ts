import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,asc,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { databasePool,db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { buildChurchContributionReversal,parseChurchContributionPilot,parseStoredChurchContributionBatch,
  validateChurchContributionBatch,churchRosteredFinanceMonth,churchPostingMonth,nextChurchPostingMonth,
  summarizeChurchContributionMonth,type ChurchContributionBatch,type ChurchSyntheticFund } from '../lib/industry/church-manual-contribution.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/manual-contributions';
const kind='church_manual_contribution_review',closeKind='church_manual_contribution_close';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const correction=z.object({originalId:id,originalVersion:version,correctionRef:z.string().regex(/^CORR-[A-Z0-9]{6,24}$/),
  reason:z.enum(['duplicate-evidence','source-reconciliation','allocation-error'])}).strict();
const decision=z.object({expectedVersion:version,decision:z.enum(['accept','decline'])}).strict();
const key=z.object({id});
const prepareClose=z.object({month:z.string().refine(churchPostingMonth),custodyRef:z.string().regex(/^RECON-[A-Z0-9]{6,24}$/),
  syntheticCustodyNetCents:z.number().int().min(-2_500_000_000_000).max(2_500_000_000_000)}).strict();
const confirmClose=z.object({expectedVersion:version,digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict();
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching finance record is available.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required finance reference and reviewed version.'});
  return reply.code(503).send({error:'The private finance operation could not be confirmed.'});
}
const scope=(actor:Actor,kindName=kind)=>[
  eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kindName),isNull(items.deletedAt),
];
const field=(key:'reference'|'kind'|'originalId'|'postingMonth'|'month'|'custodyRef'|'digest')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
const today=()=>new Date().toISOString().slice(0,10);
async function member(tx:Tx,actor:Actor){
  const [row]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1);
  if(!row)throw missing();
}
function parseEvidence(row:Row) {
  try {
    const reversal=row.data.kind==='reversal';
    if(!reversal&&row.data.kind!=='original')throw new Error('bad type');
    const parsed=parseStoredChurchContributionBatch(row.data.payload,today(),reversal);
    if(row.data.grossCents!==parsed.totals.grossCents||row.data.feeCents!==parsed.totals.feeCents||
      row.data.netCents!==parsed.totals.netCents||row.data.allocatedCents!==parsed.totals.allocatedCents)
      throw new Error('bad totals');
    return parsed;
  }catch{throw conflict('Stored evidence could not be verified. Finance review is blocked; no data was changed.');}
}
function project(row:Row) {
  return {id:row.id,version:row.version,status:row.status,reference:row.data.reference,kind:row.data.kind,
    originalId:row.data.originalId??null,postingMonth:row.data.postingMonth??null,originalCloseId:row.data.originalCloseId??null,reason:row.data.reason??null,independentReviewedAt:row.data.reviewedAt??null,evidence:parseEvidence(row)};
}
function rowData(reference:string,batch:ChurchContributionBatch,kind:'original'|'reversal',extras:Row['data']={}):Row['data'] {
  return {reference,kind,payload:JSON.stringify(batch),...batch.totals,...extras};
}

async function openPeriod(tx:Tx,actor:Actor,firstMonth:string,fundDigest:string){
  const [latest]=await tx.select({month:field('month'),fundDigest:sql<string>`${items.data} ->> 'fundDigest'`}).from(items).where(and(...scope(actor,closeKind),eq(items.status,'sealed')))
    .orderBy(desc(field('month'))).limit(1);
  if(latest&&latest.fundDigest!==fundDigest)throw conflict('The synthetic fund registry changed after a sealed period.');
  return latest?nextChurchPostingMonth(latest.month):firstMonth;
}
async function reconstructedClose(tx:Tx,actor:Actor,month:string,funds:readonly ChurchSyntheticFund[]){
  const included=await tx.select().from(items).where(and(...scope(actor),eq(field('postingMonth'),month),
    inArray(items.status,['pending','accepted']),
  )).orderBy(asc(items.id)).limit(51);
  if(included.length>50)throw conflict('This period exceeds the bounded rehearsal limit. No close was recorded.');
  if(included.some(row=>row.status==='pending'))throw conflict('Resolve all pending batches and adjustments before closing.');
  const evidence=[];
  for(const row of included){
    const batch=parseEvidence(row);
    if(typeof row.data.reviewerId!=='string'||row.data.reviewerId===row.createdByUserId)
      throw conflict('Existing evidence does not have a distinct batch review.');
    if(row.data.kind==='original'&&churchRosteredFinanceMonth(batch,funds)!==month)
      throw conflict('An original has an inconsistent posting month.');
    if(row.data.kind==='reversal'){
      const sourceMonth=churchRosteredFinanceMonth(batch,funds);
      const [sourceClose]=await tx.select({id:items.id}).from(items).where(and(...scope(actor,closeKind),
        eq(items.id,String(row.data.originalCloseId)),eq(items.status,'sealed'),eq(field('month'),sourceMonth))).limit(1);
      if(!sourceClose||sourceMonth>=month)throw conflict('An adjustment is missing its earlier sealed source period.');
      const [source]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,String(row.data.originalId)),
        eq(items.status,'accepted'),eq(field('kind'),'original'),eq(field('postingMonth'),sourceMonth))).limit(1);
      if(!source||source.version!==row.data.originalVersion||
        JSON.stringify(buildChurchContributionReversal(parseEvidence(source)))!==JSON.stringify(batch))
        throw conflict('A reversal no longer matches its retained original.');
    }
    evidence.push({id:row.id,version:row.version,payloadDigest:hash(batch),reviewerId:row.data.reviewerId,batch});
  }
  return {count:evidence.length,...summarizeChurchContributionMonth(evidence.map(row=>row.batch),funds),
    journalDigest:hash(evidence.map(({id,version,payloadDigest,reviewerId})=>({id,version,payloadDigest,reviewerId})))};
}
function closeReceipt(row:Row){
  return {id:row.id,version:row.version,status:row.status,month:row.data.month,custodyRef:row.data.custodyRef,
    matchingNetCents:row.data.syntheticCustodyNetCents,digest:row.data.digest,summary:JSON.parse(String(row.data.summary)),
    independentlySealedAt:row.data.sealedAt??null,fundsMoved:false};
}

/** Synthetic proof only. Do not register this in the connected runtime. A valid
 * finance allowlist cannot bypass the independent disposable PostgreSQL check. */
export async function registerChurchManualContributionPilot(
  app:FastifyInstance,config?:string,environment:NodeJS.ProcessEnv=process.env,
) {
  const pilot=parseChurchContributionPilot(config);
  if(!pilot||environment.PARITY_DATABASE_IS_DISPOSABLE!=='1')return;
  try {
    const target=new URL(databasePool.options.connectionString??'');
    const name=target.pathname.slice(1);
    if(!['postgresql:','postgres:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||
      target.search||target.hash||!/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(name))return;
    const proof=await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1
      AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,[name]);
    if(proof.rows[0]?.safe!==true)return;
  }catch{return;}
  const fundDigest=hash([pilot.firstMonth,pilot.funds]);
  const access=async(request:unknown,reply:FastifyReply)=>{
    const who=auth(request);
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(who.tenantId!==pilot.tenantId||(!pilot.recorders.includes(who.userId)&&!pilot.reviewers.includes(who.userId)&&!pilot.closingReviewers.includes(who.userId))||
      authSession?.sessionType!=='platform'||!await tenantHasModuleEntitlement(who.tenantId,slug))
      return reply.code(404).send({error:'No private finance workflow is available.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,access],bodyLimit:131072};
  const recorder=(actor:Actor)=>{if(!pilot.recorders.includes(actor.userId))throw missing();};
  const reviewer=(actor:Actor)=>{if(!pilot.reviewers.includes(actor.userId))throw missing();};
  const closer=(actor:Actor)=>{if(!pilot.closingReviewers.includes(actor.userId))throw missing();};
  app.get(base,opts,async(request,reply)=>{
    try {
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...scope(actor),
          pilot.recorders.includes(actor.userId)?eq(items.createdByUserId,actor.userId):undefined))
          .orderBy(desc(items.createdAt),desc(items.id)).limit(50);
        return {records:rows.map(project),limits:{recentOnly:true,maxRows:50,historicalOnly:true,fundsMoved:false}};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base,opts,async(request,reply)=>{
    try {
      const actor=auth(request);recorder(actor);
      let batch,month;
      try{batch=validateChurchContributionBatch(request.body,today());month=churchRosteredFinanceMonth(batch,pilot.funds);}
      catch{throw new Refusal(400,'Enter a completed prior-day USD batch with opaque references and exact whole-cent gross, fee, net and allocations.');}
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [prior]=await tx.select().from(items).where(and(...scope(actor),eq(field('reference'),batch.batchRef))).limit(1);
        if(prior) {
          if(prior.createdByUserId===actor.userId&&prior.data.kind==='original'&&prior.data.payload===JSON.stringify(batch))
            return {record:project(prior)};
          throw conflict('This batch reference already exists.');
        }
        if(month!==await openPeriod(tx,actor,pilot.firstMonth,fundDigest))throw conflict('New source evidence belongs only in the exact open posting month.');
        const entryRefs=batch.entries.map(row=>row.entryRef);
        const referenceUsed=await tx.select({id:items.id}).from(items).where(and(...scope(actor),eq(field('kind'),'original'),
          inArray(items.status,['pending','accepted','declined']),
          sql`exists (select 1 from jsonb_array_elements(((${items.data} ->> 'payload')::jsonb) -> 'entries') as entries(entry)
            where (entry ->> 'entryRef') in (${sql.join(entryRefs.map(ref=>sql`${ref}`),sql`, `)}))`,
        )).limit(1);
        if(referenceUsed.length)throw conflict('One or more historical entry references already appear in pending or accepted evidence.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+kind,title:'Private historical contribution evidence',status:'pending',
          data:rowData(batch.batchRef,batch,'original',{postingMonth:month})}).returning();
        return reply.code(201).send({record:project(saved)});
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/correction',opts,async(request,reply)=>{
    try{
      const actor=auth(request);recorder(actor);
      const input=correction.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [original]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,input.originalId),
          eq(items.createdByUserId,actor.userId),eq(field('kind'),'original'),eq(items.status,'accepted'))).limit(1);
        if(!original)throw missing();
        if(original.version!==input.originalVersion)throw conflict('The accepted evidence version changed. Review the original again.');
        const [sameRef]=await tx.select().from(items).where(and(...scope(actor),eq(field('reference'),input.correctionRef))).limit(1);
        if(sameRef) {
          if(sameRef.createdByUserId===actor.userId&&sameRef.data.kind==='reversal'&&sameRef.data.originalId===original.id&&sameRef.data.reason===input.reason)
            return {record:project(sameRef)};
          throw conflict('This correction reference already exists.');
        }
        const [prior]=await tx.select({id:items.id}).from(items).where(and(...scope(actor),eq(field('originalId'),original.id),
          eq(field('kind'),'reversal'),inArray(items.status,['pending','accepted']))).limit(1);
        if(prior)throw conflict('This batch already has a pending or accepted reversal.');
        const originalMonth=String(original.data.postingMonth),postingMonth=await openPeriod(tx,actor,pilot.firstMonth,fundDigest);
        const [originalClose]=await tx.select({id:items.id}).from(items).where(and(...scope(actor,closeKind),eq(items.status,'sealed'),
          eq(field('month'),originalMonth))).limit(1);
        if(!originalClose||originalMonth>=postingMonth)throw conflict('An exact original sealed period must exist before staging a next-open-period reversal.');
        const batch=buildChurchContributionReversal(parseEvidence(original));
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+kind,title:'Private historical contribution reversal',status:'pending',
          data:rowData(input.correctionRef,batch,'reversal',{originalId:original.id,originalVersion:original.version,reason:input.reason,postingMonth,originalCloseId:originalClose.id})}).returning();
        return reply.code(201).send({record:project(saved)});
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/period-close',opts,async(request,reply)=>{
    try{
      const actor=auth(request);closer(actor);
      return await db.transaction(async tx=>{
        await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...scope(actor,closeKind))).orderBy(desc(items.createdAt),desc(items.id)).limit(24);
        return {receipts:rows.map(closeReceipt),fundsMoved:false};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/period-close/prepare',opts,async(request,reply)=>{
    try{
      const actor=auth(request);recorder(actor);
      const input=prepareClose.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        if(input.month>=today().slice(0,7)||input.month!==await openPeriod(tx,actor,pilot.firstMonth,fundDigest))
          throw conflict('Only the exact completed, open posting month may be prepared.');
        const summary=await reconstructedClose(tx,actor,input.month,pilot.funds);
        if(summary.totals.netCents!==input.syntheticCustodyNetCents)throw conflict('The attested synthetic custody net does not reconcile exactly.');
        const digest=hash([actor.tenantId,actor.userId,input.month,input.custodyRef,input.syntheticCustodyNetCents,summary]);
        const [duplicate]=await tx.select().from(items).where(and(...scope(actor,closeKind),eq(field('custodyRef'),input.custodyRef))).limit(1);
        if(duplicate){
          if(duplicate.createdByUserId===actor.userId&&duplicate.data.digest===digest)return {receipt:closeReceipt(duplicate)};
          throw conflict('That custody reference already belongs to different evidence. Use a fresh exact reference.');
        }
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+closeKind,title:'Synthetic contribution period close',status:'prepared',
          data:{...input,digest,fundDigest,summary:JSON.stringify(summary)}}).returning();
        return reply.code(201).send({receipt:closeReceipt(saved)});
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/period-close/:id/seal',opts,async(request,reply)=>{
    try{
      const actor=auth(request);closer(actor);
      const {id}=key.parse(request.params),input=confirmClose.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [prior]=await tx.select().from(items).where(and(...scope(actor,closeKind),eq(items.id,id))).limit(1);
        if(!prior||prior.createdByUserId===actor.userId)throw missing();
        if(prior.status!=='prepared'||prior.version!==input.expectedVersion||prior.data.digest!==input.digest||prior.data.fundDigest!==fundDigest||
          prior.data.month!==await openPeriod(tx,actor,pilot.firstMonth,fundDigest))
          throw conflict('That prepared close changed, expired, or was already sealed.');
        const month=String(prior.data.month),summary=await reconstructedClose(tx,actor,month,pilot.funds);
        if(prior.data.summary!==JSON.stringify(summary)||prior.data.syntheticCustodyNetCents!==summary.totals.netCents||
          prior.data.digest!==hash([actor.tenantId,prior.createdByUserId,month,prior.data.custodyRef,prior.data.syntheticCustodyNetCents,summary]))
          throw conflict('The approved journal or custody match changed. Prepare new exact evidence.');
        const at=new Date();
        const [saved]=await tx.update(items).set({status:'sealed',version:prior.version+1,updatedAt:at,data:{...prior.data,
          closingReviewerId:actor.userId,sealedAt:at.toISOString()}}).where(and(...scope(actor,closeKind),eq(items.id,id),
          eq(items.status,'prepared'),eq(items.version,input.expectedVersion))).returning();
        if(!saved)throw conflict('That close changed while it was being reviewed.');
        return {receipt:closeReceipt(saved)};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/review',opts,async(request,reply)=>{
    try {
      const actor=auth(request);reviewer(actor);
      const input=decision.parse(request.body),{id}=key.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [prior]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,id))).limit(1);
        if(!prior)throw missing();
        if(prior.createdByUserId===actor.userId)throw conflict('Independent review requires a different account.');
        const status=input.decision==='accept'?'accepted':'declined';
        if(prior.status===status&&prior.version===input.expectedVersion+1&&prior.data.reviewerId===actor.userId)
          return {record:project(prior)};
        if(prior.status!=='pending'||prior.version!==input.expectedVersion)
          throw conflict('This review is no longer pending at the expected version.');
        if(prior.data.postingMonth!==await openPeriod(tx,actor,pilot.firstMonth,fundDigest))throw conflict('This posting period is already closed.');
        const reviewed=parseEvidence(prior);
        if(status==='accepted'&&prior.data.kind==='reversal'){
          const [source]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,String(prior.data.originalId)),
            eq(items.status,'accepted'),eq(field('kind'),'original'))).limit(1);
          const [sourceClose]=source?await tx.select({id:items.id}).from(items).where(and(...scope(actor,closeKind),
            eq(items.id,String(prior.data.originalCloseId)),eq(items.status,'sealed'),eq(field('month'),String(source.data.postingMonth)))).limit(1):[];
          if(!source||!sourceClose||source.version!==prior.data.originalVersion||
            JSON.stringify(buildChurchContributionReversal(parseEvidence(source)))!==JSON.stringify(reviewed))
            throw conflict('The original accepted evidence does not match this reversal.');
          const [other]=await tx.select({id:items.id}).from(items).where(and(...scope(actor),
            eq(field('originalId'),source.id),eq(field('kind'),'reversal'),eq(items.status,'accepted'))).limit(1);
          if(other)throw conflict('The original batch already has an accepted reversal.');
        }
        const now=new Date();
        const [saved]=await tx.update(items).set({status,version:prior.version+1,updatedAt:now,data:{...prior.data,reviewerId:actor.userId,
          reviewedAt:now.toISOString()}}).where(and(...scope(actor),eq(items.id,id),eq(items.version,input.expectedVersion))).returning();
        if(!saved)throw conflict('This review changed before it could be recorded.');
        return {record:project(saved)};
      });
    }catch(e){return fail(reply,e);}
  });
}
