import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_staff_new_visit_intake';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),ts=z.string().datetime(),hex=z.string().regex(/^[a-f0-9]{64}$/),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s),time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const source=z.object({householdId:id,householdVersion:ver,petId:id,petVersion:ver,serviceType:z.enum(['training','walking','in_home']),preferredDate:day,preferredTime:time,source:z.enum(['phone','in_person','staff_recorded'])}).strict();
const intake=source.extend({action:z.literal('record'),commandId:id,confirmed:z.literal(true)}).strict();
const pin=z.object({requestId:id,requestVersion:ver,commandId:id,confirmed:z.literal(true)}).strict();
const decline=pin.extend({action:z.literal('decline'),reason:z.enum(['schedule_unavailable','not_proceeding','source_changed'])}).strict();
const booking=pin.extend({action:z.literal('book'),title:z.string().trim().min(2).max(160),duration:z.number().int().min(5).max(480),qualificationId:id,qualificationVersion:ver,roomId:id.nullable(),roomVersion:ver.nullable(),location:z.string().trim().min(1).max(140),instruction:z.string().trim().max(600)}).strict();
const command=z.discriminatedUnion('action',[intake,decline,booking]);
const stored=source.extend({intakeCommandId:id,recordedAt:ts,resolvedBy:id.nullable(),resolutionCommandId:id.nullable(),resolvedAt:ts.nullable(),resolutionDigest:hex.nullable(),reason:decline.shape.reason.nullable(),bookingId:id.nullable()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};type Source=z.infer<typeof source>;
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact internal new visit request unavailable.'),changed=(m='The exact request, pet or current booking evidence changed. Reopen before continuing.')=>new Refusal(409,m);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const matches=(x:Source,y:Source)=>Object.keys(source.shape).every(k=>x[k as keyof Source]===y[k as keyof Source]);
async function native(tx:Tx,t:string,k:string,rowId:string){return (await tx.select().from(items).where(and(scope(t,'industry_v1:'+k),eq(items.id,rowId))).limit(1).for('share'))[0];}
async function context(tx:Tx,t:string,p:Source){const household=await native(tx,t,'household',p.householdId),pet=await native(tx,t,'pet_profile',p.petId);return {household,pet,current:!!household&&!!pet&&household.status==='active'&&pet.status==='active'&&household.version===p.householdVersion&&pet.version===p.petVersion&&pet.data.householdId===household.id};}
function checked(row:Row){const d=stored.safeParse(row.data);if(!d.success||!row.createdByUserId||row.deletedAt||!['pending','booked','declined'].includes(row.status)||row.version!==(row.status==='pending'?1:2)||row.status==='pending'&&[d.data.resolvedBy,d.data.resolutionCommandId,d.data.resolvedAt,d.data.resolutionDigest,d.data.reason,d.data.bookingId].some(x=>x!==null)||row.status!=='pending'&&(!d.data.resolvedBy||!d.data.resolutionCommandId||!d.data.resolvedAt||!d.data.resolutionDigest||d.data.resolvedAt<d.data.recordedAt||(row.status==='booked'?(!d.data.bookingId||d.data.reason!==null):(!d.data.reason||d.data.bookingId!==null))))throw changed();return d.data;}
async function view(tx:Tx,a:Actor,row:Row){const d=checked(row),c=await context(tx,a.tenantId,d),b=d.bookingId?await native(tx,a.tenantId,'service_booking',d.bookingId):null;if(d.bookingId&&(!b||b.createdByUserId!==d.resolvedBy||b.data.petId!==d.petId||b.data.serviceType!==d.serviceType||b.version===1&&(b.data.date!==d.preferredDate||b.data.startTime!==d.preferredTime||(b.data.packageId??null)!==null)))throw changed();
 return {id:row.id,version:row.version,status:row.status,householdId:d.householdId,householdVersion:d.householdVersion,petId:d.petId,petVersion:d.petVersion,petLabel:c.current?c.pet!.title:null,householdLabel:c.current?c.household!.title:null,serviceType:d.serviceType,preferredDate:d.preferredDate,preferredTime:d.preferredTime,source:d.source,recordedAt:d.recordedAt,currentSource:c.current,reason:d.reason,booking:b?{id:b.id,version:b.version,status:b.status,date:b.data.date,startTime:b.data.startTime}:null,intakeCommandId:row.createdByUserId===a.userId?d.intakeCommandId:null,resolutionCommandId:d.resolvedBy===a.userId?d.resolutionCommandId:null};}
export function registerPetStaffNewVisit(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.viaPlatformRole||c.status!=='active'||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(clock.rows[0]?.ms))throw changed();return new Date(clock.rows[0].ms).toISOString();}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check exact staff intake or native booking fields.'}):reply.code(409).send({error:'Current internal visit request unavailable. Review exact state.'});
 app.get(path,opts,async(req,reply)=>{try{const a=actor(req),p=z.object({requestId:id.optional(),commandId:id.optional()}).strict().parse(req.query);if(p.requestId&&p.commandId)throw changed();return await db.transaction(async tx=>{
  await authorize(tx,a);const found=await tx.select().from(items).where(and(scope(a.tenantId,kind),p.requestId?eq(items.id,p.requestId):undefined,p.commandId?and(eq(items.createdByUserId,a.userId),sql`${items.data}->>'intakeCommandId'=${p.commandId}`):undefined)).orderBy(sql`(${items.status}='pending') desc`,sql`${items.createdAt} desc`,items.id).limit(51);
  if((p.requestId||p.commandId)&&found.length>1)throw changed();return {tenantId:a.tenantId,requests:await Promise.all(found.slice(0,50).map(r=>view(tx,a,r))),more:found.length>50};
 });}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  const at=await authorize(tx,a),today=at.slice(0,10);
  if(p.action==='record'){
   const prior=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'intakeCommandId'=${p.commandId}`)).limit(2);
   if(prior.length){if(prior.length!==1||!matches(checked(prior[0]),p))throw changed();return {tenantId:a.tenantId,request:await view(tx,a,prior[0])};}
   if(!(await context(tx,a.tenantId,p)).current||p.preferredDate<today||Date.parse(p.preferredDate)-Date.parse(today)>90*86400000)throw changed('Choose the exact active pet and household and a requested date within ninety days.');
   const dupe=await tx.select({id:items.id}).from(items).where(and(scope(a.tenantId,kind),eq(items.status,'pending'),sql`${items.data}->>'petId'=${p.petId} and ${items.data}->>'preferredDate'=${p.preferredDate} and ${items.data}->>'preferredTime'=${p.preferredTime} and ${items.data}->>'serviceType'=${p.serviceType}`)).limit(1);if(dupe.length)throw changed('An exact matching pending staff request already exists. Review that request instead.');
   const {action:_,commandId,confirmed:_ok,...s}=p;const d=stored.parse({...s,intakeCommandId:commandId,recordedAt:at,resolvedBy:null,resolutionCommandId:null,resolvedAt:null,resolutionDigest:null,reason:null,bookingId:null});
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,status:'pending',title:'Private staff new visit intake',createdByUserId:a.userId,data:d}).returning();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_staff_new_visit_requested',entityType:kind,entityId:row.id,metadata:{moduleSlug:slug,status:'pending'}});return {tenantId:a.tenantId,request:await view(tx,a,row)};
  }
  const [row]=await tx.select().from(items).where(and(scope(a.tenantId,kind),eq(items.id,p.requestId))).limit(1).for('update');if(!row)throw missing();const d=checked(row),resolutionDigest=hash(p);
  if(row.status!=='pending'){if(row.version!==p.requestVersion+1||d.resolvedBy!==a.userId||d.resolutionCommandId!==p.commandId||d.resolutionDigest!==resolutionDigest)throw changed();return {tenantId:a.tenantId,request:await view(tx,a,row)};}
  if(row.version!==p.requestVersion)throw changed();const reuse=await tx.select({id:items.id}).from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'resolvedBy'=${a.userId} and ${items.data}->>'resolutionCommandId'=${p.commandId}`)).limit(1);if(reuse.length)throw changed();const c=await context(tx,a.tenantId,d);
  let bookingId:string|null=null;
  if(p.action==='decline'){if((p.reason==='source_changed')===c.current)throw changed('Choose the current applicable decline reason.');}
  else{
   if(!c.current||d.preferredDate<today||!!p.roomId!==!!p.roomVersion)throw changed('The selected request source or requested date changed.');
   const q=await native(tx,a.tenantId,'worker_qualification',p.qualificationId),room=p.roomId?await native(tx,a.tenantId,'pet_room',p.roomId):null;
   if(!q||q.status!=='qualified'||q.version!==p.qualificationVersion||p.roomId&&(!room||room.status!=='available'||room.version!==p.roomVersion||room.data.roomLabel!==p.location))throw changed('Choose the exact current available worker and optional room.');
   const data=petContract.service_booking.parse({petId:d.petId,serviceType:d.serviceType,packageId:null,date:d.preferredDate,startTime:d.preferredTime,duration:p.duration,staff:q.title,workerQualificationId:q.id,location:p.location,...(room?{roomId:room.id}:{}),instruction:p.instruction,followUp:''});
   await guard(tx,a.tenantId,a.userId,{status:'booked',data});
   if(data.petId!==d.petId||data.serviceType!==d.serviceType||data.date!==d.preferredDate||data.startTime!==d.preferredTime||data.packageId!==null||data.workerQualificationId!==q.id)throw changed();
   const [visit]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:service_booking',title:p.title,status:'booked',createdByUserId:a.userId,data}).returning();bookingId=visit.id;
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:visit.itemType,entityId:visit.id,metadata:{moduleSlug:slug,status:'booked',source:'reviewed_staff_new_visit_request',requestId:row.id}});
  }
  const [updated]=await tx.update(items).set({status:p.action==='book'?'booked':'declined',version:row.version+1,updatedAt:new Date(at),data:stored.parse({...d,resolvedBy:a.userId,resolutionCommandId:p.commandId,resolutionDigest,resolvedAt:at,reason:p.action==='decline'?p.reason:null,bookingId})}).where(and(scope(a.tenantId,kind),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'pending'))).returning();if(!updated)throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_staff_new_visit_resolved',entityType:kind,entityId:updated.id,metadata:{moduleSlug:slug,status:updated.status}});
  return {tenantId:a.tenantId,request:await view(tx,a,updated)};
 });}catch(e){return fail(reply,e);}});
}
