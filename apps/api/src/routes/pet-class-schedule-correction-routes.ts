import {createHash} from 'node:crypto';
import {enforcePetGroupClass} from '../lib/industry/pet-group-class.js';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {petClassAttendanceWindow} from '../lib/industry/pet-class-calendar.js';
import {checkPetClassPrerequisite} from '../lib/industry/pet-class-prerequisite.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_class_schedule_correction';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),pin=z.object({classId:id,classVersion:version}).strict();
const query=pin.extend({classVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version),mode:z.literal('cancel').optional()}).strict();
const terms=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),startTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),duration:z.number().int().min(5).max(480),capacity:z.number().int().min(1).max(20)}).strict();
const choice=z.object({id,version,action:z.enum(['cancel_seat','withdraw_queue'])}).strict();
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const command=pin.extend({commandId:id,terms,action:z.enum(['correct','cancel']).optional(),linkedDigest:digest.optional(),choices:z.array(choice).max(250).optional(),confirmed:z.literal(true)}).strict();
const receiptSchema=pin.extend({commandId:id,prior:z.string(),next:z.string(),action:z.enum(['correct','cancel']).optional(),linkedDigest:digest.optional(),choices:z.array(choice).max(250).optional(),recordedAt:z.string().datetime(),savedVersion:version}).strict();
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact standalone class or authorization unavailable.');
const changed=(message='Class schedule changed; reopen the exact current class.')=>new Refusal(409,message);
const clock=async(tx:Tx)=>{const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);const ms=r.rows[0]?.ms;if(!Number.isFinite(ms))throw changed();return ms;};
async function read(tx:Tx,t:string,p:z.infer<typeof pin>,linked=false){
 const [row]=await tx.select().from(items).where(and(scope(t,'industry_v1:group_class'),eq(items.id,p.classId))).limit(1).for('update');if(!row)throw missing();
 if(row.version!==p.classVersion||row.status!=='open'||Object.hasOwn(row.data,'seriesId'))throw changed('Only exact open standalone classes can be corrected before use.');
 const slot=petClassAttendanceWindow(row.data);if(!slot||slot==='legacy'||slot.start<=await clock(tx))throw changed('A future verified zoned standalone class is required.');
 // Retain any referenced class unchanged, including cancelled/deleted or private
 // historical records. The correction receipt itself is the only exception.
 const references=await tx.execute<{id:string}>(sql`select id::text from module_workflow_items where tenant_id=${t} and module_slug=${slug} and id<>${row.id} and item_type<>${kind} and data::text like ${'%'+row.id+'%'} limit 1 for share`);
 if(!linked&&references.rows.length)throw changed('This class has seat, queue, staffing, prerequisite, or other linked history. Use the existing roster and transfer workflows instead.');
 return row;
}
type Link=typeof items.$inferSelect;
async function linkedPlan(tx:Tx,t:string,session:Link){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),
  sql`${items.id}<>${session.id} and ${items.itemType}<>${kind} and ${items.data}::text like ${'%'+session.id+'%'}`)).orderBy(items.id).limit(251).for('update');
 if(rows.length>250)throw changed('Too many linked records for exact cancellation; no disposition recorded.');
 const plans=rows.map(row=>{
  let action:'cancel_seat'|'withdraw_queue'|'retain'|'blocked'='blocked';
  if(!row.deletedAt&&row.data.classId===session.id){
   if(row.itemType==='industry_v1:class_enrollment'){try{petContract.class_enrollment.parse(row.data);action=row.status==='reserved'?'cancel_seat':row.status==='cancelled'?'retain':'blocked';}catch{/* Invalid retained source stays blocked. */}}
   if(row.itemType==='industry_v1:class_waitlist'){
    const seat=rows.find(x=>x.id===row.data.enrollmentId&&!x.deletedAt&&x.itemType==='industry_v1:class_enrollment'&&x.data.classId===session.id&&x.data.petId===row.data.petId&&['reserved','cancelled'].includes(x.status));
    try{petContract.class_waitlist.parse(row.data);action=['queued','offered'].includes(row.status)&&!row.data.enrollmentId?'withdraw_queue':['withdrawn','expired','deferred'].includes(row.status)||row.status==='accepted'&&!!seat?'retain':'blocked';}catch{/* Invalid retained source stays blocked. */}
   }
   const claims=rows.filter(x=>!x.deletedAt&&x.itemType==='industry_v1:private_class_staffing'&&x.status==='confirmed'&&x.version===1&&id.safeParse(x.data.workerId).success&&x.data.classId===session.id&&x.data.classVersion===session.version);
   const released=(x:Link)=>rows.filter(y=>!y.deletedAt&&y.itemType==='industry_v1:private_class_staffing_release'&&y.status==='released'&&y.version===1&&typeof y.data.recordedAt==='string'&&Number.isFinite(Date.parse(y.data.recordedAt))&&y.data.classId===session.id&&y.data.classVersion===session.version&&y.data.staffingId===x.id).length===1;
   if(row.itemType==='industry_v1:private_class_staffing'&&claims.some(x=>x.id===row.id)&&released(row))action='retain';
   if(row.itemType==='industry_v1:private_class_staffing_release'&&claims.some(x=>x.id===row.data.staffingId&&released(x)))action='retain';
   if(row.itemType==='industry_v1:private_class_staffing_response'&&row.status==='recorded'&&row.version===1&&['acknowledged','unavailable','clarification_needed'].includes(String(row.data.decision))&&id.safeParse(row.data.membershipId).success&&row.data.classVersion===session.version&&claims.some(x=>x.id===row.data.staffingId&&x.data.workerId===row.createdByUserId&&released(x)))action='retain';
  }
  return {id:row.id,version:row.version,kind:row.itemType,status:row.status,action};
 });
 const proposed=plans.filter(x=>x.action==='cancel_seat'||x.action==='withdraw_queue').map(x=>choice.parse({id:x.id,version:x.version,action:x.action}));
 const linkedDigest=createHash('sha256').update(JSON.stringify([t,session.id,session.version,rows.map(r=>[r.id,r.version,r.itemType,r.status,r.deletedAt,r.data])])).digest('hex');
 return {rows,plans,proposed,linkedDigest,canCancel:plans.every(x=>x.action!=='blocked')};
}
const exactTerms=(data:Record<string,unknown>)=>terms.parse({date:data.date,startTime:data.startTime,duration:data.duration,capacity:data.capacity});
async function receipt(tx:Tx,t:string,actor:string,key:string){
 const all=await tx.select().from(items).where(and(scope(t,kind),sql`${items.data}->>'commandId'=${key}`)).limit(2);if(!all.length)return null;
 const r=all[0],d=receiptSchema.safeParse(r.data);if(all.length!==1||!d.success||r.createdByUserId!==actor||r.status!=='recorded'||r.version!==1||d.data.savedVersion!==d.data.classVersion+1)throw changed();
 return {...d.data,id:r.id,prior:terms.parse(JSON.parse(d.data.prior)),next:terms.parse(JSON.parse(d.data.next))};
}
export function registerPetClassScheduleCorrection(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest){const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose an exact class, schedule and confirmation.'}):reply.code(503).send({error:'Class correction unavailable. Reopen the exact receipt first.'});
 app.get(path,opts,async(req,reply)=>{try{const a=actor(req),p=query.parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const row=await read(tx,a.tenantId,p,p.mode==='cancel');const plan=p.mode==='cancel'?await linkedPlan(tx,a.tenantId,row):null;return {tenantId:a.tenantId,...p,terms:exactTerms(row.data),timeZone:row.data.timeZone,...(plan?{linked:{rows:plan.plans,linkedDigest:plan.linkedDigest,canCancel:plan.canCancel}}:{})};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);const result=await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
  const prior=await receipt(tx,a.tenantId,a.userId,p.commandId);if(prior){if(prior.classId!==p.classId||prior.classVersion!==p.classVersion||(prior.action??'correct')!==(p.action??'correct')||JSON.stringify(prior.next)!==JSON.stringify(p.terms)||prior.linkedDigest!==p.linkedDigest||JSON.stringify(prior.choices)!==JSON.stringify(p.choices))throw changed();return {receipt:prior,replayed:true};}
  const cancelling=p.action==='cancel',linked=!!p.linkedDigest; if(linked!==!!p.choices||linked&&!cancelling)throw changed('Choose one exact linked cancellation plan.');
  const row=await read(tx,a.tenantId,p,linked),before=exactTerms(row.data);const same=JSON.stringify(before)===JSON.stringify(p.terms);
  if(cancelling?!same:same)throw changed(cancelling?'Cancellation must retain the exact current terms.':'Choose a real change to the schedule or capacity.');
  let data=row.data;
  if(!cancelling){
  let corrected:ReturnType<typeof petContract.group_class.parse>;try{const {startsAtUtc:_discard,...original}=row.data;corrected=petContract.group_class.parse({...original,...p.terms});}catch{throw changed('Choose a valid local date, time, duration and capacity; skipped or repeated clock times are refused.');}
  const window=petClassAttendanceWindow(corrected);if(!window||window==='legacy'||window.start<=await clock(tx))throw changed('The new exact class must be in the future.');
  await checkPetClassPrerequisite(tx,a.tenantId,corrected.prerequisiteId,String(corrected.date),changed,missing);
  const clash=await tx.execute<{id:string}>(sql`select id::text from module_workflow_items where tenant_id=${a.tenantId} and module_slug=${slug} and item_type='industry_v1:group_class' and id<>${row.id} and deleted_at is null and status<>'cancelled' and lower(data->>'classLabel')=lower(${corrected.classLabel}) and data->>'date'=${corrected.date} and data->>'startTime'=${corrected.startTime} limit 1 for share`);
  if(clash.rows.length)throw changed('This class slot is already scheduled.');
  data=corrected;
  }
  if(linked){
   const plan=await linkedPlan(tx,a.tenantId,row);
   if(!plan.canCancel||plan.linkedDigest!==p.linkedDigest||JSON.stringify(plan.proposed)!==JSON.stringify(p.choices))throw changed('Linked class evidence changed or is unresolved. Review every disposition before cancelling.');
   for(const record of plan.proposed){
    const current=plan.rows.find(r=>r.id===record.id)!;
    const seat=record.action==='cancel_seat',status=seat?'cancelled':'withdrawn';
    const kind=seat?'class_enrollment':'class_waitlist';
    await enforcePetGroupClass({tx,tenantId:a.tenantId,kind,current,next:{status,data:current.data as Record<string,string|number|boolean|null>},actorId:a.userId,badState:changed,notFound:missing});
    const [saved]=await tx.update(items).set({status,version:current.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'industry_v1:'+kind),eq(items.id,current.id),eq(items.version,current.version),eq(items.status,current.status))).returning();
    if(!saved)throw changed();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:current.itemType,entityId:current.id,metadata:{moduleSlug:slug,status,version:saved.version,source:'standalone_class_cancellation',classId:row.id}});
   }
  }
  const [saved]=await tx.update(items).set({data,status:cancelling?'cancelled':'open',version:row.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'industry_v1:group_class'),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'open'))).returning();if(!saved)throw changed();
  const d=receiptSchema.parse({classId:row.id,classVersion:row.version,commandId:p.commandId,...(cancelling?{action:'cancel'}:{}),...(linked?{linkedDigest:p.linkedDigest,choices:p.choices}:{}),prior:JSON.stringify(before),next:JSON.stringify(exactTerms(saved.data)),recordedAt:new Date(await clock(tx)).toISOString(),savedVersion:saved.version});
  const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,status:'recorded',title:cancelling?'Private standalone class cancellation':'Private standalone class schedule correction',createdByUserId:a.userId,data:sql`${JSON.stringify(d)}::jsonb`}).returning();
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,status:saved.status,version:saved.version,source:cancelling?'standalone_class_cancellation':'standalone_class_schedule_correction',receiptId:r.id}});
  return {receipt:{...d,id:r.id,prior:before,next:exactTerms(saved.data)},replayed:false};
 });return reply.code(result.replayed?200:201).send({tenantId:a.tenantId,...result});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const r=await receipt(tx,a.tenantId,a.userId,p.commandId);if(!r)throw missing();return {tenantId:a.tenantId,receipt:r};});}catch(e){return fail(reply,e);}});
}
