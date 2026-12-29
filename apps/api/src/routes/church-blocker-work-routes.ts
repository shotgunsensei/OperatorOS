import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyReply} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {churchContract} from '../lib/industry/church.js';
import {activeBlockerTaskStatuses,blockerTaskKind,enforceChurchReadiness} from '../lib/industry/church-readiness.js';
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/blocker-work',eventKind='church_blocker_work_receipt';
const id=z.string().uuid(),ver=z.number().int().positive().max(2_147_483_646),wire=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver);
const source=z.object({serviceId:id,serviceVersion:ver,blockerVersion:ver}).strict();
const action=z.enum(['assign','acknowledge','submit','return','withdraw','resolve','escalate','handoff','clear-escalation','reschedule']);
const escalationReason=z.enum(['deadline-risk','cross-team-dependency','owner-unavailable']);
const escalationResolution=z.enum(['dependency-resolved','deadline-plan-confirmed','staff-available-again']);
const resolutionFor:Record<z.infer<typeof escalationReason>,z.infer<typeof escalationResolution>>={'cross-team-dependency':'dependency-resolved','deadline-risk':'deadline-plan-confirmed','owner-unavailable':'staff-available-again'};
const handoffReason=z.enum(['deadline-risk','cross-team-dependency','owner-unavailable','coordinator-rebalance']);
const unfinished=z.enum(['assigned','acknowledged']);
const dueDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const at=new Date(v+'T00:00:00Z');return Number.isFinite(at.getTime())&&at.toISOString().slice(0,10)===v;});
const common=source.extend({requestId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[
 common.extend({action:z.literal('assign'),ownerUserId:id,ownerMembershipId:id}).strict(),
 common.extend({action:z.literal('acknowledge'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('submit'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('return'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('withdraw'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('resolve'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('escalate'),taskId:id,taskVersion:ver,expectedStatus:unfinished,reason:escalationReason}).strict(),
 common.extend({action:z.literal('clear-escalation'),taskId:id,taskVersion:ver,expectedStatus:unfinished,reason:escalationReason,escalatedAt:z.string().datetime(),resolution:escalationResolution}).strict(),
 common.extend({action:z.literal('reschedule'),taskId:id,taskVersion:ver,expectedStatus:unfinished,previousDue:dueDay,due:dueDay,revisionReason:z.enum(['service-preparation-plan-changed','staff-availability-changed','dependency-timing-changed'])}).strict(),
 common.extend({action:z.literal('handoff'),taskId:id,taskVersion:ver,expectedStatus:unfinished,ownerUserId:id,ownerMembershipId:id,reason:handoffReason}).strict(),
]);
const taskData=source.extend({blockerId:id,ownerUserId:id,ownerMembershipId:id,escalationReason:escalationReason.optional(),escalatedAt:z.string().datetime().optional(),lastEscalationReason:escalationReason.optional(),lastEscalationResolution:escalationResolution.optional(),lastEscalationResolvedAt:z.string().datetime().optional(),handoffFromTaskId:id.optional(),handoffReason:handoffReason.optional(),handoffAt:z.string().datetime().optional()}).strict();
const receiptData=z.object({blockerId:id,serviceId:id,serviceVersion:ver,blockerVersion:ver,requestId:id,taskId:id,taskVersion:ver,
 actorMembershipId:id,action,taskStatus:z.enum(['assigned','acknowledged','submitted','withdrawn','resolved']),nativeBlockerVersion:ver,
 commandDigest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:z.string().datetime(),
 reason:handoffReason.optional(),escalatedAt:z.string().datetime().optional(),resolution:escalationResolution.optional(),priorTaskId:id.optional(),priorTaskVersion:ver.optional(),replacementOwnerUserId:id.optional(),due:z.string().optional(),previousDue:dueDay.optional(),revisionReason:z.enum(['service-preparation-plan-changed','staff-availability-changed','dependency-timing-changed']).optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string;manager:boolean};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'The exact readiness work is unavailable.');
const stale=()=>new Refusal(409,'The service, blocker or assigned task changed. Review current evidence.');
const scope=(tenant:string,kind:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
const digest=(value:object)=>createHash('sha256').update(JSON.stringify(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0))).digest('hex');
const lock=(tx:Tx,tenant:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
async function participant(tx:Tx,tenant:string,identity:{userId:string}|{email:string}){
 const rows=await tx.select({id:users.id,name:users.name,membershipId:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
  .where(and(eq(tenantUsers.tenantId,tenant),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt),
   'userId' in identity?eq(users.id,identity.userId):sql`lower(${users.email})=${identity.email}`)).limit(2).for('share');
 if(rows.length!==1)throw missing();
 const access=await resolveTenantModuleAccess(rows[0].id,tenant,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return {id:rows[0].id,membershipId:rows[0].membershipId,name:rows[0].name.includes('@')?'Verified internal staff':rows[0].name};
}
async function actorOf(tx:Tx,request:unknown,manage:(r:unknown)=>boolean){
 const r=request as {tenantContext?:{tenantId:string;status:string;viaPlatformRole:boolean;membershipRole?:string};user?:{id:string};authTokenFingerprint?:string};
 if(!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!r.authTokenFingerprint||!r.user?.id||
  !['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw missing();
 const who=await participant(tx,r.tenantContext.tenantId,{userId:r.user.id});
 return {tenantId:r.tenantContext.tenantId,userId:r.user.id,manager:manage(request),membershipId:who.membershipId};
}
async function readSource(tx:Tx,tenant:string,blockerId:string,p:z.infer<typeof source>){
 const [service]=await tx.select().from(items).where(and(...scope(tenant,'service'),eq(items.id,p.serviceId),eq(items.version,p.serviceVersion))).limit(1);
 const [blocker]=await tx.select().from(items).where(and(...scope(tenant,'service_blocker'),eq(items.id,blockerId),eq(items.version,p.blockerVersion),
  sql`(${items.data}->>'serviceId')=${p.serviceId}`)).limit(1);
 if(!service||!blocker)throw missing();
 return {service,blocker};
}
const taskScope=(tenant:string,blockerId:string)=>[...scope(tenant,blockerTaskKind),sql`(${items.data}->>'blockerId')=${blockerId}`];
async function activeTask(tx:Tx,tenant:string,blockerId:string):Promise<Row|null>{
 const rows=await tx.select().from(items).where(and(...taskScope(tenant,blockerId),inArray(items.status,activeBlockerTaskStatuses))).limit(2);
 if(rows.length>1)throw stale();return rows[0]??null;
}
function taskView(row:Row,actor:Actor&{membershipId:string},p:z.infer<typeof source>,blocker:Row,service:Row){
 const d=taskData.safeParse(row.data);if(!d.success||d.data.blockerId!==blocker.id||d.data.serviceId!==service.id)throw stale();
 if(!actor.manager&&(d.data.ownerUserId!==actor.userId||d.data.ownerMembershipId!==actor.membershipId))throw missing();
 const current=d.data.blockerVersion===p.blockerVersion&&d.data.serviceVersion===p.serviceVersion&&blocker.status==='open'&&service.status==='planned';
 return {id:row.id,version:row.version,status:row.status,ownerUserId:d.data.ownerUserId,sourceCurrent:current,
  canWork:current&&d.data.ownerUserId===actor.userId&&d.data.ownerMembershipId===actor.membershipId,
  canReview:current&&actor.manager&&d.data.ownerUserId!==actor.userId&&row.status==='submitted',
 ...(d.data.escalationReason&&d.data.escalatedAt?{escalation:{reason:d.data.escalationReason,recordedAt:d.data.escalatedAt}}:{}),
 ...(d.data.lastEscalationReason&&d.data.lastEscalationResolution&&d.data.lastEscalationResolvedAt?{lastEscalationResolution:{reason:d.data.lastEscalationReason,resolution:d.data.lastEscalationResolution,recordedAt:d.data.lastEscalationResolvedAt}}:{}),
 ...(d.data.handoffFromTaskId&&d.data.handoffReason&&d.data.handoffAt?{handoff:{priorTaskId:d.data.handoffFromTaskId,reason:d.data.handoffReason,recordedAt:d.data.handoffAt}}:{})};
}
function projection(row:Row,actor:Actor&{membershipId:string}){
 const result=receiptData.safeParse(row.data);if(!result.success||row.createdByUserId!==actor.userId||result.data.actorMembershipId!==actor.membershipId)throw missing();
 const {commandDigest:_digest,actorMembershipId:_membership,...receipt}=result.data;
 return {receipt:{id:row.id,...receipt}};
}
function fail(reply:FastifyReply,e:unknown){
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact operational action and confirmation.'});
 throw e;
}
const batchKind='church_blocker_assignment_batch';
const batchSource=source.extend({blockerId:id}).strict();
const batchDraft=z.object({ownerUserId:id,ownerMembershipId:id,blockers:z.array(batchSource).min(1).max(12).refine(v=>new Set(v.map(x=>x.blockerId)).size===v.length)}).strict();
const batchConfirm=batchDraft.extend({requestId:id,digest:z.string().regex(/^[a-f0-9]{64}$/),selectedBlockerIds:z.array(id).min(1).max(12).refine(v=>new Set(v).size===v.length),confirmed:z.literal(true)}).strict();
type BatchDraft=z.infer<typeof batchDraft>;type Manager=Actor&{membershipId:string};
const ordered=(v:BatchDraft['blockers'])=>[...v].sort((a,b)=>a.blockerId.localeCompare(b.blockerId));
async function assignmentBatchReview(tx:Tx,a:Manager,d:BatchDraft){
 if(!a.manager||d.ownerUserId===a.userId)throw missing();
 const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
 const entries=[];
 for(const p of ordered(d.blockers)){
  const {service,blocker}=await readSource(tx,a.tenantId,p.blockerId,p),active=await activeTask(tx,a.tenantId,p.blockerId);
  if(service.status!=='planned'||blocker.status!=='open')throw stale();
  const blocked=!!active;
  entries.push({...p,serviceTitle:service.title,blockerTitle:blocker.title,team:String(blocker.data.owner??''),due:String(blocker.data.due??''),location:String(service.data.location??''),existingTaskId:active?.id??null,existingTaskVersion:active?.version??null,existingTaskStatus:active?.status??null,eligible:!blocked});
 }
 const facts={ownerUserId:d.ownerUserId,ownerMembershipId:d.ownerMembershipId,ownerName:owner.name,blockers:ordered(d.blockers),entries};
 return {facts,digest:digest({tenantId:a.tenantId,userId:a.userId,membershipId:a.membershipId,...facts})};
}
const batchEntry=batchSource.extend({taskId:id,taskVersion:ver,receiptId:id,serviceTitle:z.string(),blockerTitle:z.string(),team:z.string(),due:z.string(),location:z.string()}).strict();
const batchReceipt=z.object({requestId:id,actorId:id,actorMembershipId:id,ownerUserId:id,ownerMembershipId:id,ownerName:z.string(),digest:z.string(),commandDigest:z.string(),recordedAt:z.string().datetime(),entries:z.array(batchEntry).min(1).max(12)}).strict();
async function batchView(tx:Tx,a:Manager,r:Row){
 const d=batchReceipt.parse(JSON.parse(String(r.data.receipt))),entries=[];
 for(const e of d.entries){
  const [task]=await tx.select().from(items).where(and(...taskScope(a.tenantId,e.blockerId),eq(items.id,e.taskId))).limit(1);
  const [service]=await tx.select().from(items).where(and(...scope(a.tenantId,'service'),eq(items.id,e.serviceId))).limit(1);
  const [blocker]=await tx.select().from(items).where(and(...scope(a.tenantId,'service_blocker'),eq(items.id,e.blockerId))).limit(1);
  const current=!!task&&task.data.ownerUserId===d.ownerUserId&&task.data.ownerMembershipId===d.ownerMembershipId&&task.data.blockerVersion===e.blockerVersion&&task.data.serviceVersion===e.serviceVersion;
  entries.push({...e,currentTaskStatus:current?task.status:'unavailable',currentTaskVersion:current?task.version:null,sourceCurrent:!!current&&service?.version===e.serviceVersion&&service.status==='planned'&&blocker?.version===e.blockerVersion&&blocker.status==='open'});
 }
 const {commandDigest:_,actorMembershipId:__,...visible}=d;
 return {id:r.id,...visible,entries};
}
async function findBatch(tx:Tx,a:Manager,requestId:string){const rows=await tx.select().from(items).where(and(...scope(a.tenantId,batchKind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length>1)throw stale();return rows[0];}
const ownBatchKind='church_blocker_own_ack_batch';
const ownChoice=batchSource.extend({taskId:id,taskVersion:ver,digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const ownCommand=z.object({requestId:id,choices:z.array(ownChoice).min(1).max(12).refine(v=>new Set(v.map(x=>x.taskId)).size===v.length),confirmed:z.literal(true)}).strict();
type OwnChoice=z.infer<typeof ownChoice>;
const ownOrder=(v:OwnChoice[])=>[...v].sort((a,b)=>a.taskId.localeCompare(b.taskId));
function ownDigest(a:Manager,t:Row,d:z.infer<typeof taskData>){return digest({tenantId:a.tenantId,userId:a.userId,membershipId:a.membershipId,taskId:t.id,taskVersion:t.version,status:t.status,serviceId:d.serviceId,serviceVersion:d.serviceVersion,blockerId:d.blockerId,blockerVersion:d.blockerVersion});}
async function ownTasks(tx:Tx,a:Manager){
 const rows=await tx.select().from(items).where(and(...scope(a.tenantId,blockerTaskKind),inArray(items.status,activeBlockerTaskStatuses),sql`${items.data}->>'ownerUserId'=${a.userId}`,sql`${items.data}->>'ownerMembershipId'=${a.membershipId}`)).orderBy(desc(items.updatedAt),desc(items.id)).limit(101);
 const entries=[];
 for(const row of rows.slice(0,100)){
  const d=taskData.parse(row.data);
  let source:Awaited<ReturnType<typeof readSource>>|null=null;try{source=await readSource(tx,a.tenantId,d.blockerId,d);}catch(e){if(!(e instanceof Refusal))throw e;}
  const current=!!source&&source.blocker.status==='open'&&source.service.status==='planned';
  entries.push({taskId:row.id,taskVersion:row.version,status:row.status,serviceId:d.serviceId,serviceVersion:d.serviceVersion,blockerId:d.blockerId,blockerVersion:d.blockerVersion,
    sourceCurrent:current,serviceTitle:current?source!.service.title:null,blockerTitle:current?source!.blocker.title:null,team:current?String(source!.blocker.data.owner??''):null,due:current?String(source!.blocker.data.due??''):null,location:current?String(source!.service.data.location??''):null,
    digest:current&&row.status==='assigned'?ownDigest(a,row,d):null});
 }
 return {tenantId:a.tenantId,entries,truncated:rows.length>100};
}
const ownEntry=batchSource.extend({taskId:id,priorTaskVersion:ver,taskVersion:ver,receiptId:id,serviceTitle:z.string(),blockerTitle:z.string(),team:z.string(),due:z.string()}).strict();
const ownReceiptShape=z.object({requestId:id,actorId:id,actorMembershipId:id,commandDigest:z.string(),recordedAt:z.string().datetime(),entries:z.array(ownEntry).min(1).max(12)}).strict();
function ownView(r:Row,a:Manager){
 const d=ownReceiptShape.parse(JSON.parse(String(r.data.receipt)));if(d.actorId!==a.userId||d.actorMembershipId!==a.membershipId)throw missing();
 const {commandDigest:_,actorMembershipId:__,...visible}=d;return {id:r.id,...visible};
}
async function findOwnBatch(tx:Tx,a:Manager,requestId:string){const rows=await tx.select().from(items).where(and(...scope(a.tenantId,ownBatchKind),eq(items.status,'recorded'),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length>1)throw stale();return rows[0];}
export function registerChurchBlockerWorkRoutes(app:FastifyInstance,canManage:(r:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 app.post(base+'/owner-lookup',opts,async(request,reply)=>{
  try{const {email}=z.object({email:z.string().trim().email().max(254).transform(v=>v.toLowerCase())}).strict().parse(request.body);
   return await db.transaction(async tx=>{const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();return participant(tx,a.tenantId,{email});});
  }catch(e){return fail(reply,e);}
 });
 // Internal escalation queue; never sends a message or resolves a native blocker.
 app.get(base+'/escalations',opts,async(request,reply)=>{
  try{return await db.transaction(async tx=>{const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const tasks=await tx.select().from(items).where(and(...scope(a.tenantId,blockerTaskKind),inArray(items.status,activeBlockerTaskStatuses),sql`${items.data}->>'escalationReason' is not null`)).orderBy(desc(items.updatedAt),desc(items.id)).limit(101);
   const rows=[];for(const task of tasks.slice(0,100)){const d=taskData.parse(task.data);if(!d.escalationReason||!d.escalatedAt)throw stale();
    const [service]=await tx.select().from(items).where(and(...scope(a.tenantId,'service'),eq(items.id,d.serviceId))).limit(1);
    const [blocker]=await tx.select().from(items).where(and(...scope(a.tenantId,'service_blocker'),eq(items.id,d.blockerId),sql`${items.data}->>'serviceId'=${d.serviceId}`)).limit(1);
    if(!service||!blocker)continue;
    const sourceCurrent=service.status==='planned'&&blocker.status==='open'&&service.version===d.serviceVersion&&blocker.version===d.blockerVersion;
    rows.push({tenantId:a.tenantId,serviceId:service.id,serviceVersion:service.version,blockerId:blocker.id,blockerVersion:blocker.version,serviceTitle:service.title,blockerTitle:blocker.title,team:String(blocker.data.owner??''),due:String(blocker.data.due??''),taskId:task.id,taskVersion:task.version,taskStatus:task.status,reason:d.escalationReason,recordedAt:d.escalatedAt,sourceCurrent});
   }
   return {tenantId:a.tenantId,rows,truncated:tasks.length>100};
  });}catch(e){return fail(reply,e);}
 });
 // Private daily task desk: no manager-only task or other staff identity is ever returned.
 app.get(base+'/mine',opts,async(req,r)=>{try{return await db.transaction(async tx=>{const a=await actorOf(tx,req,canManage);await lock(tx,a.tenantId);return ownTasks(tx,a);});}catch(e){return fail(r,e);}});
 app.post(base+'/mine/acknowledge',opts,async(req,r)=>{try{const p=ownCommand.parse(req.body);return await db.transaction(async tx=>{
  const a=await actorOf(tx,req,canManage);await lock(tx,a.tenantId);
  const cmdDigest=digest({choices:ownOrder(p.choices),confirmed:true}),previous=await findOwnBatch(tx,a,p.requestId);
  if(previous){const d=ownReceiptShape.parse(JSON.parse(String(previous.data.receipt)));if(d.commandDigest!==cmdDigest)throw stale();return {receipt:ownView(previous,a)};}
  const checked=[];
  for(const c of ownOrder(p.choices)){
   const {service,blocker}=await readSource(tx,a.tenantId,c.blockerId,c),task=await activeTask(tx,a.tenantId,c.blockerId);
   if(!task||task.id!==c.taskId||task.version!==c.taskVersion||task.status!=='assigned'||blocker.status!=='open'||service.status!=='planned')throw stale();
   const data=taskData.parse(task.data);if(data.ownerUserId!==a.userId||data.ownerMembershipId!==a.membershipId)throw missing();
   if(data.blockerVersion!==c.blockerVersion||data.serviceVersion!==c.serviceVersion||data.serviceId!==c.serviceId||data.blockerId!==c.blockerId||ownDigest(a,task,data)!==c.digest)throw stale();
   checked.push({c,task,service,blocker});
  }
  const entries=[];
  for(const {c,task,service,blocker} of checked){
   const [saved]=await tx.update(items).set({status:'acknowledged',version:task.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,c.blockerId),eq(items.id,task.id),eq(items.version,task.version),eq(items.status,'assigned'))).returning();if(!saved)throw stale();
   const single=command.parse({action:'acknowledge',serviceId:c.serviceId,serviceVersion:c.serviceVersion,blockerVersion:c.blockerVersion,taskId:c.taskId,taskVersion:c.taskVersion,requestId:randomUUID(),confirmed:true});
   const individual=receiptData.parse({blockerId:c.blockerId,serviceId:c.serviceId,serviceVersion:c.serviceVersion,blockerVersion:c.blockerVersion,requestId:single.requestId,taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:'acknowledge',taskStatus:'acknowledged',nativeBlockerVersion:c.blockerVersion,commandDigest:digest(single),recordedAt:new Date().toISOString()});
   const [log]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+eventKind,title:'Operational blocker work receipt',status:'recorded',data:individual,createdByUserId:a.userId}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_blocker_work_acknowledge',entityType:log.itemType,entityId:log.id,metadata:{moduleSlug:slug}});
   entries.push({serviceId:c.serviceId,serviceVersion:c.serviceVersion,blockerId:c.blockerId,blockerVersion:c.blockerVersion,taskId:saved.id,priorTaskVersion:c.taskVersion,taskVersion:saved.version,receiptId:log.id,serviceTitle:service.title,blockerTitle:blocker.title,team:String(blocker.data.owner??''),due:String(blocker.data.due??'')});
  }
  const d=ownReceiptShape.parse({requestId:p.requestId,actorId:a.userId,actorMembershipId:a.membershipId,commandDigest:cmdDigest,recordedAt:new Date().toISOString(),entries});
  const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+ownBatchKind,title:'Reviewed personal readiness acknowledgements',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,receipt:JSON.stringify(d)}}).returning();
  return {receipt:ownView(saved,a)};
 });}catch(e){return fail(r,e);}});
 app.get(base+'/mine/receipt/:requestId',opts,async(req,r)=>{try{const p=z.object({requestId:id}).parse(req.params);return await db.transaction(async tx=>{const a=await actorOf(tx,req,canManage),found=await findOwnBatch(tx,a,p.requestId);if(!found)throw missing();return {receipt:ownView(found,a)};});}catch(e){return fail(r,e);}});
 app.get(base+'/mine/history',opts,async(req,r)=>{try{return await db.transaction(async tx=>{const a=await actorOf(tx,req,canManage);const rows=await tx.select().from(items).where(and(...scope(a.tenantId,ownBatchKind),eq(items.status,'recorded'),eq(items.createdByUserId,a.userId))).orderBy(desc(items.createdAt),desc(items.id)).limit(101);const eligible=rows.filter(row=>ownReceiptShape.parse(JSON.parse(String(row.data.receipt))).actorMembershipId===a.membershipId);return {receipts:eligible.slice(0,20).map(row=>ownView(row,a)),truncated:rows.length>100||eligible.length>20};});}catch(e){return fail(r,e);}});
 app.post(base+'/batch/review',opts,async(req,r)=>{try{const d=batchDraft.parse(req.body);return await db.transaction(async tx=>{const a=await actorOf(tx,req,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);const v=await assignmentBatchReview(tx,a,d);return {review:{...v.facts,digest:v.digest}};});}catch(e){return fail(r,e);}});
 app.post(base+'/batch/assign',opts,async(req,r)=>{try{const p=batchConfirm.parse(req.body);return await db.transaction(async tx=>{
  const a=await actorOf(tx,req,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
  const commandDigest=digest({ownerUserId:p.ownerUserId,ownerMembershipId:p.ownerMembershipId,blockers:ordered(p.blockers),selectedBlockerIds:[...p.selectedBlockerIds].sort(),digest:p.digest});
  const previous=await findBatch(tx,a,p.requestId);if(previous){const v=batchReceipt.parse(JSON.parse(String(previous.data.receipt)));if(v.actorId!==a.userId||v.actorMembershipId!==a.membershipId||v.commandDigest!==commandDigest)throw stale();return {receipt:await batchView(tx,a,previous)};}
  const checked=await assignmentBatchReview(tx,a,p);if(checked.digest!==p.digest)throw stale();
  const chosen=checked.facts.entries.filter(e=>p.selectedBlockerIds.includes(e.blockerId));if(chosen.length!==p.selectedBlockerIds.length||chosen.some(e=>!e.eligible))throw stale();
  const entries=[];
  for(const e of chosen){
   const data=taskData.parse({serviceId:e.serviceId,serviceVersion:e.serviceVersion,blockerVersion:e.blockerVersion,blockerId:e.blockerId,ownerUserId:p.ownerUserId,ownerMembershipId:p.ownerMembershipId});
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+blockerTaskKind,title:'Assigned operational blocker work',status:'assigned',data,createdByUserId:a.userId}).returning();
   const single=command.parse({action:'assign',serviceId:e.serviceId,serviceVersion:e.serviceVersion,blockerVersion:e.blockerVersion,ownerUserId:p.ownerUserId,ownerMembershipId:p.ownerMembershipId,requestId:randomUUID(),confirmed:true});
   const individual=receiptData.parse({blockerId:e.blockerId,serviceId:e.serviceId,serviceVersion:e.serviceVersion,blockerVersion:e.blockerVersion,requestId:single.requestId,taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:'assign',taskStatus:'assigned',nativeBlockerVersion:e.blockerVersion,commandDigest:digest(single),recordedAt:new Date().toISOString()});
   const [log]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+eventKind,title:'Operational blocker work receipt',status:'recorded',data:individual,createdByUserId:a.userId}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_blocker_work_assign',entityType:log.itemType,entityId:log.id,metadata:{moduleSlug:slug}});
   entries.push({serviceId:e.serviceId,serviceVersion:e.serviceVersion,blockerId:e.blockerId,blockerVersion:e.blockerVersion,taskId:saved.id,taskVersion:saved.version,receiptId:log.id,serviceTitle:e.serviceTitle,blockerTitle:e.blockerTitle,team:e.team,due:e.due,location:e.location});
  }
  const v=batchReceipt.parse({requestId:p.requestId,actorId:a.userId,actorMembershipId:a.membershipId,ownerUserId:p.ownerUserId,ownerMembershipId:p.ownerMembershipId,ownerName:checked.facts.ownerName,digest:p.digest,commandDigest,recordedAt:new Date().toISOString(),entries});
  const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+batchKind,title:'Reviewed operational readiness assignment batch',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,receipt:JSON.stringify(v)}}).returning();
  return {receipt:await batchView(tx,a,saved)};
 });}catch(e){return fail(r,e);}});
 app.get(base+'/batch/receipt/:requestId',opts,async(req,r)=>{try{const p=z.object({requestId:id}).parse(req.params);return await db.transaction(async tx=>{const a=await actorOf(tx,req,canManage);if(!a.manager)throw missing();const found=await findBatch(tx,a,p.requestId);if(!found)throw missing();return {receipt:await batchView(tx,a,found)};});}catch(e){return fail(r,e);}});
 app.get(base+'/batch/history',opts,async(req,r)=>{try{return await db.transaction(async tx=>{const a=await actorOf(tx,req,canManage);if(!a.manager)throw missing();const rows=await tx.select().from(items).where(and(...scope(a.tenantId,batchKind),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(row=>batchView(tx,a,row))),truncated:rows.length>20};});}catch(e){return fail(r,e);}});
 app.get(base+'/:blockerId/handoffs',opts,async(request,reply)=>{
  try{const {blockerId}=z.object({blockerId:id}).parse(request.params);return await db.transaction(async tx=>{const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const [blocker]=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,'service_blocker'),eq(items.id,blockerId))).limit(1);if(!blocker)throw missing();
   const rows=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),sql`${items.data}->>'blockerId'=${blockerId}`,sql`${items.data}->>'action'='handoff'`)).orderBy(desc(items.createdAt),desc(items.id)).limit(21);
   return {blockerId,history:rows.slice(0,20).map(row=>{const d=receiptData.parse(row.data);if(!d.priorTaskId||!d.priorTaskVersion||!d.replacementOwnerUserId||!d.reason||!d.due)throw stale();return {id:row.id,serviceId:d.serviceId,serviceVersion:d.serviceVersion,blockerVersion:d.blockerVersion,coordinatorUserId:row.createdByUserId,priorTaskId:d.priorTaskId,priorTaskVersion:d.priorTaskVersion,taskId:d.taskId,taskVersion:d.taskVersion,replacementOwnerUserId:d.replacementOwnerUserId,reason:d.reason,due:d.due,recordedAt:d.recordedAt};}),truncated:rows.length>20};
  });}catch(e){return fail(reply,e);}
 });
 app.get(base+'/:blockerId',opts,async(request,reply)=>{
  try{const {blockerId}=z.object({blockerId:id}).parse(request.params),p=source.extend({serviceVersion:wire,blockerVersion:wire}).strict().parse(request.query);
   return await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const {blocker,service}=await readSource(tx,a.tenantId,blockerId,p);let row=await activeTask(tx,a.tenantId,blockerId);
    if(!row&&blocker.status==='resolved'){
     const [closed]=await tx.select().from(items).where(and(...taskScope(a.tenantId,blockerId),eq(items.status,'resolved'))).orderBy(desc(items.createdAt)).limit(1);row=closed??null;
    }
    if(row&&!a.manager&&(row.data.ownerUserId!==a.userId||row.data.ownerMembershipId!==a.membershipId))row=null;
    let view=row?taskView(row,a,p,blocker,service):null,ownerName:string|null=null,ownerCurrent=false;
    if(row&&a.manager){
      const d=taskData.parse(row.data);
      try{const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});
        if(owner.membershipId===d.ownerMembershipId){ownerName=owner.name;ownerCurrent=true;}
      }catch(e){if(!(e instanceof Refusal&&e.status===404))throw e;}
      if(view&&!ownerCurrent)view={...view,canReview:false};
    }
    return {tenantId:a.tenantId,blockerId,...p,blockerStatus:blocker.status,manager:a.manager,task:view?{...view,...(a.manager?{ownerName,ownerCurrent}:{})}:null};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/:blockerId/receipt/:requestId',opts,async(request,reply)=>{
  try{const p=z.object({blockerId:id,requestId:id}).parse(request.params);
   return await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const [record]=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),
     sql`(${items.data}->>'blockerId')=${p.blockerId}`,sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
    if(!record)throw missing();
    const data=receiptData.parse(record.data);
    const [task]=await tx.select().from(items).where(and(...taskScope(a.tenantId,p.blockerId),eq(items.id,data.taskId))).limit(1);
    if(!task||(!a.manager&&(task.data.ownerUserId!==a.userId||task.data.ownerMembershipId!==a.membershipId)))throw missing();
    return projection(record,a);
   });
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/:blockerId',opts,async(request,reply)=>{
  try{const {blockerId}=z.object({blockerId:id}).parse(request.params),p=command.parse(request.body);
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const coordinator=['assign','return','withdraw','resolve','handoff','clear-escalation','reschedule'].includes(p.action);if(coordinator&&!a.manager)throw missing();
    const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),
      sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
    if(prior){
      const old=receiptData.parse(prior.data);if(old.blockerId!==blockerId||old.commandDigest!==digest(p))throw stale();
      const [t]=await tx.select().from(items).where(and(...taskScope(a.tenantId,blockerId),eq(items.id,old.taskId))).limit(1);
      if(!t||(!coordinator&&(t.data.ownerUserId!==a.userId||t.data.ownerMembershipId!==a.membershipId)))throw missing();
      return {created:false,body:projection(prior,a)};
    }
    const {service,blocker}=await readSource(tx,a.tenantId,blockerId,p);const current=await activeTask(tx,a.tenantId,blockerId);
    let saved:Row,nativeBlockerVersion=blocker.version,extra:Record<string,unknown>={};
    if(p.action==='assign'){
      if(current||blocker.status!=='open'||service.status!=='planned'||p.ownerUserId===a.userId)throw stale();
      const who=await participant(tx,a.tenantId,{userId:p.ownerUserId});if(who.membershipId!==p.ownerMembershipId)throw missing();
      const data=taskData.parse({serviceId:p.serviceId,serviceVersion:p.serviceVersion,blockerVersion:p.blockerVersion,blockerId,ownerUserId:who.id,ownerMembershipId:who.membershipId});
      [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+blockerTaskKind,title:'Assigned operational blocker work',status:'assigned',data,createdByUserId:a.userId}).returning();
    }else{
      if(!current||current.id!==p.taskId||current.version!==p.taskVersion)throw stale();
      const d=taskData.parse(current.data),view=taskView(current,a,p,blocker,service);
      if(p.action!=='withdraw'&&!view.sourceCurrent)throw stale();
      const ownerAction=p.action==='acknowledge'||p.action==='submit'||p.action==='escalate';
      if(ownerAction&&!view.canWork)throw missing();
      if(p.action==='acknowledge'&&current.status!=='assigned'||p.action==='submit'&&current.status!=='acknowledged'||
       (p.action==='return'||p.action==='resolve')&&(!view.canReview||current.status!=='submitted'))throw stale();
      if(p.action==='submit'&&d.escalationReason==='cross-team-dependency')throw new Refusal(409,'A coordinator must independently resolve the exact cross-team dependency before work can be submitted.');
      if(p.action==='reschedule'){
        if(current.status!==p.expectedStatus||d.ownerUserId===a.userId||blocker.data.due!==p.previousDue||p.due===p.previousDue||
          typeof service.data.date!=='string'||!dueDay.safeParse(service.data.date).success||p.due>service.data.date)throw stale();
        const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
        const data=churchContract.service_blocker.parse({...blocker.data,due:p.due});
        const next={status:'open',data},old={id:blocker.id,status:blocker.status,data:churchContract.service_blocker.parse(blocker.data)};
        churchContract.service_blocker.validateState(next,old);
        await enforceChurchReadiness({tx,tenantId:a.tenantId,slug,kind:'service_blocker',next,current:old,canManage:true,scopedResolution:true,badState:()=>stale(),notFound:missing,managerRequired:missing});
        const [native]=await tx.update(items).set({data,version:blocker.version+1,updatedAt:new Date()}).where(and(...scope(a.tenantId,'service_blocker'),eq(items.id,blocker.id),eq(items.status,'open'),eq(items.version,blocker.version))).returning();if(!native)throw stale();
        nativeBlockerVersion=native.version;
        // Owner and escalation remain pinned. The changed due date needs a new acknowledgment.
        const task=taskData.parse({...d,blockerVersion:native.version});
        [saved]=await tx.update(items).set({data:task,status:'assigned',version:current.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,blockerId),eq(items.id,current.id),eq(items.version,current.version),eq(items.status,p.expectedStatus))).returning();if(!saved)throw stale();
        extra={previousDue:p.previousDue,due:p.due,revisionReason:p.revisionReason};
      }else if(p.action==='clear-escalation'){
        if(d.ownerUserId===a.userId||current.status!==p.expectedStatus||d.escalationReason!==p.reason||d.escalatedAt!==p.escalatedAt||resolutionFor[p.reason]!==p.resolution)throw stale();
        const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
        const at=new Date().toISOString(),due=String(blocker.data.due??'');
        if(!/^\d{4}-\d{2}-\d{2}$/.test(due))throw stale();
        const {escalationReason:oldReason,escalatedAt:oldAt,...rest}=d;
        const data=taskData.parse({...rest,lastEscalationReason:oldReason,lastEscalationResolution:p.resolution,lastEscalationResolvedAt:at});
        [saved]=await tx.update(items).set({data,version:current.version+1,updatedAt:new Date(at)}).where(and(...taskScope(a.tenantId,blockerId),eq(items.id,current.id),eq(items.version,current.version),eq(items.status,p.expectedStatus))).returning();
        if(!saved)throw stale();
        extra={reason:p.reason,escalatedAt:oldAt,resolution:p.resolution,due};
      }else if(p.action==='escalate'||p.action==='handoff'){
       if(current.status!==p.expectedStatus||!['assigned','acknowledged'].includes(current.status))throw stale();
       const at=new Date().toISOString(),due=String(blocker.data.due??'');
       if(!/^\d{4}-\d{2}-\d{2}$/.test(due))throw stale();
       if(p.action==='escalate'){
        if(d.escalationReason||d.escalatedAt)throw stale();
        const data=taskData.parse({...d,escalationReason:p.reason,escalatedAt:at});
        [saved]=await tx.update(items).set({data,version:current.version+1,updatedAt:new Date(at)}).where(and(...taskScope(a.tenantId,blockerId),eq(items.id,current.id),eq(items.version,current.version))).returning();if(!saved)throw stale();extra={reason:p.reason,due};
       }else{
        if(p.ownerUserId===a.userId||p.ownerUserId===d.ownerUserId)throw stale();
        const who=await participant(tx,a.tenantId,{userId:p.ownerUserId});if(who.membershipId!==p.ownerMembershipId)throw missing();
        const [closed]=await tx.update(items).set({status:'withdrawn',version:current.version+1,updatedAt:new Date(at)}).where(and(...taskScope(a.tenantId,blockerId),eq(items.id,current.id),eq(items.version,current.version))).returning();if(!closed)throw stale();
        const data=taskData.parse({serviceId:p.serviceId,serviceVersion:p.serviceVersion,blockerVersion:p.blockerVersion,blockerId,ownerUserId:who.id,ownerMembershipId:who.membershipId,handoffFromTaskId:current.id,handoffReason:p.reason,handoffAt:at});
        [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+blockerTaskKind,title:'Handed-off operational blocker work',status:'assigned',data,createdByUserId:a.userId}).returning();
        extra={reason:p.reason,due,priorTaskId:current.id,priorTaskVersion:closed.version,replacementOwnerUserId:who.id};
       }
      }else{
      if(p.action==='resolve'){
       const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
       const data=churchContract.service_blocker.parse({...blocker.data,decision:'Assigned staff reported operational work complete; independently reviewed by coordinator.'});
       const next={status:'resolved',data},old={id:blocker.id,status:blocker.status,data:churchContract.service_blocker.parse(blocker.data)};
       churchContract.service_blocker.validateState(next,old);
       await enforceChurchReadiness({tx,tenantId:a.tenantId,slug,kind:'service_blocker',next,current:old,canManage:true,scopedResolution:true,badState:()=>stale(),notFound:missing,managerRequired:missing});
       const [native]=await tx.update(items).set({status:'resolved',data,version:blocker.version+1,updatedAt:new Date()})
        .where(and(...scope(a.tenantId,'service_blocker'),eq(items.id,blocker.id),eq(items.version,blocker.version))).returning();
       if(!native)throw stale();nativeBlockerVersion=native.version;
       await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_assigned_blocker_resolved',entityType:native.itemType,entityId:native.id,
        metadata:{moduleSlug:slug,status:native.status,version:native.version}});
      }
      const status=p.action==='acknowledge'||p.action==='return'?'acknowledged':p.action==='submit'?'submitted':p.action==='withdraw'?'withdrawn':'resolved';
      [saved]=await tx.update(items).set({status,version:current.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,blockerId),eq(items.id,current.id),eq(items.version,current.version))).returning();
      if(!saved)throw stale();
      }
    }
    const receipt=receiptData.parse({blockerId,serviceId:p.serviceId,serviceVersion:p.serviceVersion,blockerVersion:p.blockerVersion,
      requestId:p.requestId,taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:p.action,taskStatus:saved.status,nativeBlockerVersion,commandDigest:digest(p),recordedAt:new Date().toISOString(),...extra});
    const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+eventKind,title:'Operational blocker work receipt',status:'recorded',
      data:receipt,createdByUserId:a.userId}).returning();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_blocker_work_'+p.action,entityType:event.itemType,entityId:event.id,metadata:{moduleSlug:slug}});
    return {created:true,body:projection(event,a)};
   });
   return reply.code(result.created?201:200).send(result.body);
  }catch(e){return fail(reply,e);}
 });
}
