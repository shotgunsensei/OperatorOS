import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { databasePool,db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { buildChurchContributionReversal,parseChurchContributionPilot,parseStoredChurchContributionBatch,
  validateChurchContributionBatch,type ChurchContributionBatch } from '../lib/industry/church-manual-contribution.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/manual-contributions';
const kind='church_manual_contribution_review';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const correction=z.object({originalId:id,originalVersion:version,correctionRef:z.string().regex(/^CORR-[A-Z0-9]{6,24}$/),
  reason:z.enum(['duplicate-evidence','source-reconciliation','allocation-error'])}).strict();
const decision=z.object({expectedVersion:version,decision:z.enum(['accept','decline'])}).strict();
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
    originalId:row.data.originalId??null,reason:row.data.reason??null,independentReviewedAt:row.data.reviewedAt??null,evidence:parseEvidence(row)};
}
function rowData(reference:string,batch:ChurchContributionBatch,kind:'original'|'reversal',extras:Row['data']={}):Row['data'] {
  return {reference,kind,payload:JSON.stringify(batch),...batch.totals,...extras};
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
        const reviewed=parseEvidence(prior);
        if(status==='accepted'&&prior.data.kind==='reversal'){
          const [source]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,String(prior.data.originalId)),
            eq(items.status,'accepted'),eq(field('kind'),'original'))).limit(1);
          if(!source||source.version!==prior.data.originalVersion||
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
