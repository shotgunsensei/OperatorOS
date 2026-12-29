import {currentArrivedTrainingPlan} from './pet-training-followup-routes.js';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {verifyCurrentManager,Refusal} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_active_visit_milestone',id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646);
const key=z.object({visitId:id,visitVersion:ver}).strict(),query=key.extend({visitVersion:z.coerce.number().int().min(1).max(2147483646)}).strict();
const milestone=z.enum(['activity_started','activity_paused','activity_resumed','activity_finished','activity_ended_early','water_offered','rest_break_provided','training_trial_met','training_trial_not_met','service_task_observed','service_task_completed_later']);
const stopReason=z.enum(['pet_needed_rest','environment_unsuitable','operational_limit','worker_safety']);
const task=z.enum(['meal','water_supply','care_area','toilet_break']),taskOutcome=z.enum(['performed_as_instructed','not_required_by_instructions','unable_to_complete']);
const serviceTask=z.object({task,outcome:taskOutcome}).strict();
const tasksFor=(service:unknown):z.infer<typeof task>[]=>service==='in_home'?['meal','water_supply','care_area','toilet_break']:service==='walking'?['water_supply','toilet_break']:[];
const goalPin=z.object({goalId:id,goalVersion:ver}).strict();
const trial=(m:string)=>m==='training_trial_met'||m==='training_trial_not_met';
const command=key.extend({commandId:id,previousId:id.nullable(),milestone,stopReason:stopReason.optional(),goal:goalPin.optional(),serviceTask:serviceTask.optional(),taskPriorId:id.optional(),planId:id.optional(),confirmed:z.literal(true)}).strict().refine(p=>trial(p.milestone)===!!p.goal&&(!p.planId||trial(p.milestone))&&(p.milestone==='activity_ended_early')===!!p.stopReason&&(['service_task_observed','service_task_completed_later'].includes(p.milestone))===!!p.serviceTask&&(p.milestone==='service_task_completed_later')===!!p.taskPriorId&&(!p.taskPriorId||p.serviceTask?.outcome==='performed_as_instructed'));
const taskBatch=key.extend({batchId:id,previousId:id.nullable(),entries:z.array(serviceTask.extend({commandId:id}).strict()).min(2).max(4),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.entries.map(x=>x.task)).size===p.entries.length&&new Set(p.entries.map(x=>x.commandId)).size===p.entries.length&&p.entries.every(x=>x.commandId!==p.batchId));
const trialBatch=key.extend({trialBatchId:id,previousId:id.nullable(),goal:goalPin,planId:id.optional(),entries:z.array(z.object({commandId:id,milestone:z.enum(['training_trial_met','training_trial_not_met'])}).strict()).min(2).max(8),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.entries.map(x=>x.commandId)).size===p.entries.length&&p.entries.every(x=>x.commandId!==p.trialBatchId));
const stamp=z.string().datetime();
const record=key.extend({commandId:id,previousId:id.nullable(),milestone,ordinal:z.number().int().min(1).max(32),workerId:id,qualificationId:id,membershipId:id,arrivedAt:stamp,recordedAt:stamp,stopReason:stopReason.optional(),goal:goalPin.extend({label:z.string().min(1).max(100).refine(x=>!!x.trim())}).strict().optional(),serviceTask:serviceTask.optional(),taskBatchId:id.optional(),trialBatchId:id.optional(),taskPriorId:id.optional(),planId:id.optional()}).strict().refine(p=>trial(p.milestone)===!!p.goal&&(!p.planId||trial(p.milestone))&&(p.milestone==='activity_ended_early')===!!p.stopReason&&(['service_task_observed','service_task_completed_later'].includes(p.milestone))===!!p.serviceTask&&(p.milestone==='service_task_completed_later')===!!p.taskPriorId&&(!p.taskPriorId||p.serviceTask?.outcome==='performed_as_instructed')&&(!p.taskBatchId||p.milestone==='service_task_observed')&&(!p.trialBatchId||trial(p.milestone)));
function parseStored(raw:Record<string,string|number|boolean|null>){
 if(Object.hasOwn(raw,'goal')||Object.hasOwn(raw,'serviceTask'))throw changed();
 const {goalId,goalVersion,goalLabel,serviceTaskName,serviceTaskOutcome,...plain}=raw;const hasTask=serviceTaskName!==undefined||serviceTaskOutcome!==undefined;const hasGoal=[goalId,goalVersion,goalLabel].some(v=>v!==undefined);
 return record.parse({...plain,...(hasGoal?{goal:{goalId,goalVersion,label:goalLabel}}:{}),...(hasTask?{serviceTask:{task:serviceTaskName,outcome:serviceTaskOutcome}}:{})});
}
function storeRecord(value:z.infer<typeof record>){const {goal,serviceTask:detail,...plain}=value;return {...plain,...(goal?{goalId:goal.goalId,goalVersion:goal.goalVersion,goalLabel:goal.label}:{}),...(detail?{serviceTaskName:detail.task,serviceTaskOutcome:detail.outcome}:{})};}
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Milestone=z.infer<typeof milestone>;type Activity='not_started'|'in_progress'|'paused'|'finished'|'ended_early';
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact assigned visit timeline unavailable.'),changed=()=>new Refusal(409,'Current visit timeline changed. Review again.');
function choices(state:Activity):Milestone[]{return [...(state==='not_started'?['activity_started','activity_ended_early'] as const:state==='in_progress'?['activity_paused','activity_finished','activity_ended_early'] as const:state==='paused'?['activity_resumed','activity_finished','activity_ended_early'] as const:[]),'water_offered','rest_break_provided'];}
function nextState(state:Activity,m:Milestone):Activity{
 if(m==='service_task_observed'||m==='service_task_completed_later')return state;
 if(trial(m)){if(state!=='in_progress')throw changed();return state;}
 if(!choices(state).includes(m))throw changed();
 return m==='activity_started'||m==='activity_resumed'?'in_progress':m==='activity_paused'?'paused':m==='activity_finished'?'finished':m==='activity_ended_early'?'ended_early':state;
}
export function registerPetActiveCareTimeline(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 async function run(req:FastifyRequest,p:z.infer<typeof query>|z.infer<typeof command>|z.infer<typeof taskBatch>|z.infer<typeof trialBatch>){
  const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const ctx=r.tenantContext,actor=r.user?.id,manager=canManage(req),write='commandId' in p||'batchId' in p||'trialBatchId' in p;
  if(!ctx||ctx.status!=='active'||ctx.viaPlatformRole||!['owner','admin','member'].includes(String(ctx.membershipRole))||!actor||!id.safeParse(actor).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  const t=ctx.tenantId;return db.transaction(async tx=>{
   await lock(tx,t);
   const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion))).limit(1).for('share');
   if(!visit||!['arrived','completed'].includes(visit.status)||!id.safeParse(visit.data.workerQualificationId).success||!stamp.safeParse(visit.data.actualArrivedAt).success)throw missing();
   const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,String(visit.data.workerQualificationId)),eq(items.status,'qualified'))).limit(1).for('share');
   const worker=q?.data.workerId,arrivedAt=String(visit.data.actualArrivedAt),completedAt=visit.status==='completed'?visit.data.actualCompletedAt:null;
   if(!q||typeof worker!=='string'||!id.safeParse(worker).success||visit.data.actualArrivalWorkerId!==worker||visit.status==='completed'&&(!stamp.safeParse(completedAt).success||visit.data.actualCompletionWorkerId!==worker||String(completedAt)<arrivedAt))throw missing();
   const nowRows=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`),ms=nowRows.rows[0]?.ms;if(!Number.isFinite(ms))throw changed();const at=new Date(Number(ms)).toISOString(),today=at.slice(0,10);
   if(typeof visit.data.date!=='string'||typeof q.data.effectiveFrom!=='string'||typeof q.data.validThrough!=='string'||q.data.effectiveFrom>today||q.data.effectiveFrom>visit.data.date||q.data.validThrough<today||q.data.validThrough<visit.data.date||arrivedAt>at)throw missing();
   if(manager)await verifyCurrentManager(tx,t,actor);else if(actor!==worker)throw missing();
   if(write&&(actor!==worker||visit.status!=='arrived'))throw missing();
   const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
   await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${worker} and mod.slug=${slug} for share of a`);
   const access=await resolveTenantModuleAccess(worker,t,slug);if(m.rows.length!==1||access.viaPlatformRole||!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw missing();
   const history=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'visitId'=${visit.id}`)).limit(33).for('share');
   if(history.length>32)throw changed();
   const parsed=history.map(x=>({row:x,d:parseStored(x.data)})).sort((a,b)=>a.d.ordinal-b.d.ordinal);
   const events:{id:string;commandId:string;milestone:Milestone;recordedAt:string;stopReason?:z.infer<typeof stopReason>;serviceTask?:z.infer<typeof serviceTask>;taskBatchId?:string;trialBatchId?:string;taskPriorId?:string;planId?:string;goal?:{goalId:string;goalVersion:number;label:string}}[]=[];
   const allowedTasks=tasksFor(visit.data.serviceType),taskEvents=new Set<z.infer<typeof task>>(),laterTasks=new Set<z.infer<typeof task>>();
   const canCompleteLater=(detail:z.infer<typeof serviceTask>,priorId:string|undefined)=>!!priorId&&allowedTasks.includes(detail.task)&&detail.outcome==='performed_as_instructed'&&!laterTasks.has(detail.task)&&events.some(e=>e.id===priorId&&e.milestone==='service_task_observed'&&e.serviceTask?.task===detail.task&&e.serviceTask.outcome==='unable_to_complete');
   let trainingGoal:z.infer<typeof goalPin>&{label:string}|null=null;let attempts=0,successes=0;let state:Activity='not_started',previousId:string|null=null,lastTime=arrivedAt;
   for(const {row,d} of parsed){
    if(row.deletedAt||row.version!==1||row.status!=='recorded'||row.createdByUserId!==worker||d.workerId!==worker||d.qualificationId!==q.id||d.membershipId!==m.rows[0].id||d.arrivedAt!==arrivedAt||d.visitId!==visit.id||
      (visit.status==='arrived'?d.visitVersion!==visit.version:d.visitVersion>=visit.version||d.visitVersion!==parsed[0].d.visitVersion)||d.ordinal!==events.length+1||d.previousId!==previousId||d.recordedAt<lastTime||d.recordedAt>at||completedAt&&d.recordedAt>String(completedAt)||events.some(x=>x.commandId===d.commandId))throw changed();
    if(d.serviceTask){if(d.milestone==='service_task_completed_later'){if(!canCompleteLater(d.serviceTask,d.taskPriorId))throw changed();laterTasks.add(d.serviceTask.task);}else{if(!allowedTasks.includes(d.serviceTask.task)||taskEvents.has(d.serviceTask.task))throw changed();taskEvents.add(d.serviceTask.task);}}
    if(d.goal){if(visit.data.serviceType!=='training'||trainingGoal&&JSON.stringify(trainingGoal)!==JSON.stringify(d.goal))throw changed();trainingGoal=d.goal;attempts++;if(d.milestone==='training_trial_met')successes++;}
    state=nextState(state,d.milestone);events.push({id:row.id,commandId:d.commandId,milestone:d.milestone,recordedAt:d.recordedAt,...(d.stopReason?{stopReason:d.stopReason}:{}),...(d.goal?{goal:d.goal}:{}),...(d.serviceTask?{serviceTask:d.serviceTask}:{}),...(d.taskBatchId?{taskBatchId:d.taskBatchId}:{}),...(d.trialBatchId?{trialBatchId:d.trialBatchId}:{}),...(d.taskPriorId?{taskPriorId:d.taskPriorId}:{}),...(d.planId?{planId:d.planId}:{})});previousId=row.id;lastTime=d.recordedAt;
   }
   const batches=new Set(parsed.flatMap(x=>x.d.taskBatchId?[x.d.taskBatchId]:[]));
   for(const batchId of batches){const group=parsed.filter(x=>x.d.taskBatchId===batchId);if(group.length<2||group.length>4||group.some((x,i)=>x.d.ordinal!==group[0].d.ordinal+i||x.d.commandId===batchId)||parsed.some(x=>x.d.commandId===batchId))throw changed();}
   const trialBatches=new Set(parsed.flatMap(x=>x.d.trialBatchId?[x.d.trialBatchId]:[]));
   for(const batchId of trialBatches){const group=parsed.filter(x=>x.d.trialBatchId===batchId);if(group.length<2||group.length>8||batches.has(batchId)||group.some((x,i)=>x.d.ordinal!==group[0].d.ordinal+i||x.d.commandId===batchId||x.d.planId!==group[0].d.planId||JSON.stringify(x.d.goal)!==JSON.stringify(group[0].d.goal))||parsed.some(x=>x.d.commandId===batchId))throw changed();}
   const goalRows=visit.status==='arrived'&&actor===worker&&visit.data.serviceType==='training'&&id.safeParse(visit.data.petId).success?await tx.select().from(items).where(and(scope(t,'training_goal'),eq(items.status,'working'),sql`${items.data}->>'petId'=${String(visit.data.petId)}`)).limit(51).for('share'):[];
   const goals=goalRows.length>50?[]:goalRows.filter(g=>ver.safeParse(g.version).success&&typeof g.data.goalLabel==='string'&&g.data.goalLabel.trim().length>0&&g.data.goalLabel.length<=100).map(g=>({goalId:g.id,goalVersion:g.version,label:String(g.data.goalLabel)})).filter(g=>!trainingGoal||g.goalId===trainingGoal.goalId&&g.goalVersion===trainingGoal.goalVersion&&g.label===trainingGoal.label);
   let planned:Awaited<ReturnType<typeof currentArrivedTrainingPlan>>=null;
   if(visit.status==='arrived'&&actor===worker&&visit.data.serviceType==='training'){try{planned=await currentArrivedTrainingPlan(tx,t,actor,visit.id,visit.version);}catch(e){if(!(e instanceof Refusal))throw e;}}
   const candidate=planned;if(candidate&&!goals.some(g=>g.goalId===candidate.goalId&&g.goalVersion===candidate.goalVersion&&g.label===candidate.label))planned=null;
   if('trialBatchId' in p){
    const group=parsed.filter(x=>x.d.trialBatchId===p.trialBatchId);
    if(group.length){if(group.length!==p.entries.length||group[0].d.previousId!==p.previousId||group.some((x,i)=>x.d.commandId!==p.entries[i].commandId||x.d.milestone!==p.entries[i].milestone||x.d.goal?.goalId!==p.goal.goalId||x.d.goal?.goalVersion!==p.goal.goalVersion||x.d.planId!==p.planId))throw changed();}
    else{
     const goal=goals.find(g=>g.goalId===p.goal.goalId&&g.goalVersion===p.goal.goalVersion);
     if(!goal||state!=='in_progress'||batches.has(p.trialBatchId)||p.previousId!==previousId||events.length+p.entries.length>32||parsed.some(x=>x.d.commandId===p.trialBatchId||p.entries.some(e=>e.commandId===x.d.commandId||e.commandId===x.d.taskBatchId||e.commandId===x.d.trialBatchId))||p.planId&&(!planned||planned.planId!==p.planId||planned.goalId!==goal.goalId||planned.goalVersion!==goal.goalVersion))throw changed();
     for(const entry of p.entries){
      const [saved]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:kind,status:'recorded',title:'Internal observed training trial',createdByUserId:actor,data:storeRecord(record.parse({visitId:visit.id,visitVersion:visit.version,commandId:entry.commandId,previousId,ordinal:events.length+1,workerId:worker,qualificationId:q.id,membershipId:m.rows[0].id,arrivedAt,recordedAt:at,milestone:entry.milestone,goal,trialBatchId:p.trialBatchId,...(p.planId?{planId:p.planId}:{})}))}).returning({id:items.id});
      events.push({id:saved.id,commandId:entry.commandId,milestone:entry.milestone,recordedAt:at,goal,trialBatchId:p.trialBatchId,...(p.planId?{planId:p.planId}:{})});previousId=saved.id;trainingGoal=goal;attempts++;if(entry.milestone==='training_trial_met')successes++;
     }
    }
   }else if('batchId' in p){
    const group=parsed.filter(x=>x.d.taskBatchId===p.batchId);
    if(group.length){
     if(group.length!==p.entries.length||group[0].d.previousId!==p.previousId||group.some((x,i)=>x.d.commandId!==p.entries[i].commandId||x.d.serviceTask?.task!==p.entries[i].task||x.d.serviceTask?.outcome!==p.entries[i].outcome))throw changed();
    }else{
     if(trialBatches.has(p.batchId)||parsed.some(x=>x.d.commandId===p.batchId||p.entries.some(e=>e.commandId===x.d.commandId||e.commandId===x.d.taskBatchId||e.commandId===x.d.trialBatchId))||p.previousId!==previousId||events.length+p.entries.length>32||p.entries.some(e=>!allowedTasks.includes(e.task)||taskEvents.has(e.task)))throw changed();
     for(const entry of p.entries){
      const {commandId,task,outcome}=entry;
      const [saved]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:kind,status:'recorded',title:'Internal in-service care task observation',createdByUserId:actor,data:storeRecord(record.parse({visitId:visit.id,visitVersion:visit.version,commandId,previousId,ordinal:events.length+1,workerId:worker,qualificationId:q.id,membershipId:m.rows[0].id,arrivedAt,recordedAt:at,milestone:'service_task_observed',serviceTask:{task,outcome},taskBatchId:p.batchId}))}).returning({id:items.id});
      events.push({id:saved.id,commandId,milestone:'service_task_observed',recordedAt:at,serviceTask:{task,outcome},taskBatchId:p.batchId});taskEvents.add(task);previousId=saved.id;
     }
    }
   }else if('commandId' in p){const prior=parsed.find(x=>x.d.commandId===p.commandId);
    if(prior){if(prior.d.taskBatchId||prior.d.trialBatchId||prior.d.previousId!==p.previousId||prior.d.milestone!==p.milestone||prior.d.stopReason!==p.stopReason||prior.d.goal?.goalId!==p.goal?.goalId||prior.d.goal?.goalVersion!==p.goal?.goalVersion||prior.d.serviceTask?.task!==p.serviceTask?.task||prior.d.serviceTask?.outcome!==p.serviceTask?.outcome||prior.d.taskPriorId!==p.taskPriorId||prior.d.planId!==p.planId)throw changed();}
    else{if(batches.has(p.commandId)||trialBatches.has(p.commandId)||events.length>=32||p.previousId!==previousId)throw changed();if(p.serviceTask&&(p.milestone==='service_task_completed_later'?!canCompleteLater(p.serviceTask,p.taskPriorId):!allowedTasks.includes(p.serviceTask.task)||taskEvents.has(p.serviceTask.task)))throw changed();const next=nextState(state,p.milestone);
     const goal=p.goal?goals.find(g=>g.goalId===p.goal?.goalId&&g.goalVersion===p.goal.goalVersion):undefined;if(trial(p.milestone)&&!goal||p.planId&&(!planned||planned.planId!==p.planId||planned.goalId!==p.goal?.goalId||planned.goalVersion!==p.goal?.goalVersion))throw changed();
     const [saved]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:kind,status:'recorded',title:'Internal in-service care milestone',createdByUserId:actor,data:storeRecord(record.parse({visitId:visit.id,visitVersion:visit.version,commandId:p.commandId,previousId,ordinal:events.length+1,workerId:worker,qualificationId:q.id,membershipId:m.rows[0].id,arrivedAt,recordedAt:at,milestone:p.milestone,...(p.stopReason?{stopReason:p.stopReason}:{}),...(goal?{goal}:{}),...(p.serviceTask?{serviceTask:p.serviceTask}:{}),...(p.taskPriorId?{taskPriorId:p.taskPriorId}:{}),...(p.planId?{planId:p.planId}:{})}))}).returning({id:items.id});
     events.push({id:saved.id,commandId:p.commandId,milestone:p.milestone,recordedAt:at,...(p.stopReason?{stopReason:p.stopReason}:{}),...(goal?{goal}:{}),...(p.serviceTask?{serviceTask:p.serviceTask}:{}),...(p.taskPriorId?{taskPriorId:p.taskPriorId}:{}),...(p.planId?{planId:p.planId}:{})});if(p.serviceTask){if(p.taskPriorId)laterTasks.add(p.serviceTask.task);else taskEvents.add(p.serviceTask.task);}state=next;if(goal){trainingGoal=goal;attempts++;if(p.milestone==='training_trial_met')successes++;}
    }
   }
   return {tenantId:t,visitId:visit.id,visitVersion:visit.version,visitStatus:visit.status,activityState:state,events,...(allowedTasks.length?{serviceTasks:allowedTasks}:{}),training:visit.data.serviceType==='training'?{...(planned?{planned}:{}),goal:trainingGoal,attempts,successes,goals:goals.filter(g=>!trainingGoal||g.goalId===trainingGoal.goalId&&g.goalVersion===trainingGoal.goalVersion)}:null,available:actor===worker&&visit.status==='arrived'&&events.length<32?[...choices(state),...(state==='in_progress'&&goals.length?['training_trial_met','training_trial_not_met'] as const:[]),...(allowedTasks.some(t=>!taskEvents.has(t))?['service_task_observed'] as const:[]),...(events.some(e=>e.serviceTask?.outcome==='unable_to_complete'&&!laterTasks.has(e.serviceTask.task))?['service_task_completed_later'] as const:[])]:[]};
  });
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose the exact visit and observed activity.'}):reply.code(409).send({error:'Exact visit timeline unavailable. Review again.'});
 app.get(path,opts,async(req,reply)=>{try{return await run(req,query.parse(req.query));}catch(e){return fail(reply,e);}});
 app.post(path+'/trials',opts,async(req,reply)=>{try{return await run(req,trialBatch.parse(req.body));}catch(e){return fail(reply,e);}});
 app.post(path+'/tasks',opts,async(req,reply)=>{try{return await run(req,taskBatch.parse(req.body));}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{return await run(req,command.parse(req.body));}catch(e){return fail(reply,e);}});
}
