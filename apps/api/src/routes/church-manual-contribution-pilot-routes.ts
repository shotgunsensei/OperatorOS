import { createHash } from 'node:crypto';
import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { databasePool,db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { buildChurchContributionReversal,churchContributionReversalFunds,parseChurchContributionPilot,parseStoredChurchContributionBatch,
  validateChurchContributionBatch,type ChurchContributionBatch } from '../lib/industry/church-manual-contribution.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/manual-contributions';
const kind='church_manual_contribution_review';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const correction=z.object({originalId:id,originalVersion:version,correctionRef:z.string().regex(/^CORR-[A-Z0-9]{6,24}$/),
  reason:z.enum(['duplicate-evidence','source-reconciliation','allocation-error'])}).strict();
const witness=z.object({originalVersion:version,digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict();
const decision=z.object({expectedVersion:version,decision:z.enum(['accept','decline']),witness:witness.optional()}).strict();
const key=z.object({id});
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
const scope=(actor:Actor)=>[
  eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const field=(key:'reference'|'kind'|'originalId')=>sql<string>`${items.data} ->> ${key}`;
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
    originalId:row.data.originalId??null,reason:row.data.reason??null,independentReviewedAt:row.data.reviewedAt??null,witnessed:row.data.witnessFormat==='fund-witness-v1',evidence:parseEvidence(row)};
}
function rowData(reference:string,batch:ChurchContributionBatch,kind:'original'|'reversal',extras:Row['data']={}):Row['data'] {
  return {reference,kind,payload:JSON.stringify(batch),...batch.totals,...extras};
}

const witnessFormat='fund-witness-v1';
async function reversalReview(tx:Tx,actor:Actor,row:Row,witnessActorId:string,witnessVersion:number) {
  const [source]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,String(row.data.originalId)),
    eq(items.status,'accepted'),eq(field('kind'),'original'))).limit(1);
  if(!source||source.version!==row.data.originalVersion)throw conflict('The exact original reviewed evidence is unavailable.');
  const original=parseEvidence(source),reversal=parseEvidence(row);
  let funds;
  try{funds=churchContributionReversalFunds(original,reversal);}
  catch{throw conflict('Original and reversal fund evidence do not reconcile. No data was changed.');}
  const digest=createHash('sha256').update(JSON.stringify([witnessFormat,actor.tenantId,witnessActorId,source.id,source.version,
    row.id,witnessVersion,row.data.reason,original,reversal,funds])).digest('hex');
  return {format:witnessFormat,source:{id:source.id,reference:source.data.reference,version:source.version,totals:original.totals},
    correction:{id:row.id,reference:row.data.reference,version:witnessVersion,reason:row.data.reason,totals:reversal.totals},
    currency:'USD',funds,digest};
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
  const access=async(request:unknown,reply:FastifyReply)=>{
    const who=auth(request);
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(who.tenantId!==pilot.tenantId||(!pilot.recorders.includes(who.userId)&&!pilot.reviewers.includes(who.userId))||
      (authSession?.sessionType==='module'&&authSession.moduleId!==slug)||!await tenantHasModuleEntitlement(who.tenantId,slug))
      return reply.code(404).send({error:'No private finance workflow is available.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,access],bodyLimit:131072};
  const recorder=(actor:Actor)=>{if(!pilot.recorders.includes(actor.userId))throw missing();};
  const reviewer=(actor:Actor)=>{if(!pilot.reviewers.includes(actor.userId))throw missing();};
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
      let batch;
      try{batch=validateChurchContributionBatch(request.body,today());}
      catch{throw new Refusal(400,'Enter a completed prior-day USD batch with opaque references and exact whole-cent gross, fee, net and allocations.');}
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [prior]=await tx.select().from(items).where(and(...scope(actor),eq(field('reference'),batch.batchRef))).limit(1);
        if(prior) {
          if(prior.createdByUserId===actor.userId&&prior.data.kind==='original'&&prior.data.payload===JSON.stringify(batch))
            return {record:project(prior)};
          throw conflict('This batch reference already exists.');
        }
        const entryRefs=batch.entries.map(row=>row.entryRef);
        const referenceUsed=await tx.select({id:items.id}).from(items).where(and(...scope(actor),eq(field('kind'),'original'),
          inArray(items.status,['pending','accepted']),
          sql`exists (select 1 from jsonb_array_elements(((${items.data} ->> 'payload')::jsonb) -> 'entries') as entries(entry)
            where (entry ->> 'entryRef') in (${sql.join(entryRefs.map(ref=>sql`${ref}`),sql`, `)}))`,
        )).limit(1);
        if(referenceUsed.length)throw conflict('One or more historical entry references already appear in pending or accepted evidence.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+kind,title:'Private historical contribution evidence',status:'pending',
          data:rowData(batch.batchRef,batch,'original')}).returning();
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
        const batch=buildChurchContributionReversal(parseEvidence(original));
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+kind,title:'Private historical contribution reversal',status:'pending',
          data:rowData(input.correctionRef,batch,'reversal',{originalId:original.id,originalVersion:original.version,reason:input.reason})}).returning();
        return reply.code(201).send({record:project(saved)});
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/:id/reversal-review',opts,async(request,reply)=>{
    try {
      const actor=auth(request);reviewer(actor);
      const {id}=key.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [row]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,id),eq(field('kind'),'reversal'),
          inArray(items.status,['pending','accepted']))).limit(1);
        if(!row||row.createdByUserId===actor.userId)throw missing();
        if(row.status==='pending')return {status:'pending',witnessed:false,review:await reversalReview(tx,actor,row,actor.userId,row.version)};
        if(row.data.witnessFormat!=='fund-witness-v1')
          return {status:'accepted',witnessed:false,review:null}; // do not relabel historical v0 evidence
        if(typeof row.data.reviewerId!=='string')throw conflict('The accepted witness could not be verified.');
        const review=await reversalReview(tx,actor,row,row.data.reviewerId,row.version-1);
        if(row.data.witnessDigest!==review.digest||row.data.witnessOriginalVersion!==review.source.version)
          throw conflict('The accepted witness could not be verified.');
        return {status:'accepted',witnessed:true,review};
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
        const reversalAcceptance=status==='accepted'&&prior.data.kind==='reversal';
        if(input.witness&&!reversalAcceptance)throw conflict('Fund witnessing applies only to acceptance of a reversal.');
        if(prior.status===status&&prior.version===input.expectedVersion+1&&prior.data.reviewerId===actor.userId) {
          if(reversalAcceptance&&(!input.witness||input.witness.digest!==prior.data.witnessDigest||
            input.witness.originalVersion!==prior.data.witnessOriginalVersion))throw conflict('This witness is missing or stale.');
          return {record:project(prior)};
        }
        if(prior.status!=='pending'||prior.version!==input.expectedVersion)
          throw conflict('This review is no longer pending at the expected version.');
        parseEvidence(prior);
        let witnessRecord:Row['data']={};
        if(reversalAcceptance){
          if(!input.witness)throw conflict('Open and confirm the fund-by-fund review before accepting this reversal.');
          const exact=await reversalReview(tx,actor,prior,actor.userId,prior.version);
          if(input.witness.digest!==exact.digest||input.witness.originalVersion!==exact.source.version)
            throw conflict('This witness is stale or belongs to another reviewer. Reload the exact source and reversal.');
          const [other]=await tx.select({id:items.id}).from(items).where(and(...scope(actor),
            eq(field('originalId'),exact.source.id),eq(field('kind'),'reversal'),eq(items.status,'accepted'))).limit(1);
          if(other)throw conflict('The original batch already has an accepted reversal.');
          witnessRecord={witnessFormat,witnessDigest:exact.digest,witnessOriginalVersion:exact.source.version};
        }
        const now=new Date();
        const [saved]=await tx.update(items).set({status,version:prior.version+1,updatedAt:now,data:{...prior.data,...witnessRecord,reviewerId:actor.userId,
          reviewedAt:now.toISOString()}}).where(and(...scope(actor),eq(items.id,id),eq(items.version,input.expectedVersion))).returning();
        if(!saved)throw conflict('This review changed before it could be recorded.');
        return {record:project(saved)};
      });
    }catch(e){return fail(reply,e);}
  });
}
