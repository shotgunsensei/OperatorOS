import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {hitsTrainingTarget} from '../lib/industry/pet-training-progress.js';
import {canonicalPetHomeworkVideo} from '../lib/industry/pet-homework-policy.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',kind='industry_v1:private_training_followup_plan',ackKind='industry_v1:private_training_followup_ack';
const id=z.string().uuid(),v=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const visitKey=z.object({visitId:id,visitVersion:v}).strict(),query=visitKey.extend({visitVersion:z.coerce.number().int().min(1).max(2147483646)}).strict();
const selection=visitKey.extend({goalId:id,goalVersion:v,action:z.enum(['baseline_measurement','repeat_goal','refine_practice','prepare_achievement_review']),homeworkId:id.nullable(),homeworkVersion:v.nullable()}).strict();
const commit=selection.extend({requestId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const ack=visitKey.extend({planId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const returnReason=z.enum(['practice_material_unavailable','goal_needs_clarification','assignment_needs_review']);
const returnInput=ack.extend({reason:returnReason}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;type Selection=z.infer<typeof selection>;type Actor={tenantId:string;userId:string;manager:boolean};
const date=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const instant=(s:unknown):s is string=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const str=(s:unknown,n:number):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=n;
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scope=(tenant:string,kind:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact training follow-up or authorization not found.');
const changed=()=>new Refusal(409,'Training visit, goal, reviewed measurement, practice, staff or prior plan changed. Review the current plan again.');
async function native(tx:Tx,tenant:string,kind:string,rowId:string){
 const [row]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:'+kind),eq(items.id,rowId))).limit(1).for('share');
 if(!row)throw missing();return row;
}
async function assigned(tx:Tx,a:Actor,p:z.infer<typeof visitKey>,arrived=false){
 const visit=await native(tx,a.tenantId,'service_booking',p.visitId);
 if(visit.version!==p.visitVersion||visit.status!==(arrived?'arrived':'booked')||visit.data.serviceType!=='training'||!date(visit.data.date)||!id.safeParse(visit.data.petId).success||!id.safeParse(visit.data.workerQualificationId).success)throw missing();
 const pet=await native(tx,a.tenantId,'pet_profile',String(visit.data.petId));
 if(pet.status!=='active'||!id.safeParse(pet.data.householdId).success)throw missing();
 const house=await native(tx,a.tenantId,'household',String(pet.data.householdId));
 const qualification=await native(tx,a.tenantId,'worker_qualification',String(visit.data.workerQualificationId));
 const worker=qualification.data.workerId;
 const clock=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`);
 const today=clock.rows[0]?.today;
 if(arrived&&(!instant(visit.data.actualArrivedAt)||visit.data.actualArrivalWorkerId!==worker||visit.version<2)||house.status!=='active'||!date(today)||visit.data.date<today||qualification.status!=='qualified'||!id.safeParse(worker).success||
  !date(qualification.data.effectiveFrom)||!date(qualification.data.validThrough)||qualification.data.effectiveFrom>today||qualification.data.validThrough<visit.data.date||
  !await activePetWorker(tx,a.tenantId,{id:String(worker)}))throw missing();
 await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${a.tenantId} and a.user_id=${String(worker)} and mod.slug=${slug} for share of a`);
 const access=await resolveTenantModuleAccess(String(worker),a.tenantId,slug);
 // Lock the exact direct membership/access, excluding platform bypass and viewers.
 const proof=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${a.tenantId} and m.user_id=${String(worker)} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
 if(proof.rows.length!==1||access.viaPlatformRole||!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw missing();
 if(a.manager)await verifyCurrentManager(tx,a.tenantId,a.userId);else if(a.userId!==worker)throw missing();
 return {visit:arrived?{...visit,status:'booked',version:visit.version-1}:visit,pet,house,qualification,worker:String(worker),membershipId:proof.rows[0].id};
}
async function latest(tx:Tx,tenant:string,visitId:string){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'visitId'=${visitId}`)).limit(51).for('share');
 if(rows.length>50||rows.some(r=>r.deletedAt||r.status!=='recorded'||r.version!==1||!v.safeParse(r.data.revision).success)||new Set(rows.map(r=>r.data.revision)).size!==rows.length)throw changed();
 rows.sort((a,b)=>Number(b.data.revision)-Number(a.data.revision));return rows[0]??null;
}
async function build(tx:Tx,a:Actor,p:Selection,context:Awaited<ReturnType<typeof assigned>>){
 const {visit,pet,house,qualification,worker,membershipId}=context,goal=await native(tx,a.tenantId,'training_goal',p.goalId);
 if(goal.data.petId!==pet.id||goal.status!=='working'||goal.version!==p.goalVersion||!str(goal.data.goalLabel,100)||
  !Number.isInteger(goal.data.targetPercent)||Number(goal.data.targetPercent)<1||Number(goal.data.targetPercent)>100||
  !Number.isInteger(goal.data.minimumTrials)||Number(goal.data.minimumTrials)<1||Number(goal.data.minimumTrials)>100)throw changed();
 const target=Number(goal.data.targetPercent),minimum=Number(goal.data.minimumTrials);
 const measurements=await tx.select().from(items).where(and(scope(a.tenantId,'industry_v1:service_booking'),eq(items.status,'completed'),
  sql`${items.data}->>'trainingGoalId'=${goal.id}`)).limit(101).for('share');
 if(measurements.length>100)throw changed();
 const reviewed=measurements.filter(m=>m.data.petId===pet.id&&m.data.serviceType==='training'&&date(m.data.date)&&(m.data.date<String(visit.data.date)||m.data.date===visit.data.date&&String(m.data.startTime)<String(visit.data.startTime))&&
  instant(m.data.actualCompletedAt)&&m.data.goalLabelSnapshot===goal.data.goalLabel&&m.data.targetPercentSnapshot===target&&m.data.minimumTrialsSnapshot===minimum&&
  Number.isInteger(m.data.observedAttempts)&&Number(m.data.observedAttempts)>=1&&Number(m.data.observedAttempts)<=100&&
  Number.isInteger(m.data.observedSuccesses)&&Number(m.data.observedSuccesses)>=0&&Number(m.data.observedSuccesses)<=Number(m.data.observedAttempts))
  .map(m=>({id:m.id,version:m.version,date:String(m.data.date),successes:Number(m.data.observedSuccesses),attempts:Number(m.data.observedAttempts)}))
  .sort((x,y)=>x.date.localeCompare(y.date)||x.id.localeCompare(y.id));
 // A baseline is an explicit plan for a working goal with no completed measurement,
 // never a substitute for unverified/mismatched previous evidence.
 if(p.action==='baseline_measurement'?measurements.length!==0:
    !reviewed.length||p.action==='prepare_achievement_review'&&!reviewed.some(m=>hitsTrainingTarget(m.successes,m.attempts,target,minimum)))throw changed();
 if((p.homeworkId===null)!==(p.homeworkVersion===null)||p.action==='refine_practice'&&!p.homeworkId)throw changed();
 let homework:{id:string;version:number;edition:number;label:string;instructions:string;video:string}|null=null;
 if(p.homeworkId){
  const material=await native(tx,a.tenantId,'homework_edition',p.homeworkId);
  const d=material.data;
  const current=await tx.select().from(items).where(and(scope(a.tenantId,'industry_v1:homework_edition'),sql`${items.data}->>'topic'=${d.topic}`))
   .orderBy(sql`(${items.data}->>'revision')::int desc`).limit(2).for('share');
  if(material.version!==p.homeworkVersion||material.status!=='approved'||current[0]?.id!==material.id||current[1]?.data.revision===d.revision||
   !v.safeParse(d.revision).success||!str(d.label,100)||!str(d.instructions,2000)||typeof d.video!=='string'||canonicalPetHomeworkVideo(d.video)!==d.video)throw changed();
  homework={id:material.id,version:material.version,edition:Number(d.revision),label:d.label,instructions:d.instructions,video:d.video};
 }
 const content={visitId:visit.id,visitVersion:visit.version,visitDate:visit.data.date,petId:pet.id,petVersion:pet.version,petName:pet.title,
  householdId:house.id,householdVersion:house.version,goalId:goal.id,goalVersion:goal.version,goalLabel:goal.data.goalLabel,target,minimum,
  action:p.action,homework,measurements:reviewed,excluded:measurements.length-reviewed.length,
  successes:reviewed.reduce((n,m)=>n+m.successes,0),attempts:reviewed.reduce((n,m)=>n+m.attempts,0)};
 const sourceDigest=hash(['training-followup-v1',a.tenantId,worker,membershipId,qualification.id,qualification.version,content]);
 return {content,sourceDigest};
}
function saved(row:Item){
 const d=row.data;
 if(typeof d.contentJson!=='string'||typeof d.selectionJson!=='string'||!digest.safeParse(d.sourceDigest).success||!digest.safeParse(d.reviewDigest).success||
  !id.safeParse(d.requestId).success||!id.safeParse(d.worker).success||!id.safeParse(d.membershipId).success||!instant(d.recordedAt)||!id.safeParse(d.qualificationId).success||!v.safeParse(d.qualificationVersion).success||
  !id.safeParse(row.createdByUserId).success||row.status!=='recorded'||row.version!==1||row.deletedAt)throw changed();
 const parsed=selection.parse(JSON.parse(d.selectionJson)),content=JSON.parse(d.contentJson) as Awaited<ReturnType<typeof build>>['content'];
 if(d.sourceDigest!==hash(['training-followup-v1',row.tenantId,d.worker,d.membershipId,d.qualificationId,d.qualificationVersion,content])||content.visitId!==parsed.visitId||content.visitVersion!==parsed.visitVersion||content.goalId!==parsed.goalId||content.goalVersion!==parsed.goalVersion||
   content.action!==parsed.action||(content.homework?.id??null)!==parsed.homeworkId||(content.homework?.version??null)!==parsed.homeworkVersion)throw changed();
 return {parsed,content,sourceDigest:String(d.sourceDigest),reviewDigest:String(d.reviewDigest),requestId:String(d.requestId),recordedAt:String(d.recordedAt),revision:Number(d.revision)};
}
// Reopen only the exact originally approved and acknowledged plan after native
// check-in. The source digest is rebuilt with the original booked revision;
// check-in advances exactly once. No plan, goal or completion is mutated.
export async function currentArrivedTrainingPlan(tx:Tx,tenantId:string,userId:string,visitId:string,visitVersion:number){
 const a={tenantId,userId,manager:false},ctx=await assigned(tx,a,{visitId,visitVersion},true);
 const plan=await latest(tx,tenantId,visitId);if(!plan)return null;
 const s=saved(plan),fresh=await build(tx,a,s.parsed,ctx),arrivedAt=String(ctx.visit.data.actualArrivedAt);
 if(s.parsed.visitVersion+1!==visitVersion||s.sourceDigest!==fresh.sourceDigest||plan.data.worker!==ctx.worker||plan.data.membershipId!==ctx.membershipId||plan.data.qualificationId!==ctx.qualification.id||plan.data.qualificationVersion!==ctx.qualification.version||plan.createdByUserId===ctx.worker||s.recordedAt>arrivedAt)throw changed();
 const ack=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,ackKind),sql`${items.data}->>'planId'=${plan.id}`)).limit(2).for('share'),r=ack[0];
 if(ack.length!==1||r.deletedAt||r.version!==1||r.status!=='acknowledged'||r.createdByUserId!==ctx.worker||r.data.reviewDigest!==s.reviewDigest||r.data.membershipId!==ctx.membershipId||!instant(r.data.acknowledgedAt)||r.data.acknowledgedAt<s.recordedAt||r.data.acknowledgedAt>arrivedAt)throw changed();
 return {planId:plan.id,goalId:s.content.goalId,goalVersion:s.content.goalVersion,label:s.content.goalLabel,action:s.content.action,homework:s.content.homework?{label:s.content.homework.label,edition:s.content.homework.edition,instructions:s.content.homework.instructions}:null};
}
export function registerPetTrainingFollowup(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 const options={preHandler:guards,bodyLimit:8192,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!c||c.viaPlatformRole||c.status!=='active'||!['owner','admin','member'].includes(String(c.membershipRole))||
   !r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id,manager:canManage(request)};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check the exact booked training visit, goal, approved practice and confirmation.'}):reply.code(503).send({error:'Training follow-up unavailable; read back before retrying.'});}
 async function preview(tx:Tx,a:Actor,p:Selection){
  if(!a.manager)throw missing();const context=await assigned(tx,a,p),plan=await build(tx,a,p,context),prior=await latest(tx,a.tenantId,p.visitId);
  const responses=prior?await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,ackKind),sql`${items.data}->>'planId'=${prior.id}`)).limit(2).for('share'):[];
  if(responses.length>1||responses.some(r=>r.deletedAt||r.version!==1||!['acknowledged','returned'].includes(r.status)))throw changed();
  const priorResponse=responses[0]?.status==='returned'?returnReason.parse(responses[0].data.reason):null;
  const reviewDigest=hash(['training-review-v2',a.userId,plan.sourceDigest,prior?.id??null,prior?.data.revision??0,responses[0]?.id??null,priorResponse]);
  return {...plan,reviewDigest,revision:Number(prior?.data.revision??0)+1,priorResponse,context};
 }
 async function view(tx:Tx,a:Actor,row:Item,context:Awaited<ReturnType<typeof assigned>>){
  const s=saved(row),fresh=await build(tx,a,s.parsed,context);
  if(fresh.sourceDigest!==s.sourceDigest||row.data.worker!==context.worker||row.data.membershipId!==context.membershipId||row.data.qualificationId!==context.qualification.id||row.data.qualificationVersion!==context.qualification.version)throw changed();
  const all=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,ackKind),sql`${items.data}->>'planId'=${row.id}`)).limit(2);
  const ar=all[0];if(all.length>1||ar&&(ar.deletedAt||ar.version!==1||!['acknowledged','returned'].includes(ar.status)||ar.createdByUserId!==context.worker||ar.data.reviewDigest!==s.reviewDigest||ar.data.membershipId!==context.membershipId||(ar.status==='acknowledged'?!instant(ar.data.acknowledgedAt):!instant(ar.data.returnedAt)||!returnReason.safeParse(ar.data.reason).success)))throw changed();
  return {tenantId:a.tenantId,planId:row.id,requestId:s.requestId,reviewDigest:s.reviewDigest,revision:s.revision,recordedAt:s.recordedAt,
   content:s.content,acknowledgedAt:ar?.status==='acknowledged'?String(ar.data.acknowledgedAt):null,returned:ar?.status==='returned'?{at:String(ar.data.returnedAt),reason:returnReason.parse(ar.data.reason)}:null,canAcknowledge:!ar&&a.userId===context.worker};
 }

 const resultKind='industry_v1:private_training_followup_result',reviewKind='industry_v1:private_training_followup_result_review';
 const resultInput=visitKey.extend({action:z.literal('record'),planId:id,sourceDigest:digest,outcome:z.enum(['measured_planned_goal','adapted_session','not_performed']),confirmed:z.literal(true)}).strict();
 const reviewInput=visitKey.extend({action:z.literal('review'),planId:id,resultId:id,sourceDigest:digest,decision:z.enum(['record_reviewed','followup_required']),confirmed:z.literal(true)}).strict();
 const correctionKind='industry_v1:private_training_followup_result_correction',rereviewKind='industry_v1:private_training_followup_correction_review';
 const correctionReason=z.enum(['clarify_observation','correct_nonmeasurement_disposition','practice_adjustment_needed']);
 const nextAction=z.enum(['repeat_same_goal','adapt_practice','manager_observation_needed']);
 const correctionInput=visitKey.extend({action:z.literal('correct'),planId:id,resultId:id,reviewId:id,sourceDigest:digest,correctedOutcome:resultInput.shape.outcome,reason:correctionReason,nextAction,confirmed:z.literal(true)}).strict();
 const rereviewInput=visitKey.extend({action:z.literal('rereview'),planId:id,resultId:id,reviewId:id,correctionId:id,sourceDigest:digest,decision:reviewInput.shape.decision,confirmed:z.literal(true)}).strict();
 const outcomeInput=z.discriminatedUnion('action',[resultInput,reviewInput,correctionInput,rereviewInput]);
 const resultStored=visitKey.extend({planId:id,sourceDigest:digest,outcome:z.enum(['measured_planned_goal','adapted_session','not_performed']),recordedAt:z.string().datetime()}).strict();
 const reviewStored=visitKey.extend({planId:id,resultId:id,sourceDigest:digest,decision:z.enum(['record_reviewed','followup_required']),recordedAt:z.string().datetime()}).strict();
 const correctionStored=visitKey.extend({planId:id,resultId:id,reviewId:id,sourceDigest:digest,correctedOutcome:resultInput.shape.outcome,reason:correctionReason,nextAction,recordedAt:z.string().datetime()}).strict();
 const rereviewStored=visitKey.extend({planId:id,resultId:id,reviewId:id,correctionId:id,sourceDigest:digest,decision:reviewInput.shape.decision,recordedAt:z.string().datetime()}).strict();
 function validCorrection(c:{correctedOutcome:z.infer<typeof resultInput.shape.outcome>;reason:z.infer<typeof correctionReason>},record:z.infer<typeof resultStored>,measured:boolean){
  return (c.correctedOutcome==='measured_planned_goal')===measured&&
   (c.reason==='correct_nonmeasurement_disposition')===(c.correctedOutcome!==record.outcome);
 }
 async function completed(tx:Tx,a:Actor,p:z.infer<typeof visitKey>){
  const visit=await native(tx,a.tenantId,'service_booking',p.visitId);
  if(visit.status!=='completed'||visit.version!==p.visitVersion||visit.data.serviceType!=='training'||!date(visit.data.date)||!instant(visit.data.actualArrivedAt)||!instant(visit.data.actualCompletedAt)||
   visit.data.actualCompletedAt<visit.data.actualArrivedAt||!id.safeParse(visit.data.actualCompletionWorkerId).success||visit.data.actualArrivalWorkerId!==visit.data.actualCompletionWorkerId||
   !id.safeParse(visit.data.workerQualificationId).success)throw missing();
  const worker=String(visit.data.actualCompletionWorkerId),q=await native(tx,a.tenantId,'worker_qualification',String(visit.data.workerQualificationId));
  if(a.manager)await verifyCurrentManager(tx,a.tenantId,a.userId);else if(a.userId!==worker)throw missing();
  const clock=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`),today=clock.rows[0]?.today;
  const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${a.tenantId} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
  await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${a.tenantId} and a.user_id=${worker} and mod.slug=${slug} for share of a`);
  const access=await resolveTenantModuleAccess(worker,a.tenantId,slug);
  const eligible=date(today)&&q.status==='qualified'&&q.data.workerId===worker&&date(q.data.effectiveFrom)&&date(q.data.validThrough)&&q.data.effectiveFrom<=visit.data.date&&q.data.validThrough>=visit.data.date&&
   q.data.effectiveFrom<=today&&q.data.validThrough>=today&&m.rows.length===1&&access.hasAccess&&!access.viaPlatformRole&&['user','manager'].includes(access.accessLevel);
  if(!eligible)throw missing();
  const plan=await latest(tx,a.tenantId,visit.id);if(!plan)return null;
  const s=saved(plan),c=s.content;
  // The booked->arrived->completed pair is the only allowed native version advancement.
  if(s.parsed.visitVersion+2!==visit.version||c.visitDate!==visit.data.date||c.petId!==visit.data.petId||plan.data.worker!==worker||
   plan.data.membershipId!==m.rows[0].id||plan.data.qualificationId!==q.id||plan.data.qualificationVersion!==q.version||plan.createdByUserId===worker||s.recordedAt>visit.data.actualArrivedAt)throw changed();
  const acks=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,ackKind),sql`${items.data}->>'planId'=${plan.id}`)).limit(2).for('share');
  const ar=acks[0];if(acks.length!==1||ar.deletedAt||ar.version!==1||ar.status!=='acknowledged'||ar.createdByUserId!==worker||ar.data.reviewDigest!==s.reviewDigest||ar.data.membershipId!==m.rows[0].id||
   !instant(ar.data.acknowledgedAt)||ar.data.acknowledgedAt<s.recordedAt||ar.data.acknowledgedAt>visit.data.actualArrivedAt)throw changed();
  if(!str(c.goalLabel,100)||!Number.isInteger(c.target)||c.target<1||c.target>100||!Number.isInteger(c.minimum)||c.minimum<1||c.minimum>100)throw changed();
  const measure=visit.data.trainingGoalId===c.goalId&&visit.data.goalLabelSnapshot===c.goalLabel&&visit.data.targetPercentSnapshot===c.target&&visit.data.minimumTrialsSnapshot===c.minimum&&
   Number.isInteger(visit.data.observedAttempts)&&Number(visit.data.observedAttempts)>=1&&Number(visit.data.observedAttempts)<=100&&Number.isInteger(visit.data.observedSuccesses)&&
   Number(visit.data.observedSuccesses)>=0&&Number(visit.data.observedSuccesses)<=Number(visit.data.observedAttempts)?
   {attempts:Number(visit.data.observedAttempts),successes:Number(visit.data.observedSuccesses)}:null;
  const sourceDigest=hash(['pet-training-result-v1',a.tenantId,visit.id,visit.version,plan.id,s.sourceDigest,s.reviewDigest,ar.id,worker,m.rows[0].id,q.id,q.version,visit.data.actualArrivedAt,visit.data.actualCompletedAt,
   c.goalId,c.goalVersion,c.goalLabel,c.target,c.minimum,measure]);
  return {visit,worker,plan,s,ar,measure,sourceDigest};
 }
 async function outcome(tx:Tx,a:Actor,p:z.infer<typeof visitKey>|z.infer<typeof outcomeInput>):Promise<{status:number;body:unknown}>{
  await lock(tx,a.tenantId);const ctx=await completed(tx,a,p);
  if(!ctx){if('action' in p)throw missing();return {status:200,body:{tenantId:a.tenantId,state:'no_plan'}};}
  const {visit,worker,plan,s,measure,sourceDigest}=ctx;
  const results=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),sql`${items.itemType} in (${resultKind},${reviewKind}) and ${items.data}->>'visitId'=${visit.id}`)).limit(3).for('share');
  const rr=results.find(r=>r.itemType===resultKind),mr=results.find(r=>r.itemType===reviewKind);
  if(results.length>2||results.filter(r=>r.itemType===resultKind).length>1||results.filter(r=>r.itemType===reviewKind).length>1||mr&&!rr)throw changed();
  const record=rr?resultStored.parse(rr.data):null,review=mr?reviewStored.parse(mr.data):null;
  if(rr&&(!record||rr.deletedAt||rr.version!==1||rr.status!=='recorded'||rr.createdByUserId!==worker||record.visitVersion!==visit.version||record.planId!==plan.id||record.sourceDigest!==sourceDigest||record.recordedAt<String(visit.data.actualCompletedAt)||
   (record.outcome==='measured_planned_goal')!==!!measure)||mr&&(!record||!review||mr.deletedAt||mr.version!==1||mr.status!=='recorded'||mr.createdByUserId===worker||review.resultId!==rr?.id||review.visitVersion!==visit.version||review.planId!==plan.id||review.sourceDigest!==sourceDigest||review.recordedAt<record.recordedAt))throw changed();
  const additions=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),sql`${items.itemType} in (${correctionKind},${rereviewKind}) and ${items.data}->>'visitId'=${visit.id}`)).limit(3).for('share');
  const cr=additions.find(r=>r.itemType===correctionKind),fr=additions.find(r=>r.itemType===rereviewKind);
  if(additions.length>2||additions.filter(r=>r.itemType===correctionKind).length>1||additions.filter(r=>r.itemType===rereviewKind).length>1||fr&&!cr)throw changed();
  const correction=cr?correctionStored.parse(cr.data):null,finalReview=fr?rereviewStored.parse(fr.data):null;
  if(cr&&(!correction||!rr||!record||!mr||!review||review.decision!=='followup_required'||cr.deletedAt||cr.version!==1||cr.status!=='recorded'||cr.createdByUserId!==worker||
   correction.visitVersion!==visit.version||correction.planId!==plan.id||correction.resultId!==rr.id||correction.reviewId!==mr.id||correction.sourceDigest!==sourceDigest||
   correction.recordedAt<review.recordedAt||!validCorrection(correction,record,!!measure))||
   fr&&(!finalReview||!correction||fr.deletedAt||fr.version!==1||fr.status!=='recorded'||!id.safeParse(fr.createdByUserId).success||fr.createdByUserId===worker||
   finalReview.visitVersion!==visit.version||finalReview.planId!==plan.id||finalReview.resultId!==rr?.id||finalReview.reviewId!==mr?.id||finalReview.correctionId!==cr?.id||
   finalReview.sourceDigest!==sourceDigest||finalReview.recordedAt<correction.recordedAt))throw changed();
  const pack=()=>({tenantId:a.tenantId,state:review?'reviewed':record?'awaiting_manager':'awaiting_worker',visitId:visit.id,visitVersion:visit.version,date:visit.data.date,
   planId:plan.id,sourceDigest,goalLabel:s.content.goalLabel,target:s.content.target,minimum:s.content.minimum,planAction:s.content.action,
   previousSuccesses:s.content.successes,previousAttempts:s.content.attempts,measurement:measure,result:record?{id:rr!.id,outcome:record.outcome,recordedAt:record.recordedAt}:null,
   review:review?{id:mr!.id,decision:review.decision,recordedAt:review.recordedAt}:null,canRecord:a.userId===worker&&!record,canReview:a.manager&&a.userId!==worker&&!!record&&!review,
   correction:correction?{id:cr!.id,correctedOutcome:correction.correctedOutcome,reason:correction.reason,nextAction:correction.nextAction,recordedAt:correction.recordedAt}:null,
   finalReview:finalReview?{id:fr!.id,decision:finalReview.decision,recordedAt:finalReview.recordedAt}:null,
   canCorrect:a.userId===worker&&review?.decision==='followup_required'&&!correction,canRereview:a.manager&&a.userId!==worker&&!!correction&&!finalReview});
  if(!('action' in p))return {status:200,body:pack()};
  if(p.planId!==plan.id||p.sourceDigest!==sourceDigest)throw changed();
  if(p.action==='record'){
   if(a.userId!==worker||(p.outcome==='measured_planned_goal')!==!!measure)throw missing();
   if(record){if(p.outcome!==record.outcome)throw changed();return {status:200,body:pack()};}
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:resultKind,status:'recorded',title:'Private completed training plan result',createdByUserId:a.userId,
    data:resultStored.parse({visitId:visit.id,visitVersion:visit.version,planId:plan.id,sourceDigest,outcome:p.outcome,recordedAt:new Date().toISOString()})});
   return {status:201,body:await readOutcome(tx,a,p)};
  }
  if(p.action==='correct'){
   if(a.userId!==worker||!rr||!record||!mr||!review||review.decision!=='followup_required'||p.resultId!==rr.id||p.reviewId!==mr.id||!validCorrection(p,record,!!measure))throw missing();
   if(correction){if(correction.correctedOutcome!==p.correctedOutcome||correction.reason!==p.reason||correction.nextAction!==p.nextAction)throw changed();return {status:200,body:pack()};}
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:correctionKind,status:'recorded',title:'Private worker training result correction',createdByUserId:a.userId,
    data:correctionStored.parse({visitId:visit.id,visitVersion:visit.version,planId:plan.id,resultId:rr.id,reviewId:mr.id,sourceDigest,correctedOutcome:p.correctedOutcome,reason:p.reason,nextAction:p.nextAction,recordedAt:new Date().toISOString()})});
   return {status:201,body:await readOutcome(tx,a,p)};
  }
  if(p.action==='rereview'){
   if(!a.manager||a.userId===worker||!rr||!mr||!cr||!correction||p.resultId!==rr.id||p.reviewId!==mr.id||p.correctionId!==cr.id)throw missing();
   if(finalReview){if(finalReview.decision!==p.decision||fr?.createdByUserId!==a.userId)throw changed();return {status:200,body:pack()};}
   const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:rereviewKind,status:'recorded',title:'Independent corrected training result review',createdByUserId:a.userId,
    data:rereviewStored.parse({visitId:visit.id,visitVersion:visit.version,planId:plan.id,resultId:rr.id,reviewId:mr.id,correctionId:cr.id,sourceDigest,decision:p.decision,recordedAt:new Date().toISOString()})}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_training_result_correction_reviewed',entityType:rereviewKind,entityId:r.id,metadata:{moduleSlug:slug,visitId:visit.id,decision:p.decision}});
   return {status:201,body:await readOutcome(tx,a,p)};
  }
  if(!a.manager||a.userId===worker||!rr||p.resultId!==rr.id)throw missing();
  if(review){if(review.decision!==p.decision||mr?.createdByUserId!==a.userId)throw changed();return {status:200,body:pack()};}
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:reviewKind,status:'recorded',title:'Independent training result review',createdByUserId:a.userId,
   data:reviewStored.parse({visitId:visit.id,visitVersion:visit.version,planId:plan.id,resultId:rr.id,sourceDigest,decision:p.decision,recordedAt:new Date().toISOString()})});
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_training_plan_result_reviewed',entityType:reviewKind,entityId:rr.id,metadata:{moduleSlug:slug,visitId:visit.id,decision:p.decision}});
  return {status:201,body:await readOutcome(tx,a,p)};
 }
 async function readOutcome(tx:Tx,a:Actor,p:z.infer<typeof visitKey>):Promise<unknown>{
  // Re-reading in this same transaction uses the ordinary result validation path and only exact native identifiers.
  return (await outcome(tx,a,{visitId:p.visitId,visitVersion:p.visitVersion})).body;
 }
 app.get(path+'/outcome',options,async(req,reply)=>{try{const a=actor(req),p=query.parse(req.query),r=await db.transaction(tx=>outcome(tx,a,p));return reply.code(r.status).send(r.body);}catch(e){return fail(reply,e);}});
 app.post(path+'/outcome',options,async(req,reply)=>{try{const a=actor(req),p=outcomeInput.parse(req.body),r=await db.transaction(tx=>outcome(tx,a,p));return reply.code(r.status).send(r.body);}catch(e){return fail(reply,e);}});
 app.post(path+'/preview',options,async(req,reply)=>{try{const a=actor(req),p=selection.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const {context:_context,...r}=await preview(tx,a,p);void _context;return {tenantId:a.tenantId,...r};});}catch(e){return fail(reply,e);}});
 app.post(path+'/record',options,async(req,reply)=>{try{const a=actor(req),p=commit.parse(req.body);if(!a.manager)throw missing();
  const result=await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   const {requestId,reviewDigest,confirmed,...source}=p;void confirmed;
   const prior=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
   if(prior.length){const s=saved(prior[0]);if(prior.length!==1||prior[0].createdByUserId!==a.userId||s.reviewDigest!==reviewDigest||hash(s.parsed)!==hash(source))throw changed();return {state:'recorded',planId:prior[0].id,requestId,reviewDigest,replayed:true};}
   const exact=await preview(tx,a,source);if(exact.reviewDigest!==reviewDigest)throw changed();
   const {context,content,sourceDigest,revision}=exact,clock=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:kind,title:'Private reviewed next training visit plan',status:'recorded',
    data:{visitId:source.visitId,revision,requestId,reviewDigest,sourceDigest,recordedAt:clock.rows[0].at,worker:context.worker,membershipId:context.membershipId,qualificationId:context.qualification.id,qualificationVersion:context.qualification.version,selectionJson:JSON.stringify(source),contentJson:JSON.stringify(content)}}).returning({id:items.id});
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_training_followup_recorded',entityType:kind,entityId:row.id,metadata:{moduleSlug:slug,visitId:source.visitId,revision}});
   return {state:'recorded',planId:row.id,requestId,reviewDigest,replayed:false};
  });return reply.code(result.replayed?200:201).send({tenantId:a.tenantId,...result});
 }catch(e){return fail(reply,e);}});
 app.get(path,options,async(req,reply)=>{try{const a=actor(req),p=query.parse(req.query);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);const ctx=await assigned(tx,a,p),row=await latest(tx,a.tenantId,p.visitId);if(!row)return {tenantId:a.tenantId,state:'none'};return view(tx,a,row,ctx);});
 }catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({requestId:id}).strict().parse(req.query);if(!a.manager)throw missing();
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(2);
   if(rows.length!==1||rows[0].createdByUserId!==a.userId)throw missing();const s=saved(rows[0]);return {tenantId:a.tenantId,state:'recorded',planId:rows[0].id,requestId:s.requestId,reviewDigest:s.reviewDigest,revision:s.revision,recordedAt:s.recordedAt,content:s.content};});
 }catch(e){return fail(reply,e);}});
 app.post(path+'/return',options,async(req,reply)=>{try{const a=actor(req),p=returnInput.parse(req.body);
  const result=await db.transaction(async tx=>{await lock(tx,a.tenantId);const context=await assigned(tx,a,p),row=await latest(tx,a.tenantId,p.visitId);
   if(!row||row.id!==p.planId||a.userId!==context.worker)throw missing();const current=await view(tx,a,row,context);
   if(current.reviewDigest!==p.reviewDigest)throw changed();
   if(current.returned){if(current.returned.reason!==p.reason)throw changed();return {status:200,body:current};}
   if(!current.canAcknowledge||current.acknowledgedAt)throw changed();
   const clock=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
   await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:ackKind,title:'Assigned worker returned exact next training plan',status:'returned',data:{planId:row.id,reviewDigest:p.reviewDigest,membershipId:context.membershipId,returnedAt:clock.rows[0].at,reason:p.reason}});
   return {status:201,body:await view(tx,a,row,context)};
  });return reply.code(result.status).send(result.body);
 }catch(e){return fail(reply,e);}});
 app.post(path+'/acknowledge',options,async(req,reply)=>{try{const a=actor(req),p=ack.parse(req.body);
  const result=await db.transaction(async tx=>{await lock(tx,a.tenantId);const context=await assigned(tx,a,p),row=await latest(tx,a.tenantId,p.visitId);
   if(!row||row.id!==p.planId||a.userId!==context.worker)throw missing();const current=await view(tx,a,row,context);
   if(p.reviewDigest!==current.reviewDigest)throw changed();if(current.acknowledgedAt)return {status:200,body:current};if(!current.canAcknowledge)throw missing();
   const clock=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
   await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:ackKind,title:'Assigned worker acknowledged exact next training plan',status:'acknowledged',data:{planId:row.id,reviewDigest:p.reviewDigest,membershipId:context.membershipId,acknowledgedAt:clock.rows[0].at}});
   return {status:201,body:await view(tx,a,row,context)};
  });return reply.code(result.status).send(result.body);
 }catch(e){return fail(reply,e);}});
}
