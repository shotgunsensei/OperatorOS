import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {normalizePetClassZone,resolvePetOccurrence,isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import {petRoomInterval} from '../lib/industry/pet-room-capacity.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',receiptKind='private_household_booking';
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s);
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const pin=z.object({householdId:id,petIds:z.array(id).min(2).max(6),qualificationId:id,roomId:id,date:day,startTime:time,duration:z.number().int().min(5).max(180),timeZone:z.string().min(1).max(100),serviceType:z.enum(['training','walking','in_home'])}).strict();
const command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const occurrence=z.object({visitId:id,petId:id,startTime:time,startsAtUtc:z.string().datetime(),dataDigest:digest}).strict();
const receiptSchema=z.object({commandId:id,reviewDigest:digest,pinJson:z.string().max(2000),visitsJson:z.string().max(6000),recordedAt:z.string().datetime()}).strict();
type Pin=z.infer<typeof pin>;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const dataHash=(d:Data)=>hash(Object.entries(d).sort(([a],[b])=>a.localeCompare(b)));
const stable=(r:Row)=>[r.id,r.status,r.version,dataHash(r.data)];
const missing=()=>new Refusal(404,'Exact household booking or manager authorization unavailable.');
const changed=(message='Current household or scheduling evidence changed; review all visits again.')=>new Refusal(409,message);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
const clock=(t:string)=>{const [h,m]=t.split(':').map(Number);return h*60+m;};
async function review(tx:Tx,a:Actor,p:Pin,guard:Guard){
 if(new Set(p.petIds).size!==p.petIds.length)throw changed('Choose each pet once.');
 const observed=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`),now=observed.rows[0]?.ms;
 if(!Number.isFinite(now)||!isDefinitelyUpcomingPetClass({date:p.date},now))throw changed('Choose a definitely future appointment date.');
 try{if(normalizePetClassZone(p.timeZone)!==p.timeZone)throw Error();}catch{throw changed('Choose a canonical appointment calendar time zone.');}
 const home=await native(tx,a.tenantId,'household',p.householdId),q=await native(tx,a.tenantId,'worker_qualification',p.qualificationId),room=await native(tx,a.tenantId,'pet_room',p.roomId);
 if(home.status!=='active'||q.status!=='qualified'||room.status!=='available')throw changed();
 const turnover=Number(room.data.turnaroundMinutes),start=clock(p.startTime),length=p.duration+turnover;
 if(!Number.isInteger(turnover)||turnover<0||turnover>60||start+length*p.petIds.length>1440)throw changed('The complete household sequence including turnaround must fit the local day.');
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
 sql`((${items.itemType} in ('industry_v1:service_booking','industry_v1:group_class') and ${items.data}->>'date'=${p.date}) or ${items.itemType} in ('industry_v1:worker_time_off','industry_v1:worker_qualification','industry_v1:pet_room','industry_v1:eligibility_review','industry_v1:household_intake','industry_v1:waiver_edition','industry_v1:class_enrollment','industry_v1:private_class_staffing'))`)).limit(4001).for('share');
 if(rows.length>4000)throw changed('Calendar evidence exceeds this bounded desk; use individual appointments.');
 const pets=[],proposed=[];
 for(const [i,petId] of p.petIds.entries()){
  const pet=await native(tx,a.tenantId,'pet_profile',petId);if(pet.status!=='active'||pet.data.householdId!==home.id)throw changed('Each selected pet must belong to the current active household.');
  pets.push(pet);const minute=start+i*length,startTime=String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
  if(!petRoomInterval(startTime,p.duration,turnover))throw changed();
  let startsAtUtc:string;try{startsAtUtc=resolvePetOccurrence(p.date,startTime,p.timeZone,length).startsAtUtc;}catch{throw changed('The sequence crosses a skipped, repeated or changing local clock.');}if(Date.parse(startsAtUtc)<=now)throw changed();
  for(const r of rows.filter(r=>r.itemType===prefix+'service_booking'&&r.data.petId===petId&&['booked','arrived','completed'].includes(r.status))){
   const s=time.safeParse(r.data.startTime),d=Number(r.data.duration);if(!s.success||!Number.isInteger(d)||d<5||d>480||minute<clock(s.data)+d&&clock(s.data)<minute+p.duration)throw changed('A selected pet already has a conflicting or unverified visit.');
  }
  const data=petContract.service_booking.parse({petId,date:p.date,startTime,duration:p.duration,staff:q.title,workerQualificationId:q.id,location:room.data.roomLabel,roomId:room.id,serviceType:p.serviceType,packageId:null,instruction:'',followUp:''});
  await guard(tx,a.tenantId,a.userId,{status:'booked',data});proposed.push({data,petId,petLabel:pet.title,startTime,startsAtUtc});
 }
 const view={tenantId:a.tenantId,...p,workerLabel:q.title,roomLabel:String(room.data.roomLabel),turnaround:turnover,visits:proposed.map(v=>({petId:v.petId,petLabel:v.petLabel,startTime:v.startTime,startsAtUtc:v.startsAtUtc}))};
 return {view:{...view,reviewDigest:hash(['household-booking-v1',a.userId,view,stable(home),stable(q),stable(room),pets.map(stable),rows.sort((x,y)=>x.id.localeCompare(y.id)).map(stable),proposed.map(x=>dataHash(x.data))])},proposed};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:z.infer<typeof command>){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptSchema.safeParse(r.data);
 if(rows.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId)throw changed();
 const p=pin.parse(JSON.parse(d.data.pinJson)),records=z.array(occurrence).min(2).max(6).parse(JSON.parse(d.data.visitsJson));
 if(records.length!==p.petIds.length||new Set(records.map(x=>x.visitId)).size!==records.length||records.some((x,i)=>x.petId!==p.petIds[i])||
  expected&&(expected.reviewDigest!==d.data.reviewDigest||hash(pin.parse(Object.fromEntries(Object.entries(expected).filter(([k])=>!['commandId','reviewDigest','confirmed'].includes(k)))))!==hash(p)))throw changed();
 const visits=[];for(const v of records){const row=await native(tx,a.tenantId,'service_booking',v.visitId);
  if(row.data.petId!==v.petId||row.version<1||row.version===1&&dataHash(row.data)!==v.dataDigest)throw changed();visits.push({...v,currentDate:row.data.date,currentTime:row.data.startTime,currentStatus:row.status,currentVersion:row.version});}
 return {...p,receiptId:r.id,commandId,reviewDigest:d.data.reviewDigest,recordedAt:d.data.recordedAt,visits};
}
export function registerPetMultipetBooking(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:6000,onRequest:async(_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
  (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check household, pets, qualified worker, room and schedule.'}):reply.code(503).send({error:'Household booking unavailable. Recover original receipt before another write.'});}
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);return (await review(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),c=command.parse(req.body),{commandId,reviewDigest,confirmed,...p}=c;void confirmed;
  return await db.transaction(async tx=>{await authorize(tx,a);const old=await receipt(tx,a,commandId,c);if(old)return {tenantId:a.tenantId,receipt:old};
   const exact=await review(tx,a,p,guard);if(exact.view.reviewDigest!==reviewDigest)throw changed();const visits=[];
   for(const v of exact.proposed){await guard(tx,a.tenantId,a.userId,{status:'booked',data:v.data});
    const [created]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'service_booking',status:'booked',title:'Household '+p.serviceType+' appointment',data:v.data,createdByUserId:a.userId}).returning();
    if(!created)throw changed();visits.push(occurrence.parse({visitId:created.id,petId:v.petId,startTime:v.startTime,startsAtUtc:v.startsAtUtc,dataDigest:dataHash(created.data)}));
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:created.itemType,entityId:created.id,metadata:{moduleSlug:slug,status:'booked',source:'household_booking'}});
   }
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+receiptKind,status:'recorded',title:'Private household booking receipt',createdByUserId:a.userId,data:receiptSchema.parse({commandId,reviewDigest,pinJson:JSON.stringify(p),visitsJson:JSON.stringify(visits),recordedAt:new Date().toISOString()})});
   return {tenantId:a.tenantId,receipt:await receipt(tx,a,commandId,c)};
  });
 }catch(e){return fail(reply,e);}});
}
