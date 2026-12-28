import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,desc,eq,inArray,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed,moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchCivilClock,churchCivilWeekday,countChurchCivilInstants } from '../lib/industry/church-campus-civil.js';
import { churchCivilInstants } from '@operatoros/sdk/church-campus-civil';
import { churchContract } from '../lib/industry/church.js';
import { activeSeriesVersion,campusField,campusScope,campusSeries,materializedOccurrence,enforceChurchCampusSchedule,type CampusTx } from '../lib/industry/church-campus-schedule.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/campus-schedule';
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
});
const review=z.object({seriesId:z.string().uuid(),date}).strict();
const batchDraft=z.object({seriesIds:z.array(z.string().uuid()).min(1).max(6).refine(v=>new Set(v).size===v.length),from:date,through:date}).strict().refine(v=>{const span=(Date.parse(v.through)-Date.parse(v.from))/86400000;return span>=0&&span<28;});
const selectedOccurrence=z.object({seriesId:z.string().uuid(),date}).strict();
const batchConfirm=z.object({seriesIds:z.array(z.string().uuid()).min(1).max(6).refine(v=>new Set(v).size===v.length),from:date,through:date,requestId:z.string().uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),selected:z.array(selectedOccurrence).min(1).max(24).refine(v=>new Set(v.map(o=>o.seriesId+':'+o.date)).size===v.length),confirmed:z.literal(true)}).strict();
const batchKind='church_campus_batch_receipt';
const confirm=review.extend({digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Actor={tenantId:string;userId:string};
type Selection=z.infer<typeof review>;
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No active campus series matches this request.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required series date and review reference.'});
  throw e;
}
const lock=(tx:CampusTx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
async function proposal(tx:CampusTx,actor:Actor,input:Selection) {
  const {series,campus}=await campusSeries(tx,actor.tenantId,input.seriesId,missing);
  const timeZone=String(campus.data.timeZone),today=churchCivilClock(Date.now(),timeZone).date;
  if(input.date<today)throw conflict('The date is already past in this campus time zone.');
  const version=await activeSeriesVersion(tx,actor.tenantId,series.id,input.date);
  if(!version||Number(version.data.weeklyDay)!==churchCivilWeekday(input.date))
    throw conflict('The effective series version does not schedule this date.');
  if(await materializedOccurrence(tx,actor.tenantId,series.id,input.date))
    throw conflict('This exact series date already has a saved service. No duplicate was created.');
  const [exception]=await tx.select().from(items).where(and(...campusScope(actor.tenantId,'church_series_exception'),
    eq(items.status,'recorded'),eq(campusField('seriesId'),series.id),eq(campusField('date'),input.date))).limit(1);
  if(exception?.data.mode==='skip')throw conflict('A one-date exception skips this occurrence.');
  const time=String(exception?.data.time||version.data.time),location=String(exception?.data.location||version.data.location);
  const instants=countChurchCivilInstants(input.date,time,timeZone);
  if(instants!==1)throw conflict(instants===0?'That local time does not exist on this campus date. Use a one-date time override.':
    'That local time occurs twice on this campus date. Use a one-date time override.');
  const result={campusId:campus.id,campus:campus.title,timeZone,seriesId:series.id,versionId:version.id,versionEffectiveFrom:version.data.effectiveFrom,
    exceptionId:exception?.id??null,date:input.date,time,location,durationMinutes:String(version.data.durationMinutes??''),title:String(version.data.serviceName)};
  return {...result,digest:createHash('sha256').update(JSON.stringify([result,series.version,campus.version,version.version,exception?.version??null])).digest('hex')};
}
type Resolved=Awaited<ReturnType<typeof proposal>>;
type BatchDraft=z.infer<typeof batchDraft>;
const pairKey=(o:{seriesId:string;date:string})=>o.seriesId+':'+o.date;
const sorted=(v:readonly string[])=>[...v].sort();
async function materializeReviewed(tx:CampusTx,actor:Actor,resolved:Resolved){
 const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
  itemType:'industry_v1:service',title:resolved.title,status:'planned',data:{date:resolved.date,time:resolved.time,location:resolved.location,handoff:'',...(resolved.durationMinutes?{durationMinutes:resolved.durationMinutes}:{}),recurringCampusId:resolved.campusId,recurringSeriesId:resolved.seriesId,recurringVersionId:resolved.versionId,recurringDate:resolved.date}}).returning();
 await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_campus_service_materialized',entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,seriesId:resolved.seriesId,versionId:resolved.versionId}});
 return {serviceId:saved.id,date:resolved.date,time:resolved.time,campusId:resolved.campusId,seriesId:resolved.seriesId,versionId:resolved.versionId,exceptionId:resolved.exceptionId,digest:resolved.digest};
}
async function batchReview(tx:CampusTx,actor:Actor,input:BatchDraft){
 const seriesIds=sorted(input.seriesIds),occurrences:{seriesId:string;date:string;campusId:string;campus:string;seriesTitle:string;timeZone:string;reason:string|null;review:Resolved|null;existingServiceId:string|null}[]=[];
 for(const seriesId of seriesIds){
  const {series,campus}=await campusSeries(tx,actor.tenantId,seriesId,missing);
  const versions=await tx.select().from(items).where(and(...campusScope(actor.tenantId,'church_series_version'),eq(campusField('seriesId'),seriesId),sql`${campusField('effectiveFrom')}<=${input.through}`)).orderBy(desc(campusField('effectiveFrom')),desc(items.id)).limit(101);
  if(versions.length>100)throw conflict('Too many series versions to verify the range. Review this series individually.');
  for(let stamp=Date.parse(input.from),end=Date.parse(input.through);stamp<=end;stamp+=86400000){
   const d=new Date(stamp).toISOString().slice(0,10),v=versions.find(x=>String(x.data.effectiveFrom)<=d);
   if(!v||Number(v.data.weeklyDay)!==churchCivilWeekday(d))continue;
   const facts={seriesId,date:d,campusId:campus.id,campus:campus.title,seriesTitle:series.title,timeZone:String(campus.data.timeZone)};
   const existing=await materializedOccurrence(tx,actor.tenantId,seriesId,d);
   if(existing){occurrences.push({...facts,reason:'Already materialized; retained unchanged.',review:null,existingServiceId:existing.id});continue;}
   try{const checked=await proposal(tx,actor,{seriesId,date:d});occurrences.push({...facts,reason:null,review:checked,existingServiceId:null});}
   catch(e){if(e instanceof Refusal&&e.status===409)occurrences.push({...facts,reason:e.message,review:null,existingServiceId:null});else throw e;}
  }
 }
 const facts={seriesIds,from:input.from,through:input.through,occurrences:occurrences.sort((a,b)=>a.date.localeCompare(b.date)||a.seriesId.localeCompare(b.seriesId))};
 return {...facts,digest:createHash('sha256').update(JSON.stringify([actor.tenantId,actor.userId,facts])).digest('hex')};
}
const storedBatch=z.object({requestId:z.string().uuid(),actorId:z.string().uuid(),digest:z.string(),seriesIds:z.array(z.string().uuid()),from:date,through:date,recordedAt:z.string().datetime(),entries:z.array(z.object({serviceId:z.string().uuid(),seriesId:z.string().uuid(),campusId:z.string().uuid(),versionId:z.string().uuid(),exceptionId:z.string().uuid().nullable(),date,time:z.string(),digest:z.string(),title:z.string(),campus:z.string(),timeZone:z.string()}).strict()).min(1).max(24)}).strict();
type BatchRow=typeof items.$inferSelect;
async function batchReceipt(tx:CampusTx,t:string,r:BatchRow){
 const d=storedBatch.parse(JSON.parse(String(r.data.receipt)));
 const current=await tx.select({id:items.id,status:items.status,version:items.version,data:items.data}).from(items).where(and(...campusScope(t,'service'),inArray(items.id,d.entries.map(e=>e.serviceId))));
 return {id:r.id,...d,entries:d.entries.map(e=>{const c=current.find(row=>row.id===e.serviceId&&row.data.recurringSeriesId===e.seriesId&&row.data.recurringDate===e.date&&row.data.recurringVersionId===e.versionId);return {...e,currentStatus:c?.status??'unavailable',currentVersion:c?.version??null};})};
}
async function findBatch(tx:CampusTx,t:string,requestId:string){const rows=await tx.select().from(items).where(and(...campusScope(t,batchKind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length>1)throw conflict('Batch receipt reference is ambiguous. Contact the coordinator.');return rows[0];}
const closureKind='church_campus_closure_receipt';
const storedClosure=z.object({requestId:z.string().uuid(),actorId:z.string().uuid(),digest:z.string(),seriesIds:z.array(z.string().uuid()),from:date,through:date,recordedAt:z.string().datetime(),entries:z.array(z.object({exceptionId:z.string().uuid(),seriesId:z.string().uuid(),campusId:z.string().uuid(),versionId:z.string().uuid(),date,time:z.string(),digest:z.string(),title:z.string(),campus:z.string(),timeZone:z.string()}).strict()).min(1).max(24)}).strict();
async function closureReceipt(tx:CampusTx,t:string,r:BatchRow){
 const d=storedClosure.parse(JSON.parse(String(r.data.receipt)));
 const current=await tx.select({id:items.id,status:items.status,data:items.data}).from(items).where(and(...campusScope(t,'church_series_exception'),inArray(items.id,d.entries.map(e=>e.exceptionId))));
 return {id:r.id,...d,entries:d.entries.map(e=>{const row=current.find(row=>row.id===e.exceptionId&&row.data.seriesId===e.seriesId&&row.data.date===e.date&&row.data.mode==='skip');return {...e,currentStatus:row?.status??'unavailable'};})};
}
async function findClosure(tx:CampusTx,t:string,requestId:string){
 const rows=await tx.select().from(items).where(and(...campusScope(t,closureKind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
 if(rows.length>1)throw conflict('Closure receipt reference is ambiguous. Contact the coordinator.');
 return rows[0];
}
const overrideKind='church_campus_override_batch_receipt';
const overrideChoice=review.extend({time:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),location:z.string().trim().min(1).max(120)}).strict();
const overrideDraft=z.object({choices:z.array(overrideChoice).min(1).max(12).refine(rows=>new Set(rows.map(pairKey)).size===rows.length)}).strict();
const overrideCommand=overrideDraft.extend({requestId:z.string().uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict();
const overrideHash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
async function reviewOverrides(tx:CampusTx,actor:Actor,input:z.infer<typeof overrideDraft>){
 const entries=[];
 for(const choice of [...input.choices].sort((a,b)=>pairKey(a).localeCompare(pairKey(b)))){
  const {series,campus}=await campusSeries(tx,actor.tenantId,choice.seriesId,missing);
  const version=await activeSeriesVersion(tx,actor.tenantId,choice.seriesId,choice.date);
  if(!version||Number(version.data.weeklyDay)!==churchCivilWeekday(choice.date))throw conflict('This date is not scheduled by its effective version.');
  if(await materializedOccurrence(tx,actor.tenantId,choice.seriesId,choice.date))throw conflict('A selected date already has a saved service. Change that service through its own reviewed workflow.');
  const existing=await tx.select({id:items.id}).from(items).where(and(...campusScope(actor.tenantId,'church_series_exception'),
    eq(items.status,'recorded'),eq(campusField('seriesId'),choice.seriesId),eq(campusField('date'),choice.date))).limit(1);
  if(existing.length)throw conflict('An existing one-date exception must be withdrawn separately before a replacement.');
  const timeZone=String(campus.data.timeZone),instants=churchCivilInstants(choice.date,choice.time,timeZone);
  if(instants.length!==1||instants[0]<=Date.now())throw conflict('Each replacement must be a unique future campus-local time; choose another time on a daylight-saving transition.');
  if(choice.time===version.data.time&&choice.location===version.data.location)throw conflict('Choose an actual time or location change.');
  const data=churchContract.church_series_exception.parse({seriesId:choice.seriesId,date:choice.date,mode:'override',time:choice.time,location:choice.location});
  churchContract.church_series_exception.validateState({status:'recorded',data},undefined);
  await enforceChurchCampusSchedule({tx,tenantId:actor.tenantId,slug,kind:'church_series_exception',next:{status:'recorded',data},badState:conflict,notFound:missing});
  entries.push({choice,data,series,campus,version,facts:{...choice,campus:campus.title,campusId:campus.id,timeZone,seriesTitle:series.title,
    title:String(version.data.serviceName),priorTime:String(version.data.time),priorLocation:String(version.data.location),
    priorClockInstants:countChurchCivilInstants(choice.date,String(version.data.time),timeZone),
    durationMinutes:String(version.data.durationMinutes??''),versionId:version.id}});
 }
 const facts={entries:entries.map(e=>e.facts)};
 return {...facts,digest:overrideHash([actor.tenantId,actor.userId,facts,entries.map(e=>[e.series.version,e.campus.version,e.version.version])]),exact:entries};
}
export async function registerChurchCampusScheduleRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown) {
    if(!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager must review campus service planning.');
  }
  app.post(base+'/preview',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),input=review.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        return {review:await proposal(tx,actor,input)};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/materialize',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),input=confirm.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const resolved=await proposal(tx,actor,input);
        if(resolved.digest!==input.digest)throw conflict('The series or one-date exception changed. Review this date again.');
        return await materializeReviewed(tx,actor,resolved);
      });
    }catch(e){return fail(reply,e);}
  });
  // Native multi-campus manager workflow. No platform-role-only operations.
  function batchActor(req:unknown){manager(req);const a=req as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;status:string;membershipRole?:string};authTokenFingerprint?:string};if(!a.authTokenFingerprint||a.tenantContext.viaPlatformRole||a.tenantContext.status!=='active'||!['owner','admin','member'].includes(a.tenantContext.membershipRole??''))throw missing();return auth(req);}
  app.post(base+'/batch/review',opts,async(req,reply)=>{try{const actor=batchActor(req),input=batchDraft.parse(req.body);return await db.transaction(async tx=>{await lock(tx,actor.tenantId);return {review:await batchReview(tx,actor,input)};});}catch(e){return fail(reply,e);}});
  app.post(base+'/batch/confirm',opts,async(req,reply)=>{try{const actor=batchActor(req),input=batchConfirm.parse(req.body),d=batchDraft.parse({seriesIds:input.seriesIds,from:input.from,through:input.through});return await db.transaction(async tx=>{await lock(tx,actor.tenantId);
   const prior=await findBatch(tx,actor.tenantId,input.requestId);if(prior){const saved=await batchReceipt(tx,actor.tenantId,prior);if(saved.actorId!==actor.userId||saved.digest!==input.digest||saved.from!==d.from||saved.through!==d.through||saved.seriesIds.join()!==sorted(d.seriesIds).join()||sorted(saved.entries.map(pairKey)).join()!==sorted(input.selected.map(pairKey)).join())throw conflict('This batch reference was already used for a different exact review.');return {receipt:saved};}
   if(await findClosure(tx,actor.tenantId,input.requestId))throw conflict('This request reference belongs to a closure batch.');
   const checked=await batchReview(tx,actor,d);if(checked.digest!==input.digest)throw conflict('The campus, series, exception or existing service changed. Review all dates again. No services were created.');
   const keys=new Set(input.selected.map(pairKey)),chosen=checked.occurrences.filter(o=>keys.has(pairKey(o)));
   if(chosen.length!==input.selected.length||chosen.some(o=>!o.review||o.reason))throw conflict('Only exact available reviewed occurrences may be created.');
   const entries=[];for(const o of chosen){const v=o.review!;entries.push({...await materializeReviewed(tx,actor,v),title:v.title,campus:v.campus,timeZone:v.timeZone});}
   const savedData=storedBatch.parse({requestId:input.requestId,actorId:actor.userId,digest:input.digest,seriesIds:checked.seriesIds,from:d.from,through:d.through,recordedAt:new Date().toISOString(),entries});
   const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:'industry_v1:'+batchKind,title:'Reviewed multi-campus service batch',createdByUserId:actor.userId,status:'recorded',data:{requestId:input.requestId,receipt:JSON.stringify(savedData)}}).returning();
   return {receipt:await batchReceipt(tx,actor.tenantId,row)};
  });}catch(e){return fail(reply,e);}});
  app.get(base+'/batch/receipt/:requestId',opts,async(req,reply)=>{try{const actor=batchActor(req),p=z.object({requestId:z.string().uuid()}).parse(req.params);return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const row=await findBatch(tx,actor.tenantId,p.requestId);if(!row)throw missing();return {receipt:await batchReceipt(tx,actor.tenantId,row)};});}catch(e){return fail(reply,e);}});
  app.get(base+'/batch/history',opts,async(req,reply)=>{try{const actor=batchActor(req);return await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...campusScope(actor.tenantId,batchKind),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(row=>batchReceipt(tx,actor.tenantId,row))),truncated:rows.length>20};});}catch(e){return fail(reply,e);}});

  // Explicit closure action: all selected occurrences become normal one-date skip exceptions together.
  // Existing overrides, previously materialized services and unavailable dates are never changed.
  app.post(base+'/batch/closure/confirm',opts,async(req,reply)=>{try{
   const actor=batchActor(req),input=batchConfirm.parse(req.body),d=batchDraft.parse({seriesIds:input.seriesIds,from:input.from,through:input.through});
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);
    const prior=await findClosure(tx,actor.tenantId,input.requestId);
    if(prior){const saved=await closureReceipt(tx,actor.tenantId,prior);
     if(saved.actorId!==actor.userId||saved.digest!==input.digest||saved.from!==d.from||saved.through!==d.through||saved.seriesIds.join()!==sorted(d.seriesIds).join()||sorted(saved.entries.map(pairKey)).join()!==sorted(input.selected.map(pairKey)).join())throw conflict('This closure reference was already used for a different exact review.');
     return {receipt:saved};
    }
    if(await findBatch(tx,actor.tenantId,input.requestId))throw conflict('This request reference belongs to a service creation batch.');
    const checked=await batchReview(tx,actor,d);
    if(checked.digest!==input.digest)throw conflict('Schedule evidence changed. Review the closure dates again. No exceptions were created.');
    const keys=new Set(input.selected.map(pairKey)),chosen=checked.occurrences.filter(o=>keys.has(pairKey(o)));
    if(chosen.length!==input.selected.length||chosen.some(o=>!o.review||o.reason||o.review.exceptionId))throw conflict('Only reviewed ordinary unmaterialized occurrences without an existing exception may be skipped.');
    const entries=[];
    for(const o of chosen){const v=o.review!;
     const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:'industry_v1:church_series_exception',title:'Reviewed campus closure',status:'recorded',data:{seriesId:v.seriesId,date:v.date,mode:'skip',time:'',location:''}}).returning();
     await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_campus_closure_recorded',entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,seriesId:v.seriesId,versionId:v.versionId}});
     entries.push({exceptionId:saved.id,seriesId:v.seriesId,campusId:v.campusId,versionId:v.versionId,date:v.date,time:v.time,digest:v.digest,title:v.title,campus:v.campus,timeZone:v.timeZone});
    }
    const savedData=storedClosure.parse({requestId:input.requestId,actorId:actor.userId,digest:input.digest,seriesIds:checked.seriesIds,from:d.from,through:d.through,recordedAt:new Date().toISOString(),entries});
    const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:'industry_v1:'+closureKind,title:'Reviewed multi-campus closure batch',createdByUserId:actor.userId,status:'recorded',data:{requestId:input.requestId,receipt:JSON.stringify(savedData)}}).returning();
    return {receipt:await closureReceipt(tx,actor.tenantId,row)};
   });
  }catch(e){return fail(reply,e);}});
  app.get(base+'/batch/closure/receipt/:requestId',opts,async(req,reply)=>{try{const actor=batchActor(req),p=z.object({requestId:z.string().uuid()}).parse(req.params);return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const row=await findClosure(tx,actor.tenantId,p.requestId);if(!row)throw missing();return {receipt:await closureReceipt(tx,actor.tenantId,row)};});}catch(e){return fail(reply,e);}});
  app.post(base+'/batch/override/review',opts,async(req,reply)=>{try{
   const actor=batchActor(req),input=overrideDraft.parse(req.body);
   return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const {entries,digest}=await reviewOverrides(tx,actor,input);return {entries,digest};});
  }catch(e){return fail(reply,e);}});
  app.post(base+'/batch/override/confirm',opts,async(req,reply)=>{try{
   const actor=batchActor(req),input=overrideCommand.parse(req.body),fingerprint=overrideHash({...input,choices:[...input.choices].sort((a,b)=>pairKey(a).localeCompare(pairKey(b)))});
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);
    const [prior]=await tx.select().from(items).where(and(...campusScope(actor.tenantId,overrideKind),eq(items.createdByUserId,actor.userId),
      sql`${items.data}->>'requestId'=${input.requestId}`)).limit(1);
    if(prior){if(prior.data.fingerprint!==fingerprint)throw conflict('This exact override reference was already used.');return {receiptId:prior.id,requestId:input.requestId,digest:input.digest,entries:JSON.parse(String(prior.data.entries))};}
    const checked=await reviewOverrides(tx,actor,{choices:input.choices});
    if(checked.digest!==input.digest)throw conflict('The exact campus schedule changed. Reopen the review.');
    const entries=[];
    for(const e of checked.exact){
     const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
      itemType:'industry_v1:church_series_exception',title:'Reviewed one-date campus override',status:'recorded',data:e.data}).returning({id:items.id});
     entries.push({...e.facts,exceptionId:saved.id});
     await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_campus_override_recorded',
      entityType:'industry_v1:church_series_exception',entityId:saved.id,metadata:{moduleSlug:slug,seriesId:e.series.id,versionId:e.version.id}});
    }
    const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
      itemType:'industry_v1:'+overrideKind,title:'Reviewed multi-campus one-date overrides',status:'recorded',
      data:{requestId:input.requestId,fingerprint,digest:input.digest,entries:JSON.stringify(entries)}}).returning({id:items.id});
    return {receiptId:receipt.id,requestId:input.requestId,digest:input.digest,entries};
   });
  }catch(e){return fail(reply,e);}});
  app.get(base+'/batch/closure/history',opts,async(req,reply)=>{try{const actor=batchActor(req);return await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...campusScope(actor.tenantId,closureKind),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(row=>closureReceipt(tx,actor.tenantId,row))),truncated:rows.length>20};});}catch(e){return fail(reply,e);}});

}
