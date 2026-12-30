import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='worker_availability',receiptKind='private_worker_hours_replacement';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const command=z.object({sourceId:id,sourceVersion:ver,commandId:id,weekdayMask:z.number().int().min(1).max(127),opens:time,closes:time,confirmed:z.literal(true)}).strict().refine(x=>x.opens<x.closes);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(x=>Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x);
const splitCommand=z.object({sourceId:id,sourceVersion:ver,commandId:id,date:day,opens:time,closes:time,confirmed:z.literal(true)}).strict().refine(p=>p.opens<p.closes);
const segment=z.object({id,from:day,through:day,weekdayMask:z.number().int().min(1).max(127),opens:time,closes:time}).strict();
const splitFact=z.object({sourceId:id,sourceVersion:ver,commandId:id,date:day,opens:time,closes:time,segmentsJson:z.string().max(2000),recordedAt:z.string().datetime()}).strict();
const shiftDay=(date:string,delta:number)=>new Date(Date.parse(date+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
const fact=z.object({sourceId:id,sourceVersion:ver,commandId:id,weekdayMask:z.number().int().min(1).max(127),opens:time,closes:time,replacementId:id,replacementVersion:z.literal(1),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
type Guard=(tx:Tx,t:string,actor:string,next:{status:string;data:Data},current?:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact working-hours pattern or manager authorization unavailable.'),changed=()=>new Refusal(409,'Current worker hours changed or conflict with existing work. Reopen the exact pattern.');
export function registerPetWorkerHoursReplacement(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest){const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {t:c.tenantId,a:r.user.id};}
 async function receipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof command>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+receiptKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=fact.safeParse(r.data);if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success||expected&&(['sourceId','sourceVersion','commandId','weekdayMask','opens','closes'] as const).some(k=>p.data[k]!==expected[k]))throw changed();
  return {id:r.id,...p.data};
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Select exact pattern, working weekdays and hours.'}):reply.code(409).send({error:'The exact working-hours replacement could not be confirmed. Check its receipt.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await receipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 async function splitReceipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof splitCommand>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:private_worker_hours_day_adjustment'),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=splitFact.safeParse(r.data);
  if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success||expected&&(['sourceId','sourceVersion','commandId','date','opens','closes'] as const).some(k=>p.data[k]!==expected[k]))throw changed();
  const segments=z.array(segment).min(1).max(3).parse(JSON.parse(p.data.segmentsJson)),middle=segments.find(x=>x.from===p.data.date&&x.through===p.data.date);
  if(new Set(segments.map(x=>x.id)).size!==segments.length||!middle||middle.opens!==p.data.opens||middle.closes!==p.data.closes||middle.weekdayMask!==(1<<new Date(p.data.date+'T00:00:00Z').getUTCDay())||segments.some((x,i)=>x.from>x.through||i>0&&shiftDay(segments[i-1].through,1)!==x.from))throw changed();
  const {segmentsJson:_,...rest}=p.data;return {id:r.id,...rest,segments};
 }
 app.get(path+'/day/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await splitReceipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/day',opts,async(req,reply)=>{try{const {t,a}=actor(req),p=splitCommand.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const old=await splitReceipt(tx,t,a,p.commandId,p);if(old)return {tenantId:t,receipt:old};
  const [source]=await tx.select().from(items).where(and(scope(t,kind),eq(items.id,p.sourceId),eq(items.version,p.sourceVersion),eq(items.status,'active'))).limit(1).for('update');
  if(!source||source.version!==1)throw changed();const original=petContract.worker_availability.parse(source.data),from=String(original.from),through=String(original.through),mask=1<<new Date(p.date+'T00:00:00Z').getUTCDay();
  if(p.date<from||p.date>through||((Number(original.weekdayMask)&mask)!==0&&p.opens===original.opens&&p.closes===original.closes))throw changed();
  const parts:Data[]=[];if(from<p.date)parts.push(petContract.worker_availability.parse({...original,through:shiftDay(p.date,-1)}));
  parts.push(petContract.worker_availability.parse({...original,from:p.date,through:p.date,weekdayMask:mask,opens:p.opens,closes:p.closes}));
  if(p.date<through)parts.push(petContract.worker_availability.parse({...original,from:shiftDay(p.date,1)}));
  await guard(tx,t,a,{status:'released',data:original},source);
  const [released]=await tx.update(items).set({status:'released',version:source.version+1,updatedAt:new Date()}).where(and(scope(t,kind),eq(items.id,source.id),eq(items.version,source.version),eq(items.status,'active'))).returning();
  if(!released)throw changed();const segments:z.infer<typeof segment>[]=[];
  for(const data of parts){await guard(tx,t,a,{status:'active',data});const [next]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'active',title:source.title,data,createdByUserId:a}).returning();
   if(!next||next.version!==1)throw changed();segments.push(segment.parse({id:next.id,from:data.from,through:data.through,weekdayMask:data.weekdayMask,opens:data.opens,closes:data.closes}));await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_created',entityType:next.itemType,entityId:next.id,metadata:{moduleSlug:slug,status:'active',source:'exact_worker_hours_day_adjustment'}});
  }
  await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_updated',entityType:source.itemType,entityId:source.id,metadata:{moduleSlug:slug,from:'active',status:'released',version:released.version,source:'exact_worker_hours_day_adjustment'}});
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:private_worker_hours_day_adjustment',status:'recorded',title:'Internal exact one-day worker hours adjustment',createdByUserId:a,data:splitFact.parse({sourceId:source.id,sourceVersion:source.version,commandId:p.commandId,date:p.date,opens:p.opens,closes:p.closes,segmentsJson:JSON.stringify(segments),recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await splitReceipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const {t,a}=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const saved=await receipt(tx,t,a,p.commandId,p);if(saved)return {tenantId:t,receipt:saved};
  const [source]=await tx.select().from(items).where(and(scope(t,kind),eq(items.id,p.sourceId),eq(items.version,p.sourceVersion),eq(items.status,'active'))).limit(1).for('update');
  if(!source||source.version!==1)throw changed();
  const original=petContract.worker_availability.parse(source.data),data=petContract.worker_availability.parse({...original,weekdayMask:p.weekdayMask,opens:p.opens,closes:p.closes});
  if(original.weekdayMask===data.weekdayMask&&original.opens===data.opens&&original.closes===data.closes)throw changed();
  // Release and activate the full same period inside one tenant-locked transaction. Native qualification, future-date, overlap and existing assignment checks run on the proposed replacement; any refusal rolls back the release.
  await guard(tx,t,a,{status:'released',data:original},source);
  const [released]=await tx.update(items).set({status:'released',version:source.version+1,updatedAt:new Date()}).where(and(scope(t,kind),eq(items.id,source.id),eq(items.version,source.version),eq(items.status,'active'))).returning();
  if(!released)throw changed();await guard(tx,t,a,{status:'active',data});
  const [next]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'active',title:source.title,data,createdByUserId:a}).returning();
  if(!next||next.version!==1)throw changed();
  await tx.insert(activityFeed).values([{tenantId:t,userId:a,action:slug+'_industry_updated',entityType:source.itemType,entityId:source.id,metadata:{moduleSlug:slug,from:'active',status:'released',version:released.version,source:'exact_worker_hours_replacement'}},{tenantId:t,userId:a,action:slug+'_industry_created',entityType:next.itemType,entityId:next.id,metadata:{moduleSlug:slug,status:'active',source:'exact_worker_hours_replacement'}}]);
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+receiptKind,status:'recorded',title:'Internal exact worker hours replacement',createdByUserId:a,data:fact.parse({sourceId:source.id,sourceVersion:source.version,commandId:p.commandId,weekdayMask:p.weekdayMask,opens:p.opens,closes:p.closes,replacementId:next.id,replacementVersion:1,recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await receipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
