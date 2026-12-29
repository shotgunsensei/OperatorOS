import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {petWorkerHoursEvidence} from '../lib/industry/pet-worker-hours.js';
import {normalizePetClassZone,resolvePetOccurrence} from '../lib/industry/pet-class-calendar.js';
import {petRoomInterval} from '../lib/industry/pet-room-capacity.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_found_visit_booking',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/),date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s),time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const qPin=z.object({qualificationId:id,qualificationVersion:ver}).strict();const candidate=qPin.extend({startTime:time}).strict();
const source=z.object({householdId:id,householdVersion:ver,petId:id,petVersion:ver,roomId:id.nullable(),roomVersion:ver.nullable(),serviceType:z.enum(['training','walking','in_home']),date,duration:z.number().int().min(5).max(480),title:z.string().trim().min(2).max(160),location:z.string().trim().min(1).max(140),instruction:z.string().trim().max(600),timeZone:z.string().min(1).max(100)}).strict();
const preview=source.extend({workers:z.array(qPin).min(1).max(4),times:z.array(time).min(1).max(4)}).strict();
const command=source.extend({selection:candidate,reviewDigest:digest,commandId:id,confirmed:z.literal(true)}).strict();
const stored=candidate.extend({commandId:id,requestHash:digest,reviewDigest:digest,visitId:id,petId:id,serviceType:source.shape.serviceType,date,createdVersion:ver,dataHash:digest,recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};type Source=z.infer<typeof source>;type Selection=z.infer<typeof candidate>;type Command=z.infer<typeof command>;type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact appointment search or manager authorization unavailable.'),changed=(m='The reviewed appointment option changed or is unavailable. No appointment created.')=>new Refusal(409,m);
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),dh=(d:Data)=>hash(Object.entries(d).sort(([a],[b])=>a.localeCompare(b))),stable=(r:Row)=>[r.id,r.version,r.status,r.title,dh(r.data)];
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function context(tx:Tx,a:Actor,p:Source){
 if(!!p.roomId!==!!p.roomVersion||normalizePetClassZone(p.timeZone)!==p.timeZone)throw changed('Choose the exact managed room and canonical calendar.');
 const h=await native(tx,a.tenantId,'household',p.householdId),pet=await native(tx,a.tenantId,'pet_profile',p.petId),room=p.roomId?await native(tx,a.tenantId,'pet_room',p.roomId):null;
 if(h.status!=='active'||h.version!==p.householdVersion||pet.status!=='active'||pet.version!==p.petVersion||pet.data.householdId!==h.id||room&&(room.status!=='available'||room.version!==p.roomVersion||room.data.roomLabel!==p.location))throw changed();return {h,pet,room};
}
async function option(tx:Tx,a:Actor,p:Source,s:Selection,c:Awaited<ReturnType<typeof context>>,now:number,guard:Guard){
 const q=await native(tx,a.tenantId,'worker_qualification',s.qualificationId);if(q.status!=='qualified'||q.version!==s.qualificationVersion||!id.safeParse(q.data.workerId).success)throw changed();
 const turnaround=c.room?Number(c.room.data.turnaroundMinutes):0;let utc:string;try{if(!petRoomInterval(s.startTime,p.duration,turnaround))throw Error();utc=resolvePetOccurrence(p.date,s.startTime,p.timeZone,p.duration+turnaround).startsAtUtc;if(Date.parse(utc)<=now)throw Error();}catch{throw changed('Choose a future exact local slot.');}
 const hours=await petWorkerHoursEvidence(tx,a.tenantId,String(q.data.workerId),{date:p.date,startTime:s.startTime,duration:p.duration});if(hours.state!=='within')throw changed('No verified recorded working-hours pattern covers this option.');
 const data=petContract.service_booking.parse({petId:c.pet.id,serviceType:p.serviceType,packageId:null,date:p.date,startTime:s.startTime,duration:p.duration,staff:q.title,workerQualificationId:q.id,location:p.location,...(c.room?{roomId:c.room.id}:{}),instruction:p.instruction,followUp:''});
 const before=dh(data);await guard(tx,a.tenantId,a.userId,{status:'booked',data});if(dh(data)!==before)throw changed();
 return {data,view:{...s,workerLabel:q.title,startsAtUtc:utc,reviewDigest:hash(['find-pet-slot-v1',a.tenantId,a.userId,p,s,stable(c.h),stable(c.pet),stable(q),c.room?stable(c.room):null,hours.source,before,utc])}};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);if(!rows.length)return null;const r=rows[0],d=stored.safeParse(r.data);if(rows.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId||!d.success)throw changed();const v=d.data;
 if(expected){const {commandId:_,reviewDigest,confirmed:_c,selection,...p}=expected;if(v.reviewDigest!==reviewDigest||v.requestHash!==hash([p,selection]))throw changed();}
 const booking=await native(tx,a.tenantId,'service_booking',v.visitId);if(booking.createdByUserId!==a.userId||booking.data.petId!==v.petId||booking.data.serviceType!==v.serviceType||v.createdVersion!==1||booking.version<v.createdVersion||booking.version===1&&(booking.status!=='booked'||dh(booking.data)!==v.dataHash))throw changed();return {id:r.id,...v,currentStatus:booking.status,currentVersion:booking.version};
}
export function registerPetFindVisitSlot(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function auth(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(clock.rows[0]?.ms))throw changed();return clock.rows[0].ms;}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact active pet, calendar, workers and times.'}):reply.code(409).send({error:'Appointment search unavailable. Recover the original receipt before another write.'});
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),{workers,times,...p}=preview.parse(req.body);if(new Set(workers.map(q=>q.qualificationId)).size!==workers.length||new Set(times).size!==times.length)throw changed();return await db.transaction(async tx=>{const now=await auth(tx,a),c=await context(tx,a,p),options:Awaited<ReturnType<typeof option>>['view'][]=[];for(const q of workers)for(const startTime of times){try{const v=await option(tx,a,p,{...q,startTime},c,now,guard);options.push(v.view);}catch(e){if(!(e instanceof Refusal))throw e;}}return {tenantId:a.tenantId,petId:p.petId,householdId:p.householdId,date:p.date,duration:p.duration,serviceType:p.serviceType,roomId:p.roomId,timeZone:p.timeZone,options};});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await auth(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),cmd=command.parse(req.body);return await db.transaction(async tx=>{
  const now=await auth(tx,a),old=await receipt(tx,a,cmd.commandId,cmd);if(old)return {tenantId:a.tenantId,receipt:old};const {commandId,reviewDigest,confirmed:_c,selection,...p}=cmd,c=await context(tx,a,p),chosen=await option(tx,a,p,selection,c,now,guard);if(chosen.view.reviewDigest!==reviewDigest)throw changed();
  const [booking]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:service_booking',title:p.title,status:'booked',createdByUserId:a.userId,data:chosen.data}).returning();if(!booking||booking.version!==1||dh(booking.data)!==dh(chosen.data))throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:booking.itemType,entityId:booking.id,metadata:{moduleSlug:slug,status:'booked',source:'reviewed_worker_hours_booking'}});
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,title:'Private reviewed appointment booking',createdByUserId:a.userId,status:'recorded',data:stored.parse({...selection,commandId,requestHash:hash([p,selection]),reviewDigest,visitId:booking.id,petId:p.petId,serviceType:p.serviceType,date:p.date,createdVersion:booking.version,dataHash:dh(chosen.data),recordedAt:new Date().toISOString()})});return {tenantId:a.tenantId,receipt:await receipt(tx,a,commandId,cmd)};
 });}catch(e){return fail(reply,e);}});
}
