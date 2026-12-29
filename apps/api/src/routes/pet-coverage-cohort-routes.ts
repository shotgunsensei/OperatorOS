import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {validCoverageDate} from '../lib/industry/pet-worker-coverage.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='private_worker_coverage_cohort',id=z.string().uuid(),version=z.number().int().positive().max(2147483646),date=z.string().refine(validCoverageDate);
const pin=z.object({visitId:id,visitVersion:version,proof:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const command=z.object({date,commandId:id,selection:z.array(pin).min(2).max(12),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.selection.map(x=>x.visitId)).size===p.selection.length);
const entry=pin.extend({incidentId:id}).strict();
const stored=z.object({date,commandId:id,entriesJson:z.string().max(3000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Data=Record<string,string|number|boolean|null>;type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact worker coverage cohort or manager authorization unavailable.'),changed=()=>new Refusal(409,'Selected worker coverage exceptions changed; no new cohort was opened.');
export function registerPetCoverageCohort(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:8192,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest){const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {t:c.tenantId,a:r.user.id};}
 async function receipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof command>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=stored.safeParse(r.data);
  if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success)throw changed();
  const entries=z.array(entry).min(2).max(12).parse(JSON.parse(p.data.entriesJson));if(new Set(entries.map(x=>x.visitId)).size!==entries.length||new Set(entries.map(x=>x.incidentId)).size!==entries.length||expected&&(expected.date!==p.data.date||expected.selection.length!==entries.length||expected.selection.some((x,i)=>x.visitId!==entries[i].visitId||x.visitVersion!==entries[i].visitVersion||x.proof!==entries[i].proof)))throw changed();
  for(const e of entries){const [actual]=await tx.select().from(items).where(and(scope(t,'visit_dispatch'),eq(items.id,e.incidentId))).limit(1).for('share');if(!actual||actual.createdByUserId!==a||actual.data.visitId!==e.visitId||actual.data.originalBookingVersion!==e.visitVersion||actual.data.visitDate!==p.data.date||actual.data.incident!=='coverage_gap')throw changed();}
  return {id:r.id,date:p.data.date,commandId:p.data.commandId,recordedAt:p.data.recordedAt,entries};
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose 2–12 distinct verified coverage exceptions.'}):reply.code(409).send({error:'Exact coverage batch unavailable; check the original receipt.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await receipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const {t,a}=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const prior=await receipt(tx,t,a,p.commandId,p);if(prior)return {tenantId:t,receipt:prior};
  const entries:z.infer<typeof entry>[]=[];
  for(const e of p.selection){const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,e.visitId),eq(items.version,e.visitVersion),eq(items.status,'booked'))).limit(1).for('share');if(!visit||visit.data.date!==p.date)throw changed();
   const data=petContract.visit_dispatch.parse({visitId:e.visitId,incident:'coverage_gap',incidentNote:'Verified coverage review',coverageProof:e.proof});
   await guard(tx,t,a,{status:'open',data});
   if(data.originalBookingVersion!==e.visitVersion||data.visitDate!==p.date||data.visitId!==e.visitId)throw changed();
   const [saved]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:visit_dispatch',status:'open',title:'Visit dispatch incident',createdByUserId:a,data}).returning();
   if(!saved||saved.version!==1)throw changed();entries.push({...e,incidentId:saved.id});
   await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_created',entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,status:'open',source:'exact_worker_coverage_cohort'}});
  }
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'recorded',title:'Private worker coverage cohort',createdByUserId:a,data:stored.parse({date:p.date,commandId:p.commandId,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await receipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
