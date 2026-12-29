import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../schema.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',proposalKind='industry_v1:private_owner_summary_revision',decisionKind='industry_v1:private_owner_summary_revision_decision';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const pin=z.object({visitId:id,visitVersion:version}).strict(),query=pin.extend({visitVersion:z.coerce.number().int().min(1).max(2147483646)}).strict();
const ownerText=z.string().trim().min(1).max(1000).refine(s=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s));
const submit=pin.extend({action:z.literal('propose'),sourceDigest:digest,summary:ownerText,confirmed:z.literal(true)}).strict();
const decide=pin.extend({action:z.literal('decide'),proposalId:id,proposalDigest:digest,outcome:z.enum(['approved','declined']),confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[submit,decide]);
const stamp=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const proposalSchema=pin.extend({sourceDigest:digest,summary:ownerText,proposalDigest:digest,recordedAt:stamp,membershipId:id,qualificationId:id,qualificationVersion:version}).strict();
const decisionSchema=pin.extend({proposalId:id,proposalDigest:digest,recordedAt:stamp}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;type Pin=z.infer<typeof pin>;
type Actor={tenantId:string;userId:string;manager:boolean};
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact visit summary revision or authorization is unavailable.');
const changed=()=>new Refusal(409,'The exact original report, revision or authority changed. Review current evidence again.');
const date=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
async function now(tx:Tx){const r=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);return stamp.parse(r.rows[0]?.at);}
async function source(tx:Tx,t:string,p:Pin){
 const [visit]=await tx.select().from(items).where(and(scope(t,'industry_v1:service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion),eq(items.status,'completed'))).limit(1).for('share');
 if(!visit||!id.safeParse(visit.data.actualCompletionWorkerId).success||!id.safeParse(visit.data.workerQualificationId).success||!stamp.safeParse(visit.data.actualCompletedAt).success||
  !id.safeParse(visit.data.petId).success||!date(visit.data.date)||!ownerText.safeParse(visit.data.ownerSummary).success||!['as_planned','adapted','ended_early'].includes(String(visit.data.careOutcome)))throw missing();
 const [pet]=await tx.select().from(items).where(and(scope(t,'industry_v1:pet_profile'),eq(items.id,String(visit.data.petId)),eq(items.status,'active'))).limit(1).for('share');
 const [house]=pet?await tx.select().from(items).where(and(scope(t,'industry_v1:household'),eq(items.id,String(pet.data.householdId)),eq(items.status,'active'))).limit(1).for('share'):[];
 if(!pet||!house||!pet.title.trim()||pet.title.length>160)throw missing();
 const original=ownerText.parse(visit.data.ownerSummary),worker=String(visit.data.actualCompletionWorkerId);
 const sourceDigest=hash(['owner-summary-revision-v1',t,p.visitId,p.visitVersion,pet.id,pet.version,house.id,house.version,visit.data.date,visit.data.careOutcome,original,worker,visit.data.workerQualificationId,visit.data.actualCompletedAt]);
 return {visit,pet,house,original,worker,sourceDigest};
}
async function currentWorker(tx:Tx,t:string,s:Awaited<ReturnType<typeof source>>){
 const [q]=await tx.select().from(items).where(and(scope(t,'industry_v1:worker_qualification'),eq(items.id,String(s.visit.data.workerQualificationId)),eq(items.status,'qualified'))).limit(1).for('share');
 const today=(await now(tx)).slice(0,10),day=String(s.visit.data.date);
 if(!q||q.data.workerId!==s.worker||!date(q.data.effectiveFrom)||!date(q.data.validThrough)||q.data.effectiveFrom>day||q.data.validThrough<day||q.data.validThrough<today||q.data.effectiveFrom>today) return null;
 const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${s.worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
 await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${s.worker} and mod.slug=${slug} for share of a`);
 const access=await resolveTenantModuleAccess(s.worker,t,slug);
 if(m.rows.length!==1||access.viaPlatformRole||!access.hasAccess||!['manager','user'].includes(access.accessLevel)||!await activePetWorker(tx,t,{id:s.worker}))return null;
 return {qualificationId:q.id,qualificationVersion:q.version,membershipId:m.rows[0].id};
}
async function evidence(tx:Tx,t:string,s:Awaited<ReturnType<typeof source>>){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[proposalKind,decisionKind]),sql`${items.data}->>'visitId'=${s.visit.id}`)).limit(3).for('share');
 const ps=rows.filter(r=>r.itemType===proposalKind),ds=rows.filter(r=>r.itemType===decisionKind);
 if(ps.length>1||ds.length>1||rows.some(r=>r.deletedAt||r.version!==1||r.data.visitVersion!==s.visit.version))throw changed();
 const p=ps[0],d=ds[0];if(!p){if(d)throw changed();return {proposal:null,decision:null};}
 const parsed=proposalSchema.safeParse(p.data);if(!parsed.success||p.status!=='recorded'||p.createdByUserId!==s.worker||parsed.data.sourceDigest!==s.sourceDigest||
  parsed.data.summary===s.original||parsed.data.qualificationId!==s.visit.data.workerQualificationId||parsed.data.recordedAt<String(s.visit.data.actualCompletedAt)||
  parsed.data.proposalDigest!==hash([s.sourceDigest,parsed.data.summary,p.createdByUserId,parsed.data.membershipId,parsed.data.qualificationId,parsed.data.qualificationVersion]))throw changed();
 const proposal={id:p.id,row:p,data:parsed.data};
 if(!d)return {proposal,decision:null};
 const decision=decisionSchema.safeParse(d.data);
 if(!decision.success||!id.safeParse(d.createdByUserId).success||d.createdByUserId===p.createdByUserId||!['approved','declined'].includes(d.status)||
  decision.data.proposalId!==p.id||decision.data.proposalDigest!==proposal.data.proposalDigest||decision.data.recordedAt<proposal.data.recordedAt)throw changed();
 return {proposal,decision:{id:d.id,row:d,data:decision.data}};
}
export async function approvedPetSummaryRevision(tx:Tx,t:string,p:Pin){
 const s=await source(tx,t,p),e=await evidence(tx,t,s);
 if(!e.proposal||!e.decision||e.decision.row.status!=='approved')return null;
 return {proposalId:e.proposal.id,decisionId:e.decision.id,proposalDigest:e.proposal.data.proposalDigest,decisionAt:e.decision.data.recordedAt,
  content:{date:String(s.visit.data.date),petName:s.pet.title,summary:e.proposal.data.summary}};
}
export function registerPetSummaryRevision(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const options={preHandler:guards,bodyLimit:8192,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||
   !r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id,manager:canManage(request)};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Use explicit owner-safe text and exact revision confirmation.'}):reply.code(503).send({error:'Summary revision unavailable. Reopen before retrying.'});}
 async function run(tx:Tx,a:Actor,p:Pin|z.infer<typeof command>){
  await lock(tx,a.tenantId);const s=await source(tx,a.tenantId,p),worker=await currentWorker(tx,a.tenantId,s),isWorker=!!worker&&a.userId===s.worker;
  if(a.manager)await verifyCurrentManager(tx,a.tenantId,a.userId);else if(!isWorker)throw missing();
  const e=await evidence(tx,a.tenantId,s);
  const matchesWorker=!!worker&&!!e.proposal&&worker.qualificationId===e.proposal.data.qualificationId&&worker.qualificationVersion===e.proposal.data.qualificationVersion&&worker.membershipId===e.proposal.data.membershipId;
  const view=async()=>{const x=await evidence(tx,a.tenantId,s);return {tenantId:a.tenantId,visitId:s.visit.id,visitVersion:s.visit.version,sourceDigest:s.sourceDigest,
   original:{date:String(s.visit.data.date),petName:s.pet.title,summary:s.original},state:x.decision?.row.status??(x.proposal?'pending':'none'),
   canPropose:isWorker&&!x.proposal,canApprove:a.manager&&a.userId!==s.worker&&!!x.proposal&&!x.decision&&!!worker&&worker.membershipId===x.proposal.data.membershipId&&worker.qualificationVersion===x.proposal.data.qualificationVersion,
   canDecline:a.manager&&a.userId!==s.worker&&!!x.proposal&&!x.decision,
   proposal:x.proposal?{id:x.proposal.id,summary:x.proposal.data.summary,digest:x.proposal.data.proposalDigest,recordedAt:x.proposal.data.recordedAt}:null,
   decision:x.decision?{id:x.decision.id,recordedAt:x.decision.data.recordedAt}:null};};
  if(!('action' in p))return {status:200,body:await view()};
  if(p.action==='propose'){
   if(!isWorker||!worker||p.sourceDigest!==s.sourceDigest||p.summary===s.original)throw changed();
   if(e.proposal){if(e.proposal.data.summary!==p.summary||!matchesWorker)throw changed();return {status:200,body:await view()};}
   const recordedAt=await now(tx),proposalDigest=hash([s.sourceDigest,p.summary,a.userId,worker.membershipId,worker.qualificationId,worker.qualificationVersion]);
   const [r]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:proposalKind,title:'Private proposed owner summary correction',status:'recorded',
    data:{visitId:s.visit.id,visitVersion:s.visit.version,sourceDigest:s.sourceDigest,summary:p.summary,proposalDigest,recordedAt,...worker}}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_owner_summary_revision_proposed',entityType:proposalKind,entityId:r.id,metadata:{moduleSlug:slug,visitId:s.visit.id}});
   return {status:201,body:await view()};
  }
  if(!a.manager||a.userId===s.worker||!e.proposal||p.proposalId!==e.proposal.id||p.proposalDigest!==e.proposal.data.proposalDigest)throw missing();
  if(e.decision){if(e.decision.row.status!==p.outcome)throw changed();return {status:200,body:await view()};}
  if(p.outcome==='approved'&&!matchesWorker)throw changed();
  const recordedAt=await now(tx),[r]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:decisionKind,title:'Independent owner summary correction decision',status:p.outcome,
   data:{visitId:s.visit.id,visitVersion:s.visit.version,proposalId:e.proposal.id,proposalDigest:e.proposal.data.proposalDigest,recordedAt}}).returning();
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_owner_summary_revision_decided',entityType:decisionKind,entityId:r.id,metadata:{moduleSlug:slug,visitId:s.visit.id,outcome:p.outcome}});
  return {status:201,body:await view()};
 }
 app.get(path,options,async(req,reply)=>{try{const a=actor(req),p=query.parse(req.query),r=await db.transaction(tx=>run(tx,a,p));return reply.code(r.status).send(r.body);}catch(e){return fail(reply,e);}});
 app.post(path,options,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body),r=await db.transaction(tx=>run(tx,a,p));return reply.code(r.status).send(r.body);}catch(e){return fail(reply,e);}});
}
