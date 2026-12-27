import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import type {TenantContext} from '../lib/tenant-auth.js';
import {resolvePetOccurrence} from '../lib/industry/pet-class-calendar.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';

const slug='pet-service-manager',receiptKind='industry_v1:private_series_cancellation_receipt';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646);
const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const startTime=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),duration=z.number().int().min(5).max(480);
const timestamp=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const pin=z.object({seriesId:id,seriesVersion:version,cutoff:date}).strict();
const query=pin.extend({seriesVersion:wireVersion}).strict();
const command=pin.extend({reviewDigest:digest,commandId:id,confirmed:z.literal(true)}).strict();
const receiptQuery=query.extend({reviewDigest:digest,commandId:id}).strict();
const visit=z.object({visitId:id,version,originalDate:date,date,startTime,duration,status:z.enum(['booked','arrived','completed','cancelled','no_show'])}).strict();
const cancelled=visit.omit({status:true}).extend({status:z.literal('cancelled'),cancelledVersion:version}).strict();
const receiptData=command.omit({confirmed:true}).extend({recordedAt:timestamp,visits:z.string().min(1).max(8000)}).strict();
const seriesHistory=z.object({seriesId:id,seriesVersion:wireVersion}).strict();
type Pin=z.infer<typeof pin>;type ReceiptInput=z.infer<typeof receiptQuery>;
const scope=(tenant:string,kind:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'The exact private visit series is not available.');
const changed=(msg='The series or its current appointments changed. Review the exact current dates before continuing.')=>new Refusal(409,msg);
const stable=(v:Record<string,unknown>)=>Object.entries(v).sort(([a],[b])=>a.localeCompare(b));
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function json(value:unknown){try{return JSON.parse(String(value)) as unknown;}catch{throw changed();}}
async function now(tx:Tx){const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);const ms=r.rows[0]?.ms;if(!Number.isFinite(ms))throw changed();return ms;}
async function seriesRow(tx:Tx,tenant:string,p:Pick<Pin,'seriesId'|'seriesVersion'>){
 const [row]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:private_visit_series'),eq(items.id,p.seriesId),eq(items.status,'published'))).limit(1).for('share');
 if(!row)throw missing();if(row.version!==p.seriesVersion)throw changed();
 if(row.data.packageId!==null)throw changed('This series uses package credits. No bulk cancellation was made; review individual visits separately.');
 return row;
}
function safeVisit(row:Item){
 const parsed=visit.safeParse({visitId:row.id,version:row.version,originalDate:row.data.seriesOriginalDate,date:row.data.date,startTime:row.data.startTime,
  duration:row.data.duration,status:row.status});
 if(!parsed.success)throw changed('An occurrence is incomplete. No series cancellation was made.');
 return parsed.data;
}
async function readPlan(tx:Tx,tenant:string,p:Pin){
 const series=await seriesRow(tx,tenant,p),zone=series.data.timeZone;
 if(typeof zone!=='string'||zone.length>100)throw changed();
 const plan=z.array(z.object({date,startsAtUtc:timestamp}).strict()).min(2).max(12).safeParse(json(series.data.preview));
 if(!plan.success||plan.data.length!==series.data.sessions||new Set(plan.data.map(x=>x.date)).size!==plan.data.length||
  !plan.data.some(x=>x.date===p.cutoff))throw changed();
 const native=await tx.select().from(items).where(and(scope(tenant,'industry_v1:service_booking'),sql`${items.data}->>'visitSeriesId'=${series.id}`)).limit(13).for('update');
 if(native.length!==plan.data.length||new Set(native.map(r=>r.data.seriesOriginalDate)).size!==native.length||
  native.some(r=>r.data.petId!==series.data.petId||r.data.serviceType!==series.data.serviceType||r.data.packageId!==null||
   !plan.data.some(d=>d.date===r.data.seriesOriginalDate)))throw changed('A series occurrence is missing, mismatched or uses a package. No appointments were changed.');
 const clock=await now(tx);
 const ordered=native.map(row=>({row,view:safeVisit(row)})).sort((a,b)=>a.view.originalDate.localeCompare(b.view.originalDate));
 const candidates:typeof ordered=[],preserved:typeof ordered=[];
 for(const item of ordered){
  const v=item.view;
  if(v.originalDate<p.cutoff||v.status!=='booked'){preserved.push(item);continue;}
  let actual:number;try{actual=Date.parse(resolvePetOccurrence(v.date,v.startTime,zone,v.duration).startsAtUtc);}catch{throw changed('An exact current appointment time could not be verified. No appointments were changed.');}
  if(!Number.isFinite(actual))throw changed();
  if(actual<=clock)preserved.push(item);else candidates.push(item);
 }
 const reviewDigest=hash([p.seriesId,p.seriesVersion,p.cutoff,zone,ordered.map(x=>[x.view,stable(x.row.data)]),candidates.map(x=>x.view.visitId)]);
 return {series,rows:candidates.map(x=>x.row),view:{tenantId:tenant,...p,timeZone:zone,reviewDigest,candidates:candidates.map(x=>x.view),preserved:preserved.map(x=>x.view)}};
}
async function receiptView(tx:Tx,tenant:string,row:Item,actor:string){
 const parsed=receiptData.safeParse(row.data);
 if(!parsed.success||row.createdByUserId!==actor||row.status!=='recorded'||row.version!==1||row.deletedAt)throw changed();
 const d=parsed.data,visits=z.array(cancelled).min(1).max(12).safeParse(json(d.visits));
 if(!visits.success||new Set(visits.data.map(v=>v.visitId)).size!==visits.data.length||
  visits.data.some(v=>v.cancelledVersion!==v.version+1||v.originalDate<d.cutoff))throw changed();
 for(const v of visits.data){
  const [current]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:service_booking'),eq(items.id,v.visitId))).limit(1).for('share');
  if(!current||current.data.visitSeriesId!==d.seriesId||current.data.packageId!==null||current.status!=='cancelled'||current.version!==v.cancelledVersion||
   current.data.seriesOriginalDate!==v.originalDate||current.data.date!==v.date||current.data.startTime!==v.startTime||current.data.duration!==v.duration)throw changed();
 }
 return {id:row.id,seriesId:d.seriesId,seriesVersion:d.seriesVersion,cutoff:d.cutoff,reviewDigest:d.reviewDigest,commandId:d.commandId,recordedAt:d.recordedAt,visits:visits.data};
}
async function exactReceipt(tx:Tx,tenant:string,actor:string,p:ReceiptInput){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,receiptKind),sql`${items.data}->>'commandId'=${p.commandId}`)).limit(2);
 if(!rows.length)return null;
 if(rows.length!==1)throw changed();
 const r=await receiptView(tx,tenant,rows[0],actor);
 if(r.seriesId!==p.seriesId||r.seriesVersion!==p.seriesVersion||r.cutoff!==p.cutoff||r.reviewDigest!==p.reviewDigest)throw changed();
 return r;
}
export function registerPetSeriesCancellation(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],canManage:(request:unknown)=>boolean,
 lock:(tx:Tx,tenant:string)=>Promise<void>,validateCancellation:(tx:Tx,tenant:string,actor:string,current:Item)=>Promise<void>){
 const opts={preHandler:managerGuards,onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},bodyLimit:4096};
 function actor(request:FastifyRequest){
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   !c.membershipRole||!['owner','admin','member'].includes(c.membershipRole)||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,request:FastifyRequest,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.status===404?missing().message:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact series, cutoff and confirmation.'});
  request.log.error('Private visit series cancellation could not be verified');
  return reply.code(503).send({error:'Could not verify the exact series cancellation. Reload before retrying.'});
 }
 app.get(path+'/preview',opts,async(request,reply)=>{
  try{const a=actor(request),p=query.parse(request.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await readPlan(tx,a.tenantId,p)).view;
  });}catch(e){return fail(reply,request,e);}
 });
 app.get(path+'/receipt',opts,async(request,reply)=>{
  try{const a=actor(request),p=receiptQuery.parse(request.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);await seriesRow(tx,a.tenantId,p);
   return {tenantId:a.tenantId,receipt:await exactReceipt(tx,a.tenantId,a.userId,p)};
  });}catch(e){return fail(reply,request,e);}
 });
 app.get(path+'/history',opts,async(request,reply)=>{
  try{const a=actor(request),p=seriesHistory.parse(request.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);await seriesRow(tx,a.tenantId,p);
   const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptKind),eq(items.createdByUserId,a.userId),
    sql`${items.data}->>'seriesId'=${p.seriesId}`)).limit(13);
   if(rows.length>12)throw changed();const receipts=[];
   for(const row of rows){const r=await receiptView(tx,a.tenantId,row,a.userId);if(r.seriesVersion!==p.seriesVersion)throw changed();receipts.push(r);}
   if(new Set(receipts.map(r=>r.commandId)).size!==receipts.length)throw changed();
   return {tenantId:a.tenantId,...p,receipts:receipts.sort((x,y)=>y.recordedAt.localeCompare(x.recordedAt))};
  });}catch(e){return fail(reply,request,e);}
 });
 app.post(path,opts,async(request,reply)=>{
  try{const a=actor(request),p=command.parse(request.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);await seriesRow(tx,a.tenantId,p);
   const prior=await exactReceipt(tx,a.tenantId,a.userId,p);if(prior)return {tenantId:a.tenantId,receipt:prior};
   const reviewed=await readPlan(tx,a.tenantId,p);
   if(reviewed.view.reviewDigest!==p.reviewDigest||!reviewed.rows.length)throw changed();
   const results=[];
   for(const row of reviewed.rows){
    const v=safeVisit(row);
    if(Date.parse(resolvePetOccurrence(v.date,v.startTime,reviewed.view.timeZone,v.duration).startsAtUtc)<=await now(tx))throw changed();
    await validateCancellation(tx,a.tenantId,a.userId,row);
    const [updated]=await tx.update(items).set({status:'cancelled',version:row.version+1,updatedAt:new Date()})
     .where(and(scope(a.tenantId,'industry_v1:service_booking'),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'booked'))).returning();
    if(!updated)throw changed();
    results.push({...safeVisit(row),status:'cancelled',cancelledVersion:updated.version});
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:updated.itemType,
     entityId:updated.id,metadata:{moduleSlug:slug,from:row.status,status:updated.status,version:updated.version,source:'private_series_cancellation'}});
   }
   const recordedAt=new Date(await now(tx)).toISOString();
   const data=receiptData.parse({seriesId:p.seriesId,seriesVersion:p.seriesVersion,cutoff:p.cutoff,reviewDigest:p.reviewDigest,
    commandId:p.commandId,recordedAt,visits:JSON.stringify(results)});
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,title:'Private series cancellation receipt',
    status:'recorded',createdByUserId:a.userId,data}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_private_series_cancelled',entityType:receiptKind,entityId:row.id,metadata:{moduleSlug:slug}});
   return {tenantId:a.tenantId,receipt:await receiptView(tx,a.tenantId,row,a.userId)};
  });}catch(e){return fail(reply,request,e);}
 });
}