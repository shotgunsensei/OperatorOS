import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {normalizePetClassZone,resolvePetOccurrence} from '../lib/industry/pet-class-calendar.js';
import {petRoomInterval} from '../lib/industry/pet-room-capacity.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_pet_irregular_visit_booking';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/),date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s),time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const slot=z.object({date,startTime:time}).strict();
const input=z.object({householdId:id,householdVersion:ver,petId:id,petVersion:ver,qualificationId:id,qualificationVersion:ver,roomId:id.nullable(),roomVersion:ver.nullable(),serviceType:z.enum(['training','walking','in_home']),title:z.string().trim().min(2).max(160),duration:z.number().int().min(5).max(480),location:z.string().trim().min(1).max(140),instruction:z.string().trim().max(600),timeZone:z.string().min(1).max(100),slots:z.array(slot).min(2).max(8)}).strict();
const command=input.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const fact=slot.extend({visitId:id,createdVersion:ver,dataHash:digest}).strict();
const stored=z.object({commandId:id,reviewDigest:digest,requestHash:digest,petId:id,serviceType:input.shape.serviceType,qualificationId:id,roomId:id.nullable(),entriesJson:z.string().max(4000),entriesDigest:digest,recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};type Input=z.infer<typeof input>;type Command=z.infer<typeof command>;
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact current irregular visit booking or manager authorization unavailable.'),changed=(m='Current intake, qualification or schedule changed. No appointment was created.')=>new Refusal(409,m);
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),dh=(d:Data)=>hash(Object.entries(d).sort(([a],[b])=>a.localeCompare(b))),stable=(r:Row)=>[r.id,r.version,r.status,r.title,dh(r.data)];
const canonical=(p:Input)=>({...p,slots:[...p.slots].sort((a,b)=>a.date.localeCompare(b.date)||a.startTime.localeCompare(b.startTime))});
const requestHash=(p:Input)=>hash(canonical(p));
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function plan(tx:Tx,a:Actor,raw:Input,now:number,guard:Guard){
 const p=canonical(raw);if(new Set(p.slots.map(s=>s.date)).size!==p.slots.length||!!p.roomId!==!!p.roomVersion)throw changed('Choose 2–8 distinct service dates and an exact optional room.');
 try{if(normalizePetClassZone(p.timeZone)!==p.timeZone)throw Error();}catch{throw new Refusal(400,'Choose the exact canonical appointment calendar time zone.');}
 const house=await native(tx,a.tenantId,'household',p.householdId),pet=await native(tx,a.tenantId,'pet_profile',p.petId),q=await native(tx,a.tenantId,'worker_qualification',p.qualificationId),room=p.roomId?await native(tx,a.tenantId,'pet_room',p.roomId):null;
 if(house.status!=='active'||house.version!==p.householdVersion||pet.status!=='active'||pet.version!==p.petVersion||pet.data.householdId!==house.id||q.status!=='qualified'||q.version!==p.qualificationVersion||room&&(room.status!=='available'||room.version!==p.roomVersion||room.data.roomLabel!==p.location))throw changed('Choose exact active household, pet, qualified worker and optional current room.');
 const turnaround=room?Number(room.data.turnaroundMinutes):0,entries:{date:string;startTime:string;startsAtUtc:string;data:Data}[]=[];
 for(const s of p.slots){
  if(!petRoomInterval(s.startTime,p.duration,turnaround))throw changed('A service and its turnaround must fit on the same local date.');
  let startsAtUtc:string;try{startsAtUtc=resolvePetOccurrence(s.date,s.startTime,p.timeZone,p.duration+turnaround).startsAtUtc;if(Date.parse(startsAtUtc)<=now||Date.parse(startsAtUtc)-now>90*86400000)throw Error();}catch{throw changed('Every exact local date must be unambiguous, future and within ninety days.');}
  const data=petContract.service_booking.parse({petId:pet.id,serviceType:p.serviceType,packageId:null,date:s.date,startTime:s.startTime,duration:p.duration,staff:q.title,workerQualificationId:q.id,location:p.location,...(room?{roomId:room.id}:{}),instruction:p.instruction,followUp:''});
  const before=dh(data);await guard(tx,a.tenantId,a.userId,{status:'booked',data});if(dh(data)!==before)throw changed('Native booking would alter reviewed details.');
  entries.push({...s,startsAtUtc,data});
 }
 const view={tenantId:a.tenantId,petId:pet.id,petLabel:pet.title,householdId:house.id,workerId:q.id,workerLabel:q.title,roomId:room?.id??null,roomLabel:room?.title??null,serviceType:p.serviceType,title:p.title,duration:p.duration,timeZone:p.timeZone,slots:entries.map(({data:_,...s})=>s)};
 const reviewDigest=hash(['native-irregular-visits-v1',a.tenantId,a.userId,requestHash(p),stable(house),stable(pet),stable(q),room?stable(room):null,view,entries.map(e=>dh(e.data))]);return {p,entries,view:{...view,reviewDigest}};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const found=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!found.length)return null;const row=found[0],d=stored.safeParse(row.data);if(found.length!==1||row.deletedAt||row.status!=='recorded'||row.version!==1||row.createdByUserId!==a.userId||!d.success)throw changed();
 if(expected){const {commandId:_,reviewDigest,confirmed:_ok,...raw}=expected;if(d.data.reviewDigest!==reviewDigest||d.data.requestHash!==requestHash(raw))throw changed();}
 const entries=z.array(fact).min(2).max(8).parse(JSON.parse(d.data.entriesJson));if(hash(entries)!==d.data.entriesDigest||new Set(entries.map(x=>x.visitId)).size!==entries.length||new Set(entries.map(x=>x.date)).size!==entries.length)throw changed();
 const current:(z.infer<typeof fact>&{currentVersion:number;currentStatus:string})[]=[];
 for(const e of entries){const v=await native(tx,a.tenantId,'service_booking',e.visitId);if(v.createdByUserId!==a.userId||v.data.petId!==d.data.petId||v.data.serviceType!==d.data.serviceType||e.createdVersion!==1||v.version<e.createdVersion||v.version===e.createdVersion&&(v.status!=='booked'||dh(v.data)!==e.dataHash))throw changed();current.push({...e,currentVersion:v.version,currentStatus:v.status});}
 return {id:row.id,commandId,reviewDigest:d.data.reviewDigest,petId:d.data.petId,serviceType:d.data.serviceType,recordedAt:d.data.recordedAt,entries:current};
}
export function registerPetIrregularVisits(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:8192,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function auth(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(clock.rows[0]?.ms))throw changed();return clock.rows[0].ms;}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact active pet, worker, optional room and distinct service dates.'}):reply.code(409).send({error:'Current irregular visit plan unavailable. Review exact receipt before another booking.'});
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=input.parse(req.body);return await db.transaction(async tx=>(await plan(tx,a,p,await auth(tx,a),guard)).view);}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await auth(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  const now=await auth(tx,a),old=await receipt(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};
  const {commandId,reviewDigest,confirmed:_ok,...raw}=p,review=await plan(tx,a,raw,now,guard);if(review.view.reviewDigest!==reviewDigest)throw changed();
  const entries:z.infer<typeof fact>[]=[];
  for(const e of review.entries){const before=dh(e.data);await guard(tx,a.tenantId,a.userId,{status:'booked',data:e.data});if(dh(e.data)!==before)throw changed();const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:service_booking',title:review.p.title,status:'booked',createdByUserId:a.userId,data:e.data}).returning();if(!r||r.version!==1||dh(r.data)!==before)throw changed();entries.push(fact.parse({date:e.date,startTime:e.startTime,visitId:r.id,createdVersion:r.version,dataHash:before}));await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:r.itemType,entityId:r.id,metadata:{moduleSlug:slug,status:'booked',source:'reviewed_irregular_visit_dates'}});}
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,status:'recorded',title:'Private irregular date appointment booking',createdByUserId:a.userId,data:stored.parse({commandId,reviewDigest,requestHash:requestHash(raw),petId:review.p.petId,serviceType:review.p.serviceType,qualificationId:review.p.qualificationId,roomId:review.p.roomId,entriesJson:JSON.stringify(entries),entriesDigest:hash(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:a.tenantId,receipt:await receipt(tx,a,commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
