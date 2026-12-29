import type {FastifyInstance,FastifyReply} from 'fastify';
import {createHash} from 'node:crypto';
import {and,desc,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {churchScope} from '../lib/industry/church-service-handoff.js';
import {churchContract} from '../lib/industry/church.js';
import {enforceChurchResourceReservation} from '../lib/industry/church-resource-reservations.js';
import {churchCivilClock,churchCivilInstants} from '@operatoros/sdk/church-campus-civil';
import {churchResourceWindow,churchResourceWindowsOverlap,type ReservationWindow} from '@operatoros/sdk/church-resource-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/room-reconciliation',kind='church_room_reconciliation_receipt';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const selection=z.object({serviceId:id,serviceVersion:version,roomId:id.nullable(),roomVersion:version.nullable()}).strict().refine(v=>(v.roomId===null)===(v.roomVersion===null));
const draft=z.object({selections:z.array(selection).min(1).max(8).refine(v=>new Set(v.map(x=>x.serviceId)).size===v.length),setupMinutes:z.number().int().min(0).max(120),resetMinutes:z.number().int().min(0).max(120)}).strict();
const optionInput=z.object({serviceId:id,serviceVersion:version,setupMinutes:z.number().int().min(0).max(120),resetMinutes:z.number().int().min(0).max(120),rooms:z.array(z.object({roomId:id,roomVersion:version}).strict()).min(1).max(8).refine(v=>new Set(v.map(x=>x.roomId)).size===v.length)}).strict();
const confirm=draft.extend({requestId:id,digest,selectedServiceIds:z.array(id).min(1).max(8).refine(v=>new Set(v).size===v.length),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Row['data'];type Actor={tenantId:string;userId:string};type Draft=z.infer<typeof draft>;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No authorized materialized service or room reconciliation is available.');
const invalid=(message:string)=>new Refusal(409,message),stale=()=>invalid('Service, room or reservation evidence changed. Review the full selection again. No requests were created.');
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const lock=(tx:Tx,t:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);
async function row(tx:Tx,t:string,k:string,key:string){return (await tx.select().from(items).where(and(...churchScope(t,k),eq(items.id,key))).limit(1))[0];}
const order=(v:Draft['selections'])=>[...v].sort((a,b)=>a.serviceId.localeCompare(b.serviceId));
const windowFields=(d:Data)=>({date:String(d.date),setupStart:String(d.setupStart),useDate:String(d.useDate||d.date),useStart:String(d.useStart),useEndDate:String(d.useEndDate||d.date),useEnd:String(d.useEnd),resetDate:String(d.resetDate||d.date),resetEnd:String(d.resetEnd)});
function candidateData(service:Row,room:Row,zone:string,setup:number,reset:number){
 const start=churchCivilInstants(String(service.data.date),String(service.data.time),zone);
 const duration=Number(service.data.durationMinutes);
 if(start.length!==1||!Number.isSafeInteger(duration)||duration<1||duration>720)throw invalid('Service requires one verified local start and a duration.');
 const [a,b,c,d]=[start[0]-setup*60000,start[0],start[0]+duration*60000,start[0]+(duration+reset)*60000].map(epoch=>churchCivilClock(epoch,zone));
 const data=churchContract.resource_reservation.parse({resourceId:room.id,serviceId:service.id,serviceVersion:String(service.version),date:a.date,setupStart:a.time,useDate:b.date,useStart:b.time,useEndDate:c.date,useEnd:c.time,resetDate:d.date,resetEnd:d.time});
 churchContract.resource_reservation.validateState({status:'requested',data},undefined);
 const window=churchResourceWindow(data,zone);
 if(window.setup<=Date.now()||window.setup!==start[0]-setup*60000||window.useStart!==start[0]||window.useEnd!==start[0]+duration*60000||window.reset!==start[0]+(duration+reset)*60000)throw invalid('The exact future elapsed phases could not be verified.');
 return {data,window};
}
async function nativeCheck(tx:Tx,t:string,data:Data,current?:Row){
 await enforceChurchResourceReservation({tx,tenantId:t,slug,kind:'resource_reservation',next:{status:'approved',data},...(current?{current:{id:current.id,status:current.status,data:current.data}}:{}),canManage:true,badState:invalid,notFound:missing,managerRequired:missing});
}
async function pendingConflicts(tx:Tx,t:string,roomId:string,zone:string,window:ReservationWindow){
 const pending=await tx.select({data:items.data}).from(items).where(and(...churchScope(t,'resource_reservation'),eq(items.status,'requested'),sql`${items.data}->>'resourceId'=${roomId}`,sql`${items.data}->>'date'<=${window.resetDate}`,sql`coalesce(${items.data}->>'resetDate',${items.data}->>'date')>=${window.date}`)).limit(1001);
 if(pending.length>1000||pending.some(e=>churchResourceWindowsOverlap(window,churchResourceWindow(e.data,zone))))throw invalid('A competing pending room request overlaps this window. Review it first; pending is not a hold.');
}
async function review(tx:Tx,a:Actor,d:Draft){
 const t=a.tenantId,entries=[];
 for(const s of order(d.selections)){
  const service=await row(tx,t,'service',s.serviceId);if(!service)throw missing();
  if(service.version!==s.serviceVersion||service.status!=='planned'||!service.data.recurringCampusId||!service.data.recurringSeriesId||!service.data.recurringVersionId||!service.data.recurringDate)throw stale();
  const campus=await row(tx,t,'church_campus',String(service.data.recurringCampusId));if(!campus||campus.status!=='active'||typeof campus.data.timeZone!=='string')throw stale();
  const zone=campus.data.timeZone;
  const room=s.roomId?await row(tx,t,'church_resource',s.roomId):null;
  if(s.roomId&&!room)throw missing();
  if(room&&(room.version!==s.roomVersion||room.status!=='active'||room.data.category!=='room'||room.data.campusId!==campus.id||room.data.campusTimeZone!==zone))throw stale();
  const linked=await tx.select().from(items).where(and(...churchScope(t,'resource_reservation'),inArray(items.status,['requested','approved']),sql`${items.data}->>'serviceId'=${service.id}`)).orderBy(items.id).limit(101);
  if(linked.length>100)throw invalid('Too many existing links to safely reconcile this service.');
  const links=[];
  for(const b of linked){const resource=await row(tx,t,'church_resource',String(b.data.resourceId));if(resource&&resource.data.category!=='room')continue;
   let state='needs-review';
   if(resource?.status==='active'&&resource.data.campusId===campus.id&&resource.data.campusTimeZone===zone&&Number(b.data.serviceVersion)===service.version){
    try{await nativeCheck(tx,t,b.data,b);state=b.status==='approved'?'verified-hold':'pending-review';}catch{/* Withhold clearance when window, outage or source evidence changed. */}
   }
   links.push({id:b.id,version:b.version,roomId:String(b.data.resourceId),roomVersion:resource?.version??null,room:resource?.title??'Room unavailable',status:b.status,state});
  }
  let reason:string|null=null,candidate:Data|null=null,window:ReservationWindow|null=null;
  if(links.length)reason='Existing open room link requires review. No additional primary room request is proposed.';
  else if(!room)reason='Select a same-campus room to review a new request.';
  else try{const c=candidateData(service,room,zone,d.setupMinutes,d.resetMinutes);await nativeCheck(tx,t,c.data);await pendingConflicts(tx,t,room.id,zone,c.window);candidate=c.data;window=c.window;}
  catch(e){if(e instanceof Refusal&&e.status===404)throw e;reason=e instanceof Refusal?e.message:'The campus-local room window could not be safely verified.';}
  entries.push({...s,title:service.title,campusId:campus.id,campusVersion:campus.version,campus:campus.title,zone,date:String(service.data.date),time:String(service.data.time),room:room?.title??null,links,reason,candidate,window});
 }
 // No two generated requests may overlap one another on the same room, even though neither is approved yet.
 for(const x of entries)if(x.window&&entries.some(y=>y!==x&&y.roomId===x.roomId&&y.window&&churchResourceWindowsOverlap(x.window!,y.window)))x.reason='Two selections overlap the same room. Choose independent rooms or dates.';
 const facts={...d,selections:order(d.selections),entries:entries.map(({candidate,window:_,...facts})=>({...facts,window:candidate?windowFields(candidate):null}))};
 return {facts,digest:hash([t,a.userId,facts]),entries};
}
const receiptEntry=z.object({serviceId:id,serviceVersion:version,roomId:id,roomVersion:version,reservationId:id,title:z.string(),room:z.string(),campus:z.string(),zone:z.string(),window:z.object({date:z.string(),setupStart:z.string(),useDate:z.string(),useStart:z.string(),useEndDate:z.string(),useEnd:z.string(),resetDate:z.string(),resetEnd:z.string()}).strict()}).strict();
const receiptShape=z.object({requestId:id,actorId:id,digest,commandHash:digest,recordedAt:z.string().datetime(),entries:z.array(receiptEntry).min(1).max(8)}).strict();
async function receiptView(tx:Tx,t:string,r:Row){
 const d=receiptShape.parse(JSON.parse(String(r.data.receipt)));
 const current=await tx.select().from(items).where(and(...churchScope(t,'resource_reservation'),inArray(items.id,d.entries.map(e=>e.reservationId))));
 return {id:r.id,...d,entries:d.entries.map(e=>{const c=current.find(row=>row.id===e.reservationId&&row.data.resourceId===e.roomId&&row.data.serviceId===e.serviceId&&Number(row.data.serviceVersion)===e.serviceVersion);return {...e,currentStatus:c?.status??'unavailable',currentVersion:c?.version??null};})};
}
async function find(tx:Tx,t:string,req:string){const rows=await tx.select().from(items).where(and(...churchScope(t,kind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${req}`)).limit(2);if(rows.length>1)throw stale();return rows[0];}
export function registerChurchRoomReconciliationRoutes(app:FastifyInstance,hasManagerAccess:(r:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:8192};
 function manager(req:unknown):Actor{const {tenantContext,user,authTokenFingerprint}=req as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string|null;status:string};user:{id:string};authTokenFingerprint?:string};if(!authTokenFingerprint||!hasManagerAccess(req)||tenantContext.viaPlatformRole||tenantContext.status!=='active'||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();return {tenantId:tenantContext.tenantId,userId:user.id};}
 function fail(r:FastifyReply,e:unknown){if(e instanceof Refusal)return r.code(e.status).send({error:e.message});if(e instanceof z.ZodError)return r.code(400).send({error:'Choose up to eight exact services and room versions, and 0-120 minute buffers.'});return r.code(503).send({error:'Room reconciliation unconfirmed. Check the original receipt before retrying.'});}
 app.post(base+'/review',opts,async(req,r)=>{try{const a=manager(req),d=draft.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const v=await review(tx,a,d);return {review:{...v.facts,digest:v.digest}};});}catch(e){return fail(r,e);}});
 app.post(base+'/options',opts,async(req,r)=>{try{const a=manager(req),p=optionInput.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);const options=[];
  for(const room of p.rooms){
   const d=draft.parse({selections:[{serviceId:p.serviceId,serviceVersion:p.serviceVersion,...room}],setupMinutes:p.setupMinutes,resetMinutes:p.resetMinutes});
   const v=await review(tx,a,d);const entry=v.facts.entries[0];
   options.push({roomId:room.roomId,roomVersion:room.roomVersion,room:entry.room,zone:entry.zone,campus:entry.campus,window:entry.window,
    available:entry.reason===null&&!!entry.window,reason:entry.reason});
  }
  return {tenantId:a.tenantId,serviceId:p.serviceId,serviceVersion:p.serviceVersion,setupMinutes:p.setupMinutes,resetMinutes:p.resetMinutes,options};
 });}catch(e){return fail(r,e);}});
 app.post(base+'/confirm',opts,async(req,r)=>{try{const a=manager(req),p=confirm.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);
  const commandHash=hash([order(p.selections),p.setupMinutes,p.resetMinutes,[...p.selectedServiceIds].sort()]);const prior=await find(tx,a.tenantId,p.requestId);if(prior){const saved=await receiptView(tx,a.tenantId,prior);if(saved.actorId!==a.userId||saved.digest!==p.digest||saved.commandHash!==commandHash||saved.entries.map(e=>e.serviceId).sort().join()!==[...p.selectedServiceIds].sort().join())throw stale();return {receipt:saved};}
  const d=draft.parse({selections:p.selections,setupMinutes:p.setupMinutes,resetMinutes:p.resetMinutes}),v=await review(tx,a,d);
  if(v.digest!==p.digest)throw stale();const chosen=v.entries.filter(e=>p.selectedServiceIds.includes(e.serviceId));
  if(chosen.length!==p.selectedServiceIds.length||chosen.some(e=>e.reason||!e.candidate||!e.roomId||!e.roomVersion||!e.room))throw stale();
  const entries=[];for(const e of chosen){const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:resource_reservation',title:'Room for '+e.title.slice(0,145),status:'requested',data:e.candidate!,createdByUserId:a.userId}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_room_reconciliation_requested',entityType:r.itemType,entityId:r.id,metadata:{moduleSlug:slug,serviceId:e.serviceId,resourceId:e.roomId}});
   entries.push({serviceId:e.serviceId,serviceVersion:e.serviceVersion,roomId:e.roomId!,roomVersion:e.roomVersion!,reservationId:r.id,title:e.title,room:e.room!,campus:e.campus,zone:e.zone,window:windowFields(e.candidate!)});
  }
  const d2=receiptShape.parse({requestId:p.requestId,actorId:a.userId,digest:p.digest,commandHash,recordedAt:new Date().toISOString(),entries});
  const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+kind,title:'Reviewed service room requests',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,receipt:JSON.stringify(d2)}}).returning();
  return {receipt:await receiptView(tx,a.tenantId,saved)};
 });}catch(e){return fail(r,e);}});
 app.get(base+'/receipt/:requestId',opts,async(req,r)=>{try{const a=manager(req),p=z.object({requestId:id}).parse(req.params);return await db.transaction(async tx=>{const s=await find(tx,a.tenantId,p.requestId);if(!s)throw missing();return {receipt:await receiptView(tx,a.tenantId,s)};});}catch(e){return fail(r,e);}});
 app.get(base+'/history',opts,async(req,r)=>{try{const a=manager(req);return await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...churchScope(a.tenantId,kind),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(r=>receiptView(tx,a.tenantId,r))),truncated:rows.length>20};});}catch(e){return fail(r,e);}});
}
