import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {petClassStaffingKind,petClassStaffingReleaseKind} from '../lib/industry/pet-class-staffing.js';
import {validCoverageDate} from '../lib/industry/pet-worker-coverage.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='private_worker_qualification_renewal',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),day=z.string().refine(validCoverageDate);
const pin=z.object({visitId:id,visitVersion:ver}).strict();
const command=z.object({qualificationId:id,qualificationVersion:ver,commandId:id,effectiveFrom:day,validThrough:day,selection:z.array(pin).max(12),confirmed:z.literal(true)}).strict().refine(p=>p.effectiveFrom<=p.validThrough&&new Set(p.selection.map(x=>x.visitId)).size===p.selection.length);
const entry=pin.extend({newVersion:ver}).strict();
const facts=z.object({qualificationId:id,qualificationVersion:ver,commandId:id,effectiveFrom:day,validThrough:day,replacementId:id,workerId:id,entriesJson:z.string().max(3000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
type Guard=(tx:Tx,t:string,a:string,k:'worker_qualification'|'service_booking',next:{status:string;data:Data},current?:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact worker qualification or manager authorization unavailable.'),changed=(m='Current qualification or booked visits changed; renewal was not applied.')=>new Refusal(409,m);
export function registerPetWorkerQualificationRenewal(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:8192,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest){const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {t:c.tenantId,a:r.user.id};}
 async function receipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof command>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=facts.safeParse(r.data);if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success||expected&&(['qualificationId','qualificationVersion','effectiveFrom','validThrough','commandId'] as const).some(k=>p.data[k]!==expected[k]))throw changed();
  const entries=z.array(entry).max(12).parse(JSON.parse(p.data.entriesJson));if(new Set(entries.map(x=>x.visitId)).size!==entries.length||entries.some(x=>x.newVersion!==x.visitVersion+1)||expected&&(expected.selection.length!==entries.length||expected.selection.some((x,i)=>x.visitId!==entries[i].visitId||x.visitVersion!==entries[i].visitVersion)))throw changed();
  const {entriesJson:_,...rest}=p.data;return {id:r.id,...rest,entries};
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose current qualification, replacement dates and exact booked visits.'}):reply.code(409).send({error:'Exact renewal unavailable; check the original receipt.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await receipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const {t,a}=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const prior=await receipt(tx,t,a,p.commandId,p);if(prior)return {tenantId:t,receipt:prior};
  const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,p.qualificationId),eq(items.version,p.qualificationVersion),eq(items.status,'qualified'))).limit(1).for('update');
  if(!q||!id.safeParse(q.data.workerId).success)throw changed();const worker=await activePetWorker(tx,t,{id:String(q.data.workerId)});if(!worker?.name?.trim())throw missing();
  const clock=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`);const today=clock.rows[0]?.today;
  if(typeof today!=='string'||!day.safeParse(today).success||p.validThrough<=String(q.data.validThrough)||p.effectiveFrom>today)throw changed('A renewal must extend the existing valid-through date with no gap from today.');
  const [staffed]=await tx.execute<{id:string}>(sql`select claim.id from module_workflow_items claim join module_workflow_items c on c.tenant_id=claim.tenant_id and c.module_slug=claim.module_slug and c.id::text=claim.data->>'classId' and c.item_type='industry_v1:group_class' and c.deleted_at is null and c.status='open' where claim.tenant_id=${t} and claim.module_slug=${slug} and claim.item_type=${petClassStaffingKind} and claim.deleted_at is null and claim.status='confirmed' and claim.data->>'qualificationId'=${q.id} and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug and rel.item_type=${petClassStaffingReleaseKind} and rel.deleted_at is null and rel.status='released' and rel.data->>'staffingId'=claim.id::text) limit 1`).then(x=>x.rows);
  if(staffed)throw changed('Resolve open class staffing linked to this qualification before renewal.');
  const visits=await tx.select().from(items).where(and(scope(t,'service_booking'),sql`${items.data}->>'workerQualificationId'=${q.id} and ${items.status} in ('booked','arrived')`)).limit(13).for('update');
  if(visits.length>12||visits.length!==p.selection.length||visits.some(v=>v.status!=='booked'||!day.safeParse(v.data.date).success||String(v.data.date)<=today||String(v.data.date)<p.effectiveFrom||String(v.data.date)>p.validThrough||(v.data.packageId??null)!==null||v.data.visitSeriesId!==undefined||v.data.applyRequestReviewId!==undefined||!p.selection.some(e=>e.visitId===v.id&&e.visitVersion===v.version)))throw changed('Review every open assigned visit; only future ordinary uncredited bookings can renew together.');
  for(const visit of visits){const [linked]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),sql`${items.id}<>${visit.id} and (${items.data}->>'visitId'=${visit.id} or ${items.data}->>'sourceVisitId'=${visit.id} or ${items.data}->>'targetVisitId'=${visit.id} or ${items.data}->>'bookingId'=${visit.id})`)).limit(1);if(linked)throw changed('A linked visit requires its original workflow before qualification renewal.');}
  const newData=petContract.worker_qualification.parse({workerId:worker.id,effectiveFrom:p.effectiveFrom,validThrough:p.validThrough});
  await guard(tx,t,a,'worker_qualification',{status:'revoked',data:q.data},q);
  const [revoked]=await tx.update(items).set({status:'revoked',version:q.version+1,updatedAt:new Date()}).where(and(scope(t,'worker_qualification'),eq(items.id,q.id),eq(items.version,q.version),eq(items.status,'qualified'))).returning();if(!revoked)throw changed();
  await guard(tx,t,a,'worker_qualification',{status:'qualified',data:newData});
  const [next]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:worker_qualification',status:'qualified',title:worker.name.trim(),data:newData,createdByUserId:a}).returning();if(!next||next.version!==1)throw changed();
  const entries:z.infer<typeof entry>[]=[];
  for(const pin of p.selection){const visit=visits.find(v=>v.id===pin.visitId)!;const data=petContract.service_booking.parse({...visit.data,workerQualificationId:next.id,staff:worker.name.trim()});await guard(tx,t,a,'service_booking',{status:'booked',data},visit);
   const [updated]=await tx.update(items).set({data,version:visit.version+1,updatedAt:new Date()}).where(and(scope(t,'service_booking'),eq(items.id,visit.id),eq(items.version,visit.version),eq(items.status,'booked'))).returning();if(!updated)throw changed();entries.push({...pin,newVersion:updated.version});
   await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_updated',entityType:visit.itemType,entityId:visit.id,metadata:{moduleSlug:slug,from:'booked',status:'booked',version:updated.version,source:'same_worker_qualification_renewal'}});
  }
  await tx.insert(activityFeed).values([{tenantId:t,userId:a,action:slug+'_industry_updated',entityType:q.itemType,entityId:q.id,metadata:{moduleSlug:slug,from:'qualified',status:'revoked',version:revoked.version,source:'same_worker_qualification_renewal'}},{tenantId:t,userId:a,action:slug+'_industry_created',entityType:next.itemType,entityId:next.id,metadata:{moduleSlug:slug,status:'qualified',source:'same_worker_qualification_renewal'}}]);
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'recorded',title:'Private exact same-worker qualification renewal',createdByUserId:a,data:facts.parse({qualificationId:q.id,qualificationVersion:q.version,commandId:p.commandId,effectiveFrom:p.effectiveFrom,validThrough:p.validThrough,replacementId:next.id,workerId:worker.id,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await receipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
