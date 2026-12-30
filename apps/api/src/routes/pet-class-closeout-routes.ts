import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import type {TenantContext} from '../lib/tenant-auth.js';
import {petClassAttendanceWindow} from '../lib/industry/pet-class-calendar.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';

const slug='pet-service-manager',kind='industry_v1:private_class_closeout_receipt';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const pin=z.object({classId:id,classVersion:version}).strict();
const query=pin.extend({classVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const choice=z.object({seatId:id,version,outcome:z.enum(['attended','no_show','cancelled'])}).strict();
const choices=z.array(choice).min(1).max(20);
const command=pin.extend({reviewDigest:digest,commandId:id,choices,interrupted:z.literal(true).optional(),confirmed:z.literal(true)}).strict().refine(p=>p.interrupted===true||p.choices.every(c=>c.outcome!=='cancelled'));
const receiptQuery=query.extend({reviewDigest:digest,commandId:id}).strict();
const receiptData=pin.extend({reviewDigest:digest,commandId:id,choices:z.string().min(1).max(3000),interrupted:z.literal(true).optional(),recordedAt:z.string().datetime(),withdrawn:z.number().int().min(0).max(200)}).strict();
type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;
const scope=(tenant:string,type:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt));
const changed=(message='The current class roster or review changed. Reload before continuing.')=>new Refusal(409,message);
const missing=()=>new Refusal(404,'The exact class closeout is not available.');
const stable=(r:Item)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const clock=async(tx:Tx)=>{const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);const ms=r.rows[0]?.ms;if(!Number.isFinite(ms))throw changed();return ms;};
const find=async(tx:Tx,t:string,type:string,record:string)=>(await tx.select().from(items).where(and(scope(t,type),eq(items.id,record))).limit(1).for('share'))[0];
async function cohort(tx:Tx,t:string,type:string,classId:string,max:number){
 const rows=await tx.select().from(items).where(and(scope(t,type),sql`${items.data}->>'classId'=${classId}`)).limit(max+1).for('update');
 if(rows.length>max)throw changed('This roster exceeds the bounded closeout desk. Use the individual roster actions.');
 return rows.sort((a,b)=>a.id.localeCompare(b.id));
}
const classArrivalKind='industry_v1:private_class_reservation_arrival',classDepartureKind='industry_v1:private_class_reservation_departure',classActivityKind='industry_v1:private_class_activity_observation',staffingKind='industry_v1:private_class_staffing',responseKind='industry_v1:private_class_staffing_response';
const timestamp=z.string().datetime();
const arrivalData=z.object({classId:id,classVersion:version,staffingId:id,membershipId:id,reservationId:id,reservationVersion:version,recordedAt:timestamp}).strict();
const claimData=z.object({classId:id,classVersion:version,qualificationId:id,qualificationVersion:version,workerId:id,recordedAt:timestamp,replacesStaffingId:id.optional(),replacementReason:z.enum(['trainer_unavailable','schedule_change','qualification_change']).optional()}).strict();
const responseData=z.object({classId:id,classVersion:version,staffingId:id,membershipId:id,decision:z.literal('acknowledged'),recordedAt:timestamp}).strict();
async function arrivalEvidence(tx:Tx,t:string,session:Item,window:{start:number;end:number}){
 // Historical observation: current trainer assignment may have changed. Validate
 // the original same-class claim and acknowledged membership epoch, not current
 // membership, and reveal only the bounded observed timestamp to the manager.
 const history=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[classArrivalKind,classDepartureKind,classActivityKind,staffingKind,responseKind]),sql`${items.data}->>'classId'=${session.id}`)).limit(121).for('share');
 if(history.length>120)throw changed('Arrival custody is too large for this closeout. Review individual reservations.');
 const witnesses=history.filter(r=>r.itemType===classArrivalKind);
 if(witnesses.some(r=>!id.safeParse(r.data.reservationId).success))throw changed('An arrival record is missing its reservation identity. Review the individual roster.');
 const exact=(r:Item,status:string)=>r.version===1&&!r.deletedAt&&r.status===status;
 const bySeat=(seat:Item):{state:'none'|'recorded'|'unverified';recordedAt:string|null}=>{
  const rows=witnesses.filter(r=>r.data.reservationId===seat.id);
  if(!rows.length)return {state:'none',recordedAt:null};
  const unknown={state:'unverified' as const,recordedAt:null};
  const current=rows.filter(r=>r.data.reservationVersion===seat.version);
  if(rows.length!==1||current.length!==1)return unknown;
  const w=current[0],a=arrivalData.safeParse(w.data);
  if(!a.success||!exact(w,'recorded')||a.data.classVersion!==session.version||!w.createdByUserId)return unknown;
  const claim=history.find(r=>r.id===a.data.staffingId&&r.itemType===staffingKind),c=claimData.safeParse(claim?.data);
  const responses=history.filter(r=>r.itemType===responseKind&&r.data.staffingId===a.data.staffingId),response=responses[0],r=responseData.safeParse(response?.data);
  const at=Date.parse(a.data.recordedAt);
  if(!claim||!exact(claim,'confirmed')||!c.success||c.data.classVersion!==session.version||c.data.workerId!==w.createdByUserId||
    responses.length!==1||!exact(response,'recorded')||!r.success||r.data.classVersion!==session.version||response.createdByUserId!==w.createdByUserId||
    r.data.membershipId!==a.data.membershipId||Date.parse(c.data.recordedAt)>Date.parse(r.data.recordedAt)||Date.parse(r.data.recordedAt)>at||
    at<window.start-30*60_000||at>=window.end)return unknown;
  return {state:'recorded',recordedAt:a.data.recordedAt};
 };
 return {bySeat,history:history.sort((a,b)=>a.id.localeCompare(b.id)).map(r=>[stable(r),r.createdByUserId,r.deletedAt])};
}
async function plan(tx:Tx,t:string,p:Pin,interrupted=false){
 const session=await find(tx,t,'industry_v1:group_class',p.classId);
 if(!session)throw missing();
 if(session.version!==p.classVersion||session.status!=='open')throw changed();
 const window=petClassAttendanceWindow(session.data);
 if(!window||window==='legacy'||window.end>await clock(tx))throw changed('Use this closeout after the exact published zoned class has ended.');
 const series=typeof session.data.seriesId==='string'?await find(tx,t,'industry_v1:class_series',session.data.seriesId):undefined;
 if(Object.hasOwn(session.data,'seriesId')&&(!series||series.status!=='published'))throw changed();
 const roster=await cohort(tx,t,'industry_v1:class_enrollment',session.id,200),queue=await cohort(tx,t,'industry_v1:class_waitlist',session.id,200);
 if(roster.some(r=>!['reserved','attended','no_show','cancelled'].includes(r.status))||queue.some(r=>!['queued','offered','accepted','expired','withdrawn','deferred'].includes(r.status)))throw changed();
 const active=roster.filter(r=>r.status!=='cancelled');
 if(active.length>Number(session.data.capacity)||new Set(active.map(r=>r.data.petId)).size!==active.length)throw changed();
 const arrival=await arrivalEvidence(tx,t,session,window);
 const departures=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,classDepartureKind),sql`${items.data}->>'classId'=${session.id}`)).limit(41).for('share');
 if(departures.length>40||departures.some(r=>!id.safeParse(r.data.reservationId).success||!roster.some(s=>s.id===r.data.reservationId)))throw changed('The early departure evidence needs individual review.');
 const activity=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,classActivityKind),sql`${items.data}->>'classId'=${session.id}`)).limit(13).for('share');
 const ordered=activity.sort((a,b)=>Number(a.data.ordinal)-Number(b.data.ordinal)),latest=ordered.at(-1);
 if(activity.length>12||ordered.some((r,i)=>r.deletedAt||r.version!==1||r.status!=='recorded'||r.data.classVersion!==session.version||r.data.ordinal!==i+1||r.data.previousId!==(i?ordered[i-1].id:null)||!['started','paused','resumed','finished','ended_early'].includes(String(r.data.activity))||typeof r.data.recordedAt!=='string'||!Number.isFinite(Date.parse(r.data.recordedAt))||Date.parse(r.data.recordedAt)<window.start||Date.parse(r.data.recordedAt)>=window.end))throw changed('Class activity evidence needs individual review.');
 // Historical actor/staffing acknowledgement is verified independently of today's trainer assignment.
 let state='not_started';
 for(const r of ordered){
  const d=r.data,claim=typeof d.staffingId==='string'?await find(tx,t,staffingKind,d.staffingId):undefined,c=claimData.safeParse(claim?.data);
  const responses=await tx.select().from(items).where(and(scope(t,responseKind),sql`${items.data}->>'staffingId'=${String(d.staffingId)}`)).limit(2).for('share'),response=responses[0],ack=responseData.safeParse(response?.data);
  const allowed=state==='not_started'?['started','ended_early']:state==='running'?['paused','finished','ended_early']:state==='paused'?['resumed','finished','ended_early']:[];
  if(!claim||claim.version!==1||claim.status!=='confirmed'||!c.success||c.data.classId!==session.id||c.data.classVersion!==session.version||c.data.workerId!==r.createdByUserId||responses.length!==1||response.version!==1||response.status!=='recorded'||!ack.success||ack.data.classId!==session.id||ack.data.classVersion!==session.version||ack.data.membershipId!==d.membershipId||response.createdByUserId!==r.createdByUserId||Date.parse(ack.data.recordedAt)>Date.parse(String(d.recordedAt))||!allowed.includes(String(d.activity))||(['paused','ended_early'].includes(String(d.activity))?!['operational_limit','environment_unsuitable','rest_needed','staff_safety'].includes(String(d.reason)):d.reason!==undefined))throw changed('Class activity custody cannot be verified.');
  state=d.activity==='started'||d.activity==='resumed'?'running':String(d.activity);
 }
 for(const d of departures){const seat=roster.find(s=>s.id===d.data.reservationId)!;if(seat.status!=='reserved')continue;const origin=typeof d.data.arrivalId==='string'?await find(tx,t,classArrivalKind,d.data.arrivalId):undefined;
  if(!origin||arrival.bySeat(seat).state!=='recorded'||d.deletedAt||d.version!==1||d.status!=='recorded'||d.data.classVersion!==session.version||d.data.reservationVersion!==seat.version||origin.data.reservationId!==seat.id||origin.data.reservationVersion!==seat.version||origin.createdByUserId!==d.createdByUserId||origin.data.staffingId!==d.data.staffingId||origin.data.membershipId!==d.data.membershipId||typeof d.data.recordedAt!=='string'||!Number.isFinite(Date.parse(d.data.recordedAt))||Date.parse(d.data.recordedAt)<Math.max(window.start,Date.parse(String(origin.data.recordedAt)))||Date.parse(d.data.recordedAt)>=window.end)throw changed('Early departure custody cannot be verified.');
 }
 const wholeInterrupted=!!latest&&['paused','ended_early'].includes(String(latest.data.activity));
 const unresolvedDepartures=departures.filter(r=>roster.some(s=>s.id===r.data.reservationId&&s.status==='reserved'));
 const hasInterruption=wholeInterrupted||unresolvedDepartures.length>0;
 if(!interrupted&&hasInterruption&&roster.some(s=>s.status==='reserved'))throw changed('Class interruption observed. Use the explicit interrupted-class review or review each unresolved reservation individually.');
 if(interrupted&&!hasInterruption)throw changed('No exact interruption or early departure was found for this roster.');
 const seats=[];
 for(const r of roster.filter(r=>r.status==='reserved')){
  if(!id.safeParse(r.data.petId).success||!version.safeParse(r.version).success)throw changed();
  const pet=await find(tx,t,'industry_v1:pet_profile',String(r.data.petId));
  const house=pet&&id.safeParse(pet.data.householdId).success?await find(tx,t,'industry_v1:household',String(pet.data.householdId)):undefined;
  if(!pet||!house||!pet.title.trim()||!house.title.trim())throw changed('A reserved pet or household cannot be identified. Review the individual roster.');
  seats.push({seatId:r.id,version:r.version,petId:pet.id,petLabel:pet.title,householdLabel:house.title,arrival:arrival.bySeat(r),...(interrupted?{interruption:wholeInterrupted?'class_interrupted':unresolvedDepartures.some(d=>d.data.reservationId===r.id)?'early_departure':'none'}:{}),identity:[pet.id,pet.version,pet.title,house.id,house.version,house.title]});
 }
 if(!seats.length||new Set(seats.map(s=>JSON.stringify([s.petLabel.trim().toLowerCase(),s.householdLabel.trim().toLowerCase()]))).size!==seats.length)throw changed('No unresolved seats or ambiguous pet names. Use individual roster actions.');
 const withdrawal=queue.filter(r=>['queued','offered'].includes(r.status));
 const reviewDigest=hash([stable(session),series?stable(series):null,roster.map(stable),queue.map(stable),seats,arrival.history,...(interrupted?['interrupted-class-closeout-v1']:[])]);
 return {session,roster,withdrawal,view:{tenantId:t,...p,...(interrupted?{interrupted:true}:{}),reviewDigest,seats:seats.map(({identity:_,...s})=>s),withdrawn:withdrawal.length}};
}
async function receipt(tx:Tx,t:string,actor:string,p:Pin&{reviewDigest:string;commandId:string}){
 const rows=await tx.select().from(items).where(and(scope(t,kind),sql`${items.data}->>'commandId'=${p.commandId}`)).limit(2);
 if(!rows.length)return null;
 const row=rows[0],parsed=receiptData.safeParse(row.data);
 if(rows.length!==1||row.createdByUserId!==actor||row.status!=='recorded'||row.version!==1||!parsed.success)throw changed();
 const d=parsed.data;
 if(d.classId!==p.classId||d.classVersion!==p.classVersion||d.reviewDigest!==p.reviewDigest||d.commandId!==p.commandId)throw changed();
 const result=choices.parse(JSON.parse(d.choices));
 const session=await find(tx,t,'industry_v1:group_class',d.classId);
 if(!session||session.version!==d.classVersion+1||session.status!=='completed'||new Set(result.map(r=>r.seatId)).size!==result.length)throw changed();
 for(const r of result){const seat=await find(tx,t,'industry_v1:class_enrollment',r.seatId);if(!seat||seat.data.classId!==d.classId||seat.version!==r.version+1||seat.status!==r.outcome)throw changed();}
 return {classId:d.classId,classVersion:d.classVersion,commandId:d.commandId,reviewDigest:d.reviewDigest,id:row.id,choices:result,...(d.interrupted?{interrupted:true}:{}),recordedAt:d.recordedAt,withdrawn:d.withdrawn,classCompletedVersion:d.classVersion+1};
}
export function registerPetClassCloseout(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],canManage:(request:unknown)=>boolean,
 lock:(tx:Tx,tenant:string)=>Promise<void>,validate:(tx:Tx,tenant:string,actor:string,current:Item,status:string)=>Promise<void>){
 const opts={preHandler:managerGuards,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},bodyLimit:8192};
 function actor(request:FastifyRequest){
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   !c.membershipRole||!['owner','admin','member'].includes(c.membershipRole)||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,request:FastifyRequest,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.status===404?missing().message:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact class and explicit outcomes.'});
  request.log.error('Private class closeout could not be verified');return reply.code(503).send({error:'Could not verify closeout. Check the exact receipt before any further write.'});
 }
 app.get(path+'/preview',opts,async(request,reply)=>{
  try{const a=actor(request),p=query.parse(request.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await plan(tx,a.tenantId,p)).view;});}catch(e){return fail(reply,request,e);}
 });
 app.get(path+'/interrupted-preview',opts,async(request,reply)=>{
  try{const a=actor(request),p=query.parse(request.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await plan(tx,a.tenantId,p,true)).view;});}catch(e){return fail(reply,request,e);}
 });
 app.get(path+'/receipt',opts,async(request,reply)=>{
  try{const a=actor(request),p=receiptQuery.parse(request.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await receipt(tx,a.tenantId,a.userId,p)};});}catch(e){return fail(reply,request,e);}
 });
 app.get(path+'/history',opts,async(request,reply)=>{
  try{const a=actor(request),p=query.parse(request.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   const session=await find(tx,a.tenantId,'industry_v1:group_class',p.classId);
   if(!session||session.status!=='completed'||session.version!==p.classVersion)throw missing();
   const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'classId'=${p.classId}`)).limit(2);
   if(!rows.length)return {tenantId:a.tenantId,receipt:null};
   const d=receiptData.safeParse(rows[0].data);if(rows.length!==1||!d.success||d.data.classVersion+1!==p.classVersion)throw changed();
   return {tenantId:a.tenantId,receipt:await receipt(tx,a.tenantId,a.userId,d.data)};
  });}catch(e){return fail(reply,request,e);}
 });
 app.post(path,opts,async(request,reply)=>{
  try{const a=actor(request),p:Command=command.parse(request.body),sorted=[...p.choices].sort((x,y)=>x.seatId.localeCompare(y.seatId));return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   const exact={classId:p.classId,classVersion:p.classVersion,commandId:p.commandId,reviewDigest:p.reviewDigest};
   const prior=await receipt(tx,a.tenantId,a.userId,exact);
   if(prior){if(!!prior.interrupted!==!!p.interrupted||JSON.stringify(prior.choices)!==JSON.stringify(sorted))throw changed();return {tenantId:a.tenantId,receipt:prior};}
   const review=await plan(tx,a.tenantId,p,!!p.interrupted);
   if(review.view.reviewDigest!==p.reviewDigest||sorted.length!==review.view.seats.length||
    sorted.some((c,i)=>c.seatId!==review.view.seats[i].seatId||c.version!==review.view.seats[i].version))throw changed('Every exact current reserved seat needs an explicit outcome.');
   if(sorted.some((choice,i)=>choice.outcome==='no_show'&&review.view.seats[i].arrival.state!=='none'))
    throw changed('A recorded or unverified arrival conflicts with a no-show. Review this reservation individually before closing the class.');
   if(sorted.some((choice,i)=>choice.outcome==='cancelled'&&(!p.interrupted||review.view.seats[i].interruption==='none')))throw changed('Choose cancellation only for an exact interrupted class or pet departure.');
   const update=async(row:Item,status:string)=>{
    await validate(tx,a.tenantId,a.userId,row,status);
    const [saved]=await tx.update(items).set({status,version:row.version+1,updatedAt:new Date()})
     .where(and(scope(a.tenantId,row.itemType),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,row.status))).returning();
    if(!saved)throw changed();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:row.itemType,entityId:row.id,
     metadata:{moduleSlug:slug,from:row.status,status,version:saved.version,source:p.interrupted?'private_interrupted_class_closeout':'private_class_closeout'}});
   };
   for(const c of sorted)await update(review.roster.find(r=>r.id===c.seatId)!,c.outcome);
   await update(review.session,'completed');
   for(const old of review.withdrawal){const r=await find(tx,a.tenantId,old.itemType,old.id);if(!r||r.status!=='withdrawn'||r.version!==old.version+1)throw changed();}
   const data=receiptData.parse({...exact,...(p.interrupted?{interrupted:true}:{}),choices:JSON.stringify(sorted),withdrawn:review.withdrawal.length,recordedAt:new Date(await clock(tx)).toISOString()});
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,title:'Private class closeout receipt',status:'recorded',createdByUserId:a.userId,data}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_private_class_closed',entityType:kind,entityId:row.id,metadata:{moduleSlug:slug}});
   return {tenantId:a.tenantId,receipt:await receipt(tx,a.tenantId,a.userId,exact)};
  });}catch(e){return fail(reply,request,e);}
 });
}
