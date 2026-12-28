import type {FastifyInstance,FastifyReply} from 'fastify';
import {createHash} from 'node:crypto';
import {and,desc,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {churchScope} from '../lib/industry/church-service-handoff.js';
import {churchContract} from '../lib/industry/church.js';
import {enforceChurchResourceReservation} from '../lib/industry/church-resource-reservations.js';
import {churchResourceWindow,churchResourceWindowsOverlap} from '@operatoros/sdk/church-resource-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/resource-series',kind='church_resource_series_receipt';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v);
const draft=z.object({sourceId:id,sourceVersion:version,firstDate:day,intervalWeeks:z.number().int().min(1).max(4),count:z.number().int().min(2).max(12)}).strict();
const confirm=draft.extend({requestId:id,digest,dates:z.array(day).min(1).max(12).refine(v=>new Set(v).size===v.length),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Row['data'];
type Actor={tenantId:string;userId:string};type Draft=z.infer<typeof draft>;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No authorized resource booking series is available.');
const invalid=(message:string)=>new Refusal(409,message);
const stale=()=>invalid('The source or an occurrence changed. Review the dates again. No new requests were created.');
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const lock=(tx:Tx,t:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);
async function row(tx:Tx,t:string,k:string,key:string){return (await tx.select().from(items).where(and(...churchScope(t,k),eq(items.id,key))).limit(1))[0];}
function shiftedDay(date:string,days:number){const stamp=new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);return day.parse(stamp);}
const viewWindow=(d:Data)=>({date:String(d.date),setupStart:String(d.setupStart),useDate:String(d.useDate||d.date),useStart:String(d.useStart),useEndDate:String(d.useEndDate||d.date),useEnd:String(d.useEnd),resetDate:String(d.resetDate||d.date),resetEnd:String(d.resetEnd)});
function shift(source:Data,date:string){
 const delta=(Date.parse(date+'T00:00:00Z')-Date.parse(String(source.date)+'T00:00:00Z'))/86400000;
 const original=viewWindow(source);
 // Deliberately do not copy a prior source service ID/version into a different date.
 return churchContract.resource_reservation.parse({resourceId:source.resourceId,date,setupStart:source.setupStart,useStart:source.useStart,useEnd:source.useEnd,resetEnd:source.resetEnd,
  useDate:shiftedDay(original.useDate,delta),useEndDate:shiftedDay(original.useEndDate,delta),resetDate:shiftedDay(original.resetDate,delta)});
}
async function review(tx:Tx,actor:Actor,input:Draft){
 const t=actor.tenantId,source=await row(tx,t,'resource_reservation',input.sourceId);
 if(!source)throw missing();if(source.version!==input.sourceVersion||!['requested','approved','completed'].includes(source.status))throw stale();
 const resource=await row(tx,t,'church_resource',String(source.data.resourceId));
 if(!resource||resource.status!=='active'||typeof resource.data.campusId!=='string'||typeof resource.data.campusTimeZone!=='string')throw invalid('Choose an active room or equipment item with a verified campus clock.');
 const campus=await row(tx,t,'church_campus',resource.data.campusId),zone=resource.data.campusTimeZone;
 if(!campus||campus.status!=='active'||campus.data.timeZone!==zone)throw stale();
 const original=churchContract.resource_reservation.parse(source.data),originalWindow=churchResourceWindow(original,zone);
 const candidates=[];
 for(let i=0;i<input.count;i++){
  const date=shiftedDay(input.firstDate,i*input.intervalWeeks*7),candidate=shift(original,date);
  let reason:string|null=null,overlappingPending:string|null=null;
  try{
   if(date===String(source.data.date))throw invalid('This is the original booking date.');
   churchContract.resource_reservation.validateState({status:'requested',data:candidate},undefined);
   const window=churchResourceWindow(candidate,zone);
   if(window.setup<=Date.now())throw invalid('The setup must still be in the future.');
   if([window.useStart-window.setup,window.useEnd-window.setup,window.reset-window.setup].some((v,i)=>v!==[originalWindow.useStart-originalWindow.setup,originalWindow.useEnd-originalWindow.setup,originalWindow.reset-originalWindow.setup][i]))throw invalid('This date changes the elapsed phase durations across a clock transition.');
   // Evaluate the same native approval policy without granting approval.
   await enforceChurchResourceReservation({tx,tenantId:t,slug,kind:'resource_reservation',next:{status:'approved',data:candidate},canManage:true,badState:invalid,notFound:missing,managerRequired:missing});
   const pending=await tx.select({id:items.id,data:items.data}).from(items).where(and(...churchScope(t,'resource_reservation'),inArray(items.status,['requested']),sql`${items.data}->>'resourceId'=${resource.id}`,
    sql`${items.data}->>'date'<=${window.resetDate}`,sql`coalesce(${items.data}->>'resetDate',${items.data}->>'date')>=${window.date}`)).limit(1001);
   if(pending.length>1000)throw invalid('Too many pending requests to review this date.');
   for(const existing of pending){if(churchResourceWindowsOverlap(window,churchResourceWindow(existing.data,zone))){overlappingPending=existing.id;throw invalid('A competing pending request already overlaps this window. Review it first; pending requests are not holds.');}}
  }catch(e){if(e instanceof Refusal&&e.status===409)reason=e.message;else if(e instanceof Refusal)throw e;else reason='The exact campus-local phase times could not be verified (including daylight-saving gaps or ambiguity).';}
  candidates.push({date,window:viewWindow(candidate),reason,overlappingPending,candidate});
 }
 const facts={...input,title:source.title,resourceId:resource.id,resourceVersion:resource.version,resource:resource.title,campusId:campus.id,campusVersion:campus.version,campus:campus.title,zone,sourceLinked:!!source.data.serviceId,
  occurrences:candidates.map(({candidate:_,...entry})=>entry)};
 return {facts,digest:hash([t,actor.userId,facts]),candidates};
}
const entry=z.object({date:day,id,createdVersion:z.literal(1)}).strict();
const receiptShape=z.object({requestId:id,sourceId:id,sourceVersion:version,digest,actorId:id,recordedAt:z.string().datetime(),firstDate:day,intervalWeeks:z.number().int(),count:z.number().int(),resourceId:id,campusId:id,zone:z.string(),title:z.string(),entries:z.array(entry).min(1).max(12)}).strict();
async function receiptView(tx:Tx,t:string,r:Row){
 const d=receiptShape.parse(JSON.parse(String(r.data.receipt)));
 const current=await tx.select({id:items.id,status:items.status,version:items.version,data:items.data}).from(items).where(and(...churchScope(t,'resource_reservation'),inArray(items.id,d.entries.map(e=>e.id))));
 return {id:r.id,...d,entries:d.entries.map(e=>{const c=current.find(s=>s.id===e.id);return {...e,currentStatus:c?.data.resourceId===d.resourceId&&c.data.date===e.date?c.status:'unavailable',currentVersion:c?.data.resourceId===d.resourceId&&c.data.date===e.date?c.version:null};})};
}
async function findReceipt(tx:Tx,t:string,req:string){const rows=await tx.select().from(items).where(and(...churchScope(t,kind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${req}`)).limit(2);if(rows.length>1)throw stale();return rows[0];}
export function registerChurchResourceSeriesRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:8192};
 function manager(req:unknown):Actor{const {tenantContext,user,authTokenFingerprint}=req as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string|null;status:string};user:{id:string};authTokenFingerprint?:string};if(!authTokenFingerprint||!hasManagerAccess(req)||tenantContext.viaPlatformRole||tenantContext.status!=='active'||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();return {tenantId:tenantContext.tenantId,userId:user.id};}
 function fail(r:FastifyReply,e:unknown){if(e instanceof Refusal)return r.code(e.status).send({error:e.message});if(e instanceof z.ZodError)return r.code(400).send({error:'Review between 2 and 12 exact dates with a valid weekly interval.'});return r.code(503).send({error:'Series result unconfirmed. Reopen the original receipt before retrying.'});}
 app.post(base+'/review',opts,async(req,r)=>{try{const a=manager(req),d=draft.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const v=await review(tx,a,d);return {review:{...v.facts,digest:v.digest}};});}catch(e){return fail(r,e);}});
 app.post(base+'/confirm',opts,async(req,r)=>{try{const a=manager(req),p=confirm.parse(req.body);const result=await db.transaction(async tx=>{await lock(tx,a.tenantId);
  const prior=await findReceipt(tx,a.tenantId,p.requestId);if(prior){const saved=await receiptView(tx,a.tenantId,prior);if(saved.actorId!==a.userId||saved.sourceId!==p.sourceId||saved.sourceVersion!==p.sourceVersion||saved.digest!==p.digest||saved.firstDate!==p.firstDate||saved.intervalWeeks!==p.intervalWeeks||saved.count!==p.count||saved.entries.map(e=>e.date).sort().join()!==[...p.dates].sort().join())throw stale();return {created:false,receipt:saved};}
  const input=draft.parse({sourceId:p.sourceId,sourceVersion:p.sourceVersion,firstDate:p.firstDate,intervalWeeks:p.intervalWeeks,count:p.count}),v=await review(tx,a,input);
  if(v.digest!==p.digest)throw stale();const chosen=v.candidates.filter(c=>p.dates.includes(c.date));if(chosen.length!==p.dates.length||chosen.some(c=>c.reason))throw stale();
  const entries=[];for(const c of chosen){const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:resource_reservation',title:v.facts.title,status:'requested',data:c.candidate,createdByUserId:a.userId}).returning({id:items.id});entries.push({date:c.date,id:saved.id,createdVersion:1 as const});}
  const d=receiptShape.parse({requestId:p.requestId,sourceId:p.sourceId,sourceVersion:p.sourceVersion,digest:p.digest,actorId:a.userId,recordedAt:new Date().toISOString(),firstDate:p.firstDate,intervalWeeks:p.intervalWeeks,count:p.count,resourceId:v.facts.resourceId,campusId:v.facts.campusId,zone:v.facts.zone,title:v.facts.title,entries});
  const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+kind,title:'Recurring resource request series recorded',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,sourceId:p.sourceId,receipt:JSON.stringify(d)}}).returning();
  return {created:true,receipt:await receiptView(tx,a.tenantId,saved)};
 });return r.code(result.created?201:200).send({receipt:result.receipt});}catch(e){return fail(r,e);}});
 app.get(base+'/receipt/:requestId',opts,async(req,r)=>{try{const a=manager(req),p=z.object({requestId:id}).parse(req.params);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const s=await findReceipt(tx,a.tenantId,p.requestId);if(!s)throw missing();return {receipt:await receiptView(tx,a.tenantId,s)};});}catch(e){return fail(r,e);}});
 app.get(base+'/source/:sourceId',opts,async(req,r)=>{try{const a=manager(req),p=z.object({sourceId:id}).parse(req.params);return await db.transaction(async tx=>{if(!await row(tx,a.tenantId,'resource_reservation',p.sourceId))throw missing();const rows=await tx.select().from(items).where(and(...churchScope(a.tenantId,kind),eq(items.status,'recorded'),sql`${items.data}->>'sourceId'=${p.sourceId}`)).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(r=>receiptView(tx,a.tenantId,r))),truncated:rows.length>20};});}catch(e){return fail(r,e);}});
}
