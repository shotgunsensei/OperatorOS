import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {validCoverageDate} from '../lib/industry/pet-worker-coverage.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='private_coverage_backup_cohort',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),date=z.string().refine(validCoverageDate);
const pin=z.object({incidentId:id,incidentVersion:ver,visitId:id,visitVersion:ver}).strict();
const cmd=z.object({date,commandId:id,qualificationId:id,qualificationVersion:ver,selection:z.array(pin).min(2).max(12),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.selection.map(x=>x.incidentId)).size===p.selection.length&&new Set(p.selection.map(x=>x.visitId)).size===p.selection.length);
const entry=pin.extend({nextIncidentVersion:ver,nextVisitVersion:ver}).strict();
const stored=z.object({date,commandId:id,qualificationId:id,qualificationVersion:ver,entriesJson:z.string().max(4000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact coverage reassignment or manager authorization unavailable.'),changed=()=>new Refusal(409,'Selected incidents or qualified backup changed or conflict; no cohort was reassigned.');
export function registerPetCoverageBackupCohort(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:8192,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest){const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {t:c.tenantId,a:r.user.id};}
 async function receipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof cmd>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=stored.safeParse(r.data);if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success||expected&&(expected.date!==p.data.date||expected.qualificationId!==p.data.qualificationId||expected.qualificationVersion!==p.data.qualificationVersion))throw changed();
  const entries=z.array(entry).min(2).max(12).parse(JSON.parse(p.data.entriesJson));if(new Set(entries.map(x=>x.visitId)).size!==entries.length||new Set(entries.map(x=>x.incidentId)).size!==entries.length||entries.some(x=>x.nextIncidentVersion!==x.incidentVersion+1||x.nextVisitVersion!==x.visitVersion+1)||expected&&(expected.selection.length!==entries.length||expected.selection.some((x,i)=>x.visitId!==entries[i].visitId||x.visitVersion!==entries[i].visitVersion||x.incidentId!==entries[i].incidentId||x.incidentVersion!==entries[i].incidentVersion)))throw changed();
  for(const e of entries){const [actual]=await tx.select().from(items).where(and(scope(t,'visit_dispatch'),eq(items.id,e.incidentId),eq(items.version,e.nextIncidentVersion),eq(items.status,'reassigned'))).limit(1).for('share');if(!actual||actual.data.visitId!==e.visitId||actual.data.originalBookingVersion!==e.visitVersion||actual.data.reassignedBookingVersion!==e.nextVisitVersion||actual.data.visitDate!==p.data.date||actual.data.replacementQualificationId!==p.data.qualificationId)throw changed();}
  const {entriesJson:_,...rest}=p.data;return {id:r.id,...rest,entries};
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose 2–12 exact same-day incidents and a current qualified backup.'}):reply.code(409).send({error:'Exact coverage reassignment unavailable; check the original receipt.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await receipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const {t,a}=actor(req),p=cmd.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const prior=await receipt(tx,t,a,p.commandId,p);if(prior)return {tenantId:t,receipt:prior};
  const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,p.qualificationId),eq(items.version,p.qualificationVersion),eq(items.status,'qualified'))).limit(1).for('share');
  if(!q||typeof q.data.workerId!=='string')throw changed();const entries:z.infer<typeof entry>[]=[];
  for(const e of p.selection){
   const [incident]=await tx.select().from(items).where(and(scope(t,'visit_dispatch'),eq(items.id,e.incidentId),eq(items.version,e.incidentVersion),eq(items.status,'open'))).limit(1).for('update');
   const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,e.visitId),eq(items.version,e.visitVersion),eq(items.status,'booked'))).limit(1).for('share');
   if(!incident||!visit||incident.data.visitId!==visit.id||incident.data.originalBookingVersion!==visit.version||incident.data.visitDate!==p.date||visit.data.date!==p.date||visit.data.workerQualificationId!==incident.data.originalQualificationId||q.data.workerId===incident.data.originalWorkerId||(visit.data.packageId??null)!==null||visit.data.visitSeriesId!==undefined||visit.data.applyRequestReviewId!==undefined)throw changed();
   const data=petContract.visit_dispatch.parse({...incident.data,resolutionNote:'Manager verified same-day backup coverage',replacementQualificationId:q.id});
   await guard(tx,t,a,{status:'reassigned',data},incident);
   if(data.reassignedBookingVersion!==visit.version+1||data.replacementWorkerId!==q.data.workerId||data.replacementQualificationId!==q.id)throw changed();
   const [next]=await tx.update(items).set({status:'reassigned',data,version:incident.version+1,updatedAt:new Date()}).where(and(scope(t,'visit_dispatch'),eq(items.id,incident.id),eq(items.version,incident.version),eq(items.status,'open'))).returning();
   if(!next)throw changed();entries.push({...e,nextIncidentVersion:next.version,nextVisitVersion:visit.version+1});
   await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_updated',entityType:next.itemType,entityId:next.id,metadata:{moduleSlug:slug,from:'open',status:'reassigned',version:next.version,source:'exact_backup_coverage_cohort'}});
  }
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'recorded',title:'Private exact backup coverage cohort',createdByUserId:a,data:stored.parse({date:p.date,commandId:p.commandId,qualificationId:p.qualificationId,qualificationVersion:p.qualificationVersion,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await receipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
