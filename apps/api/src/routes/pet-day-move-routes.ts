import {petWorkerHoursEvidence} from '../lib/industry/pet-worker-hours.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {normalizePetClassZone,resolvePetOccurrence,isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import {petRoomInterval} from '../lib/industry/pet-room-capacity.js';
import {currentPetEligibilityReview} from '../lib/industry/pet-eligibility.js';
import {readPetPackageReconciliation} from '../lib/industry/pet-package-reconciliation.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',receiptType='private_single_day_reschedule';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),zone=z.string().trim().min(1).max(100);
const offset=z.number().int().min(-180).max(180).refine(n=>n!==0&&n%5===0);
const closureReason=z.enum(['maintenance','cleaning','operational_unavailability']);
const dates=z.object({from:day,to:day,timeZone:zone,minutes:offset.optional(),packageId:id.optional(),packageVersion:ver.optional(),sourceQualificationId:id.optional(),replacementQualificationId:id.optional(),replacementQualificationVersion:ver.optional(),sourceRoomId:id.optional(),sourceRoomVersion:ver.optional(),replacementRoomId:id.optional(),replacementRoomVersion:ver.optional(),closureReason:closureReason.optional()}).strict(),pin=z.object({visitId:id,visitVersion:ver,reviewDigest:digest}).strict();
const command=dates.extend({commandId:id,selected:z.array(pin).min(1).max(12),confirmed:z.literal(true)}).strict();
const fact=pin.extend({date:day,startTime:time,originalStartTime:time.optional(),duration:z.number().int().min(5).max(480),movedVersion:ver,sourceDataDigest:digest,targetDataDigest:digest,originalQualificationId:id.optional(),replacementQualificationId:id.optional(),originalRoomId:id.optional(),replacementRoomId:id.optional()}).strict();
const balanceSchema=z.object({issued:z.number().int().min(1),unallocated:z.number().int().min(0),reserved:z.number().int().min(0),consumed:z.number().int().min(0),released:z.number().int().min(0)}).strict();
const receiptSchema=dates.extend({packageBalanceJson:z.string().max(500).optional(),closureId:id.optional(),commandId:id,entriesJson:z.string().max(10000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;userId:string};type Dates=z.infer<typeof dates>;type Command=z.infer<typeof command>;
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Row)=>Promise<void>;
type ClosureGuard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),sorted=(data:Data)=>Object.entries(data).sort(([a],[b])=>a.localeCompare(b));
const stable=(r:Row)=>[r.id,r.version,r.status,sorted(r.data)];
const changed=(s='The exact current appointments or destination scheduling evidence changed. Review the proposed day again.')=>new Refusal(409,s);
const missing=()=>new Refusal(404,'Exact ordinary visit or current manager authorization unavailable.');
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
function validateDates(p:Dates,now:number){
 if(!!p.packageId!==!!p.packageVersion)throw changed('Select an exact package with its current version, or choose uncredited visits.');
 const reassignment=!!p.replacementQualificationId,relocation=!!p.replacementRoomId;
 if(relocation!==!!p.sourceRoomId||relocation!==!!p.sourceRoomVersion||relocation!==!!p.replacementRoomVersion||relocation&&(p.sourceRoomId===p.replacementRoomId||p.from!==p.to||!!p.minutes||!!p.packageId||reassignment))throw changed('Choose two distinct exact managed rooms for one unchanged uncredited service day.');
 if(p.closureReason&&(!relocation||p.from<=new Date(now).toISOString().slice(0,10)))throw changed('Atomic room closure requires a future full room date and exact replacement room.');
 if(reassignment!==!!p.sourceQualificationId||reassignment!==!!p.replacementQualificationVersion||reassignment&&(p.sourceQualificationId===p.replacementQualificationId||p.from!==p.to||!!p.packageId))throw changed('Choose different exact source and replacement qualifications for one uncredited service day.');
 if(!reassignment&&!relocation&&((p.from===p.to&&!p.minutes)||!isDefinitelyUpcomingPetClass({date:p.from},now)||!isDefinitelyUpcomingPetClass({date:p.to},now)||Math.abs(Date.parse(p.from)-Date.parse(p.to))>90*86400000))
  throw changed('Choose future dates at least two UTC dates ahead, within 90 days, with distinct dates or an explicit time adjustment.');
 try{if(normalizePetClassZone(p.timeZone)!==p.timeZone)throw Error();}catch{throw new Refusal(400,'Choose the exact canonical appointment calendar time zone, for example America/New_York.');}
}
async function calendar(tx:Tx,t:string,p:Dates){
 const target=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  sql`((${items.itemType} in ('industry_v1:service_booking','industry_v1:group_class') and ${items.data}->>'date'=${p.to} and ${items.status} in ('booked','arrived','completed','open')) or
       (${items.itemType} in ('industry_v1:worker_time_off','industry_v1:worker_availability','industry_v1:pet_room','industry_v1:pet_room_closure','industry_v1:worker_qualification') and ${items.status} in ('active','available','closed_for_booking','qualified','revoked')) or
       (${items.itemType} in ('industry_v1:private_class_staffing','industry_v1:private_class_staffing_release')))`)).limit(1001).for('share');
 if(target.length>1000)throw changed('Destination planning evidence exceeds the bounded day desk; review individual appointments.');
 return hash(target.sort((a,b)=>a.id.localeCompare(b.id)).map(stable));
}
async function packageEvidence(tx:Tx,a:Actor,p:Dates){
 if(!p.packageId)return null;
 const pack=await native(tx,a.tenantId,'visit_package',p.packageId),terms=petContract.visit_package.parse(pack.data);
 if(pack.status!=='issued'||pack.version!==p.packageVersion||!terms.serviceType||!day.safeParse(terms.validFrom).success||!day.safeParse(terms.validThrough).success||
  [p.from,p.to].some(d=>d<String(terms.validFrom)||d>String(terms.validThrough)))throw changed('Choose an exact dated service package covering both dates.');
 const stamp=await tx.execute<{day:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day`),today=day.parse(stamp.rows[0]?.day);
 const checked=await readPetPackageReconciliation(tx,a.tenantId,pack.id,pack.version,today,today);
 if(checked.state!=='checked'||!checked.complete)throw changed('Exact package ledger is incomplete. Reconcile it before moving reserved appointments.');
 const balance=balanceSchema.parse({issued:checked.issuedCredits,unallocated:checked.currentUnallocated,reserved:checked.current.reserved,consumed:checked.current.consumed,released:checked.current.released});
 const freezes=await tx.select().from(items).where(and(scope(a.tenantId,'package_freeze'),sql`${items.data}->>'packageId'=${pack.id}`)).limit(251).for('share');
 if(freezes.length>250)throw changed('Package freeze evidence exceeds this bounded desk.');
 if(freezes.some(r=>r.status==='active'&&(!day.safeParse(r.data.from).success||!day.safeParse(r.data.through).success||[p.from,p.to].some(d=>d>=String(r.data.from)&&d<=String(r.data.through)))))throw changed('An active freeze covers source or destination, or freeze evidence is invalid.');
 return {pack,balance,proof:hash([stable(pack),balance,freezes.sort((a,b)=>a.id.localeCompare(b.id)).map(stable),checked])};
}
async function evidence(tx:Tx,a:Actor,r:Row,p:Dates,now:number,calendarDigest:string,guard:Guard,packageProof:Awaited<ReturnType<typeof packageEvidence>>){
 if(r.status!=='booked'||r.version!==1||r.data.date!==p.from||(r.data.packageId??null)!==(p.packageId??null)||r.data.visitSeriesId!==undefined||r.data.seriesOriginalDate!==undefined||r.data.applyRequestReviewId!==undefined||
  !id.safeParse(r.data.petId).success||!id.safeParse(r.data.workerQualificationId).success||!time.safeParse(r.data.startTime).success||
  (!p.replacementQualificationId&&!p.replacementRoomId&&!isDefinitelyUpcomingPetClass(r.data,now))||p.sourceQualificationId&&r.data.workerQualificationId!==p.sourceQualificationId||p.sourceRoomId&&r.data.roomId!==p.sourceRoomId)throw changed('Only untouched standalone qualified-worker appointments for this exact package or uncredited selection can move here.');
 const audit=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,r.id),inArray(activityFeed.action,[slug+'_industry_created',slug+'_industry_updated']))).limit(2);
 if(audit.length!==1||audit[0].action!==slug+'_industry_created'||audit[0].entityType!==r.itemType||audit[0].metadata?.moduleSlug!==slug||audit[0].metadata?.status!=='booked'||
  audit[0].metadata?.source!==undefined||audit[0].createdAt.getTime()!==r.createdAt.getTime())throw changed('This booking has a separate or unverified creation history.');
 const [linked]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),sql`${items.id}<>${r.id} and
  (${items.data}->>'visitId'=${r.id} or ${items.data}->>'targetVisitId'=${r.id} or ${items.data}->>'bookingId'=${r.id} or ${items.data}->>'sourceVisitId'=${r.id} or ${items.data}->>'replacementVisitId'=${r.id})`)).limit(1);
 if(linked)throw changed('A current or historical linked workflow requires the original appointment desk.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(r.data.petId)),house=await native(tx,a.tenantId,'household',String(pet.data.householdId)),q=await native(tx,a.tenantId,'worker_qualification',String(r.data.workerQualificationId));
 if(pet.status!=='active'||house.status!=='active'||(!p.replacementQualificationId&&q.status!=='qualified'))throw changed();
 const replacement=p.replacementQualificationId?await native(tx,a.tenantId,'worker_qualification',p.replacementQualificationId):null;
 if(replacement&&(replacement.version!==p.replacementQualificationVersion||replacement.status!=='qualified'||replacement.data.workerId===q.data.workerId||!id.safeParse(replacement.data.workerId).success))throw changed('Select a different currently qualified account.');
 if(packageProof&&(packageProof.pack.data.petId!==pet.id||packageProof.pack.data.serviceType!==r.data.serviceType))throw changed('The selected reservation is not the exact service-matched package.');
 const room=r.data.roomId===null||r.data.roomId===undefined?null:await native(tx,a.tenantId,'pet_room',String(r.data.roomId));
 if(room&&room.status!=='available')throw changed('Current managed room is unavailable.');
 const targetRoom=p.replacementRoomId?await native(tx,a.tenantId,'pet_room',p.replacementRoomId):null;
 if(targetRoom&&(!room||room.id!==p.sourceRoomId||room.version!==p.sourceRoomVersion||targetRoom.version!==p.replacementRoomVersion||targetRoom.status!=='available'||typeof targetRoom.data.roomLabel!=='string'))throw changed('Choose the exact available replacement room and current original room.');
 const duration=Number(r.data.duration),turnaround=room?Number(room.data.turnaroundMinutes):0,targetTurnaround=targetRoom?Number(targetRoom.data.turnaroundMinutes):turnaround;
 const originalStartTime=String(r.data.startTime),[hours,minutes]=originalStartTime.split(':').map(Number),total=hours*60+minutes+(p.minutes??0);
 if(total<0||total>=1440)throw changed('Time adjustment would cross the local date.');
 const targetStartTime=String(Math.floor(total/60)).padStart(2,'0')+':'+String(total%60).padStart(2,'0');
 if(!petRoomInterval(originalStartTime,duration,turnaround)||!petRoomInterval(targetStartTime,duration,targetTurnaround))throw changed('Visit and turnaround do not fit the local day.');
 let sourceUtc:string,targetUtc:string;
 try{sourceUtc=resolvePetOccurrence(p.from,String(r.data.startTime),p.timeZone,duration+turnaround).startsAtUtc;
  targetUtc=resolvePetOccurrence(p.to,targetStartTime,p.timeZone,duration+targetTurnaround).startsAtUtc;}
 catch{throw changed('Source or destination local slot is skipped, repeated, or crosses a clock change.');}
 if(Date.parse(sourceUtc)<=now||Date.parse(targetUtc)<=now)throw changed();
 if(replacement&&p.minutes){const hours=await petWorkerHoursEvidence(tx,a.tenantId,String(replacement.data.workerId),{date:p.to,startTime:targetStartTime,duration});if(hours.state!=='within')throw changed('A shifted replacement requires current recorded working hours covering the exact new service interval.');}
 const workerData:Data=replacement?{workerQualificationId:replacement.id,staff:replacement.title}:{};
 const roomData:Data=targetRoom?{roomId:targetRoom.id,location:String(targetRoom.data.roomLabel)}:{};
 const next=petContract.service_booking.parse({...r.data,date:p.to,startTime:targetStartTime,...workerData,...roomData});
 await guard(tx,a.tenantId,a.userId,{status:'booked',data:next},r);
 if(hash(sorted(next))!==hash(sorted({...r.data,date:p.to,startTime:targetStartTime,...workerData,...roomData})))throw changed('Native scheduling would alter a field other than the date or reviewed time. Use individual reschedule.');
 const clearance=await currentPetEligibilityReview(tx,a.tenantId,pet.id,p.to);
 const view={visitId:r.id,visitVersion:r.version,pet:pet.title,worker:q.title,...(replacement?{replacementWorker:replacement.title,originalQualificationId:q.id,replacementQualificationId:replacement.id}:{}),room:room?.title??null,...(targetRoom?{originalRoomId:room!.id,replacementRoomId:targetRoom.id,replacementRoom:targetRoom.title,replacementRoomLabel:String(targetRoom.data.roomLabel),targetTurnaround}:{}),sourceDate:p.from,targetDate:p.to,startTime:originalStartTime,...(p.minutes?{targetStartTime}:{}),duration,turnaround,sourceUtc,targetUtc};
 const reviewDigest=hash(['pet-single-day-move-v1',a.tenantId,a.userId,p,view,stable(r),stable(pet),stable(house),stable(q),replacement?stable(replacement):null,room?stable(room):null,targetRoom?stable(targetRoom):null,clearance,calendarDigest,audit[0].id,packageProof?.proof??null]);
 return {view:{...view,reviewDigest},next};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptType),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptSchema.safeParse(r.data);if(rows.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId)throw changed();
 const entries=z.array(fact).min(1).max(12).parse(JSON.parse(d.data.entriesJson));
 const absolute=(t:string)=>{const [h,m]=t.split(':').map(Number);return h*60+m;};
 if(new Set(entries.map(x=>x.visitId)).size!==entries.length||entries.some(x=>x.movedVersion!==x.visitVersion+1||x.date!==d.data.to||x.originalQualificationId!==d.data.sourceQualificationId||x.replacementQualificationId!==d.data.replacementQualificationId||x.originalRoomId!==d.data.sourceRoomId||x.replacementRoomId!==d.data.replacementRoomId||(d.data.minutes?(x.originalStartTime===undefined||absolute(x.startTime)-absolute(x.originalStartTime)!==d.data.minutes):x.originalStartTime!==undefined))||
  expected&&(expected.from!==d.data.from||expected.to!==d.data.to||expected.timeZone!==d.data.timeZone||expected.minutes!==d.data.minutes||expected.packageId!==d.data.packageId||expected.packageVersion!==d.data.packageVersion||expected.sourceQualificationId!==d.data.sourceQualificationId||expected.replacementQualificationId!==d.data.replacementQualificationId||expected.replacementQualificationVersion!==d.data.replacementQualificationVersion||expected.sourceRoomId!==d.data.sourceRoomId||expected.sourceRoomVersion!==d.data.sourceRoomVersion||expected.replacementRoomId!==d.data.replacementRoomId||expected.replacementRoomVersion!==d.data.replacementRoomVersion||expected.closureReason!==d.data.closureReason||expected.selected.length!==entries.length||
   expected.selected.some((x,i)=>Object.keys(x).some(k=>x[k as keyof typeof x]!==entries[i][k as keyof typeof x]))))throw changed();
 const balance=d.data.packageBalanceJson?balanceSchema.parse(JSON.parse(d.data.packageBalanceJson)):null;
 if(!!balance!==!!d.data.packageId||!!d.data.packageId!==!!d.data.packageVersion)throw changed();
 if(!!d.data.closureId!==!!d.data.closureReason)throw changed();
 const closure=d.data.closureId?await native(tx,a.tenantId,'pet_room_closure',d.data.closureId):null;
 if(closure&&(closure.createdByUserId!==a.userId||closure.data.roomId!==d.data.sourceRoomId||closure.data.roomVersion!==d.data.sourceRoomVersion||closure.data.fromDate!==d.data.from||closure.data.throughDate!==d.data.from||closure.data.reason!==d.data.closureReason||!(closure.version===1&&closure.status==='closed_for_booking'||closure.version===2&&closure.status==='released')))throw changed();
 const current=[];
 for(const e of entries){const v=await native(tx,a.tenantId,'service_booking',e.visitId);
  if((v.data.packageId??null)!==(d.data.packageId??null)||v.version<e.movedVersion||v.version===e.movedVersion&&(v.status!=='booked'||hash(sorted(v.data))!==e.targetDataDigest))throw changed();
  current.push({...e,currentDate:v.data.date,currentStartTime:v.data.startTime,currentStatus:v.status,currentVersion:v.version});}
 return {receiptId:r.id,commandId,from:d.data.from,to:d.data.to,timeZone:d.data.timeZone,...(d.data.minutes?{minutes:d.data.minutes}:{}),...(d.data.packageId?{packageId:d.data.packageId,packageVersion:d.data.packageVersion,packageBalance:balance}:{}),...(d.data.replacementQualificationId?{sourceQualificationId:d.data.sourceQualificationId,replacementQualificationId:d.data.replacementQualificationId,replacementQualificationVersion:d.data.replacementQualificationVersion}:{}),...(d.data.replacementRoomId?{sourceRoomId:d.data.sourceRoomId,sourceRoomVersion:d.data.sourceRoomVersion,replacementRoomId:d.data.replacementRoomId,replacementRoomVersion:d.data.replacementRoomVersion}:{}),...(closure?{closureReason:d.data.closureReason,closureId:closure.id,closureStatus:closure.status,closureVersion:closure.version}:{}),recordedAt:d.data.recordedAt,entries:current};
}
export function registerPetDayMove(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard,closureGuard:ClosureGuard){
 const opts={preHandler:guards,bodyLimit:12000,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};
 }
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const c=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(c.rows[0]?.ms))throw changed();return c.rows[0].ms;}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check exact source/destination dates, time zone and selected visit confirmation.'}):reply.code(503).send({error:'Day move unavailable. Recover the original receipt before another write.'});}
 app.get(path,opts,async(req,reply)=>{try{const a=actor(req),p=dates.extend({minutes:z.string().regex(/^-?[0-9]{1,3}$/).transform(Number).pipe(offset).optional(),packageVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver).optional(),replacementQualificationVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver).optional(),sourceRoomVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver).optional(),replacementRoomVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver).optional()}).parse(req.query);return await db.transaction(async tx=>{
  const now=await authorize(tx,a);validateDates(p,now);const cal=await calendar(tx,a.tenantId,p),pack=await packageEvidence(tx,a,p);
  const rows=await tx.select().from(items).where(and(scope(a.tenantId,'service_booking'),eq(items.status,'booked'),sql`${items.data}->>'date'=${p.from}`)).orderBy(sql`${items.data}->>'startTime'`,items.id).limit(81).for('share');
  if(rows.length>80)throw changed('More than 80 appointments today. Use individual rescheduling.');
  const entries:Awaited<ReturnType<typeof evidence>>['view'][]=[];let excluded=0;
  for(const r of rows){try{entries.push((await evidence(tx,a,r,p,now,cal,guard,pack)).view);}catch(e){if(e instanceof Refusal||e instanceof z.ZodError)excluded++;else throw e;}}
  if(p.closureReason){
   const occupied=await tx.select({id:items.id}).from(items).where(and(scope(a.tenantId,'service_booking'),inArray(items.status,['booked','arrived']),sql`${items.data}->>'roomId'=${p.sourceRoomId} and ${items.data}->>'date'=${p.from}`)).limit(13).for('share');
   if(occupied.length<1||occupied.length>12||occupied.length!==entries.length||occupied.some(r=>!entries.some(e=>e.visitId===r.id)))throw changed('Every open source room visit must be an eligible ordinary future relocation (1–12 visits). Resolve linked or arrived visits separately before closing.');
  }
  return {tenantId:a.tenantId,...p,...(pack?{packageBalance:pack.balance}:{}),entries,excluded};
 });}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);if(new Set(p.selected.map(x=>x.visitId)).size!==p.selected.length)throw changed();
  return await db.transaction(async tx=>{const now=await authorize(tx,a),old=await receipt(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};
   validateDates(p,now);const exactDates={from:p.from,to:p.to,timeZone:p.timeZone,...(p.minutes?{minutes:p.minutes}:{}),...(p.packageId?{packageId:p.packageId,packageVersion:p.packageVersion}:{}),...(p.replacementQualificationId?{sourceQualificationId:p.sourceQualificationId,replacementQualificationId:p.replacementQualificationId,replacementQualificationVersion:p.replacementQualificationVersion}:{}),...(p.replacementRoomId?{sourceRoomId:p.sourceRoomId,sourceRoomVersion:p.sourceRoomVersion,replacementRoomId:p.replacementRoomId,replacementRoomVersion:p.replacementRoomVersion}:{}),...(p.closureReason?{closureReason:p.closureReason}:{})},cal=await calendar(tx,a.tenantId,exactDates),pack=await packageEvidence(tx,a,exactDates),reviewed=[];
   for(const x of p.selected){const r=await native(tx,a.tenantId,'service_booking',x.visitId),e=await evidence(tx,a,r,exactDates,now,cal,guard,pack);
    if(r.version!==x.visitVersion||e.view.reviewDigest!==x.reviewDigest)throw changed();reviewed.push({r,e,x});}
   const entries=[];
   for(const x of reviewed){
    // Rerun native guard after preceding selected moves so combined capacity and overlap are atomic.
    await guard(tx,a.tenantId,a.userId,{status:'booked',data:x.e.next},x.r);
    if(hash(sorted(x.e.next))!==hash(sorted({...x.r.data,date:p.to,startTime:x.e.view.targetStartTime??x.e.view.startTime,...(p.replacementQualificationId?{workerQualificationId:p.replacementQualificationId,staff:x.e.view.replacementWorker!}:{}),...(p.replacementRoomId?{roomId:p.replacementRoomId,location:x.e.view.replacementRoomLabel!}:{})})))throw changed();
    const [moved]=await tx.update(items).set({data:x.e.next,version:x.r.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'service_booking'),eq(items.id,x.r.id),eq(items.status,'booked'),eq(items.version,x.r.version))).returning();
    if(!moved)throw changed();entries.push(fact.parse({...x.x,date:p.to,startTime:x.e.view.targetStartTime??x.e.view.startTime,...(p.minutes?{originalStartTime:x.e.view.startTime}:{}),duration:x.e.view.duration,movedVersion:moved.version,sourceDataDigest:hash(sorted(x.r.data)),targetDataDigest:hash(sorted(moved.data)),...(p.replacementQualificationId?{originalQualificationId:p.sourceQualificationId,replacementQualificationId:p.replacementQualificationId}:{}),...(p.replacementRoomId?{originalRoomId:p.sourceRoomId,replacementRoomId:p.replacementRoomId}:{})}));
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:x.r.itemType,entityId:x.r.id,metadata:{moduleSlug:slug,from:'booked',status:'booked',version:moved.version,source:p.replacementRoomId?'single_day_room_relocation':p.replacementQualificationId?'single_day_reassignment':'single_day_move'}});
   }
   let closureId:string|undefined;
   if(p.closureReason){
    // No new service can appear between relocation and closure: the same native
    // tenant lock encloses both guards and writes. Any open/arrived/unmovable
    // original-room visit causes the native closure guard to roll back all moves.
    const data=petContract.pet_room_closure.parse({roomId:p.sourceRoomId,roomVersion:p.sourceRoomVersion,fromDate:p.from,throughDate:p.from,reason:p.closureReason});
    await closureGuard(tx,a.tenantId,a.userId,{status:'closed_for_booking',data});
    const [closed]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'pet_room_closure',status:'closed_for_booking',title:'Room booking closure after relocation',createdByUserId:a.userId,data}).returning();
    if(!closed)throw changed();closureId=closed.id;
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:closed.itemType,entityId:closed.id,metadata:{moduleSlug:slug,status:'closed_for_booking',source:'single_day_room_relocation'}});
   }
   if(pack){const after=await packageEvidence(tx,a,exactDates);if(!after||hash(after.balance)!==hash(pack.balance))throw changed('The package ledger changed unexpectedly. All appointment moves were rolled back.');}
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+receiptType,status:'recorded',title:'Private exact day move receipt',createdByUserId:a.userId,
    data:receiptSchema.parse({...exactDates,...(closureId?{closureId}:{}),...(pack?{packageBalanceJson:JSON.stringify(pack.balance)}:{}),commandId:p.commandId,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
   return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId,p)};
  });
 }catch(e){return fail(reply,e);}});
}
