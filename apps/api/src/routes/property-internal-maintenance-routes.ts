import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {propertyContract} from '../lib/industry/property.js';
const slug='hoa-property-management',taskKind='private_hoa_internal_maintenance_staff_v1',eventKind='private_hoa_internal_maintenance_receipt_v1';
const vendorKind='private_hoa_native_vendor_closeout_v1';
const activeStatuses=['bound','acknowledged','submitted'];
const id=z.string().uuid(),ver=z.number().int().positive().max(2_147_483_646),wire=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver);
const source=z.object({unitId:id,unitVersion:ver,workVersion:ver}).strict();
const action=z.enum(['bind','acknowledge','submit','return','withdraw','accept','reschedule','release','checkpoint','direction']);
const checkpointState=z.enum(['work_started','parts_needed','site_access_blocked','verification_pending']);
const staffWorkday=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===value&&value>='2000-01-01'&&value<='2099-12-31';});
const common=source.extend({requestId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[
 common.extend({action:z.literal('bind'),ownerUserId:id,ownerMembershipId:id,internalStaffOnlyConfirmed:z.literal(true)}).strict(),
 common.extend({action:z.literal('acknowledge'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('submit'),taskId:id,taskVersion:ver,resolution:z.string().trim().min(8).max(1500)}).strict(),
 common.extend({action:z.literal('return'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('withdraw'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('direction'),taskId:id,taskVersion:ver,checkpointReceiptId:id,directionNote:z.string().trim().min(8).max(600)}).strict(),
 common.extend({action:z.literal('checkpoint'),taskId:id,taskVersion:ver,checkpointState,checkpointNote:z.string().trim().min(8).max(600)}).strict(),
 common.extend({action:z.literal('release'),taskId:id,taskVersion:ver,releaseReason:z.string().trim().min(8).max(600)}).strict(),
 common.extend({action:z.literal('accept'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('reschedule'),taskId:id,taskVersion:ver,previousScheduledDate:staffWorkday,newScheduledDate:staffWorkday}).strict(),
]);
const taskData=source.extend({workId:id,ownerUserId:id,ownerMembershipId:id}).strict();
const receiptData=z.object({workId:id,unitId:id,unitVersion:ver,workVersion:ver,requestId:id,taskId:id,taskVersion:ver,
 actorMembershipId:id,action,taskStatus:z.enum(['bound','acknowledged','submitted','withdrawn','accepted']),nativeWorkVersion:ver,nativeStatus:z.enum(['scheduled','awaiting_acceptance','accepted']),
 commandDigest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:z.string().datetime(),previousScheduledDate:staffWorkday.optional(),newScheduledDate:staffWorkday.optional(),releaseReason:z.string().trim().min(8).max(600).optional(),checkpointState:checkpointState.optional(),checkpointNote:z.string().trim().min(8).max(600).optional(),checkpointReceiptId:id.optional(),directionNote:z.string().trim().min(8).max(600).optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string;manager:boolean};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'The exact internal maintenance work is unavailable.');
const stale=()=>new Refusal(409,'The work order, unit or internal assignment changed. Review current evidence.');
const scope=(tenant:string,kind:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt)];
const digest=(value:object)=>createHash('sha256').update(JSON.stringify(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0))).digest('hex');
const lock=(tx:Tx,tenant:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
async function participant(tx:Tx,tenant:string,identity:{userId:string}|{email:string}){
 const rows=await tx.select({id:users.id,name:users.name,membershipId:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
  .where(and(eq(tenantUsers.tenantId,tenant),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt),
   'userId' in identity?eq(users.id,identity.userId):sql`lower(${users.email})=${identity.email}`)).limit(2).for('share');
 if(rows.length!==1)throw missing();
 // The generic HOA fence is permanent, including for promoted members.
 const marked=await tx.execute<{present:number}>(sql`select 1 as present from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${rows[0].id} limit 1`);
 if(marked.rows.length)throw missing();
 const access=await resolveTenantModuleAccess(rows[0].id,tenant,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return {id:rows[0].id,membershipId:rows[0].membershipId,name:rows[0].name.includes('@')?'Verified internal staff':rows[0].name};
}
async function actorOf(tx:Tx,request:unknown,manage:(r:unknown)=>boolean){
 const r=request as {tenantContext?:{tenantId:string;status:string;viaPlatformRole:boolean;membershipRole?:string};user?:{id:string};authTokenFingerprint?:string;hoaPortalOnly?:boolean};
 if(r.hoaPortalOnly||!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!r.authTokenFingerprint||!r.user?.id||
  !['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw missing();
 const who=await participant(tx,r.tenantContext.tenantId,{userId:r.user.id});
 return {tenantId:r.tenantContext.tenantId,userId:r.user.id,manager:manage(request),membershipId:who.membershipId};
}
const taskScope=(tenant:string,workId:string)=>[...scope(tenant,taskKind),sql`(${items.data}->>'workId')=${workId}`];
export async function assertNoActiveInternalMaintenance(tx:Tx,tenant:string,workId:string,badState:(message:string)=>Error){
 const [active]=await tx.select({id:items.id}).from(items).where(and(...taskScope(tenant,workId),inArray(items.status,activeStatuses))).limit(1);
 if(active)throw badState('A verified internal staff binding is active. Use its exact review, return or withdrawal before changing this native work order.');
 const [vendor]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,vendorKind),sql`(${items.data}->>'workId')=${workId}`,eq(items.status,'pending'))).limit(1);
 if(vendor)throw badState('An exact vendor closeout is pending. Independently accept or withdraw that review before changing the native order.');
}
async function activeTask(tx:Tx,tenant:string,workId:string):Promise<Row|null>{
 const rows=await tx.select().from(items).where(and(...taskScope(tenant,workId),inArray(items.status,activeStatuses))).limit(2);
 if(rows.length>1)throw stale();return rows[0]??null;
}
async function readSource(tx:Tx,tenant:string,workId:string,p:z.infer<typeof source>){
 const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,p.unitId),eq(items.version,p.unitVersion),eq(items.status,'active'))).limit(1);
 const [work]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:maintenance'),eq(items.id,workId),eq(items.version,p.workVersion),
  sql`(${items.data}->>'unitId')=${p.unitId}`)).limit(1);
 if(!unit||!work)throw missing();return {unit,work};
}
function taskView(row:Row,actor:Actor&{membershipId:string},p:z.infer<typeof source>,actual:Awaited<ReturnType<typeof readSource>>){
 const d=taskData.safeParse(row.data);if(!d.success||d.data.workId!==actual.work.id||d.data.unitId!==actual.unit.id)throw stale();
 const own=d.data.ownerUserId===actor.userId&&d.data.ownerMembershipId===actor.membershipId;
 if(!actor.manager&&!own)throw missing();
 const current=d.data.workVersion===p.workVersion&&d.data.unitVersion===p.unitVersion;
 return {id:row.id,version:row.version,status:row.status,ownerUserId:d.data.ownerUserId,sourceCurrent:current,
  canAcknowledge:current&&own&&row.status==='bound'&&actual.work.status==='scheduled',
  canSubmit:current&&own&&row.status==='acknowledged'&&actual.work.status==='scheduled',
  ...(current&&own&&['bound','acknowledged'].includes(row.status)&&actual.work.status==='scheduled'?{canRelease:true as const}:{}),
  canReview:current&&actor.manager&&d.data.ownerUserId!==actor.userId&&row.status==='submitted'&&actual.work.status==='awaiting_acceptance',
  canWithdraw:actor.manager&&activeStatuses.includes(row.status)&&['scheduled','awaiting_acceptance'].includes(actual.work.status)};
}
async function exactStaffCheckpoint(tx:Tx,tenant:string,task:Row,actual:Awaited<ReturnType<typeof readSource>>,version:number){
 const d=taskData.parse(task.data);
 const [record]=await tx.select().from(items).where(and(...scope(tenant,eventKind),eq(items.createdByUserId,d.ownerUserId),
  sql`${items.data}->>'workId'=${actual.work.id}`,sql`${items.data}->>'unitId'=${actual.unit.id}`,sql`${items.data}->>'taskId'=${task.id}`,sql`${items.data}->>'action'='checkpoint'`,
  sql`${items.data}->>'taskVersion'=${String(version)}`,sql`${items.data}->>'nativeWorkVersion'=${String(actual.work.version)}`,sql`${items.data}->>'unitVersion'=${String(actual.unit.version)}`)).limit(1);
 if(!record)return null;
 const e=receiptData.parse(record.data);if(e.actorMembershipId!==d.ownerMembershipId||!e.checkpointState||!e.checkpointNote)throw stale();
 return {receiptId:record.id,state:e.checkpointState,note:e.checkpointNote,recordedAt:e.recordedAt};
}
async function currentCheckpointWithDirection(tx:Tx,tenant:string,row:Row,actual:Awaited<ReturnType<typeof readSource>>){
 let checkpoint=await exactStaffCheckpoint(tx,tenant,row,actual,row.version);
 let direction:{receiptId:string;note:string;recordedAt:string}|undefined;
 if(!checkpoint&&row.version>1){
  const [record]=await tx.select().from(items).where(and(...scope(tenant,eventKind),sql`${items.data}->>'taskId'=${row.id}`,sql`${items.data}->>'action'='direction'`,
   sql`${items.data}->>'taskVersion'=${String(row.version)}`,sql`${items.data}->>'nativeWorkVersion'=${String(actual.work.version)}`,sql`${items.data}->>'unitVersion'=${String(actual.unit.version)}`)).limit(1);
  if(record){const e=receiptData.parse(record.data);checkpoint=await exactStaffCheckpoint(tx,tenant,row,actual,row.version-1);
   if(!checkpoint||e.checkpointReceiptId!==checkpoint.receiptId||!e.directionNote||e.workId!==actual.work.id||e.unitId!==actual.unit.id)throw stale();
   direction={receiptId:record.id,note:e.directionNote,recordedAt:e.recordedAt};
  }
 }
 return {checkpoint,direction};
}
function projection(row:Row,actor:Actor&{membershipId:string}){
 const result=receiptData.safeParse(row.data);if(!result.success||row.createdByUserId!==actor.userId||result.data.actorMembershipId!==actor.membershipId)throw missing();
 const {commandDigest:_digest,actorMembershipId:_membership,...receipt}=result.data;return {receipt:{id:row.id,...receipt}};
}
function fail(reply:FastifyReply,e:unknown){
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact internal work action and confirmation.'});
 // Never expose raw database details or portal markers.
 return reply.code(503).send({error:'Exact internal maintenance evidence could not be verified.'});
}
async function nativeUpdate(tx:Tx,actor:Actor,work:Row,status:string,change:Record<string,string|null>){
 const contract=propertyContract.maintenance;
 const data=contract.parse({...work.data,...change});
 if(status!==work.status&&!((contract.transitions as Record<string,readonly string[]>)[work.status]??[]).includes(status))throw stale();
 try{contract.validateState({status,data},{status:work.status,data:contract.parse(work.data)});}catch{throw stale();}
 const [next]=await tx.update(items).set({status,data,version:work.version+1,updatedAt:new Date()})
  .where(and(...scope(actor.tenantId,'industry_v1:maintenance'),eq(items.id,work.id),eq(items.version,work.version))).returning();
 if(!next)throw stale();
 // Identical native audit witness used by preventive accepted inspection.
 // No inspection completion, vendor dispatch, or private case links here.
 await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:slug+'_industry_updated',
  entityType:'industry_v1:maintenance',entityId:work.id,metadata:{moduleSlug:slug,from:work.status,status:next.status,version:next.version}});
 return next;
}
export function registerPropertyInternalMaintenance(app:FastifyInstance,base:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:guards,bodyLimit:4096};
 const bulkKind='private_hoa_internal_maintenance_batch_v1';
 const workday=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===value&&value>='2000-01-01'&&value<='2099-12-31';});
 const bulkInput=z.object({ownerUserId:id,ownerMembershipId:id,orders:z.array(source.extend({workId:id,newScheduledDate:workday.optional()}).strict()).min(2).max(20)}).strict();
 const bulkApply=bulkInput.extend({requestId:id,expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),internalStaffOnlyConfirmed:z.literal(true)}).strict();
 type BulkInput=z.infer<typeof bulkInput>;
 const batchHash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v),'utf8').digest('hex');
 const normalized=(p:BulkInput)=>({...p,orders:[...p.orders].sort((a,b)=>a.workId.localeCompare(b.workId))});
 async function prepareBatch(tx:Tx,a:Actor&{membershipId:string},raw:BulkInput){
  if(!a.manager||a.userId===raw.ownerUserId)throw missing();
  const p=normalized(raw);
  if(new Set(p.orders.map(o=>o.workId)).size!==p.orders.length)throw stale();
  const who=await participant(tx,a.tenantId,{userId:p.ownerUserId});if(who.membershipId!==p.ownerMembershipId)throw missing();
  const selected=[];
  for(const o of p.orders){
   const actual=await readSource(tx,a.tenantId,o.workId,o);
   if(['reported','assigned'].includes(actual.work.status)){
    const now=await tx.execute<{today:string}>(sql`select ((now() at time zone 'UTC')::date)::text as today`);
    if(!o.newScheduledDate||o.newScheduledDate<now.rows[0].today||actual.work.data.scheduledDate!==null||actual.work.status==='reported'&&actual.work.data.assignee!==null)throw stale();
   }else if(actual.work.status!=='scheduled'||o.newScheduledDate!==undefined)throw stale();
   await assertNoActiveInternalMaintenance(tx,a.tenantId,o.workId,()=>stale());
   selected.push({workId:o.workId,workVersion:o.workVersion,unitId:o.unitId,unitVersion:o.unitVersion,title:actual.work.title,
    property:String(actual.unit.data.propertyName),unit:String(actual.unit.data.unitCode),scheduledDate:o.newScheduledDate??String(actual.work.data.scheduledDate),priority:String(actual.work.data.priority),currentAssignee:String(actual.work.data.assignee??''),
    ...(o.newScheduledDate?{newScheduledDate:o.newScheduledDate,previousStatus:actual.work.status,dueDate:String(actual.work.data.dueDate)}:{})});
  }
  const facts={tenantId:a.tenantId,ownerUserId:who.id,ownerMembershipId:who.membershipId,ownerName:who.name,selected};
  return {facts,owner:who,digest:batchHash(facts)};
 }
 const receiptView=(r:Row,a:Actor&{membershipId:string})=>{
  if(r.createdByUserId!==a.userId||r.data.actorMembershipId!==a.membershipId)throw missing();
  const assigned=JSON.parse(String(r.data.assigned));
  if(!Array.isArray(assigned)||batchHash(assigned)!==r.data.receiptDigest)throw stale();
  return {id:r.id,requestId:String(r.data.requestId),ownerUserId:String(r.data.ownerUserId),assigned};
 };
 app.post(base+'/batch-review',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=bulkInput.parse(request.body);return await db.transaction(async tx=>{const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);const r=await prepareBatch(tx,a,p);return {review:{...r.facts,digest:r.digest}};});}
  catch(e){return fail(reply,e);}
 });
 app.post(base+'/batch-bind',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const {requestId,expectedDigest,internalStaffOnlyConfirmed,...raw}=bulkApply.parse(request.body);const p=normalized(raw);
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
    const commandDigest=batchHash({p,expectedDigest,internalStaffOnlyConfirmed});
    const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,bulkKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
    if(prior){if(prior.data.commandDigest!==commandDigest)throw stale();return {receipt:receiptView(prior,a),replayed:true};}
    const reviewed=await prepareBatch(tx,a,p);if(reviewed.digest!==expectedDigest)throw stale();
    const assigned=[];
    for(const o of p.orders){
     const {work}=await readSource(tx,a.tenantId,o.workId,o);
     // A newly reported order makes both existing native transitions, never a
     // synthetic jump from reported directly to scheduled.
     const assignedWork=work.status==='reported'?await nativeUpdate(tx,a,work,'assigned',{assignee:reviewed.owner.name.slice(0,120)}):work;
     const native=await nativeUpdate(tx,a,assignedWork,'scheduled',{assignee:reviewed.owner.name.slice(0,120),...(o.newScheduledDate?{scheduledDate:o.newScheduledDate}:{})});
     const data=taskData.parse({unitId:o.unitId,unitVersion:o.unitVersion,workVersion:native.version,workId:o.workId,ownerUserId:reviewed.owner.id,ownerMembershipId:reviewed.owner.membershipId});
     const [task]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:taskKind,title:'Verified internal maintenance assignment',status:'bound',data,createdByUserId:a.userId}).returning();
     const individual={action:'bind' as const,unitId:o.unitId,unitVersion:o.unitVersion,workVersion:o.workVersion,requestId:randomUUID(),confirmed:true,ownerUserId:reviewed.owner.id,ownerMembershipId:reviewed.owner.membershipId,internalStaffOnlyConfirmed:true};
     const receipt=receiptData.parse({workId:o.workId,unitId:o.unitId,unitVersion:o.unitVersion,workVersion:o.workVersion,requestId:individual.requestId,
      taskId:task.id,taskVersion:task.version,actorMembershipId:a.membershipId,action:'bind',taskStatus:task.status,nativeWorkVersion:native.version,nativeStatus:native.status,commandDigest:digest(individual),recordedAt:new Date().toISOString()});
     const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:eventKind,title:'Internal maintenance action receipt',status:'recorded',data:receipt,createdByUserId:a.userId}).returning();
     assigned.push({workId:o.workId,unitId:o.unitId,workVersion:native.version,taskId:task.id,taskVersion:task.version,receiptId:event.id,...(o.newScheduledDate?{scheduledDate:o.newScheduledDate}:{}),...(work.status==='reported'?{previousStatus:'reported'}:{})});
    }
    const [record]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:bulkKind,title:'Reviewed internal maintenance workload assignment',status:'recorded',createdByUserId:a.userId,
     data:{requestId,actorMembershipId:a.membershipId,ownerUserId:reviewed.owner.id,commandDigest,assigned:JSON.stringify(assigned),receiptDigest:batchHash(assigned)}}).returning();
    return {receipt:receiptView(record,a),replayed:false};
   });return reply.code(result.replayed?200:201).send(result);
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/batch-receipts/:requestId',opts,async(request,reply)=>{
  try{const p=z.object({requestId:id}).strict().parse(request.params);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();
   const [row]=await tx.select().from(items).where(and(...scope(a.tenantId,bulkKind),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
   if(!row)throw missing();return {receipt:receiptView(row,a)};
  });}catch(e){return fail(reply,e);}
 });
 // Explicitly reviewed completion cohort. The existing native accept action and audit semantics
 // remain authoritative for every work order; the cohort receipt only groups confirmations.
 const closeBatchKind='private_hoa_internal_maintenance_accept_batch_v1';
 const closeInput=z.object({orders:z.array(source.extend({workId:id}).strict()).min(2).max(20)}).strict();
 const closeApply=closeInput.extend({requestId:id,expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),reviewedWorkIds:z.array(id).min(2).max(20),
   independentlyReviewed:z.literal(true)}).strict();
 type CloseInput=z.infer<typeof closeInput>;
 const sortedClose=(p:CloseInput)=>[...p.orders].sort((a,b)=>a.workId.localeCompare(b.workId));
 async function prepareClose(tx:Tx,a:Actor&{membershipId:string},p:CloseInput){
  if(!a.manager)throw missing();
  const selected=[],records=[];
  const orders=sortedClose(p);
  if(new Set(orders.map(o=>o.workId)).size!==orders.length)throw stale();
  for(const order of orders){
   const actual=await readSource(tx,a.tenantId,order.workId,order),task=await activeTask(tx,a.tenantId,order.workId);
   if(!task)throw stale();
   const v=taskView(task,a,order,actual),d=taskData.parse(task.data);
   if(!v.canReview||typeof actual.work.data.resolution!=='string'||!actual.work.data.resolution.trim())throw stale();
   const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
   selected.push({...order,taskId:task.id,taskVersion:task.version,title:actual.work.title,unit:String(actual.unit.data.unitCode),
    property:String(actual.unit.data.propertyName),ownerName:owner.name,resolution:actual.work.data.resolution});
   records.push({order,actual,task,d});
  }
  const facts={tenantId:a.tenantId,selected};return {facts,records,digest:batchHash(facts)};
 }
 const closeReceiptSchema=z.array(z.object({workId:id,unitId:id,workVersion:ver,taskId:id,taskVersion:ver,receiptId:id}).strict()).min(2).max(20);
 function closeReceiptView(row:Row,a:Actor&{membershipId:string}){
  if(row.createdByUserId!==a.userId||row.data.actorMembershipId!==a.membershipId||row.status!=='recorded')throw missing();
  const accepted=closeReceiptSchema.parse(JSON.parse(String(row.data.accepted)));
  if(batchHash(accepted)!==row.data.receiptDigest)throw stale();
  return {id:row.id,requestId:id.parse(row.data.requestId),accepted};
 }
 app.post(base+'/accept-batch-review',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=closeInput.parse(request.body);return await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);const r=await prepareClose(tx,a,p);
    return {review:{...r.facts,digest:r.digest}};
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/accept-batch',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=closeApply.parse(request.body),orders=sortedClose(p),selectedIds=orders.map(o=>o.workId);
   if(new Set(p.reviewedWorkIds).size!==selectedIds.length||p.reviewedWorkIds.length!==selectedIds.length||
    [...p.reviewedWorkIds].sort().join(',')!==[...selectedIds].sort().join(','))throw stale();
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
    const commandDigest=batchHash([orders,p.expectedDigest,[...p.reviewedWorkIds].sort(),a.membershipId]);
    const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,closeBatchKind),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
    if(prior){if(prior.data.commandDigest!==commandDigest)throw stale();return {replayed:true,receipt:closeReceiptView(prior,a)};}
    const r=await prepareClose(tx,a,p);if(r.digest!==p.expectedDigest)throw stale();
    const accepted=[];
    for(const {order,actual,task,d} of r.records){
     const native=await nativeUpdate(tx,a,actual.work,'accepted',{reviewNote:'Independently reviewed the exact internal staff completion.'});
     const [saved]=await tx.update(items).set({status:'accepted',data:{...d,unitVersion:order.unitVersion,workVersion:native.version},
       version:task.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,order.workId),eq(items.id,task.id),eq(items.version,task.version))).returning();
     if(!saved)throw stale();
     const commandForReceipt={action:'accept' as const,unitId:order.unitId,unitVersion:order.unitVersion,workVersion:order.workVersion,
       taskId:task.id,taskVersion:task.version,requestId:randomUUID(),confirmed:true as const};
     const receipt=receiptData.parse({workId:order.workId,unitId:order.unitId,unitVersion:order.unitVersion,workVersion:order.workVersion,
      requestId:commandForReceipt.requestId,taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:'accept',taskStatus:saved.status,
      nativeWorkVersion:native.version,nativeStatus:native.status,commandDigest:digest(commandForReceipt),recordedAt:new Date().toISOString()});
     const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:eventKind,title:'Internal maintenance action receipt',status:'recorded',data:receipt,createdByUserId:a.userId}).returning();
     accepted.push({workId:order.workId,unitId:order.unitId,workVersion:native.version,taskId:saved.id,taskVersion:saved.version,receiptId:event.id});
    }
    const [record]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:closeBatchKind,title:'Independently reviewed maintenance completion cohort',
      status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,actorMembershipId:a.membershipId,commandDigest,
       accepted:JSON.stringify(accepted),receiptDigest:batchHash(accepted)}}).returning();
    return {replayed:false,receipt:closeReceiptView(record,a)};
   });return reply.code(result.replayed?200:201).send(result);
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/accept-batch-receipts/:requestId',opts,async(request,reply)=>{
  try{const {requestId}=z.object({requestId:id}).strict().parse(request.params);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const [row]=await tx.select().from(items).where(and(...scope(a.tenantId,closeBatchKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
   if(!row)throw missing();return {receipt:closeReceiptView(row,a)};
  });}catch(e){return fail(reply,e);}
 });
 const returnBatchKind='private_hoa_internal_maintenance_return_batch_v1';
 const returnApply=closeInput.extend({requestId:id,expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),
  corrections:z.array(z.object({workId:id,reason:z.string().trim().min(8).max(500)}).strict()).min(2).max(20),
  independentlyReviewed:z.literal(true)}).strict();
 function returnReceiptView(row:Row,a:Actor&{membershipId:string}){
  if(row.createdByUserId!==a.userId||row.data.actorMembershipId!==a.membershipId||row.status!=='recorded')throw missing();
  const returned=closeReceiptSchema.parse(JSON.parse(String(row.data.returned)));
  if(batchHash(returned)!==row.data.receiptDigest)throw stale();
  return {id:row.id,requestId:id.parse(row.data.requestId),returned};
 }
 app.post(base+'/return-batch',{...opts,bodyLimit:32768},async(request,reply)=>{
  try{const p=returnApply.parse(request.body),orders=sortedClose(p),corrections=[...p.corrections].sort((a,b)=>a.workId.localeCompare(b.workId));
   if(corrections.length!==orders.length||corrections.some((c,index)=>c.workId!==orders[index].workId)||
    new Set(corrections.map(c=>c.workId)).size!==corrections.length)throw stale();
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
    const commandDigest=batchHash([orders,p.expectedDigest,corrections,a.membershipId]);
    const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,returnBatchKind),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
    if(prior){if(prior.data.commandDigest!==commandDigest)throw stale();return {replayed:true,receipt:returnReceiptView(prior,a)};}
    const reviewed=await prepareClose(tx,a,p);if(reviewed.digest!==p.expectedDigest)throw stale();
    const returned=[];
    for(const [index,{order,actual,task,d}] of reviewed.records.entries()){
     const native=await nativeUpdate(tx,a,actual.work,'scheduled',{resolution:null,reviewNote:corrections[index].reason});
     const [saved]=await tx.update(items).set({status:'bound',data:{...d,unitVersion:order.unitVersion,workVersion:native.version},
       version:task.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,order.workId),eq(items.id,task.id),eq(items.version,task.version))).returning();
     if(!saved)throw stale();
     const commandForReceipt={action:'return' as const,unitId:order.unitId,unitVersion:order.unitVersion,workVersion:order.workVersion,
       taskId:task.id,taskVersion:task.version,requestId:randomUUID(),confirmed:true as const,reason:corrections[index].reason};
     const receipt=receiptData.parse({workId:order.workId,unitId:order.unitId,unitVersion:order.unitVersion,workVersion:order.workVersion,
      requestId:commandForReceipt.requestId,taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:'return',taskStatus:saved.status,
      nativeWorkVersion:native.version,nativeStatus:native.status,commandDigest:digest(commandForReceipt),recordedAt:new Date().toISOString()});
     const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:eventKind,title:'Internal maintenance action receipt',status:'recorded',data:receipt,createdByUserId:a.userId}).returning();
     returned.push({workId:order.workId,unitId:order.unitId,workVersion:native.version,taskId:saved.id,taskVersion:saved.version,receiptId:event.id});
    }
    const [record]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:returnBatchKind,title:'Reviewed internal maintenance correction cohort',
      status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,actorMembershipId:a.membershipId,commandDigest,
       returned:JSON.stringify(returned),receiptDigest:batchHash(returned)}}).returning();
    return {replayed:false,receipt:returnReceiptView(record,a)};
   });return reply.code(result.replayed?200:201).send(result);
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/return-batch-receipts/:requestId',opts,async(request,reply)=>{
  try{const {requestId}=z.object({requestId:id}).strict().parse(request.params);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();
   const [row]=await tx.select().from(items).where(and(...scope(a.tenantId,returnBatchKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
   if(!row)throw missing();return {receipt:returnReceiptView(row,a)};
  });}catch(e){return fail(reply,e);}
 });
 const staffEntry=source.extend({workId:id,taskId:id,taskVersion:ver,requestId:id,resolution:z.string().trim().min(8).max(1500)}).strict();
 const staffSubmit=z.object({entries:z.array(staffEntry).min(2).max(10),performedWorkConfirmed:z.literal(true)}).strict();
 for(const acknowledge of [false,true])app.get(base+(acknowledge?'/my-bound-work':'/my-ready-work'),opts,async(request,reply)=>{
  try{z.object({}).strict().parse(request.query);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
   const candidates=await tx.select().from(items).where(and(...scope(a.tenantId,taskKind),eq(items.status,acknowledge?'bound':'acknowledged'),sql`${items.data}->>'ownerUserId'=${a.userId}`,sql`${items.data}->>'ownerMembershipId'=${a.membershipId}`)).orderBy(desc(items.updatedAt)).limit(51);
   const ready=[];
   for(const task of candidates.slice(0,50)){
    const d=taskData.parse(task.data);
    try{const actual=await readSource(tx,a.tenantId,d.workId,d),v=taskView(task,a,d,actual);
     if(acknowledge?v.canAcknowledge:v.canSubmit)ready.push({workId:d.workId,unitId:d.unitId,unitVersion:d.unitVersion,workVersion:d.workVersion,taskId:task.id,taskVersion:task.version,title:actual.work.title,unit:String(actual.unit.data.unitCode),scheduledDate:String(actual.work.data.scheduledDate)});
    }catch(e){if(!(e instanceof Refusal))throw e;}
   }
   return {tenantId:a.tenantId,ready,more:candidates.length>50};
  });}catch(e){return fail(reply,e);}
 });
 const staffAcknowledge=z.object({entries:z.array(staffEntry.omit({resolution:true})).min(2).max(10),reviewedScheduleConfirmed:z.literal(true)}).strict();
 app.post(base+'/acknowledge-staff-batch',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=staffAcknowledge.parse(request.body),entries=[...p.entries].sort((a,b)=>a.workId.localeCompare(b.workId));
   if(new Set(entries.map(e=>e.workId)).size!==entries.length||new Set(entries.map(e=>e.requestId)).size!==entries.length)throw stale();
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const prepared=[];
    for(const e of entries){
     const actual=await readSource(tx,a.tenantId,e.workId,e),task=await activeTask(tx,a.tenantId,e.workId);
     if(!task||task.id!==e.taskId||task.version!==e.taskVersion)throw stale();
     const d=taskData.parse(task.data),v=taskView(task,a,e,actual);
     if(!v.canAcknowledge||d.ownerUserId!==a.userId||d.ownerMembershipId!==a.membershipId)throw stale();
     if((await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${e.requestId}`)).limit(1)).length)throw stale();
     prepared.push({e,task});
    }
    const receipts=[];
    for(const {e,task} of prepared){
     const [saved]=await tx.update(items).set({status:'acknowledged',version:task.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,e.workId),eq(items.id,task.id),eq(items.version,task.version))).returning();
     if(!saved)throw stale();
     const one={action:'acknowledge',unitId:e.unitId,unitVersion:e.unitVersion,workVersion:e.workVersion,taskId:e.taskId,taskVersion:e.taskVersion,requestId:e.requestId,confirmed:true};
     const receipt=receiptData.parse({workId:e.workId,unitId:e.unitId,unitVersion:e.unitVersion,workVersion:e.workVersion,requestId:e.requestId,taskId:saved.id,taskVersion:saved.version,
      actorMembershipId:a.membershipId,action:'acknowledge',taskStatus:'acknowledged',nativeWorkVersion:e.workVersion,nativeStatus:'scheduled',commandDigest:digest(one),recordedAt:new Date().toISOString()});
     const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:eventKind,title:'Internal maintenance action receipt',status:'recorded',data:receipt,createdByUserId:a.userId}).returning();
     receipts.push(projection(event,a).receipt);
    }
    return {receipts};
   });return reply.code(201).send(result);
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/submit-staff-batch',{...opts,bodyLimit:32768},async(request,reply)=>{
  try{const p=staffSubmit.parse(request.body),entries=[...p.entries].sort((a,b)=>a.workId.localeCompare(b.workId));
   if(new Set(entries.map(e=>e.workId)).size!==entries.length||new Set(entries.map(e=>e.requestId)).size!==entries.length)throw stale();
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const prepared=[];
    for(const e of entries){
     const actual=await readSource(tx,a.tenantId,e.workId,e),task=await activeTask(tx,a.tenantId,e.workId);
     if(!task||task.id!==e.taskId||task.version!==e.taskVersion)throw stale();
     const d=taskData.parse(task.data),v=taskView(task,a,e,actual);
     if(!v.canSubmit||d.ownerUserId!==a.userId||d.ownerMembershipId!==a.membershipId)throw stale();
     if((await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${e.requestId}`)).limit(1)).length)throw stale();
     prepared.push({e,actual,task,d});
    }
    const receipts=[];
    for(const {e,actual,task,d} of prepared){
     const native=await nativeUpdate(tx,a,actual.work,'awaiting_acceptance',{resolution:e.resolution});
     const [saved]=await tx.update(items).set({status:'submitted',data:{...d,unitVersion:e.unitVersion,workVersion:native.version},version:task.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,e.workId),eq(items.id,task.id),eq(items.version,task.version))).returning();
     if(!saved)throw stale();
     const one={action:'submit' as const,unitId:e.unitId,unitVersion:e.unitVersion,workVersion:e.workVersion,taskId:e.taskId,taskVersion:e.taskVersion,requestId:e.requestId,confirmed:true as const,resolution:e.resolution};
     const receipt=receiptData.parse({workId:e.workId,unitId:e.unitId,unitVersion:e.unitVersion,workVersion:e.workVersion,requestId:e.requestId,taskId:saved.id,taskVersion:saved.version,
      actorMembershipId:a.membershipId,action:'submit',taskStatus:'submitted',nativeWorkVersion:native.version,nativeStatus:native.status,commandDigest:digest(one),recordedAt:new Date().toISOString()});
     const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:eventKind,title:'Internal maintenance action receipt',status:'recorded',data:receipt,createdByUserId:a.userId}).returning();
     receipts.push(projection(event,a).receipt);
    }
    return {receipts};
   });return reply.code(201).send(result);
  }catch(e){return fail(reply,e);}
 });
 const shiftEntry=source.extend({workId:id,taskId:id,taskVersion:ver,previousScheduledDate:staffWorkday,requestId:id}).strict();
 const shiftInput=z.object({entries:z.array(shiftEntry).min(2).max(10),newScheduledDate:staffWorkday,reviewedSchedulesConfirmed:z.literal(true)}).strict();
 app.get(base+'/reschedulable-staff-work',opts,async(request,reply)=>{
  try{z.object({}).strict().parse(request.query);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const candidates=await tx.select().from(items).where(and(...scope(a.tenantId,taskKind),inArray(items.status,['bound','acknowledged']))).orderBy(desc(items.updatedAt)).limit(51);
   const ready=[];
   for(const task of candidates.slice(0,50)){
    const d=taskData.parse(task.data);
    try{const actual=await readSource(tx,a.tenantId,d.workId,d),owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});
     if(owner.membershipId!==d.ownerMembershipId||actual.work.status!=='scheduled'||!staffWorkday.safeParse(actual.work.data.scheduledDate).success)continue;
     ready.push({workId:d.workId,unitId:d.unitId,unitVersion:d.unitVersion,workVersion:d.workVersion,taskId:task.id,taskVersion:task.version,title:actual.work.title,
      unit:String(actual.unit.data.unitCode),property:String(actual.unit.data.propertyName),ownerName:owner.name,previousScheduledDate:String(actual.work.data.scheduledDate),dueDate:String(actual.work.data.dueDate)});
    }catch(e){if(!(e instanceof Refusal))throw e;}
   }
   return {tenantId:a.tenantId,ready,more:candidates.length>50};
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/reschedule-staff-batch',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=shiftInput.parse(request.body),entries=[...p.entries].sort((a,b)=>a.workId.localeCompare(b.workId));
   if(new Set(entries.map(e=>e.workId)).size!==entries.length||new Set(entries.map(e=>e.requestId)).size!==entries.length)throw stale();
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
    const today=(await tx.execute<{today:string}>(sql`select ((now() at time zone 'UTC')::date)::text as today`)).rows[0].today;
    if(p.newScheduledDate<today)throw stale();
    const prepared=[];
    for(const e of entries){
     const actual=await readSource(tx,a.tenantId,e.workId,e),task=await activeTask(tx,a.tenantId,e.workId);
     if(!task||task.id!==e.taskId||task.version!==e.taskVersion)throw stale();
     const d=taskData.parse(task.data),v=taskView(task,a,e,actual);
     if(!v.sourceCurrent||actual.work.status!=='scheduled'||!['bound','acknowledged'].includes(task.status)||actual.work.data.scheduledDate!==e.previousScheduledDate||e.previousScheduledDate===p.newScheduledDate)throw stale();
     const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
     if((await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${e.requestId}`)).limit(1)).length)throw stale();
     prepared.push({e,actual,task,d});
    }
    const receipts=[];
    for(const {e,actual,task,d} of prepared){
     const native=await nativeUpdate(tx,a,actual.work,'scheduled',{scheduledDate:p.newScheduledDate});
     const [saved]=await tx.update(items).set({status:'bound',data:{...d,unitVersion:e.unitVersion,workVersion:native.version},version:task.version+1,updatedAt:new Date()}).where(and(...taskScope(a.tenantId,e.workId),eq(items.id,task.id),eq(items.version,task.version))).returning();
     if(!saved)throw stale();
     const one={action:'reschedule',unitId:e.unitId,unitVersion:e.unitVersion,workVersion:e.workVersion,taskId:e.taskId,taskVersion:e.taskVersion,requestId:e.requestId,confirmed:true,previousScheduledDate:e.previousScheduledDate,newScheduledDate:p.newScheduledDate};
     const receipt=receiptData.parse({workId:e.workId,unitId:e.unitId,unitVersion:e.unitVersion,workVersion:e.workVersion,requestId:e.requestId,taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:'reschedule',taskStatus:'bound',nativeWorkVersion:native.version,nativeStatus:'scheduled',commandDigest:digest(one),recordedAt:new Date().toISOString(),previousScheduledDate:e.previousScheduledDate,newScheduledDate:p.newScheduledDate});
     const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:eventKind,title:'Internal maintenance action receipt',status:'recorded',data:receipt,createdByUserId:a.userId}).returning();
     receipts.push(projection(event,a).receipt);
    }
    return {receipts};
   });return reply.code(201).send(result);
  }catch(e){return fail(reply,e);}
 });
 // Actual manager direction work queue: only still-current unanswered
 // employee observations on their exact existing scheduled work.
 app.get(base+'/my-active-checkpoint-work',opts,async(request,reply)=>{
  try{z.object({}).strict().parse(request.query);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
   const candidates=await tx.select().from(items).where(and(...scope(a.tenantId,taskKind),eq(items.status,'acknowledged'),sql`${items.data}->>'ownerUserId'=${a.userId}`,sql`${items.data}->>'ownerMembershipId'=${a.membershipId}`)).orderBy(desc(items.updatedAt)).limit(51);
   const ready=[];
   for(const task of candidates.slice(0,50)){
    const d=taskData.parse(task.data);
    try{const actual=await readSource(tx,a.tenantId,d.workId,d),v=taskView(task,a,d,actual);if(!v.canSubmit)continue;
     const {checkpoint,direction}=await currentCheckpointWithDirection(tx,a.tenantId,task,actual);
     ready.push({workId:d.workId,unitId:d.unitId,unitVersion:d.unitVersion,workVersion:d.workVersion,taskId:task.id,taskVersion:task.version,title:actual.work.title,
      unit:String(actual.unit.data.unitCode),property:String(actual.unit.data.propertyName),ownerName:'My assignment',scheduledDate:String(actual.work.data.scheduledDate),...(checkpoint?{checkpoint}:{}),...(direction?{direction}:{})});
    }catch(e){if(!(e instanceof Refusal))throw e;}
   }
   return {tenantId:a.tenantId,ready,more:candidates.length>50};
  });}catch(e){return fail(reply,e);}
 });
 app.get(base+'/staff-checkpoints-awaiting-response',opts,async(request,reply)=>{
  try{z.object({}).strict().parse(request.query);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const candidates=await tx.select().from(items).where(and(...scope(a.tenantId,taskKind),eq(items.status,'acknowledged'),
    sql`exists (select 1 from module_workflow_items ev where ev.tenant_id=${a.tenantId} and ev.module_slug=${slug} and ev.item_type=${eventKind} and ev.deleted_at is null and ev.data->>'taskId'=${items.id}::text and ev.data->>'action'='checkpoint' and ev.data->>'taskVersion'=${items.version}::text)`)).orderBy(desc(items.updatedAt)).limit(51);
   const ready=[];
   for(const task of candidates.slice(0,50)){
    const d=taskData.parse(task.data);if(d.ownerUserId===a.userId)continue;
    try{const actual=await readSource(tx,a.tenantId,d.workId,d),owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});
     if(owner.membershipId!==d.ownerMembershipId||actual.work.status!=='scheduled')continue;
     const checkpoint=await exactStaffCheckpoint(tx,a.tenantId,task,actual,task.version);if(!checkpoint)continue;
     ready.push({workId:d.workId,unitId:d.unitId,unitVersion:d.unitVersion,workVersion:d.workVersion,taskId:task.id,taskVersion:task.version,title:actual.work.title,
      unit:String(actual.unit.data.unitCode),property:String(actual.unit.data.propertyName),ownerName:owner.name,scheduledDate:String(actual.work.data.scheduledDate),checkpoint});
    }catch(e){if(!(e instanceof Refusal))throw e;}
   }
   return {tenantId:a.tenantId,ready,more:candidates.length>50};
  });}catch(e){return fail(reply,e);}
 });
 app.get(base+'/released-staff-work',opts,async(request,reply)=>{
  try{z.object({}).strict().parse(request.query);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const result=await tx.execute<{receipt_id:string;data:unknown;title:string;scheduled_date:string}>(sql`
    select e.id as receipt_id,e.data,w.title,w.data->>'scheduledDate' as scheduled_date
    from module_workflow_items e
    join module_workflow_items w on w.tenant_id=e.tenant_id and w.module_slug=e.module_slug and w.item_type='industry_v1:maintenance'
      and w.id=e.data->>'workId' and w.status='scheduled' and w.deleted_at is null and w.version::text=e.data->>'nativeWorkVersion'
    join module_workflow_items u on u.tenant_id=e.tenant_id and u.module_slug=e.module_slug and u.item_type='industry_v1:unit'
      and u.id=e.data->>'unitId' and u.id=w.data->>'unitId' and u.status='active' and u.deleted_at is null and u.version::text=e.data->>'unitVersion'
    join module_workflow_items t on t.tenant_id=e.tenant_id and t.module_slug=e.module_slug and t.item_type=${taskKind}
      and t.id=e.data->>'taskId' and t.status='withdrawn' and t.deleted_at is null and t.version::text=e.data->>'taskVersion'
      and t.data->>'workId'=w.id and t.data->>'ownerUserId'=e.created_by_user_id and t.data->>'ownerMembershipId'=e.data->>'actorMembershipId'
    where e.tenant_id=${a.tenantId} and e.module_slug=${slug} and e.item_type=${eventKind} and e.status='recorded' and e.deleted_at is null
      and e.data->>'action'='release' and e.data->>'taskStatus'='withdrawn' and e.data->>'nativeStatus'='scheduled'
      and not exists(select 1 from module_workflow_items b where b.tenant_id=e.tenant_id and b.module_slug=e.module_slug and b.item_type=${taskKind}
        and b.data->>'workId'=w.id and b.status in ('bound','acknowledged','submitted') and b.deleted_at is null)
    order by w.data->>'scheduledDate',e.created_at,e.id limit 51`);
   const released=result.rows.slice(0,50).map(row=>{const e=receiptData.parse(row.data);if(!e.releaseReason||e.workVersion!==e.nativeWorkVersion)throw stale();return {receiptId:row.receipt_id,workId:e.workId,unitId:e.unitId,unitVersion:e.unitVersion,workVersion:e.nativeWorkVersion,title:row.title,scheduledDate:row.scheduled_date,releaseReason:e.releaseReason,recordedAt:e.recordedAt};});
   return {released,more:result.rows.length>50};
  });}catch(e){return fail(reply,e);}
 });
 // A repeated physical issue at distinct managed locations creates separate native
 // unassigned orders, not copies of private case material or inspection evidence.
 const intakeKind='private_hoa_maintenance_intake_batch_v1';
 const intakeInput=z.object({requestId:id,units:z.array(z.object({unitId:id,unitVersion:ver,assetId:id.optional(),assetVersion:ver.optional()}).strict().refine(u=>(u.assetId===undefined)===(u.assetVersion===undefined))).min(2).max(10),
  title:z.string().trim().min(2).max(160).refine(v=>!['preventive inspection work order','corrective follow-up after preventive inspection'].includes(v.toLowerCase())),
  category:z.enum(['plumbing','electrical','exterior','grounds','common_area','other']),priority:z.enum(['urgent','standard','planned']),
  description:z.string().trim().min(8).max(2000),dueDate:staffWorkday,observedEachConfirmed:z.literal(true)}).strict();
 function intakeReceipt(row:Row,a:Actor&{membershipId:string}){
  if(row.createdByUserId!==a.userId||row.data.actorMembershipId!==a.membershipId)throw missing();
  const orders=JSON.parse(String(row.data.orders));
  if(!Array.isArray(orders)||batchHash(orders)!==row.data.receiptDigest)throw stale();
  return {id:row.id,requestId:String(row.data.requestId),orders};
 }
 app.get(base+'/intake-batch-receipts/:requestId',opts,async(request,reply)=>{
  try{const p=z.object({requestId:id}).parse(request.params);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();
   const [record]=await tx.select().from(items).where(and(...scope(a.tenantId,intakeKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
   if(!record)throw missing();return {receipt:intakeReceipt(record,a)};
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/intake-batch',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=intakeInput.parse(request.body),units=[...p.units].sort((a,b)=>(a.assetId??a.unitId).localeCompare(b.assetId??b.unitId));
   const assetMode=units.every(u=>u.assetId!==undefined);
   if(!assetMode&&units.some(u=>u.assetId!==undefined)||new Set(units.map(u=>u.assetId??u.unitId)).size!==units.length)throw stale();
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
    const commandDigest=batchHash({...p,units});
    const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,intakeKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
    if(prior){if(prior.data.commandDigest!==commandDigest)throw stale();return {created:false,receipt:intakeReceipt(prior,a)};}
    for(const u of units){
     const [unit]=await tx.select().from(items).where(and(...scope(a.tenantId,'industry_v1:unit'),eq(items.id,u.unitId),eq(items.version,u.unitVersion),eq(items.status,'active'))).limit(1);
     if(!unit)throw missing();
     if(u.assetId){
      const [asset]=await tx.select().from(items).where(and(...scope(a.tenantId,'industry_v1:property_asset'),eq(items.id,u.assetId),eq(items.version,u.assetVersion!),eq(items.status,'active'),sql`${items.data}->>'unitId'=${u.unitId}`)).limit(1);
      if(!asset)throw missing();
     }
     const [duplicate]=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,'industry_v1:maintenance'),sql`${items.status}<>'accepted'`,sql`${items.data}->>'unitId'=${u.unitId}`,
      ...(u.assetId?[sql`${items.data}->>'assetId'=${u.assetId}`,sql`${items.data}->>'dueDate'=${p.dueDate}`,sql`${items.data}->>'description'=${p.description}`]:[sql`lower(${items.title})=lower(${p.title})`]),sql`${items.data}->>'category'=${p.category}`)).limit(1);
     if(duplicate)throw stale();
    }
    const orders=[];
    for(const u of units){
     const data=propertyContract.maintenance.parse({unitId:u.unitId,category:p.category,priority:p.priority,description:p.description,dueDate:p.dueDate,assignee:null,scheduledDate:null,resolution:null,reviewNote:null,...(u.assetId?{assetId:u.assetId,assetVersion:u.assetVersion,assetReviewConfirmed:true}:{})});
     propertyContract.maintenance.validateState({status:'reported',data});
     const [work]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:maintenance',title:p.title,status:'reported',data,createdByUserId:a.userId}).returning();
     await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:work.itemType,entityId:work.id,metadata:{moduleSlug:slug,status:'reported'}});
     orders.push({...u,workId:work.id,workVersion:work.version,title:p.title,dueDate:p.dueDate,status:'reported'});
    }
    const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:intakeKind,title:'New maintenance intake group',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,actorMembershipId:a.membershipId,commandDigest,orders:JSON.stringify(orders),receiptDigest:batchHash(orders)}}).returning();
    return {created:true,receipt:intakeReceipt(event,a)};
   });return reply.code(result.created?201:200).send({receipt:result.receipt});
  }catch(e){return fail(reply,e);}
 });
 const conditionFollowupKind='private_hoa_asset_condition_followup_v1';
 const conditionTarget=z.object({unitId:id,unitVersion:ver,assetId:id,assetVersion:ver}).strict();
 const conditionFollowupInput=conditionTarget.extend({requestId:id,observationDigest:z.string().regex(/^[a-f0-9]{64}$/),priority:z.enum(['urgent','standard','planned']),dueDate:staffWorkday,reviewedRecordedCondition:z.literal(true)}).strict();
 async function conditionBasis(tx:Tx,a:Actor&{membershipId:string},p:z.infer<typeof conditionTarget>){
  const [unit]=await tx.select().from(items).where(and(...scope(a.tenantId,'industry_v1:unit'),eq(items.id,p.unitId),eq(items.version,p.unitVersion),eq(items.status,'active'))).limit(1);
  const [asset]=await tx.select().from(items).where(and(...scope(a.tenantId,'industry_v1:property_asset'),eq(items.id,p.assetId),eq(items.version,p.assetVersion),eq(items.status,'active'),sql`${items.data}->>'unitId'=${p.unitId}`)).limit(1);
  if(!unit||!asset)throw missing();
  const data=propertyContract.property_asset.parse(asset.data);
  if(!['attention','out_of_service'].includes(String(data.condition))||typeof data.conditionNote!=='string'||data.conditionNote.trim().length<8)throw stale();
  const [prior]=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,conditionFollowupKind),sql`${items.data}->>'assetId'=${asset.id}`,sql`${items.data}->>'assetVersion'=${String(asset.version)}`)).limit(1);
  const [open]=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,'industry_v1:maintenance'),sql`${items.data}->>'assetId'=${asset.id}`,sql`${items.status}<>'accepted'`)).limit(1);
  if(prior||open)throw stale();
  const facts={...p,assetTag:String(data.assetTag),assetTitle:asset.title,condition:String(data.condition),observation:data.conditionNote,category:String(data.category)};
  return {facts,observationDigest:batchHash(facts)};
 }
 app.post(base+'/asset-condition-followup-review',opts,async(request,reply)=>{
  try{const p=conditionTarget.parse(request.body);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   return {tenantId:a.tenantId,...await conditionBasis(tx,a,p)};
  });}catch(e){return fail(reply,e);}
 });
 function conditionReceipt(record:Row,a:Actor&{membershipId:string}){
  if(record.createdByUserId!==a.userId||record.data.actorMembershipId!==a.membershipId)throw missing();
  const {actorMembershipId:_m,commandDigest:_d,...receipt}=record.data;return {receipt:{id:record.id,...receipt}};
 }
 app.get(base+'/asset-condition-followup-receipts/:requestId',opts,async(request,reply)=>{
  try{const p=z.object({requestId:id}).parse(request.params);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();
   const [record]=await tx.select().from(items).where(and(...scope(a.tenantId,conditionFollowupKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
   if(!record)throw missing();return conditionReceipt(record,a);
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/asset-condition-followup',opts,async(request,reply)=>{
  try{const p=conditionFollowupInput.parse(request.body);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const commandDigest=digest(p);
   const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,conditionFollowupKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
   if(prior){if(prior.data.commandDigest!==commandDigest)throw stale();return {created:false,body:conditionReceipt(prior,a)};}
   const basis=await conditionBasis(tx,a,conditionTarget.parse({unitId:p.unitId,unitVersion:p.unitVersion,assetId:p.assetId,assetVersion:p.assetVersion}));
   if(basis.observationDigest!==p.observationDigest)throw stale();
   const data=propertyContract.maintenance.parse({unitId:p.unitId,assetId:p.assetId,assetVersion:p.assetVersion,assetReviewConfirmed:true,category:basis.facts.category,priority:p.priority,
    description:basis.facts.observation,dueDate:p.dueDate,assignee:null,scheduledDate:null,resolution:null,reviewNote:null});
   propertyContract.maintenance.validateState({status:'reported',data});
   const [work]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:maintenance',title:('Follow up: '+basis.facts.assetTitle).slice(0,160),status:'reported',data,createdByUserId:a.userId}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:work.itemType,entityId:work.id,metadata:{moduleSlug:slug,status:'reported'}});
   const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:conditionFollowupKind,title:'Recorded asset condition follow-up',status:'recorded',createdByUserId:a.userId,data:{...p,actorMembershipId:a.membershipId,commandDigest,workId:work.id,workVersion:work.version}}).returning();
   // Return a transaction result rather than sending before commit.
   return {created:true,body:conditionReceipt(event,a)};
  }).then(result=>reply.code(result.created?201:200).send(result.body));}catch(e){return fail(reply,e);}
 });
 const unitIntakeKind='private_hoa_unit_directory_intake_v1';
 const singleUnitIntake=z.object({propertyName:z.string().trim().min(2).max(110),unitCodes:z.array(z.string().trim().min(1).max(45)).min(2).max(50)}).strict();
 const multiUnitIntake=z.object({locations:z.array(z.object({propertyName:z.string().trim().min(2).max(110),unitCode:z.string().trim().min(1).max(45)}).strict()).min(2).max(50)}).strict();
 const unitIntake=z.union([singleUnitIntake,multiUnitIntake]);
 const unitApplyFields={requestId:id,expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),verifiedLocationCodes:z.literal(true)};
 const unitApply=z.union([singleUnitIntake.extend(unitApplyFields).strict(),multiUnitIntake.extend(unitApplyFields).strict()]);
 async function unitIntakeBasis(tx:Tx,a:Actor&{membershipId:string},p:z.infer<typeof unitIntake>){
  const locations='locations' in p?p.locations:p.unitCodes.map(unitCode=>({propertyName:p.propertyName,unitCode}));
  if(new Set(locations.map(r=>JSON.stringify([r.propertyName.toLowerCase(),r.unitCode.toLowerCase()]))).size!==locations.length)throw stale();
  const grouped=new Map<string,string[]>();
  for(const r of locations){const key=r.propertyName.toLowerCase(),codes=grouped.get(key)??[];codes.push(r.unitCode.toLowerCase());grouped.set(key,codes);}
  for(const [property,codes] of grouped){
   const [existing]=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,'industry_v1:unit'),sql`lower(btrim(${items.data}->>'propertyName'))=${property}`,
    inArray(sql<string>`lower(btrim(${items.data}->>'unitCode'))`,codes))).limit(1);
   if(existing)throw stale();
  }
  const rows=locations.map(r=>({...r,title:r.propertyName+' / '+r.unitCode}));
  return {tenantId:a.tenantId,rows,digest:batchHash(rows)};
 }
 function unitIntakeReceipt(row:Row,a:Actor&{membershipId:string}){
  if(row.createdByUserId!==a.userId||row.data.actorMembershipId!==a.membershipId)throw missing();
  const units=JSON.parse(String(row.data.units));
  if(!Array.isArray(units)||batchHash(units)!==row.data.receiptDigest)throw stale();
  return {id:row.id,requestId:String(row.data.requestId),units};
 }
 app.post(base+'/unit-directory-intake-review',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=unitIntake.parse(request.body);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   return unitIntakeBasis(tx,a,p);
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/unit-directory-intake',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{const p=unitApply.parse(request.body);const result=await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);
   const commandDigest=batchHash(p);
   const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,unitIntakeKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
   if(prior){if(prior.data.commandDigest!==commandDigest)throw stale();return {created:false,receipt:unitIntakeReceipt(prior,a)};}
   const basis=await unitIntakeBasis(tx,a,'locations' in p?{locations:p.locations}:{propertyName:p.propertyName,unitCodes:p.unitCodes});if(basis.digest!==p.expectedDigest)throw stale();
   const units=[];
   for(const row of basis.rows){
    const data=propertyContract.unit.parse({propertyName:row.propertyName,unitCode:row.unitCode});
    const [unit]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:unit',title:row.title,status:'active',data,createdByUserId:a.userId}).returning();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:unit.itemType,entityId:unit.id,metadata:{moduleSlug:slug,status:'active'}});
    units.push({...row,unitId:unit.id,unitVersion:unit.version});
   }
   const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:unitIntakeKind,title:'Reviewed property location intake',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,actorMembershipId:a.membershipId,commandDigest,units:JSON.stringify(units),receiptDigest:batchHash(units)}}).returning();
   return {created:true,receipt:unitIntakeReceipt(event,a)};
  });return reply.code(result.created?201:200).send({receipt:result.receipt});}catch(e){return fail(reply,e);}
 });
 app.get(base+'/unit-directory-intake-receipts/:requestId',opts,async(request,reply)=>{
  try{const p=z.object({requestId:id}).parse(request.params);return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();
   const [record]=await tx.select().from(items).where(and(...scope(a.tenantId,unitIntakeKind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(1);
   if(!record)throw missing();return {receipt:unitIntakeReceipt(record,a)};
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/owner-lookup',opts,async(request,reply)=>{
  try{const {email}=z.object({email:z.string().trim().email().max(254).transform(v=>v.toLowerCase())}).strict().parse(request.body);
   return await db.transaction(async tx=>{const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();return participant(tx,a.tenantId,{email});});
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/:workId',opts,async(request,reply)=>{
  try{const {workId}=z.object({workId:id}).parse(request.params),p=source.extend({unitVersion:wire,workVersion:wire}).strict().parse(request.query);
   return await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const actual=await readSource(tx,a.tenantId,workId,p);let row=await activeTask(tx,a.tenantId,workId);
    if(!row&&actual.work.status==='accepted'){
     const [closed]=await tx.select().from(items).where(and(...taskScope(a.tenantId,workId),eq(items.status,'accepted'))).orderBy(desc(items.createdAt)).limit(1);row=closed??null;
    }
    if(row&&!a.manager&&(row.data.ownerUserId!==a.userId||row.data.ownerMembershipId!==a.membershipId))row=null;
    let view=row?taskView(row,a,p,actual):null,ownerName:string|null=null,ownerCurrent=false;
    if(row&&a.manager){
     const d=taskData.parse(row.data);
     try{const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId===d.ownerMembershipId){ownerName=owner.name;ownerCurrent=true;}}
     catch(e){if(!(e instanceof Refusal&&e.status===404))throw e;}
     if(view&&!ownerCurrent)view={...view,canReview:false};
    }
    let acceptance:{receiptId:string;recordedAt:string}|null=null;
    if(row?.status==='accepted'&&actual.work.status==='accepted'){
     const records=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),sql`(${items.data}->>'taskId')=${row.id}`,
      sql`(${items.data}->>'action')='accept'`)).limit(2);
     if(records.length!==1)throw stale();const e=receiptData.parse(records[0].data);
     if(e.workId!==workId||e.taskVersion!==row.version||e.nativeWorkVersion!==actual.work.version)throw stale();
     acceptance={receiptId:records[0].id,recordedAt:e.recordedAt};
    }
    const {checkpoint,direction}=row&&view?.sourceCurrent&&row.status==='acknowledged'&&actual.work.status==='scheduled'?
     await currentCheckpointWithDirection(tx,a.tenantId,row,actual):{checkpoint:null,direction:undefined};
    let staffRelease:{receiptId:string;reason:string;recordedAt:string}|undefined;
    if(a.manager&&!row&&actual.work.status==='scheduled'){
      const [released]=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),sql`${items.data}->>'workId'=${workId}`,sql`${items.data}->>'action'='release'`,sql`${items.data}->>'nativeWorkVersion'=${String(actual.work.version)}`,sql`${items.data}->>'unitVersion'=${String(actual.unit.version)}`)).orderBy(desc(items.createdAt)).limit(1);
      if(released){const e=receiptData.parse(released.data);if(e.releaseReason&&e.nativeStatus==='scheduled'&&e.taskStatus==='withdrawn')staffRelease={receiptId:released.id,reason:e.releaseReason,recordedAt:e.recordedAt};}
    }
    return {tenantId:a.tenantId,workId,...p,workStatus:actual.work.status,manager:a.manager,
     canBind:a.manager&&actual.work.status==='scheduled'&&!row,...(checkpoint?{checkpoint}:{}),...(direction?{direction}:{}),...(checkpoint&&!direction&&a.manager&&ownerCurrent&&view?.ownerUserId!==a.userId?{canDirect:true as const}:{}),...(staffRelease?{staffRelease}:{}),
     task:view?{...view,acceptance,...(a.manager?{ownerName,ownerCurrent}:{})}:null};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/:workId/receipt/:requestId',opts,async(request,reply)=>{
  try{const p=z.object({workId:id,requestId:id}).parse(request.params);
   return await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const [record]=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),
     sql`(${items.data}->>'workId')=${p.workId}`,sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
    if(!record)throw missing();const data=receiptData.parse(record.data);
    const [task]=await tx.select().from(items).where(and(...taskScope(a.tenantId,p.workId),eq(items.id,data.taskId))).limit(1);
    if(!task||(!a.manager&&(task.data.ownerUserId!==a.userId||task.data.ownerMembershipId!==a.membershipId)))throw missing();
    return projection(record,a);
   });
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/:workId',opts,async(request,reply)=>{
  try{const {workId}=z.object({workId:id}).parse(request.params),p=command.parse(request.body);
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const coordinator=['bind','return','withdraw','accept','reschedule','direction'].includes(p.action);if(coordinator&&!a.manager)throw missing();
    const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),
      sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
    if(prior){
     const old=receiptData.parse(prior.data);if(old.workId!==workId||old.commandDigest!==digest(p))throw stale();
     const [t]=await tx.select().from(items).where(and(...taskScope(a.tenantId,workId),eq(items.id,old.taskId))).limit(1);
     if(!t||(!coordinator&&(t.data.ownerUserId!==a.userId||t.data.ownerMembershipId!==a.membershipId)))throw missing();
     return {created:false,body:projection(prior,a)};
    }
    const actual=await readSource(tx,a.tenantId,workId,p),current=await activeTask(tx,a.tenantId,workId);
    let saved:Row,native=actual.work;
    if(p.action==='bind'){
     if(current||native.status!=='scheduled'||p.ownerUserId===a.userId)throw stale();
     await assertNoActiveInternalMaintenance(tx,a.tenantId,workId,()=>stale());
     const who=await participant(tx,a.tenantId,{userId:p.ownerUserId});if(who.membershipId!==p.ownerMembershipId)throw missing();
     native=await nativeUpdate(tx,a,native,'scheduled',{assignee:who.name.slice(0,120)});
     const data=taskData.parse({unitId:p.unitId,unitVersion:p.unitVersion,workVersion:native.version,workId,ownerUserId:who.id,ownerMembershipId:who.membershipId});
     [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:taskKind,title:'Verified internal maintenance assignment',status:'bound',data,createdByUserId:a.userId}).returning();
    }else{
     if(!current||current.id!==p.taskId||current.version!==p.taskVersion)throw stale();
     const d=taskData.parse(current.data),v=taskView(current,a,p,actual);
     if(p.action==='acknowledge'&&!v.canAcknowledge||p.action==='submit'&&!v.canSubmit)throw stale();
     if(p.action==='release'&&!v.canRelease)throw stale();
     if(p.action==='checkpoint'&&!v.canSubmit)throw stale();
     if(p.action==='direction'){
      if(!v.sourceCurrent||native.status!=='scheduled'||current.status!=='acknowledged'||d.ownerUserId===a.userId)throw stale();
      const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
      const checkpoint=await exactStaffCheckpoint(tx,a.tenantId,current,actual,current.version);
      if(!checkpoint||checkpoint.receiptId!==p.checkpointReceiptId)throw stale();
     }
     if(p.action==='return'||p.action==='accept'){
      if(!v.canReview)throw stale();
      if(p.action==='accept'){
       const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
       native=await nativeUpdate(tx,a,native,'accepted',{reviewNote:'Independently reviewed the exact internal staff completion.'});
      }else native=await nativeUpdate(tx,a,native,'scheduled',{resolution:null,reviewNote:'Returned for additional internal operational work.'});
     }
     if(p.action==='reschedule'){
      // Keep the exact verified staff binding, but require fresh staff acknowledgment of the changed date.
      if(!v.sourceCurrent||native.status!=='scheduled'||!['bound','acknowledged'].includes(current.status)||
        native.data.scheduledDate!==p.previousScheduledDate||p.newScheduledDate===p.previousScheduledDate)throw stale();
      const today=(await tx.execute<{today:string}>(sql`select ((now() at time zone 'UTC')::date)::text as today`)).rows[0].today;
      if(p.newScheduledDate<today)throw stale();
      const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});
      if(owner.membershipId!==d.ownerMembershipId)throw missing();
      native=await nativeUpdate(tx,a,native,'scheduled',{scheduledDate:p.newScheduledDate});
     }
     if(p.action==='submit')native=await nativeUpdate(tx,a,native,'awaiting_acceptance',{resolution:p.resolution});
     if(p.action==='withdraw'){
      if(!v.canWithdraw)throw stale();
      // Manager may always explicitly return a pending submission without
      // accepting it, even if staff is unavailable; legacy reassignment restored.
      if(native.status==='awaiting_acceptance')native=await nativeUpdate(tx,a,native,'scheduled',{resolution:null,reviewNote:'Internal binding withdrawn; submitted work was not accepted.'});
     }
     const status=p.action==='acknowledge'||p.action==='checkpoint'||p.action==='direction'?'acknowledged':p.action==='submit'?'submitted':(p.action==='return'||p.action==='reschedule')?'bound':p.action==='accept'?'accepted':'withdrawn';
     [saved]=await tx.update(items).set({status,data:{...d,unitVersion:p.unitVersion,workVersion:native.version},version:current.version+1,updatedAt:new Date()})
      .where(and(...taskScope(a.tenantId,workId),eq(items.id,current.id),eq(items.version,current.version))).returning();
     if(!saved)throw stale();
    }
    const receipt=receiptData.parse({workId,unitId:p.unitId,unitVersion:p.unitVersion,workVersion:p.workVersion,requestId:p.requestId,
     taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:p.action,taskStatus:saved.status,
     nativeWorkVersion:native.version,nativeStatus:native.status,commandDigest:digest(p),recordedAt:new Date().toISOString(),
     ...(p.action==='reschedule'?{previousScheduledDate:p.previousScheduledDate,newScheduledDate:p.newScheduledDate}:{}),...(p.action==='release'?{releaseReason:p.releaseReason}:{}),...(p.action==='checkpoint'?{checkpointState:p.checkpointState,checkpointNote:p.checkpointNote}:{}),...(p.action==='direction'?{checkpointReceiptId:p.checkpointReceiptId,directionNote:p.directionNote}:{})});
    const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:eventKind,title:'Internal maintenance action receipt',status:'recorded',
      data:receipt,createdByUserId:a.userId}).returning();
    return {created:true,body:projection(event,a)};
   });
   return reply.code(result.created?201:200).send(result.body);
  }catch(e){return fail(reply,e);}
 });
}
const vendorEventKind='private_hoa_native_vendor_closeout_receipt_v1';
const vendorBasis=z.object({jobId:id,proofDigest:z.string().regex(/^[a-f0-9]{64}$/),acceptedAt:z.string().datetime()}).strict();
const linkData=source.merge(vendorBasis).extend({workId:id,linkerId:id,linkerMembershipId:id}).strict();
const vendorCommand=z.discriminatedUnion('action',[
 common.merge(vendorBasis).extend({action:z.literal('link'),resolution:z.string().trim().min(8).max(1500)}).strict(),
 common.extend({action:z.literal('accept'),linkId:id,linkVersion:ver}).strict(),
 common.extend({action:z.literal('withdraw'),linkId:id,linkVersion:ver}).strict(),
]);
const vendorReceipt=source.merge(vendorBasis).extend({workId:id,requestId:id,linkId:id,linkVersion:ver,action:z.enum(['link','accept','withdraw']),
 actorMembershipId:id,commandDigest:z.string().regex(/^[a-f0-9]{64}$/),nativeStatus:z.enum(['scheduled','awaiting_acceptance','accepted']),nativeWorkVersion:ver,
 recordedAt:z.string().datetime()}).strict();
const vendorScope=(t:string,w:string)=>[...scope(t,vendorKind),sql`(${items.data}->>'workId')=${w}`];
async function vendorLink(tx:Tx,t:string,w:string){
 const rows=await tx.select().from(items).where(and(...vendorScope(t,w),inArray(items.status,['pending','accepted']))).limit(2);
 if(rows.length>1)throw stale();return rows[0]??null;
}
async function exactVendor(tx:Tx,t:string,u:string,j:string){
 type VendorRow={job_id:string;unit_id:string;vendor_id:string;instructions:string;proof:string;dispatched_at:Date;proof_at:Date;accepted_at:Date};
 // Lock the same source row used by vendor revocation and acceptance; read
 // no resident, payment or unrelated unit data.
 const r=(await tx.execute<VendorRow>(sql`select job_id,unit_id,vendor_id,instructions,proof,dispatched_at,proof_at,accepted_at
 from hoa_vendor_work where tenant_id=${t} and unit_id=${u} and job_id=${j}::uuid and state='accepted'
 and revoked_at is null and proof is not null and accepted_at is not null and vendor_id is not null for update`)).rows[0];
 if(!r)throw missing();
 const proofDigest=createHash('sha256').update(JSON.stringify(['hoa-vendor-proof-v1',t,r.job_id,r.unit_id,r.vendor_id,
   r.instructions,new Date(r.dispatched_at).toISOString(),new Date(r.proof_at).toISOString(),r.proof])).digest('hex');
 return {jobId:r.job_id,proofDigest,acceptedAt:new Date(r.accepted_at).toISOString(),proof:r.proof,instructions:r.instructions};
}
function vendorProjection(row:Row,a:Actor&{membershipId:string}){
 const p=vendorReceipt.parse(row.data);
 if(row.createdByUserId!==a.userId||p.actorMembershipId!==a.membershipId)throw missing();
 const {actorMembershipId:_m,commandDigest:_d,...rest}=p;return {receipt:{id:row.id,...rest}};
}
export function registerNativeVendorCloseout(app:FastifyInstance,base:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:guards,bodyLimit:4096};
 const manager=async(tx:Tx,r:unknown)=>{const a=await actorOf(tx,r,canManage);if(!a.manager)throw missing();await lock(tx,a.tenantId);return a;};
 app.get(base+'/:workId',opts,async(req,reply)=>{
  try{
   const {workId}=z.object({workId:id}).parse(req.params),p=source.extend({unitVersion:wire,workVersion:wire,jobId:id.optional()}).strict().parse(req.query);
   return await db.transaction(async tx=>{
    const a=await manager(tx,req),actual=await readSource(tx,a.tenantId,workId,p),link=await vendorLink(tx,a.tenantId,workId);
    const d=link?linkData.parse(link.data):null;
    let evidence:null|Awaited<ReturnType<typeof exactVendor>>=null;
    if(p.jobId||d){try{evidence=await exactVendor(tx,a.tenantId,p.unitId,d?.jobId??p.jobId!);}catch(e){if(p.jobId||!(e instanceof Refusal&&e.status===404))throw e;}}
    const verified=!!d&&!!evidence&&d.proofDigest===evidence.proofDigest&&d.acceptedAt===evidence.acceptedAt&&d.workVersion===p.workVersion&&d.unitVersion===p.unitVersion;
    let acceptance:{receiptId:string;recordedAt:string}|null=null;
    if(link?.status==='accepted'&&d&&actual.work.status==='accepted'){
     const rows=await tx.select().from(items).where(and(...scope(a.tenantId,vendorEventKind),sql`(${items.data}->>'linkId')=${link.id}`,sql`(${items.data}->>'action')='accept'`)).limit(2);
     if(rows.length!==1)throw stale();const e=vendorReceipt.parse(rows[0].data);
     if(e.workId!==workId||e.jobId!==d.jobId||e.proofDigest!==d.proofDigest||e.acceptedAt!==d.acceptedAt||e.linkVersion!==link.version||e.nativeWorkVersion!==actual.work.version)throw stale();
     acceptance={receiptId:rows[0].id,recordedAt:e.recordedAt};
    }
    return {tenantId:a.tenantId,workId,unitId:p.unitId,unitVersion:p.unitVersion,workVersion:p.workVersion,workStatus:actual.work.status,evidence,
      link:link&&d?{id:link.id,version:link.version,status:link.status,jobId:d.jobId,sourceCurrent:verified,acceptance,
        canAccept:verified&&link.status==='pending'&&a.userId!==d.linkerId&&actual.work.status==='awaiting_acceptance',
        canWithdraw:link.status==='pending'&&actual.work.status==='awaiting_acceptance'}:null};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/:workId/receipt/:requestId',opts,async(req,reply)=>{
  try{const p=z.object({workId:id,requestId:id}).parse(req.params);return await db.transaction(async tx=>{
   const a=await manager(tx,req),[r]=await tx.select().from(items).where(and(...scope(a.tenantId,vendorEventKind),eq(items.createdByUserId,a.userId),
     sql`(${items.data}->>'workId')=${p.workId}`,sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
   if(!r)throw missing();return vendorProjection(r,a);
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/:workId',opts,async(req,reply)=>{
  try{const {workId}=z.object({workId:id}).parse(req.params),p=vendorCommand.parse(req.body);
   const result=await db.transaction(async tx=>{
    const a=await manager(tx,req),[prior]=await tx.select().from(items).where(and(...scope(a.tenantId,vendorEventKind),eq(items.createdByUserId,a.userId),
     sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
    if(prior){const old=vendorReceipt.parse(prior.data);if(old.workId!==workId||old.commandDigest!==digest(p))throw stale();return {created:false,body:vendorProjection(prior,a)};}
    const actual=await readSource(tx,a.tenantId,workId,p),existing=await vendorLink(tx,a.tenantId,workId);
    let saved:Row, native:Row,d:z.infer<typeof linkData>;
    if(p.action==='link'){
     if(existing||actual.work.status!=='scheduled')throw stale();
     await assertNoActiveInternalMaintenance(tx,a.tenantId,workId,()=>stale());
     const preventive=await tx.execute(sql`select 1 from hoa_preventive_work_order_receipts where tenant_id=${a.tenantId} and work_key=${workId}`);
     if(preventive.rows.length)throw stale();
     const e=await exactVendor(tx,a.tenantId,p.unitId,p.jobId);
     if(e.proofDigest!==p.proofDigest||e.acceptedAt!==p.acceptedAt)throw stale();
     const duplicate=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,vendorKind),sql`(${items.data}->>'jobId')=${p.jobId}`,inArray(items.status,['pending','accepted']))).limit(1);
     if(duplicate.length)throw stale();
     native=await nativeUpdate(tx,a,actual.work,'awaiting_acceptance',{resolution:p.resolution});
     d=linkData.parse({workId,unitId:p.unitId,unitVersion:p.unitVersion,workVersion:native.version,jobId:p.jobId,proofDigest:p.proofDigest,
      acceptedAt:p.acceptedAt,linkerId:a.userId,linkerMembershipId:a.membershipId});
     [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:vendorKind,title:'Exact native vendor closeout review',status:'pending',data:d,createdByUserId:a.userId}).returning();
    }else{
     if(!existing||existing.status!=='pending'||existing.id!==p.linkId||existing.version!==p.linkVersion||actual.work.status!=='awaiting_acceptance')throw stale();
     d=linkData.parse(existing.data);
     if(p.action==='accept'){
      if(d.linkerId===a.userId||d.workVersion!==p.workVersion||d.unitVersion!==p.unitVersion)throw stale();
      const linker=await participant(tx,a.tenantId,{userId:d.linkerId});if(linker.membershipId!==d.linkerMembershipId)throw missing();
      const e=await exactVendor(tx,a.tenantId,p.unitId,d.jobId);
      if(e.proofDigest!==d.proofDigest||e.acceptedAt!==d.acceptedAt)throw stale();
      native=await nativeUpdate(tx,a,actual.work,'accepted',{reviewNote:'Independently reviewed the exact linked accepted vendor evidence and native resolution.'});
     }else native=await nativeUpdate(tx,a,actual.work,'scheduled',{resolution:null,reviewNote:'Vendor evidence linkage withdrawn without native acceptance.'});
     d={...d,workVersion:native.version,unitVersion:p.unitVersion};
     [saved]=await tx.update(items).set({status:p.action==='accept'?'accepted':'withdrawn',data:d,version:existing.version+1,updatedAt:new Date()})
       .where(and(...vendorScope(a.tenantId,workId),eq(items.id,existing.id),eq(items.version,existing.version))).returning();
     if(!saved)throw stale();
    }
    const r=vendorReceipt.parse({workId,unitId:p.unitId,unitVersion:p.unitVersion,workVersion:p.workVersion,requestId:p.requestId,jobId:d.jobId,
      proofDigest:d.proofDigest,acceptedAt:d.acceptedAt,linkId:saved.id,linkVersion:saved.version,action:p.action,actorMembershipId:a.membershipId,
      commandDigest:digest(p),nativeStatus:native.status,nativeWorkVersion:native.version,recordedAt:new Date().toISOString()});
    const [record]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:vendorEventKind,title:'Native vendor closeout action receipt',status:'recorded',data:r,createdByUserId:a.userId}).returning();
    return {created:true,body:vendorProjection(record,a)};
   });return reply.code(result.created?201:200).send(result.body);
  }catch(e){return fail(reply,e);}
 });
}
