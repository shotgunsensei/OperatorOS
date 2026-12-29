import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {churchContract} from '../lib/industry/church.js';
import {activeResourceTurnoverStatuses,resourceTurnoverKind,enforceChurchResourceReservation} from '../lib/industry/church-resource-reservations.js';
import {enforceChurchOutageAgainstReservation} from '../lib/industry/church-resource-unavailability.js';
import {churchResourceWindow} from '@operatoros/sdk/church-resource-window';
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/resource-turnover',eventKind='church_resource_turnover_receipt';
const id=z.string().uuid(),ver=z.number().int().positive().max(2_147_483_646),wire=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver);
const source=z.object({resourceId:id,resourceVersion:ver,reservationVersion:ver}).strict();
const action=z.enum(['assign','checkout','reset','withdraw','archive-cancelled','complete']);
const common=source.extend({requestId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[
 common.extend({action:z.literal('assign'),ownerUserId:id,ownerMembershipId:id}).strict(),
 common.extend({action:z.literal('checkout'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('reset'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('archive-cancelled'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('withdraw'),taskId:id,taskVersion:ver}).strict(),
 common.extend({action:z.literal('complete'),taskId:id,taskVersion:ver}).strict(),
]);
const taskData=source.extend({reservationId:id,ownerUserId:id,ownerMembershipId:id}).strict();
const receiptData=z.object({reservationId:id,resourceId:id,resourceVersion:ver,reservationVersion:ver,requestId:id,taskId:id,taskVersion:ver,
 actorMembershipId:id,action,taskStatus:z.enum(['assigned','checked-out','reset-reported','withdrawn','completed']),nativeReservationVersion:ver,
 commandDigest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string;manager:boolean};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'The exact resource turnover is unavailable.');
const stale=()=>new Refusal(409,'The reservation, resource or assigned turnover changed. Review current evidence.');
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
async function readSource(tx:Tx,tenant:string,reservationId:string,p:z.infer<typeof source>){
 const [resource]=await tx.select().from(items).where(and(...scope(tenant,'church_resource'),eq(items.id,p.resourceId),eq(items.version,p.resourceVersion))).limit(1);
 const [reservation]=await tx.select().from(items).where(and(...scope(tenant,'resource_reservation'),eq(items.id,reservationId),eq(items.version,p.reservationVersion),
  sql`(${items.data}->>'resourceId')=${p.resourceId}`)).limit(1);
 if(!resource||!reservation||typeof resource.data.campusId!=='string'||typeof resource.data.campusTimeZone!=='string')throw missing();
 const [campus]=await tx.select().from(items).where(and(...scope(tenant,'church_campus'),eq(items.id,resource.data.campusId))).limit(1);
 if(!campus||campus.data.timeZone!==resource.data.campusTimeZone)throw stale();
 let window;try{window=churchResourceWindow(reservation.data,resource.data.campusTimeZone);}catch{throw stale();}
 return {resource,reservation,window,active:resource.status==='active'&&campus.status==='active'};
}
const taskScope=(tenant:string,reservationId:string)=>[...scope(tenant,resourceTurnoverKind),sql`(${items.data}->>'reservationId')=${reservationId}`];
async function activeTask(tx:Tx,tenant:string,reservationId:string):Promise<Row|null>{
 const rows=await tx.select().from(items).where(and(...taskScope(tenant,reservationId),inArray(items.status,activeResourceTurnoverStatuses))).limit(2);
 if(rows.length>1)throw stale();return rows[0]??null;
}
async function now(tx:Tx){
 const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
 const v=r.rows[0]?.ms;if(!Number.isFinite(v))throw stale();return Math.floor(v);
}
function taskView(row:Row,actor:Actor&{membershipId:string},p:z.infer<typeof source>,actual:Awaited<ReturnType<typeof readSource>>,at:number){
 const d=taskData.safeParse(row.data);if(!d.success||d.data.reservationId!==actual.reservation.id||d.data.resourceId!==actual.resource.id)throw stale();
 const own=d.data.ownerUserId===actor.userId&&d.data.ownerMembershipId===actor.membershipId;
 if(!actor.manager&&!own)throw missing();
 const current=actual.active&&d.data.reservationVersion===p.reservationVersion&&d.data.resourceVersion===p.resourceVersion&&actual.reservation.status==='approved';
 return {id:row.id,version:row.version,status:row.status,ownerUserId:d.data.ownerUserId,sourceCurrent:current,
  canCheckout:current&&own&&row.status==='assigned'&&actual.window.setup<=at&&at<actual.window.useEnd,
  canReset:current&&own&&row.status==='checked-out',
  canReview:current&&actor.manager&&d.data.ownerUserId!==actor.userId&&row.status==='reset-reported',
  canWithdraw:actor.manager&&actual.reservation.status==='approved'&&row.status==='assigned',
  canArchive:actor.manager&&actual.reservation.status==='cancelled'&&activeResourceTurnoverStatuses.includes(row.status)};
}
function projection(row:Row,actor:Actor&{membershipId:string}){
 const result=receiptData.safeParse(row.data);if(!result.success||row.createdByUserId!==actor.userId||result.data.actorMembershipId!==actor.membershipId)throw missing();
 const {commandDigest:_digest,actorMembershipId:_membership,...receipt}=result.data;
 return {receipt:{id:row.id,...receipt}};
}
function fail(reply:FastifyReply,e:unknown){
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact resource turnover action and confirmation.'});
 throw e;
}
export function registerChurchResourceTurnoverRoutes(app:FastifyInstance,canManage:(r:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 app.post(base+'/owner-lookup',opts,async(request,reply)=>{
  try{const {email}=z.object({email:z.string().trim().email().max(254).transform(v=>v.toLowerCase())}).strict().parse(request.body);
   return await db.transaction(async tx=>{const a=await actorOf(tx,request,canManage);if(!a.manager)throw missing();return participant(tx,a.tenantId,{email});});
  }catch(e){return fail(reply,e);}
 });
 // Only the already assigned custodian's current operational queue; no new grants,
 // broader roster disclosure, or changed native turnover authority.
 app.get(base+'/my-current',opts,async(request,reply)=>{
  try{return await db.transaction(async tx=>{
   const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
   const limit=100;
   const rows=await tx.select().from(items).where(and(...scope(a.tenantId,resourceTurnoverKind),
    eq(sql<string>`${items.data}->>'ownerUserId'`,a.userId),eq(sql<string>`${items.data}->>'ownerMembershipId'`,a.membershipId),
    inArray(items.status,activeResourceTurnoverStatuses))).limit(limit+1);
   if(rows.length>limit)throw new Refusal(409,'Too many assigned turnovers to load safely. Use the existing resource schedule.');
   const at=await now(tx),current:{reservationId:string;reservationVersion:number;resourceId:string;resourceVersion:number;status:string;setupAt:number;canCheckout:boolean;canReset:boolean}[]=[];
   let unavailableCount=0;
   for(const task of rows){
    const parsed=taskData.safeParse(task.data);if(!parsed.success){unavailableCount++;continue;}
    const d=parsed.data;
    try{
     const actual=await readSource(tx,a.tenantId,d.reservationId,d);
     if((await activeTask(tx,a.tenantId,d.reservationId))?.id!==task.id){unavailableCount++;continue;}
     const v=taskView(task,a,d,actual,at);
     if(!v.sourceCurrent){unavailableCount++;continue;}
     current.push({reservationId:d.reservationId,reservationVersion:d.reservationVersion,resourceId:d.resourceId,resourceVersion:d.resourceVersion,
      status:v.status,setupAt:actual.window.setup,canCheckout:v.canCheckout,canReset:v.canReset});
    }catch(e){if(e instanceof Refusal){unavailableCount++;continue;}throw e;}
   }
   return {tenantId:a.tenantId,manager:a.manager,unavailableCount,current:current.sort((x,y)=>Number(y.canCheckout||y.canReset)-Number(x.canCheckout||x.canReset)||x.setupAt-y.setupAt||x.reservationId.localeCompare(y.reservationId))};
  });}catch(e){return fail(reply,e);}
 });
 app.get(base+'/:reservationId',opts,async(request,reply)=>{
  try{const {reservationId}=z.object({reservationId:id}).parse(request.params),p=source.extend({resourceVersion:wire,reservationVersion:wire}).strict().parse(request.query);
   return await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const actual=await readSource(tx,a.tenantId,reservationId,p),at=await now(tx);let row=await activeTask(tx,a.tenantId,reservationId);
    if(!row&&actual.reservation.status==='completed'){
     const [closed]=await tx.select().from(items).where(and(...taskScope(a.tenantId,reservationId),eq(items.status,'completed'))).orderBy(desc(items.createdAt)).limit(1);row=closed??null;
    }
    if(row&&!a.manager&&(row.data.ownerUserId!==a.userId||row.data.ownerMembershipId!==a.membershipId))row=null;
    let view=row?taskView(row,a,p,actual,at):null,ownerName:string|null=null,ownerCurrent=false;
    if(row&&a.manager){
     const d=taskData.parse(row.data);try{const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});
      if(owner.membershipId===d.ownerMembershipId){ownerName=owner.name;ownerCurrent=true;}
     }catch(e){if(!(e instanceof Refusal&&e.status===404))throw e;}
     if(view&&!ownerCurrent)view={...view,canReview:false};
    }
    let completion:{receiptId:string;recordedAt:string}|null=null;
    if(row?.status==='completed'&&actual.reservation.status==='completed'){
     const events=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),sql`(${items.data}->>'taskId')=${row.id}`,
      sql`(${items.data}->>'action')='complete'`)).limit(2);
     if(events.length!==1)throw stale();const parsed=receiptData.parse(events[0].data);
     if(parsed.reservationId!==reservationId||parsed.taskVersion!==row.version||parsed.nativeReservationVersion!==actual.reservation.version)throw stale();
     completion={receiptId:events[0].id,recordedAt:parsed.recordedAt};
    }
    return {tenantId:a.tenantId,reservationId,...p,reservationStatus:actual.reservation.status,manager:a.manager,
     canAssign:a.manager&&actual.active&&actual.reservation.status==='approved'&&at<actual.window.useEnd&&!row,
     task:view?{...view,completion,...(a.manager?{ownerName,ownerCurrent}:{})}:null};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/:reservationId/receipt/:requestId',opts,async(request,reply)=>{
  try{const p=z.object({reservationId:id,requestId:id}).parse(request.params);
   return await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const [record]=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),
     sql`(${items.data}->>'reservationId')=${p.reservationId}`,sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
    if(!record)throw missing();const data=receiptData.parse(record.data);
    const [task]=await tx.select().from(items).where(and(...taskScope(a.tenantId,p.reservationId),eq(items.id,data.taskId))).limit(1);
    if(!task||(!a.manager&&(task.data.ownerUserId!==a.userId||task.data.ownerMembershipId!==a.membershipId)))throw missing();
    return projection(record,a);
   });
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/:reservationId',opts,async(request,reply)=>{
  try{const {reservationId}=z.object({reservationId:id}).parse(request.params),p=command.parse(request.body);
   const result=await db.transaction(async tx=>{
    const a=await actorOf(tx,request,canManage);await lock(tx,a.tenantId);
    const coordinator=['assign','withdraw','archive-cancelled','complete'].includes(p.action);if(coordinator&&!a.manager)throw missing();
    const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,eventKind),eq(items.createdByUserId,a.userId),
      sql`(${items.data}->>'requestId')=${p.requestId}`)).limit(1);
    if(prior){
     const old=receiptData.parse(prior.data);if(old.reservationId!==reservationId||old.commandDigest!==digest(p))throw stale();
     const [t]=await tx.select().from(items).where(and(...taskScope(a.tenantId,reservationId),eq(items.id,old.taskId))).limit(1);
     if(!t||(!coordinator&&(t.data.ownerUserId!==a.userId||t.data.ownerMembershipId!==a.membershipId)))throw missing();
     return {created:false,body:projection(prior,a)};
    }
    const actual=await readSource(tx,a.tenantId,reservationId,p),at=await now(tx),current=await activeTask(tx,a.tenantId,reservationId);
    let saved:Row,nativeReservationVersion=actual.reservation.version;
    if(p.action==='assign'){
     if(current||!actual.active||actual.reservation.status!=='approved'||at>=actual.window.useEnd||p.ownerUserId===a.userId)throw stale();
     const who=await participant(tx,a.tenantId,{userId:p.ownerUserId});if(who.membershipId!==p.ownerMembershipId)throw missing();
     const data=taskData.parse({resourceId:p.resourceId,resourceVersion:p.resourceVersion,reservationVersion:p.reservationVersion,reservationId,ownerUserId:who.id,ownerMembershipId:who.membershipId});
     [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+resourceTurnoverKind,title:'Assigned resource turnover',status:'assigned',data,createdByUserId:a.userId}).returning();
    }else{
     if(!current||current.id!==p.taskId||current.version!==p.taskVersion)throw stale();
     const d=taskData.parse(current.data),view=taskView(current,a,p,actual,at);
     if(p.action==='checkout'){
      if(!view.canCheckout)throw stale();
      // An observed checkout may not start in known current/remaining downtime.
      await enforceChurchOutageAgainstReservation({tx,tenantId:a.tenantId,resourceId:actual.resource.id,
       booking:{...actual.window,setup:at},badState:message=>new Refusal(409,message)});
     }
     if(p.action==='reset'&&!view.canReset)throw stale();
     if(p.action==='withdraw'&&!view.canWithdraw||p.action==='archive-cancelled'&&!view.canArchive)throw stale();
     if(p.action==='complete'){
      if(!view.canReview)throw stale();
      const owner=await participant(tx,a.tenantId,{userId:d.ownerUserId});if(owner.membershipId!==d.ownerMembershipId)throw missing();
      const reservation=actual.reservation,data=churchContract.resource_reservation.parse(reservation.data);
      const next={status:'completed',data},old={id:reservation.id,status:reservation.status,data};
      churchContract.resource_reservation.validateState(next,old);
      await enforceChurchResourceReservation({tx,tenantId:a.tenantId,slug,kind:'resource_reservation',next,current:old,canManage:true,turnoverCompletion:true,badState:()=>stale(),notFound:missing,managerRequired:missing});
      const [native]=await tx.update(items).set({status:'completed',version:reservation.version+1,updatedAt:new Date(at)})
       .where(and(...scope(a.tenantId,'resource_reservation'),eq(items.id,reservation.id),eq(items.version,reservation.version),eq(items.status,'approved'))).returning();
      if(!native)throw stale();nativeReservationVersion=native.version;
      await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_resource_turnover_completed',entityType:native.itemType,entityId:native.id,
       metadata:{moduleSlug:slug,status:native.status,version:native.version}});
     }
     const status=p.action==='checkout'?'checked-out':p.action==='reset'?'reset-reported':p.action==='complete'?'completed':'withdrawn';
     [saved]=await tx.update(items).set({status,version:current.version+1,updatedAt:new Date(at)}).where(and(...taskScope(a.tenantId,reservationId),eq(items.id,current.id),eq(items.version,current.version))).returning();
     if(!saved)throw stale();
    }
    const receipt=receiptData.parse({reservationId,resourceId:p.resourceId,resourceVersion:p.resourceVersion,reservationVersion:p.reservationVersion,
      requestId:p.requestId,taskId:saved.id,taskVersion:saved.version,actorMembershipId:a.membershipId,action:p.action,taskStatus:saved.status,nativeReservationVersion,
      commandDigest:digest(p),recordedAt:new Date(at).toISOString()});
    const [event]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+eventKind,title:'Resource turnover observation receipt',status:'recorded',
      data:receipt,createdByUserId:a.userId}).returning();
    return {created:true,body:projection(event,a)};
   });
   return reply.code(result.created?201:200).send(result.body);
  }catch(e){return fail(reply,e);}
 });
}
