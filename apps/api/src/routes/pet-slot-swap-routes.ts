import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {normalizePetClassZone,resolvePetOccurrence} from '../lib/industry/pet-class-calendar.js';
import {petRoomInterval} from '../lib/industry/pet-room-capacity.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',receiptKind='industry_v1:private_visit_slot_swap';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),clock=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),digest=z.string().regex(/^[a-f0-9]{64}$/);
const source=z.object({visitId:id,version:ver}).strict();
const reviewSchema=z.object({timeZone:z.string().min(1).max(100),first:source,second:source}).strict();
const command=reviewSchema.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const receiptFact=source.extend({from:clock,to:clock,movedVersion:ver,targetHash:digest}).strict();
const receiptData=z.object({timeZone:z.string().min(1).max(100),firstVisitId:id,firstVersion:ver,secondVisitId:id,secondVersion:ver,commandId:id,reviewDigest:digest,entriesJson:z.string().max(3000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Row)=>Promise<void>;type Review=z.infer<typeof reviewSchema>;type Command=z.infer<typeof command>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact current swap or manager authorization unavailable.'),changed=(s='The proposed appointment swap changed or conflicts with the current schedule. Both appointments remain unchanged.')=>new Refusal(409,s);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),dataHash=(v:Data)=>hash(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))),stable=(r:Row)=>[r.id,r.version,r.status,r.title,dataHash(r.data)];
async function native(tx:Tx,t:string,k:string,rowId:string){const [row]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!row)throw missing();return row;}
async function plan(tx:Tx,a:Actor,p:Review,now:number){
 if(p.first.visitId===p.second.visitId)throw changed('Choose two distinct appointments.');
 try{if(normalizePetClassZone(p.timeZone)!==p.timeZone)throw Error();}catch{throw new Refusal(400,'Choose the exact canonical appointment calendar time zone.');}
 const prepare=async(s:z.infer<typeof source>)=>{
  const r=await native(tx,a.tenantId,'service_booking',s.visitId);
  if(r.version!==s.version||r.version!==1||r.status!=='booked'||(r.data.packageId??null)!==null||r.data.visitSeriesId!==undefined||r.data.seriesOriginalDate!==undefined||r.data.applyRequestReviewId!==undefined||!id.safeParse(r.data.workerQualificationId).success||!id.safeParse(r.data.petId).success||!clock.safeParse(r.data.startTime).success||!['training','walking','in_home'].includes(String(r.data.serviceType)))throw changed('Choose untouched, ordinary uncredited, classified bookings with a qualified worker. Linked or previously changed visits need individual review.');
  const audit=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,r.id),inArray(activityFeed.action,[slug+'_industry_created',slug+'_industry_updated']))).limit(2);
  if(audit.length!==1||audit[0].action!==slug+'_industry_created'||audit[0].entityType!==r.itemType||audit[0].metadata?.moduleSlug!==slug||audit[0].metadata?.status!=='booked'||audit[0].metadata?.source!==undefined||audit[0].createdAt.getTime()!==r.createdAt.getTime())throw changed('A linked or changed appointment requires its original workflow.');
  const [linked]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),sql`${items.id}<>${r.id} and (${items.data}->>'visitId'=${r.id} or ${items.data}->>'targetVisitId'=${r.id} or ${items.data}->>'bookingId'=${r.id} or ${items.data}->>'sourceVisitId'=${r.id} or ${items.data}->>'replacementVisitId'=${r.id})`)).limit(1);
  if(linked)throw changed('A current or historical linked workflow requires individual review.');
  const pet=await native(tx,a.tenantId,'pet_profile',String(r.data.petId)),house=await native(tx,a.tenantId,'household',String(pet.data.householdId)),q=await native(tx,a.tenantId,'worker_qualification',String(r.data.workerQualificationId));
  const room=r.data.roomId?await native(tx,a.tenantId,'pet_room',String(r.data.roomId)):null;
  if(pet.status!=='active'||house.status!=='active'||q.status!=='qualified'||room&&room.status!=='available'||typeof r.data.date!=='string'||typeof r.data.duration!=='number')throw changed();
  return {r,pet,house,q,room,auditId:audit[0].id,date:r.data.date,start:String(r.data.startTime),duration:r.data.duration,turnaround:room?Number(room.data.turnaroundMinutes):0};
 };
 const first=await prepare(p.first),second=await prepare(p.second);
 if(first.date!==second.date||first.start===second.start)throw changed('Choose different start times on the same service date.');
 const move=(x:typeof first,to:string)=>{
  if(!petRoomInterval(x.start,x.duration,x.turnaround)||!petRoomInterval(to,x.duration,x.turnaround))throw changed('The retained service duration and turnaround must fit the local day.');
  try{const before=resolvePetOccurrence(x.date,x.start,p.timeZone,x.duration+x.turnaround),after=resolvePetOccurrence(x.date,to,p.timeZone,x.duration+x.turnaround);if(Date.parse(before.startsAtUtc)<=now||Date.parse(after.startsAtUtc)<=now)throw Error();}catch{throw changed('Both exact local slots must be future, unambiguous appointment times.');}
  const data=petContract.service_booking.parse({...x.r.data,startTime:to});if(dataHash(data)!==dataHash({...x.r.data,startTime:to}))throw changed('Only start time may change.');
  return {row:x.r,data,view:{visitId:x.r.id,version:x.r.version,title:x.r.title,pet:x.pet.title,worker:x.q.title,room:x.room?.title??null,date:x.date,from:x.start,to,duration:x.duration},evidence:[stable(x.r),stable(x.pet),stable(x.house),stable(x.q),x.room?stable(x.room):null,x.auditId]};
 };
 const pair=[move(first,second.start),move(second,first.start)],entries=pair.map(x=>x.view);
 const reviewDigest=hash(['pet-slot-swap-v1',a.tenantId,a.userId,p.timeZone,p.first.visitId,p.first.version,p.second.visitId,p.second.version,entries,pair.map(x=>x.evidence)]);
 return {pair,view:{tenantId:a.tenantId,...p,reviewDigest,entries}};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const found=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,receiptKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!found.length)return null;const row=found[0],d=receiptData.safeParse(row.data);
 if(found.length!==1||row.deletedAt||row.status!=='recorded'||row.version!==1||row.createdByUserId!==a.userId||!d.success||expected&&(d.data.reviewDigest!==expected.reviewDigest||d.data.timeZone!==expected.timeZone||d.data.firstVisitId!==expected.first.visitId||d.data.firstVersion!==expected.first.version||d.data.secondVisitId!==expected.second.visitId||d.data.secondVersion!==expected.second.version))throw changed();
 const entries=z.array(receiptFact).length(2).parse(JSON.parse(d.data.entriesJson));
 if(entries[0].visitId!==d.data.firstVisitId||entries[0].version!==d.data.firstVersion||entries[1].visitId!==d.data.secondVisitId||entries[1].version!==d.data.secondVersion||entries[0].from!==entries[1].to||entries[1].from!==entries[0].to||entries[0].from===entries[1].from)throw changed();
 const current:(z.infer<typeof receiptFact>&{currentVersion:number;currentStatus:string})[]=[];for(const e of entries){const v=await native(tx,a.tenantId,'service_booking',e.visitId);if(e.movedVersion!==e.version+1||v.version<e.movedVersion||v.version===e.movedVersion&&(v.status!=='booked'||dataHash(v.data)!==e.targetHash))throw changed();current.push({...e,currentVersion:v.version,currentStatus:v.status});}
 return {id:row.id,commandId,reviewDigest:d.data.reviewDigest,timeZone:d.data.timeZone,first:{visitId:d.data.firstVisitId,version:d.data.firstVersion},second:{visitId:d.data.secondVisitId,version:d.data.secondVersion},recordedAt:d.data.recordedAt,entries:current};
}
export function registerPetSlotSwap(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const c=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(c.rows[0]?.ms))throw changed();return c.rows[0].ms;}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact current visits and calendar time zone.'}):reply.code(409).send({error:'The appointment swap could not be verified. Check the exact receipt.'});
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=reviewSchema.parse(req.body);return await db.transaction(async tx=>(await plan(tx,a,p,await authorize(tx,a))).view);}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  const now=await authorize(tx,a),old=await receipt(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};
  const exact={first:p.first,second:p.second,timeZone:p.timeZone},review=await plan(tx,a,exact,now);
  if(review.view.reviewDigest!==p.reviewDigest)throw changed();
  // Stage the two actual final slot values inside this one tenant-locked transaction.
  // Validate each native booking against the combined final calendar; any refusal
  // rolls both rows back. No temporary cancellation, release or outside visibility.
  const staged:Row[]=[];
  for(const x of review.pair){const [saved]=await tx.update(items).set({data:x.data,version:x.row.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'service_booking'),eq(items.id,x.row.id),eq(items.version,x.row.version),eq(items.status,'booked'))).returning();if(!saved)throw changed();staged.push(saved);}
  for(const [i,x] of review.pair.entries()){await guard(tx,a.tenantId,a.userId,{status:'booked',data:x.data},x.row);if(dataHash(x.data)!==dataHash(staged[i].data)||dataHash(x.data)!==dataHash({...x.row.data,startTime:x.view.to}))throw changed();}
  const entries:z.infer<typeof receiptFact>[]=[];
  for(const [i,x] of review.pair.entries()){const moved=staged[i];entries.push(receiptFact.parse({visitId:x.row.id,version:x.row.version,from:x.view.from,to:x.view.to,movedVersion:moved.version,targetHash:dataHash(moved.data)}));await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:x.row.itemType,entityId:x.row.id,metadata:{moduleSlug:slug,from:'booked',status:'booked',version:moved.version,source:'exact_same_day_slot_swap'}});}
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,title:'Private same-day appointment slot swap',status:'recorded',createdByUserId:a.userId,data:receiptData.parse({timeZone:exact.timeZone,firstVisitId:exact.first.visitId,firstVersion:exact.first.version,secondVisitId:exact.second.visitId,secondVersion:exact.second.version,commandId:p.commandId,reviewDigest:p.reviewDigest,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
