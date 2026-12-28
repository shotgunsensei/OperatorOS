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
const decide=z.object({action:z.enum(['withdraw','decline','prepare']),requestId:id,expectedVersion:ver,confirmed:z.literal(true)}).strict();
const command=z.union([submit,decide]);
const stored=z.object({commandId:id,...windowFields,workerId:id,membershipId:id,qualificationId:id,qualificationVersion:ver,recordedAt:z.string().datetime(),
 nativeDraftId:id.nullable(),decidedBy:id.nullable(),decidedAt:z.string().datetime().nullable()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;userId:string;manager:boolean};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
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
 !['pending','withdrawn','declined','prepared'].includes(row.status)||row.version!==(row.status==='pending'?1:2)||
 (row.status==='pending'?(p.data.decidedBy!==null||p.data.decidedAt!==null||p.data.nativeDraftId!==null):
  !p.data.decidedBy||!p.data.decidedAt||(row.status==='prepared')!==!!p.data.nativeDraftId||
  (row.status==='withdrawn')!==(p.data.decidedBy===p.data.workerId)))throw changed();return p.data;}
async function nativeState(tx:Tx,t:string,p:z.infer<typeof stored>){
 if(!p.nativeDraftId)return null;
 const [r]=await tx.select().from(items).where(and(scope(t,'worker_time_off'),eq(items.id,p.nativeDraftId))).limit(1).for('share');
 if(!r||!['draft','active','withdrawn'].includes(r.status)||r.data.workerId!==p.workerId||r.data.qualificationId!==p.qualificationId||
  r.data.from!==p.from||r.data.through!==p.through||(r.data.fromTime??null)!==p.fromTime||(r.data.throughTime??null)!==p.throughTime)throw changed('Native time-off record no longer matches the request.');
 return r.status;
}
async function view(tx:Tx,a:Actor,row:Item){
 const p=checked(row);
 if(!a.manager&&p.workerId!==a.userId)throw missing();
 return {id:row.id,version:row.version,commandId:p.commandId,workerId:p.workerId,from:p.from,through:p.through,fromTime:p.fromTime,throughTime:p.throughTime,
 status:row.status,nativeDraftId:a.manager?p.nativeDraftId:null,nativeStatus:await nativeState(tx,a.tenantId,p),recordedAt:p.recordedAt,decidedAt:p.decidedAt,
 canWithdraw:p.workerId===a.userId&&row.status==='pending',canReview:a.manager&&p.workerId!==a.userId&&row.status==='pending'};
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
    p.commandId?sql`${items.data}->>'commandId'=${p.commandId}`:undefined,!p.requestId&&!p.commandId&&p.queue==='pending'?eq(items.status,'pending'):undefined))
    .orderBy(sql`${items.createdAt} desc`,items.id).limit(51);
   if((p.requestId||p.commandId)&&rows.length>1)throw changed();
   if(p.requestId&&!rows.length)throw missing();
   return {tenantId:a.tenantId,canSubmit:!!w,today:w?.today??null,requests:await Promise.all(rows.slice(0,50).map(r=>view(tx,a,r))),more:rows.length>50};
  });
 }catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  const w=await authorize(tx,a);
  if(p.action==='submit'){
   if(!w)throw missing();
   const previous=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'commandId'=${p.commandId}`)).limit(2);
   if(previous.length){if(previous.length!==1)throw changed();const v=checked(previous[0]);if(['from','through','fromTime','throughTime'].some(k=>v[k as keyof typeof v]!==p[k as keyof typeof p]))throw changed();return {tenantId:a.tenantId,request:await view(tx,a,previous[0])};}
   if(!windowValid(p)||p.from<=w.today||p.through>String(w.q.data.validThrough))throw changed('Choose future dates within your current qualification, up to 30 days.');
   const [pending]=await tx.select({id:items.id}).from(items).where(and(scope(a.tenantId,kind),eq(items.createdByUserId,a.userId),eq(items.status,'pending'),sql`${items.data}->>'from'<=${p.through} and ${items.data}->>'through'>=${p.from}`)).limit(1);
   if(pending)throw changed('An unresolved request already overlaps these dates.');
   const data=stored.parse({commandId:p.commandId,from:p.from,through:p.through,fromTime:p.fromTime,throughTime:p.throughTime,
    workerId:a.userId,membershipId:w.membershipId,qualificationId:w.q.id,qualificationVersion:w.q.version,recordedAt:new Date().toISOString(),nativeDraftId:null,decidedBy:null,decidedAt:null});
   const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+kind,createdByUserId:a.userId,status:'pending',title:'Private worker scheduling request',data}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_absence_requested',entityType:r.itemType,entityId:r.id,metadata:{moduleSlug:slug}});
   return {tenantId:a.tenantId,request:await view(tx,a,r)};
  }
  const [r]=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.id,p.requestId))).limit(1).for('update');if(!r)throw missing();
  const v=checked(r),status=p.action==='prepare'?'prepared':p.action==='decline'?'declined':'withdrawn';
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
