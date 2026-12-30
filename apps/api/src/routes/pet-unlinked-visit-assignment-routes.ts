import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {petWorkerHoursEvidence} from '../lib/industry/pet-worker-hours.js';
import {validCoverageDate} from '../lib/industry/pet-worker-coverage.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='private_unlinked_visit_assignment_cohort',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),date=z.string().refine(validCoverageDate);
const pin=z.object({visitId:id,visitVersion:ver}).strict();
const cmd=z.object({date,commandId:id,qualificationId:id,qualificationVersion:ver,selection:z.array(pin).min(1).max(12),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.selection.map(x=>x.visitId)).size===p.selection.length);
const entry=pin.extend({nextVisitVersion:ver}).strict();
const stored=z.object({date,commandId:id,qualificationId:id,qualificationVersion:ver,entriesJson:z.string().max(4000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact named or unassigned visit or manager authorization unavailable.'),changed=()=>new Refusal(409,'Selected unlinked appointments or qualification changed or conflict; no assignment was applied.');
export function registerPetUnlinkedVisitAssignment(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:8192,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest){const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {t:c.tenantId,a:r.user.id};}
 async function receipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof cmd>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=stored.safeParse(r.data);if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success||expected&&(expected.date!==p.data.date||expected.qualificationId!==p.data.qualificationId||expected.qualificationVersion!==p.data.qualificationVersion))throw changed();
  const entries=z.array(entry).min(1).max(12).parse(JSON.parse(p.data.entriesJson));if(new Set(entries.map(x=>x.visitId)).size!==entries.length||entries.some(x=>x.nextVisitVersion!==x.visitVersion+1)||expected&&(expected.selection.length!==entries.length||expected.selection.some((x,i)=>x.visitId!==entries[i].visitId||x.visitVersion!==entries[i].visitVersion)))throw changed();
  for(const e of entries){const [actual]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,e.visitId))).limit(1).for('share');if(!actual||actual.version<e.nextVisitVersion||actual.version===e.nextVisitVersion&&(actual.status!=='booked'||actual.data.workerQualificationId!==p.data.qualificationId))throw changed();}
  const {entriesJson:_,...rest}=p.data;return {id:r.id,...rest,entries};
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose 1–12 exact same-day unlinked visits and a current qualification.'}):reply.code(409).send({error:'Exact visit assignment unavailable; check the original receipt.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await receipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const {t,a}=actor(req),p=cmd.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const prior=await receipt(tx,t,a,p.commandId,p);if(prior)return {tenantId:t,receipt:prior};
  const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,p.qualificationId),eq(items.version,p.qualificationVersion),eq(items.status,'qualified'))).limit(1).for('share');
  if(!q||typeof q.data.workerId!=='string')throw changed();const worker=await activePetWorker(tx,t,{id:q.data.workerId});if(!worker?.name?.trim())throw missing();
  const clock=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`);if(typeof clock.rows[0]?.today!=='string'||p.date<=clock.rows[0].today)throw changed();
  const entries:z.infer<typeof entry>[]=[];
  for(const e of p.selection){
   const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,e.visitId),eq(items.version,e.visitVersion),eq(items.status,'booked'))).limit(1).for('update');
   if(!visit||visit.data.date!==p.date||(visit.data.workerQualificationId??null)!==null||(visit.data.packageId??null)!==null||visit.data.visitSeriesId!==undefined||visit.data.applyRequestReviewId!==undefined)throw changed();
   const [linked]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),sql`${items.id}<>${visit.id} and (${items.data}->>'visitId'=${visit.id} or ${items.data}->>'sourceVisitId'=${visit.id} or ${items.data}->>'targetVisitId'=${visit.id} or ${items.data}->>'bookingId'=${visit.id})`)).limit(1);
   if(linked)throw changed();const hours=await petWorkerHoursEvidence(tx,t,worker.id,visit.data);if(hours.state!=='within')throw changed();
   const data=petContract.service_booking.parse({...visit.data,staff:worker.name.trim(),workerQualificationId:q.id});
   await guard(tx,t,a,{status:'booked',data},visit);
   if(data.workerQualificationId!==q.id||data.staff!==worker.name.trim())throw changed();
   const [next]=await tx.update(items).set({data,version:visit.version+1,updatedAt:new Date()}).where(and(scope(t,'service_booking'),eq(items.id,visit.id),eq(items.version,visit.version),eq(items.status,'booked'))).returning();
   if(!next)throw changed();entries.push({...e,nextVisitVersion:next.version});
   await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_updated',entityType:next.itemType,entityId:next.id,metadata:{moduleSlug:slug,from:'booked',status:'booked',version:next.version,source:'exact_unlinked_visit_assignment'}});
  }
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'recorded',title:'Private exact unlinked appointment assignment',createdByUserId:a,data:stored.parse({date:p.date,commandId:p.commandId,qualificationId:p.qualificationId,qualificationVersion:p.qualificationVersion,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await receipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
