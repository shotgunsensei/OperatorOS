import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,asc,desc,eq,inArray,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed,moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { churchContract } from '../lib/industry/church.js';
import { enforceChurchScheduling } from '../lib/industry/church-scheduling-integrity.js';
import { churchVolunteerWindow,churchVolunteerWindowsOverlap } from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/coverage-shortlist';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const actorInput=z.object({candidateId:uuid,candidateVersion:version}).strict();
const exactSlot=z.object({serviceId:uuid,serviceVersion:version,coverageId:uuid,coverageVersion:version}).strict();
const shortlist=exactSlot.extend({candidates:z.array(actorInput).min(1).max(4)
  .refine(rows=>new Set(rows.map(row=>row.candidateId)).size===rows.length)}).strict();
const confirm=exactSlot.extend(actorInput.shape).extend({
  digest:z.string().regex(/^[a-f0-9]{64}$/),verifiedAdult:z.literal(true),confirmed:z.literal(true),
}).strict();
type Actor={tenantId:string;userId:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Candidate=z.infer<typeof actorInput>;
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching coverage review is available to this account.');
const blocked=(message:string)=>new Refusal(409,message);
const stale=()=>blocked('The service, open role or volunteer changed. Check the shortlist again.');
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
async function find(tx:Tx,tenantId:string,kind:string,id:string) {
  const [row]=await tx.select().from(items).where(and(...churchScope(tenantId,kind),eq(items.id,id))).limit(1);
  return row;
}
async function basis(tx:Tx,actor:Actor,input:z.infer<typeof exactSlot>) {
  const {tenantId}=actor,slot=await find(tx,tenantId,'coverage',input.coverageId);
  if(!slot||slot.data.serviceId!==input.serviceId)throw missing();
  const service=await find(tx,tenantId,'service',input.serviceId);
  if(!service)throw missing();
  if(slot.status!=='open'||slot.data.volunteerId||slot.version!==input.coverageVersion||
    service.status!=='planned'||service.version!==input.serviceVersion)throw stale();
  const campusId=service.data.recurringCampusId;
  const campus=typeof campusId==='string'?await find(tx,tenantId,'church_campus',campusId):undefined;
  const zone=campus?.data.timeZone;
  if(!campus||campus.status!=='active'||typeof zone!=='string')throw blocked('Choose a service with a verified campus clock and duration.');
  const window=churchVolunteerWindow(service.data,zone);
  if(!window?.knownZone||!window.duration)throw blocked('Choose a service with a verified campus clock and duration.');
  if(window.instant<=Date.now())throw blocked('The service already started. No assignment was made.');
  return {slot,service,campus,instant:window.instant,window};
}
async function eligible(tx:Tx,actor:Actor,sources:Awaited<ReturnType<typeof basis>>,person:Candidate) {
  const roster=await find(tx,actor.tenantId,'volunteer',person.candidateId);
  if(!roster||roster.version!==person.candidateVersion||roster.status!=='active')throw stale();
  const {slot,service,campus,instant}=sources;
  const next={status:'assigned',data:churchContract.coverage.parse({...slot.data,volunteerId:roster.id,assignment:roster.title})};
  churchContract.coverage.validateState(next,slot);
  await enforceChurchScheduling({tx,tenantId:actor.tenantId,slug,kind:'coverage',next,current:slot,
    // Return only a general aggregate rejection, never other services, blackouts, roster notes or qualification proofs.
    badState:()=>blocked('Not eligible for this exact service window.'),notFound:stale});
  const digest=createHash('sha256').update(JSON.stringify([actor.tenantId,actor.userId,slot.id,slot.version,service.id,service.version,
    campus.id,campus.version,instant,roster.id,roster.version])).digest('hex');
  return {roster,next,digest};
}
const batchKind='church_coverage_reconciliation_receipt';
const batchChoice=exactSlot.extend(actorInput.shape).strict();
const batchDraft=z.object({choices:z.array(batchChoice).min(1).max(8).refine(v=>new Set(v.map(x=>x.coverageId)).size===v.length)}).strict();
const batchCommand=batchDraft.extend({requestId:uuid,digest:z.string().regex(/^[a-f0-9]{64}$/),selectedCoverageIds:z.array(uuid).min(1).max(8).refine(v=>new Set(v).size===v.length),verifiedAdult:z.literal(true),confirmed:z.literal(true)}).strict();
type BatchDraft=z.infer<typeof batchDraft>;type BatchRow=typeof items.$inferSelect;
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ordered=(v:BatchDraft['choices'])=>[...v].sort((a,b)=>a.coverageId.localeCompare(b.coverageId));
async function reconcile(tx:Tx,who:Actor,input:BatchDraft){
  const entries=[];
  for(const choice of ordered(input.choices)){
    const sources=await basis(tx,who,choice),{slot,service,campus,window}=sources;
    if(!service.data.recurringSeriesId||!service.data.recurringVersionId||!service.data.recurringDate)throw blocked('Choose exact materialized campus services.');
    const code=slot.data.qualificationCode;
    let candidate:Awaited<ReturnType<typeof eligible>>|null=null,proof:{id:string;version:number}|null=null,reason:string|null=null;
    try{
      if(typeof code!=='string'||!code)throw blocked('This role has no explicit adult operational qualification requirement.');
      const [covered]=await tx.select({id:items.id,version:items.version}).from(items).where(and(
        ...churchScope(who.tenantId,'volunteer_qualification'),eq(items.status,'verified'),sql`${items.data}->>'volunteerId'=${choice.candidateId}`,
        sql`${items.data}->>'code'=${code}`,sql`${items.data}->>'adultAttestation'='verified'`,sql`${items.data}->>'from'<=${window.from}`,sql`${items.data}->>'through'>=${window.through}`,
      )).orderBy(asc(items.id)).limit(1);
      if(!covered)throw blocked('No verified adult role proof covers the entire service.');
      proof=covered;candidate=await eligible(tx,who,sources,choice);
      // Do not co-locate one adult in two simultaneous duties within the same service, even if the legacy single-role path permits it.
      const [duplicate]=await tx.select({id:items.id}).from(items).where(and(...churchScope(who.tenantId,'coverage'),inArray(items.status,['assigned','confirmed']),
        sql`${items.data}->>'serviceId'=${service.id}`,sql`${items.data}->>'volunteerId'=${choice.candidateId}`)).limit(1);
      if(duplicate)throw blocked('This adult already has a duty in the same service.');
    }catch(e){if(!(e instanceof Refusal))throw e;reason=e.message;candidate=null;}
    entries.push({choice,sources,proof,candidate,reason});
  }
  for(const e of entries)if(e.candidate&&entries.some(o=>o!==e&&o.candidate&&o.choice.candidateId===e.choice.candidateId&&churchVolunteerWindowsOverlap(o.sources.window,e.sources.window)))
    e.reason='The same selected adult has overlapping duties in this batch. Choose different adults or non-overlapping service windows.';
  const facts={choices:ordered(input.choices),entries:entries.map(e=>({...e.choice,role:e.sources.slot.title,service:e.sources.service.title,campus:e.sources.campus.title,campusId:e.sources.campus.id,zone:String(e.sources.campus.data.timeZone),date:String(e.sources.service.data.date),time:String(e.sources.service.data.time),durationMinutes:e.sources.window.duration/60000,
    name:e.candidate?.roster.title??null,eligible:!e.reason&&!!e.candidate,reason:e.reason}))};
  return {facts,digest:hash([who.tenantId,who.userId,facts,entries.map(e=>[e.sources.campus.version,e.candidate?.digest??null,e.proof])]),entries};
}
const batchEntry=z.object({serviceId:uuid,serviceVersion:version,coverageId:uuid,coverageVersion:version,candidateId:uuid,candidateVersion:version,assignedCoverageVersion:version,receiptId:uuid,role:z.string(),service:z.string(),campus:z.string(),name:z.string()}).strict();
const batchReceiptShape=z.object({requestId:uuid,actorId:uuid,digest:z.string(),commandHash:z.string(),recordedAt:z.string().datetime(),entries:z.array(batchEntry).min(1).max(8)}).strict();
async function viewBatch(tx:Tx,t:string,r:BatchRow){
 const d=batchReceiptShape.parse(JSON.parse(String(r.data.receipt)));
 const current=await tx.select().from(items).where(and(...churchScope(t,'coverage'),inArray(items.id,d.entries.map(x=>x.coverageId))));
 const services=await tx.select({id:items.id,version:items.version,status:items.status}).from(items).where(and(...churchScope(t,'service'),inArray(items.id,d.entries.map(x=>x.serviceId))));
 return {id:r.id,...d,entries:d.entries.map(e=>{const row=current.find(x=>x.id===e.coverageId&&x.data.serviceId===e.serviceId&&x.data.volunteerId===e.candidateId);const source=services.find(x=>x.id===e.serviceId&&x.version===e.serviceVersion&&x.status==='planned');return {...e,currentStatus:source&&row?row.status:'changed-or-unavailable',currentVersion:source&&row?row.version:null};})};
}
async function findBatch(tx:Tx,t:string,req:string){const rows=await tx.select().from(items).where(and(...churchScope(t,batchKind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${req}`)).limit(2);if(rows.length>1)throw stale();return rows[0];}
export async function registerChurchCoverageShortlistRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function actor(request:unknown):Actor{
    const {tenantContext,user}=request as {tenantContext:{tenantId:string;membershipRole:string|null;viaPlatformRole:boolean};user:{id:string}};
    if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id};
  }
  function fail(reply:FastifyReply,error:unknown){
    if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
    if(error instanceof z.ZodError)return reply.code(400).send({error:'Select one exact open role and up to four exact roster entries.'});
    return reply.code(503).send({error:'Coverage could not be verified. No success was recorded; refresh before retrying.'});
  }
  app.post(base+'/suggest',opts,async(request,reply)=>{
    try{
      const who=actor(request),input=exactSlot.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const sources=await basis(tx,who,input),{slot,window}=sources,code=slot.data.qualificationCode;
        // A role with no recorded operational qualification cannot establish
        // verified-adult eligibility through this automatic candidate search.
        if(typeof code!=='string'||!code)throw blocked('Add an explicit operational qualification requirement before requesting verified adult suggestions.');
        const qualified=tx.select({volunteerId:sql<string>`${items.data}->>'volunteerId'`}).from(items).where(and(
          ...churchScope(who.tenantId,'volunteer_qualification'),eq(items.status,'verified'),
          sql`${items.data}->>'code'=${code}`,sql`${items.data}->>'adultAttestation'='verified'`,
          sql`${items.data}->>'from'<=${window.from}`,sql`${items.data}->>'through'>=${window.through}`,
        ));
        const people=await tx.select({id:items.id,version:items.version}).from(items).where(and(
          ...churchScope(who.tenantId,'volunteer'),eq(items.status,'active'),sql`cast(${items.id} as text) in (${qualified})`,
        )).orderBy(asc(items.title),asc(items.id)).limit(101);
        if(people.length>100)throw blocked('More than 100 adults have matching proof. Use the manual comparison for a smaller exact group.');
        const candidates=[];
        let checked=0;
        for(const person of people){
          checked++;
          const candidate={candidateId:person.id,candidateVersion:person.version};
          try{
            const {roster,digest}=await eligible(tx,who,sources,candidate);
            candidates.push({...candidate,name:roster.title,eligible:true,digest});
            if(candidates.length===4)break;
          }catch(error){if(!(error instanceof Refusal))throw error;}
        }
        return {...input,candidates,checked,remaining:people.length-checked};
      });
    }catch(error){return fail(reply,error);}
  });
  app.post(base+'/review',opts,async(request,reply)=>{
    try{
      const who=actor(request),input=shortlist.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const sources=await basis(tx,who,input),candidates=[];
        for(const candidate of input.candidates){
          try {
            const {roster,digest}=await eligible(tx,who,sources,candidate);
            candidates.push({...candidate,name:roster.title,eligible:true,digest});
          }catch(error){
            if(!(error instanceof Refusal))throw error;
            candidates.push({...candidate,eligible:false,reason:error.message});
          }
        }
        return {candidates};
      });
    }catch(error){return fail(reply,error);}
  });
  app.post(base+'/assign',opts,async(request,reply)=>{
    try{
      const who=actor(request),input=confirm.parse(request.body);
      const assignmentReceipt=(receiptId:string,assignedCoverageVersion:number)=>({
        receiptId,state:'recorded-awaiting-volunteer-confirmation',serviceId:input.serviceId,serviceVersion:input.serviceVersion,
        coverageId:input.coverageId,assignedCoverageVersion,candidateId:input.candidateId,
        candidateVersion:input.candidateVersion,reviewDigest:input.digest,
      });
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const known=await tx.select({id:items.id,data:items.data,createdByUserId:items.createdByUserId}).from(items).where(and(
          ...churchScope(who.tenantId,'coverage_receipt'),eq(items.status,'recorded'),
          sql`${items.data}->>'reviewDigest' = ${input.digest}`,
        )).limit(2);
        if(known.length){
          const prior=known[0];
          if(known.length!==1||prior.createdByUserId!==who.userId||prior.data.coverageId!==input.coverageId||
            prior.data.version!==input.coverageVersion+1||prior.data.serviceId!==input.serviceId||prior.data.serviceVersion!==input.serviceVersion||
            prior.data.replacementVolunteerId!==input.candidateId||prior.data.candidateVersion!==input.candidateVersion)throw stale();
          return assignmentReceipt(prior.id,input.coverageVersion+1);
        }
        const sources=await basis(tx,who,input),{slot,service,instant}=sources;
        const {roster,next,digest}=await eligible(tx,who,sources,input);
        if(digest!==input.digest||Date.now()>=instant)throw stale();
        const at=new Date();
        const [updated]=await tx.update(items).set({status:'assigned',data:next.data,updatedAt:at,version:slot.version+1}).where(and(
          ...churchScope(who.tenantId,'coverage'),eq(items.id,slot.id),eq(items.status,'open'),eq(items.version,slot.version),
        )).returning({version:items.version});
        if(!updated)throw stale();
        const [receipt]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,itemType:'industry_v1:coverage_receipt',
          title:slot.title,createdByUserId:who.userId,status:'recorded',data:{coverageId:slot.id,serviceId:service.id,serviceVersion:service.version,
            fromStatus:'open',toStatus:'assigned',previous:'',replacement:roster.title,previousVolunteerId:null,replacementVolunteerId:roster.id,
            version:updated.version,source:'reviewed-staffing-shortlist',candidateVersion:roster.version,adultRosterAttested:true,reviewDigest:digest},
        }).returning({id:items.id});
        await tx.insert(activityFeed).values({tenantId:who.tenantId,userId:who.userId,action:'church_coverage_shortlist_assigned',
          entityType:slot.itemType,entityId:slot.id,metadata:{moduleSlug:slug,version:updated.version}});
        return assignmentReceipt(receipt.id,updated.version);
      });
    }catch(error){return fail(reply,error);}
  });
  function batchActor(req:unknown){const r=req as {authTokenFingerprint?:string;tenantContext:{status?:string}};if(!r.authTokenFingerprint||r.tenantContext.status!=='active')throw missing();return actor(req);}
  app.post(base+'/batch/review',opts,async(req,reply)=>{try{const who=batchActor(req),d=batchDraft.parse(req.body);return await db.transaction(async tx=>{await lock(tx,who.tenantId);const v=await reconcile(tx,who,d);return {review:{...v.facts,digest:v.digest}};});}catch(e){return fail(reply,e);}});
  app.post(base+'/batch/assign',opts,async(req,reply)=>{try{const who=batchActor(req),p=batchCommand.parse(req.body);return await db.transaction(async tx=>{
    await lock(tx,who.tenantId);
    const cmdHash=hash([ordered(p.choices),[...p.selectedCoverageIds].sort()]);const prior=await findBatch(tx,who.tenantId,p.requestId);
    if(prior){const saved=await viewBatch(tx,who.tenantId,prior);if(saved.actorId!==who.userId||saved.digest!==p.digest||saved.commandHash!==cmdHash)throw stale();return {receipt:saved};}
    const checked=await reconcile(tx,who,{choices:p.choices});if(checked.digest!==p.digest)throw stale();
    const chosen=checked.entries.filter(e=>p.selectedCoverageIds.includes(e.choice.coverageId));
    if(chosen.length!==p.selectedCoverageIds.length||chosen.some(e=>!e.candidate||e.reason||Date.now()>=e.sources.instant))throw stale();
    const entries=[];
    for(const e of chosen){const {slot,service,campus}=e.sources,{roster,next,digest}=e.candidate!;
      // Native eligibility is checked again after any earlier batch assignment and under the same scheduling lock.
      await eligible(tx,who,e.sources,e.choice);
      const [updated]=await tx.update(items).set({status:'assigned',data:next.data,updatedAt:new Date(),version:slot.version+1}).where(and(...churchScope(who.tenantId,'coverage'),eq(items.id,slot.id),eq(items.status,'open'),eq(items.version,slot.version))).returning({version:items.version});
      if(!updated)throw stale();
      const [receipt]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,itemType:'industry_v1:coverage_receipt',title:slot.title,createdByUserId:who.userId,status:'recorded',data:{coverageId:slot.id,serviceId:service.id,serviceVersion:service.version,fromStatus:'open',toStatus:'assigned',previous:'',replacement:roster.title,previousVolunteerId:null,replacementVolunteerId:roster.id,version:updated.version,source:'reviewed-staffing-shortlist',candidateVersion:roster.version,adultRosterAttested:true,reviewDigest:hash([p.requestId,digest])}}).returning({id:items.id});
      await tx.insert(activityFeed).values({tenantId:who.tenantId,userId:who.userId,action:'church_coverage_shortlist_assigned',entityType:slot.itemType,entityId:slot.id,metadata:{moduleSlug:slug,version:updated.version}});
      entries.push({...e.choice,assignedCoverageVersion:updated.version,receiptId:receipt.id,role:slot.title,service:service.title,campus:campus.title,name:roster.title});
    }
    const d=batchReceiptShape.parse({requestId:p.requestId,actorId:who.userId,digest:p.digest,commandHash:cmdHash,recordedAt:new Date().toISOString(),entries});
    const [saved]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,itemType:'industry_v1:'+batchKind,title:'Reviewed multi-campus coverage reconciliation',createdByUserId:who.userId,status:'recorded',data:{requestId:p.requestId,receipt:JSON.stringify(d)}}).returning();
    return {receipt:await viewBatch(tx,who.tenantId,saved)};
  });}catch(e){return fail(reply,e);}});
  app.get(base+'/batch/receipt/:requestId',opts,async(req,reply)=>{try{const who=batchActor(req),p=z.object({requestId:uuid}).parse(req.params);return await db.transaction(async tx=>{const r=await findBatch(tx,who.tenantId,p.requestId);if(!r)throw missing();return {receipt:await viewBatch(tx,who.tenantId,r)};});}catch(e){return fail(reply,e);}});
  app.get(base+'/batch/history',opts,async(req,reply)=>{try{const who=batchActor(req);return await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...churchScope(who.tenantId,batchKind),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(r=>viewBatch(tx,who.tenantId,r))),truncated:rows.length>20};});}catch(e){return fail(reply,e);}});

}
