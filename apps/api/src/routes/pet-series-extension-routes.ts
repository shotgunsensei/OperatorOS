import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {resolvePetOccurrence} from '../lib/industry/pet-class-calendar.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',receiptKind=prefix+'private_series_extension_receipt';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const timestamp=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const pin=z.object({seriesId:id,seriesVersion:version,startsOn:date,sessions:z.number().int().min(2).max(12),workerQualificationId:id,workerQualificationVersion:version,roomId:id,roomVersion:version}).strict();
const command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const dates=z.array(z.object({date,startsAtUtc:timestamp}).strict()).min(2).max(12);
const occurrence=z.object({id,originalDate:date,startsAtUtc:timestamp,version:z.literal(1)}).strict();
const result=z.object({seriesId:id,seriesVersion:version,startsOn:date,sessions:z.number().int().min(2).max(12),workerQualificationId:id,workerQualificationVersion:version,roomId:id,roomVersion:version,
 commandId:id,reviewDigest:digest,extensionId:id,extensionVersion:z.literal(2),petId:id,serviceType:z.enum(['training','walking','in_home']),startTime:z.string(),timeZone:z.string(),duration:z.number().int(),
 workerLabel:z.string(),roomLabel:z.string(),label:z.string(),preserved:z.number().int().min(2).max(12),recordedAt:timestamp,visitsJson:z.string().max(8000),resultDigest:digest}).strict();
type Pin=z.infer<typeof pin>;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,kind:'private_visit_series'|'service_booking',state:{status:string;data:Data},current?:Item)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stable=(row:Item)=>[row.id,row.version,row.status,Object.entries(row.data).sort(([a],[b])=>a.localeCompare(b))];
const missing=()=>new Refusal(404,'Exact published series or manager authorization unavailable.');
const changed=(msg='Current series, selected staff/room, or scheduling evidence changed. Review exact dates again.')=>new Refusal(409,msg);
function parseDates(value:unknown){try{return dates.parse(JSON.parse(String(value)));}catch{throw changed('The published series date evidence is not complete.');}}
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function review(tx:Tx,a:Actor,p:Pin,guard:Guard){
 const series=await native(tx,a.tenantId,'private_visit_series',p.seriesId);
 if(series.status!=='published'||series.version!==p.seriesVersion||series.data.packageId!==null)throw changed('Use a current published series without package credits. No visits were changed.');
 const sourceDates=parseDates(series.data.preview);
 if(sourceDates.length!==series.data.sessions||new Set(sourceDates.map(x=>x.date)).size!==sourceDates.length||
  sourceDates.some((x,i)=>i>0&&Date.parse(x.date)-Date.parse(sourceDates[i-1].date)!==7*86400000))throw changed();
 for(const x of sourceDates){try{if(resolvePetOccurrence(x.date,String(series.data.startTime),String(series.data.timeZone),0).startsAtUtc!==x.startsAtUtc)throw changed();}catch{throw changed('Original series DST/time-zone evidence is no longer exact.');}}
 const children=await tx.select().from(items).where(and(scope(a.tenantId,'service_booking'),sql`${items.data}->>'visitSeriesId'=${series.id}`)).limit(13).for('share');
 if(children.length!==sourceDates.length||new Set(children.map(r=>r.data.seriesOriginalDate)).size!==children.length||
  children.some(r=>r.data.petId!==series.data.petId||r.data.serviceType!==series.data.serviceType||r.data.packageId!==null||!sourceDates.some(x=>x.date===r.data.seriesOriginalDate)||!date.safeParse(r.data.date).success||!['booked','arrived','completed','cancelled','no_show'].includes(r.status))||
  children.every(r=>r.status==='cancelled'))throw changed('Original occurrences are missing, mismatched, credited or entirely cancelled. Review the original schedule first.');
 const previous=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,receiptKind),sql`${items.data}->>'seriesId'=${series.id}`)).limit(2);
 if(previous.length)throw changed('This series already has a recorded extension. Reopen its receipt or extend the new series instead.');
 const last=sourceDates[sourceDates.length-1].date,latest=[last,...children.filter(r=>r.status!=='cancelled').map(r=>String(r.data.date))].sort().at(-1)!;
 if(p.startsOn<=latest||(Date.parse(p.startsOn)-Date.parse(last))%(7*86400000)!==0)throw changed('First extension date must be after all original or moved live dates, on the original weekly weekday.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(series.data.petId)),house=await native(tx,a.tenantId,'household',String(pet.data.householdId));
 const worker=await native(tx,a.tenantId,'worker_qualification',p.workerQualificationId),room=await native(tx,a.tenantId,'pet_room',p.roomId);
 if(pet.status!=='active'||house.status!=='active'||worker.status!=='qualified'||worker.version!==p.workerQualificationVersion||room.status!=='available'||room.version!==p.roomVersion)throw changed();
 const data=petContract.private_visit_series.parse({petId:pet.id,workerQualificationId:worker.id,roomId:room.id,packageId:null,serviceType:series.data.serviceType,
  label:series.data.label,startsOn:p.startsOn,startTime:series.data.startTime,duration:series.data.duration,sessions:p.sessions,timeZone:series.data.timeZone});
 // The exact same native draft guard derives the current labels and DST/room
 // buffer schedule without writing a draft. Every proposed booking then runs
 // the normal native booking guard; dates are distinct, no credit reservation.
 await guard(tx,a.tenantId,a.userId,'private_visit_series',{status:'draft',data});
 const proposed=parseDates(data.preview),clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
 if(proposed.length!==p.sessions||!Number.isFinite(clock.rows[0]?.ms)||proposed.some(x=>Date.parse(x.startsAtUtc)<=clock.rows[0].ms))throw changed('Every extension occurrence must be definitely in the future.');
 for(const {date:day} of proposed){
  const visit=petContract.service_booking.parse({petId:pet.id,workerQualificationId:worker.id,roomId:room.id,packageId:null,serviceType:data.serviceType,
   date:day,startTime:data.startTime,duration:data.duration,staff:data.workerLabel,location:data.roomLabel,instruction:'',followUp:''});
  try{await guard(tx,a.tenantId,a.userId,'service_booking',{status:'booked',data:visit});}
  catch(e){if(e instanceof Refusal)throw changed(day+': '+e.message+' No extension visits created.');throw e;}
 }
 // Pin all relevant authoritative inputs that could alter an admission, not
 // private content in the client response. Native guards will also re-run.
 const days=proposed.map(x=>x.date);
 const all=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  inArray(items.itemType,['service_booking','group_class','class_enrollment','class_waitlist','worker_time_off','worker_qualification','pet_room','eligibility_review','household_intake','waiver_edition','class_series','private_visit_series'].map(k=>prefix+k)),
  sql`(${items.itemType} not in ('industry_v1:service_booking','industry_v1:group_class') or ${items.data}->>'date' in (${sql.join(days.map(d=>sql`${d}`),sql`,`)}))`)).limit(4001).for('share');
 if(all.length>4000)throw changed('Scheduling evidence exceeds this bounded extension desk. Create an individual reviewed series.');
 const relevant=all.filter(r=>r.itemType===prefix+'service_booking'||r.itemType===prefix+'group_class'||r.itemType===prefix+'waiver_edition'||r.itemType===prefix+'class_series'||r.itemType===prefix+'private_visit_series'||
  r.itemType===prefix+'worker_qualification'&&r.data.workerId===worker.data.workerId||r.itemType===prefix+'worker_time_off'&&r.data.workerId===worker.data.workerId||
  r.itemType===prefix+'pet_room'&&r.id===room.id||r.itemType===prefix+'eligibility_review'&&r.data.petId===pet.id||
  r.itemType===prefix+'household_intake'&&r.data.householdId===house.id||[prefix+'class_enrollment',prefix+'class_waitlist'].includes(r.itemType)&&r.data.petId===pet.id);
 const view={tenantId:a.tenantId,...p,petId:pet.id,petLabel:pet.title,householdLabel:house.title,serviceType:data.serviceType,label:data.label,workerLabel:data.workerLabel,
  roomLabel:data.roomLabel,startTime:data.startTime,duration:data.duration,timeZone:data.timeZone,preserved:children.length,lastCurrentDate:latest,dates:proposed};
 const reviewDigest=hash(['private-series-extension-v1',a.userId,view,stable(series),children.sort((x,y)=>x.id.localeCompare(y.id)).map(stable),stable(pet),stable(house),stable(worker),stable(room),
  relevant.sort((x,y)=>x.id.localeCompare(y.id)).map(stable),Object.entries(data).sort(([x],[y])=>x.localeCompare(y))]);
 return {data,series,view:{...view,reviewDigest}};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Pin&{reviewDigest:string}){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,'private_series_extension_receipt'),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const r=rows[0],parsed=result.safeParse(r.data);
 if(rows.length!==1||r.createdByUserId!==a.userId||r.status!=='recorded'||r.version!==1||!parsed.success)throw changed('Exact actor-bound extension receipt unavailable.');
 const {resultDigest,...d}=parsed.data;if(hash(d)!==resultDigest||d.commandId!==commandId||expected&&Object.keys(expected).some(k=>expected[k as keyof typeof expected]!==d[k as keyof typeof d]))throw changed();
 const visits=z.array(occurrence).min(2).max(12).parse(JSON.parse(d.visitsJson));
 if(visits.length!==d.sessions||new Set(visits.map(v=>v.id)).size!==visits.length||new Set(visits.map(v=>v.originalDate)).size!==visits.length)throw changed();
 const extension=await native(tx,a.tenantId,'private_visit_series',d.extensionId);
 if(extension.status!=='published'||extension.version!==d.extensionVersion||extension.data.petId!==d.petId||extension.data.packageId!==null||extension.data.startsOn!==d.startsOn||extension.data.workerQualificationId!==d.workerQualificationId||extension.data.roomId!==d.roomId||
  JSON.stringify(parseDates(extension.data.preview))!==JSON.stringify(visits.map(v=>({date:v.originalDate,startsAtUtc:v.startsAtUtc}))))throw changed();
 const records=await tx.select().from(items).where(and(scope(a.tenantId,'service_booking'),inArray(items.id,visits.map(v=>v.id)))).limit(13);
 if(records.length!==visits.length||records.some(r=>r.data.visitSeriesId!==extension.id||r.data.petId!==d.petId||!visits.some(v=>v.id===r.id&&v.originalDate===r.data.seriesOriginalDate)))throw changed();
 const {visitsJson:_json,...rest}=d;void _json;
 return {...rest,receiptId:r.id,visits:visits.map(v=>{const row=records.find(r=>r.id===v.id)!;return {...v,currentStatus:row.status,currentVersion:row.version,currentDate:row.data.date};})};
}
export function registerPetSeriesExtension(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const options={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check the exact source series, dates, worker, room and confirmation.'}):reply.code(503).send({error:'Extension unavailable. Reopen the exact receipt before another write.'});}
 app.post(path+'/preview',options,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await review(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.post(path+'/commit',options,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);
  const response=await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const {commandId,reviewDigest,confirmed,...pin}=p;void confirmed;
   const old=await receipt(tx,a,commandId,{...pin,reviewDigest});if(old)return {receipt:old,replayed:true};
   const exact=await review(tx,a,pin,guard);if(exact.view.reviewDigest!==reviewDigest)throw changed();
   const [draft]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'private_visit_series',createdByUserId:a.userId,title:String(exact.data.label),status:'draft',data:exact.data}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:draft.itemType,entityId:draft.id,metadata:{moduleSlug:slug,status:'draft',source:'series_extension'}});
   const publishData=petContract.private_visit_series.parse(draft.data);
   // The native publisher creates every occurrence using its own guards. Any
   // failure rolls back draft, bookings, audit and receipt together.
   await guard(tx,a.tenantId,a.userId,'private_visit_series',{status:'published',data:publishData},draft);
   const [extension]=await tx.update(items).set({status:'published',version:2,updatedAt:new Date(),data:publishData}).where(and(scope(a.tenantId,'private_visit_series'),eq(items.id,draft.id),eq(items.version,1),eq(items.status,'draft'))).returning();
   if(!extension)throw changed();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:extension.itemType,entityId:extension.id,metadata:{moduleSlug:slug,from:'draft',status:'published',version:2,source:'series_extension'}});
   const newVisits=await tx.select().from(items).where(and(scope(a.tenantId,'service_booking'),sql`${items.data}->>'visitSeriesId'=${extension.id}`)).limit(13);
   if(newVisits.length!==pin.sessions||newVisits.some(r=>r.status!=='booked'||r.version!==1||r.data.packageId!==null||r.data.petId!==exact.view.petId||r.data.workerQualificationId!==pin.workerQualificationId||r.data.roomId!==pin.roomId))throw changed();
   const visits=exact.view.dates.map(x=>{const row=newVisits.find(r=>r.data.seriesOriginalDate===x.date&&r.data.date===x.date);if(!row)throw changed();return {id:row.id,originalDate:x.date,startsAtUtc:x.startsAtUtc,version:1 as const};});
   const when=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
   const d=result.omit({resultDigest:true}).parse({...pin,commandId,reviewDigest,extensionId:extension.id,extensionVersion:2,petId:exact.view.petId,serviceType:exact.view.serviceType,startTime:exact.view.startTime,timeZone:exact.view.timeZone,
    duration:exact.view.duration,workerLabel:exact.view.workerLabel,roomLabel:exact.view.roomLabel,label:exact.view.label,preserved:exact.view.preserved,recordedAt:when.rows[0].at,visitsJson:JSON.stringify(visits)});
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,createdByUserId:a.userId,title:'Private reviewed series extension receipt',status:'recorded',data:{...d,resultDigest:hash(d)}}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_private_series_extension_recorded',entityType:receiptKind,entityId:saved.id,metadata:{moduleSlug:slug,seriesId:pin.seriesId,extensionId:extension.id,count:visits.length}});
   const r=await receipt(tx,a,commandId,{...pin,reviewDigest});if(!r)throw changed();return {receipt:r,replayed:false};
  });return reply.code(response.replayed?200:201).send({tenantId:a.tenantId,...response});
 }catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const r=await receipt(tx,a,p.commandId);if(!r)throw missing();return {tenantId:a.tenantId,receipt:r};});
 }catch(e){return fail(reply,e);}});
}
