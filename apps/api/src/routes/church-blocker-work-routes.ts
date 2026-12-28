import {createHash} from 'node:crypto';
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
const action=z.enum(['assign','acknowledge','submit','return','withdraw','resolve','escalate','handoff']);
const escalationReason=z.enum(['deadline-risk','cross-team-dependency','owner-unavailable']);
const handoffReason=z.enum(['deadline-risk','cross-team-dependency','owner-unavailable','coordinator-rebalance']);
const unfinished=z.enum(['assigned','acknowledged']);
const common=source.extend({requestId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[
 common.extend({action:z.literal('assign'),ownerUserId:id,ownerMembershipId:id}).strict(),
 common.extend({action:z.literal('acknowledge'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('submit'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('return'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('withdraw'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('resolve'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('escalate'),taskId:id,taskVersion:ver,expectedStatus:unfinished,reason:escalationReason}).strict(),
 common.extend({action:z.literal('handoff'),taskId:id,taskVersion:ver,expectedStatus:unfinished,ownerUserId:id,ownerMembershipId:id,reason:handoffReason}).strict(),
]);
const taskData=source.extend({blockerId:id,ownerUserId:id,ownerMembershipId:id,escalationReason:escalationReason.optional(),escalatedAt:z.string().datetime().optional(),handoffFromTaskId:id.optional(),handoffReason:handoffReason.optional(),handoffAt:z.string().datetime().optional()}).strict();
const receiptData=z.object({blockerId:id,serviceId:id,serviceVersion:ver,blockerVersion:ver,requestId:id,taskId:id,taskVersion:ver,
 actorMembershipId:id,action,taskStatus:z.enum(['assigned','acknowledged','submitted','withdrawn','resolved']),nativeBlockerVersion:ver,
 commandDigest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:z.string().datetime(),
 reason:handoffReason.optional(),priorTaskId:id.optional(),priorTaskVersion:ver.optional(),replacementOwnerUserId:id.optional(),due:z.string().optional()}).strict();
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
    const coordinator=['assign','return','withdraw','resolve','handoff'].includes(p.action);if(coordinator&&!a.manager)throw missing();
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
      if(p.action==='escalate'||p.action==='handoff'){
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
