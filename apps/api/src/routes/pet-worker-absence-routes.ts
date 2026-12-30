import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',kind='private_worker_absence_request';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const windowFields={from:date,through:date,fromTime:time.nullable(),throughTime:time.nullable()};
const windowValid=(p:z.infer<z.ZodObject<typeof windowFields>>)=>p.from<=p.through&&(Date.parse(p.through)-Date.parse(p.from))/86400000<=29&&
 ((p.fromTime===null&&p.throughTime===null)||(p.from===p.through&&p.fromTime!==null&&p.throughTime!==null&&p.fromTime<p.throughTime));
const submit=z.object({action:z.literal('submit'),commandId:id,...windowFields,confirmed:z.literal(true)}).strict();
const amend=z.object({action:z.literal('amend'),commandId:id,requestId:id,expectedVersion:ver,...windowFields,confirmed:z.literal(true)}).strict();
const decide=z.object({action:z.enum(['withdraw','decline','prepare']),requestId:id,expectedVersion:ver,confirmed:z.literal(true)}).strict();
const acknowledge=z.object({action:z.literal('acknowledge'),requestId:id,expectedVersion:ver,nativeVersion:ver,confirmed:z.literal(true)}).strict();
const releaseSubmit=z.object({action:z.literal('request_release'),requestId:id,expectedVersion:ver,nativeVersion:ver,confirmed:z.literal(true)}).strict();
const releaseDecide=z.object({action:z.enum(['approve_release','decline_release']),requestId:id,expectedVersion:ver,nativeVersion:ver,releaseId:id,confirmed:z.literal(true)}).strict();
const command=z.union([submit,amend,decide,acknowledge,releaseSubmit,releaseDecide]);
const releaseKind='private_worker_absence_release';
const releaseSchema=z.object({requestId:id,requestVersion:ver,nativeId:id,nativeVersion:ver,workerId:id,membershipId:id,qualificationId:id,qualificationVersion:ver,recordedAt:z.string().datetime(),decidedBy:id.nullable(),decidedAt:z.string().datetime().nullable()}).strict();
const acknowledgmentKind='private_worker_absence_acknowledgment';
const acknowledgmentSchema=z.object({requestId:id,requestVersion:ver,nativeDraftId:id,nativeVersion:ver,workerId:id,recordedAt:z.string().datetime()}).strict();
const stored=z.object({commandId:id,...windowFields,workerId:id,membershipId:id,qualificationId:id,qualificationVersion:ver,recordedAt:z.string().datetime(),
 supersedesRequestId:id.optional(),supersedesRequestVersion:ver.optional(),nativeDraftId:id.nullable(),decidedBy:id.nullable(),decidedAt:z.string().datetime().nullable()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;userId:string;manager:boolean};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current?:Item)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Current worker or manager authorization unavailable.');
const changed=(s='The exact worker scheduling request changed. Reopen it before retrying.')=>new Refusal(409,s);
async function worker(tx:Tx,t:string,userId:string){
 const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${userId} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
 await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${userId} and mod.slug=${slug} for share of a`);
 const access=await resolveTenantModuleAccess(userId,t,slug);
 if(m.rows.length!==1||!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))return null;
 const rows=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.status,'qualified'),sql`${items.data}->>'workerId'=${userId}`)).limit(2).for('share');
 const q=rows[0],today=new Date().toISOString().slice(0,10);
 if(rows.length!==1||!date.safeParse(q.data.effectiveFrom).success||!date.safeParse(q.data.validThrough).success||String(q.data.effectiveFrom)>today||String(q.data.validThrough)<today)return null;
 return {q,membershipId:m.rows[0].id,today};
}
function checked(row:Item){const p=stored.safeParse(row.data);if(!p.success||!windowValid(p.data)||row.createdByUserId!==p.data.workerId||
 (p.data.supersedesRequestId!==undefined)!==(p.data.supersedesRequestVersion!==undefined)||p.data.supersedesRequestId===row.id||!['pending','withdrawn','declined','prepared'].includes(row.status)||row.version!==(row.status==='pending'?1:2)||
 (row.status==='pending'?(p.data.decidedBy!==null||p.data.decidedAt!==null||p.data.nativeDraftId!==null):
  !p.data.decidedBy||!p.data.decidedAt||(row.status==='prepared')!==!!p.data.nativeDraftId||
  (row.status==='withdrawn')!==(p.data.decidedBy===p.data.workerId)))throw changed();return p.data;}
async function nativeState(tx:Tx,t:string,p:z.infer<typeof stored>){
 if(!p.nativeDraftId)return null;
 const [r]=await tx.select().from(items).where(and(scope(t,'worker_time_off'),eq(items.id,p.nativeDraftId))).limit(1).for('share');
 if(!r||!['draft','active','withdrawn'].includes(r.status)||r.data.workerId!==p.workerId||r.data.qualificationId!==p.qualificationId||
  r.data.from!==p.from||r.data.through!==p.through||(r.data.fromTime??null)!==p.fromTime||(r.data.throughTime??null)!==p.throughTime)throw changed('Native time-off record no longer matches the request.');
 return r;
}
async function readAcknowledgment(tx:Tx,t:string,row:Item,p:z.infer<typeof stored>){
 const entries=await tx.select().from(items).where(and(scope(t,acknowledgmentKind),sql`${items.data}->>'requestId'=${row.id}`)).limit(2).for('share');
 if(!entries.length)return null;
 const [entry]=entries,d=acknowledgmentSchema.safeParse(entry.data);
 if(entries.length!==1||!d.success||entry.version!==1||entry.status!=='recorded'||entry.createdByUserId!==p.workerId||
  row.status!=='prepared'||d.data.requestVersion!==row.version||d.data.nativeDraftId!==p.nativeDraftId||d.data.workerId!==p.workerId||
  !p.decidedAt||d.data.recordedAt<p.decidedAt)throw changed('Exact worker acknowledgment evidence unavailable.');
 return d.data;
}
async function readRelease(tx:Tx,t:string,row:Item,p:z.infer<typeof stored>){
 const entries=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+releaseKind),sql`${items.data}->>'requestId'=${row.id}`)).limit(2).for('share');
 if(!entries.length)return null;
 const [entry]=entries,d=releaseSchema.safeParse(entry.data);
 if(entries.length!==1||entry.deletedAt||!d.success||!['pending','approved','declined'].includes(entry.status)||entry.version!==(entry.status==='pending'?1:2)||row.status!=='prepared'||entry.createdByUserId!==p.workerId||d.data.requestVersion!==row.version||d.data.nativeId!==p.nativeDraftId||d.data.workerId!==p.workerId||d.data.membershipId!==p.membershipId||d.data.qualificationId!==p.qualificationId||d.data.qualificationVersion!==p.qualificationVersion||!p.decidedAt||d.data.recordedAt<p.decidedAt||(entry.status==='pending'?(d.data.decidedAt!==null||d.data.decidedBy!==null):(!d.data.decidedAt||!d.data.decidedBy||d.data.decidedAt<d.data.recordedAt||d.data.decidedBy===p.workerId)))throw changed('Exact worker time-off release evidence unavailable.');
 return {row:entry,data:d.data};
}
async function view(tx:Tx,a:Actor,row:Item){
 const p=checked(row);
 if(!a.manager&&p.workerId!==a.userId)throw missing();
 const native=await nativeState(tx,a.tenantId,p),ack=await readAcknowledgment(tx,a.tenantId,row,p),release=await readRelease(tx,a.tenantId,row,p);
 const own=p.workerId===a.userId&&(row.status==='pending'||native?.status==='active'&&!ack||!release&&['draft','active'].includes(native?.status??''))?await worker(tx,a.tenantId,a.userId):null;
 const pinned=!!own&&own.membershipId===p.membershipId&&own.q.id===p.qualificationId&&own.q.version===p.qualificationVersion;
  if(p.supersedesRequestId){
  const [prior]=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.id,p.supersedesRequestId))).limit(1).for('share');
  if(!prior)throw changed();const old=checked(prior);
  if(prior.status!=='withdrawn'||prior.version!==p.supersedesRequestVersion!+1||old.supersedesRequestId||old.workerId!==p.workerId||old.membershipId!==p.membershipId||old.qualificationId!==p.qualificationId||old.qualificationVersion!==p.qualificationVersion||old.decidedAt!==p.recordedAt||['from','through','fromTime','throughTime'].every(k=>old[k as keyof typeof old]===p[k as keyof typeof p]))throw changed();
 }
 const releaseReview=!!release&&release.row.status==='pending'&&a.manager&&p.workerId!==a.userId;
 return {id:row.id,version:row.version,commandId:p.commandId,workerId:p.workerId,from:p.from,through:p.through,fromTime:p.fromTime,throughTime:p.throughTime,
 status:row.status,...(p.supersedesRequestId?{supersedesRequestId:p.supersedesRequestId,supersedesRequestVersion:p.supersedesRequestVersion}:{}),canAmend:row.status==='pending'&&!p.supersedesRequestId&&pinned&&p.from>own!.today,nativeDraftId:a.manager?p.nativeDraftId:null,nativeStatus:native?.status??null,nativeVersion:native?.version??null,recordedAt:p.recordedAt,decidedAt:p.decidedAt,
 acknowledgedAt:ack?.recordedAt??null,acknowledgedNativeVersion:ack?.nativeVersion??null,
 canAcknowledge:pinned&&native?.status==='active'&&!ack,
 release:release?{id:release.row.id,status:release.row.status,nativeVersion:release.data.nativeVersion,recordedAt:release.data.recordedAt,decidedAt:release.data.decidedAt}:null,
 canRequestRelease:pinned&&!release&&!!native&&['draft','active'].includes(native.status)&&p.from>own!.today,
 canReviewRelease:releaseReview,canApproveRelease:releaseReview&&!!native&&['draft','active'].includes(native.status)&&native.version===release!.data.nativeVersion&&p.from>new Date().toISOString().slice(0,10),canWithdraw:p.workerId===a.userId&&row.status==='pending',canReview:a.manager&&p.workerId!==a.userId&&row.status==='pending'};
}
export function registerPetWorkerAbsence(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id,manager:canManage(request)};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose a valid date interval and confirm.'}):reply.code(503).send({error:'Scheduling request unavailable. Reopen before retrying.'});}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);if(a.manager)await verifyCurrentManager(tx,a.tenantId,a.userId);return worker(tx,a.tenantId,a.userId);}
 app.get(path,opts,async(req,reply)=>{try{const a=actor(req),p=z.object({requestId:id.optional(),commandId:id.optional(),queue:z.enum(['pending','history']).default('pending')}).strict().parse(req.query);
  return await db.transaction(async tx=>{const w=await authorize(tx,a);if(!a.manager&&!w)throw missing();
   if(p.requestId&&p.commandId)throw changed();
   const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),
    !a.manager||p.commandId?eq(items.createdByUserId,a.userId):undefined,p.requestId?eq(items.id,p.requestId):undefined,
    p.commandId?sql`${items.data}->>'commandId'=${p.commandId}`:undefined,!p.requestId&&!p.commandId&&p.queue==='pending'?sql`(${items.status}='pending' or exists (select 1 from module_workflow_items release where release.tenant_id=${a.tenantId} and release.module_slug=${slug} and release.item_type=${prefix+releaseKind} and release.status='pending' and release.deleted_at is null and release.data->>'requestId'=${items.id}::text))`:undefined))
    .orderBy(sql`${items.createdAt} desc`,items.id).limit(51);
   if((p.requestId||p.commandId)&&rows.length>1)throw changed();
   if(p.requestId&&!rows.length)throw missing();
   return {tenantId:a.tenantId,canSubmit:!!w,today:w?.today??null,requests:await Promise.all(rows.slice(0,50).map(r=>view(tx,a,r))),more:rows.length>50};
  });
 }catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  const w=await authorize(tx,a);
  if(p.action==='submit'||p.action==='amend'){
   if(!w)throw missing();
   const previous=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'commandId'=${p.commandId}`)).limit(2);
   if(previous.length){if(previous.length!==1)throw changed();const v=checked(previous[0]);if((p.action==='amend'?(v.supersedesRequestId!==p.requestId||v.supersedesRequestVersion!==p.expectedVersion||v.membershipId!==w.membershipId||v.qualificationId!==w.q.id||v.qualificationVersion!==w.q.version):v.supersedesRequestId!==undefined)||['from','through','fromTime','throughTime'].some(k=>v[k as keyof typeof v]!==p[k as keyof typeof p]))throw changed();return {tenantId:a.tenantId,request:await view(tx,a,previous[0])};}
   if(!windowValid(p)||p.from<=w.today||p.through>String(w.q.data.validThrough))throw changed('Choose future dates within your current qualification, up to 30 days.');
   let original:Item|undefined;
   if(p.action==='amend'){
    [original]=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.id,p.requestId),eq(items.createdByUserId,a.userId))).limit(1).for('update');
    if(!original)throw missing();const old=checked(original);
    if(original.status!=='pending'||original.version!==p.expectedVersion||old.supersedesRequestId||old.membershipId!==w.membershipId||old.qualificationId!==w.q.id||old.qualificationVersion!==w.q.version||old.from<=w.today||['from','through','fromTime','throughTime'].every(k=>old[k as keyof typeof old]===p[k as keyof typeof p]))throw changed('Only your exact unchanged pending request may be replaced once with different future dates.');
   }
   const overlaps=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.createdByUserId,a.userId),sql`${items.status} in ('pending','prepared') and ${items.data}->>'from'<=${p.through} and ${items.data}->>'through'>=${p.from}`)).limit(51);
   if(overlaps.length>50)throw changed('Too many previous overlapping requests to safely submit.');
   for(const previous of overlaps){
    if(previous.id===original?.id)continue;
    const v=checked(previous),native=await nativeState(tx,a.tenantId,v);
    const intersects=v.fromTime===null||p.fromTime===null||v.from!==p.from||v.fromTime<p.throughTime!&&p.fromTime<v.throughTime!;
    if(intersects&&(previous.status==='pending'||native?.status==='draft'||native?.status==='active'))throw changed('An unresolved or active request already overlaps this local interval.');
   }
   const recordedAt=new Date().toISOString();
   if(original){
    const [withdrawn]=await tx.update(items).set({status:'withdrawn',version:original.version+1,updatedAt:new Date(recordedAt),data:stored.parse({...checked(original),decidedBy:a.userId,decidedAt:recordedAt})}).where(and(scope(a.tenantId,kind),eq(items.id,original.id),eq(items.status,'pending'),eq(items.version,original.version))).returning();
    if(!withdrawn)throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_absence_superseded',entityType:original.itemType,entityId:original.id,metadata:{moduleSlug:slug,version:withdrawn.version}});
   }
   const data=stored.parse({commandId:p.commandId,from:p.from,through:p.through,fromTime:p.fromTime,throughTime:p.throughTime,
    workerId:a.userId,membershipId:w.membershipId,qualificationId:w.q.id,qualificationVersion:w.q.version,recordedAt,...(original?{supersedesRequestId:original.id,supersedesRequestVersion:original.version}:{}),nativeDraftId:null,decidedBy:null,decidedAt:null});
   const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+kind,createdByUserId:a.userId,status:'pending',title:'Private worker scheduling request',data}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_absence_requested',entityType:r.itemType,entityId:r.id,metadata:{moduleSlug:slug}});
   return {tenantId:a.tenantId,request:await view(tx,a,r)};
  }
  const [r]=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.id,p.requestId))).limit(1).for('update');if(!r)throw missing();
  const v=checked(r);
  if(p.action==='request_release'||p.action==='approve_release'||p.action==='decline_release'){
   const native=await nativeState(tx,a.tenantId,v),existing=await readRelease(tx,a.tenantId,r,v);
   if(r.status!=='prepared'||r.version!==p.expectedVersion||!native)throw changed();
   if(p.action==='request_release'){
    if(!w||v.workerId!==a.userId||w.membershipId!==v.membershipId||w.q.id!==v.qualificationId||w.q.version!==v.qualificationVersion)throw missing();
    if(existing){if(existing.data.nativeVersion!==p.nativeVersion)throw changed();return {tenantId:a.tenantId,request:await view(tx,a,r)};}
    if(!['draft','active'].includes(native.status)||native.version!==p.nativeVersion||v.from<=w.today)throw changed('Only exact future prepared time off can be requested for release.');
    const [entry]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+releaseKind,createdByUserId:a.userId,status:'pending',title:'Private worker time-off release request',data:releaseSchema.parse({requestId:r.id,requestVersion:r.version,nativeId:native.id,nativeVersion:native.version,workerId:v.workerId,membershipId:v.membershipId,qualificationId:v.qualificationId,qualificationVersion:v.qualificationVersion,recordedAt:new Date().toISOString(),decidedBy:null,decidedAt:null})}).returning();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_absence_release_requested',entityType:entry.itemType,entityId:entry.id,metadata:{moduleSlug:slug,requestId:r.id}});
    return {tenantId:a.tenantId,request:await view(tx,a,r)};
   }
   if(!a.manager||v.workerId===a.userId)throw missing();
   if(!existing||existing.row.id!==p.releaseId||existing.data.nativeVersion!==p.nativeVersion)throw changed();
   const status=p.action==='approve_release'?'approved':'declined';
   if(existing.row.status===status&&existing.data.decidedBy===a.userId)return {tenantId:a.tenantId,request:await view(tx,a,r)};
   if(existing.row.status!=='pending')throw changed();
   if(status==='approved'){
    if(!['draft','active'].includes(native.status)||native.version!==p.nativeVersion||v.from<=new Date().toISOString().slice(0,10))throw changed('Exact future time-off period changed; decline this release request instead.');
    const data=petContract.worker_time_off.parse(native.data);
    await guard(tx,a.tenantId,a.userId,{status:'withdrawn',data},native);
    const [saved]=await tx.update(items).set({status:'withdrawn',data,version:native.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'worker_time_off'),eq(items.id,native.id),eq(items.version,native.version),eq(items.status,native.status))).returning();
    if(!saved)throw changed();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:native.itemType,entityId:native.id,metadata:{moduleSlug:slug,from:native.status,status:'withdrawn',version:saved.version,source:'worker_absence_release'}});
   }
   const [saved]=await tx.update(items).set({status,version:existing.row.version+1,updatedAt:new Date(),data:releaseSchema.parse({...existing.data,decidedBy:a.userId,decidedAt:new Date().toISOString()})}).where(and(scope(a.tenantId,releaseKind),eq(items.id,existing.row.id),eq(items.version,existing.row.version),eq(items.status,'pending'))).returning();
   if(!saved)throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_absence_release_decided',entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,requestId:r.id,status}});
   return {tenantId:a.tenantId,request:await view(tx,a,r)};
  }
  if(p.action==='acknowledge'){
   if(!w||v.workerId!==a.userId||w.membershipId!==v.membershipId||w.q.id!==v.qualificationId||w.q.version!==v.qualificationVersion)throw missing();
   const native=await nativeState(tx,a.tenantId,v);
   if(r.status!=='prepared'||r.version!==p.expectedVersion||!native||native.status!=='active'||native.version!==p.nativeVersion)throw changed('Only the exact current active time-off record can be acknowledged.');
   const previous=await readAcknowledgment(tx,a.tenantId,r,v);
   if(previous){if(previous.nativeVersion!==native.version)throw changed();return {tenantId:a.tenantId,request:await view(tx,a,r)};}
   const [ack]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+acknowledgmentKind,createdByUserId:a.userId,status:'recorded',title:'Private worker time-off acknowledgment',
    data:acknowledgmentSchema.parse({requestId:r.id,requestVersion:r.version,nativeDraftId:native.id,nativeVersion:native.version,workerId:a.userId,recordedAt:new Date().toISOString()})}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_absence_acknowledged',entityType:ack.itemType,entityId:ack.id,metadata:{moduleSlug:slug,requestId:r.id}});
   return {tenantId:a.tenantId,request:await view(tx,a,r)};
  }
  const status=p.action==='prepare'?'prepared':p.action==='decline'?'declined':'withdrawn';
  if(p.action==='withdraw'){if(!w||v.workerId!==a.userId)throw missing();}else if(!a.manager||v.workerId===a.userId)throw missing();
  if(r.status===status&&r.version===p.expectedVersion+1&&v.decidedBy===a.userId)return {tenantId:a.tenantId,request:await view(tx,a,r)};
  if(r.status!=='pending'||r.version!==p.expectedVersion)throw changed();
  let nativeDraftId:string|null=null;
  if(p.action==='prepare'){
   const current=await worker(tx,a.tenantId,v.workerId);
   if(!current||current.membershipId!==v.membershipId||current.q.id!==v.qualificationId||current.q.version!==v.qualificationVersion||v.from<=current.today||v.through>String(current.q.data.validThrough))throw changed('The worker qualification or chosen dates changed. Decline and request fresh dates.');
   const data=petContract.worker_time_off.parse({qualificationId:v.qualificationId,from:v.from,through:v.through,privateReason:'Worker submitted scheduling request',
    ...(v.fromTime!==null?{fromTime:v.fromTime,throughTime:v.throughTime}:{})});
   await guard(tx,a.tenantId,a.userId,{status:'draft',data});
   const [draft]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'worker_time_off',createdByUserId:a.userId,status:'draft',title:'Worker time off',data}).returning();
   nativeDraftId=draft.id;
  }
  const [updated]=await tx.update(items).set({status,version:r.version+1,updatedAt:new Date(),data:stored.parse({...v,nativeDraftId,decidedBy:a.userId,decidedAt:new Date().toISOString()})})
    .where(and(scope(a.tenantId,kind),eq(items.id,r.id),eq(items.version,r.version),eq(items.status,'pending'))).returning();
  if(!updated)throw changed();
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_absence_decided',entityType:r.itemType,entityId:r.id,metadata:{moduleSlug:slug,status,...(nativeDraftId?{nativeDraftId}:{})}});
  return {tenantId:a.tenantId,request:await view(tx,a,updated)};
 });}catch(e){return fail(reply,e);}});
}
