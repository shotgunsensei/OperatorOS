import type {FastifyInstance,FastifyReply} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,requireTenantAdmin} from '../lib/tenant-auth.js';

const slug='callcommand-ai',base='/v1/modules/'+slug+'/product/failure-followup';
const id=z.string().uuid(),sourceVersion=z.string().max(40).refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const command=z.object({sourceVersion,failureKind:z.enum(['ai-failure','transfer-failure','carrier-failure']),confirmed:z.literal(true)}).strict();
const outcome=z.enum(['configuration-reviewed','provider-review-needed','operator-review-needed']);
const progress=z.discriminatedUnion('action',[
 z.object({action:z.literal('start'),taskId:id,expectedUpdatedAt:sourceVersion,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('complete'),taskId:id,expectedUpdatedAt:sourceVersion,outcome,confirmed:z.literal(true)}).strict(),
]);
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No eligible recorded business call is available.');
const stale=()=>new Refusal(409,'The source call changed. Load the current failure evidence again.');
const key=(callId:string)=>callId+':manual-native-failure-followup:v1';
const iso=(v:unknown)=>new Date(v instanceof Date?v:String(v)).toISOString();
async function recorded(tx:Tx,a:Actor,callId:string){
 const r=await tx.execute(sql`SELECT c.id,c.updated_at,c.realtime_status,c.realtime_connected_at,c.provider_outcome,c.terminal_reconciled_at,
   EXISTS(SELECT 1 FROM callcommand_transfer_logs t WHERE t.tenant_id=c.tenant_id AND t.call_id=c.id AND t.status='failed' AND t.completed_at IS NOT NULL
    AND (t.provider='twilio' OR (t.provider='openai' AND EXISTS(
      SELECT 1 FROM callcommand_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id
      AND e.event_type IN ('provider.twilio.transfer_result','provider.twilio.transfer_schedule_closed')
      AND e.safe_payload->>'carrierConnectionConfirmed'='false' AND e.safe_payload->>'humanConnectionConfirmed'='false'
      AND e.safe_payload->>'outcome' IN ('busy','no-answer','failed','canceled','outside_schedule')
    )))) AS transfer_failed
   FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
   WHERE c.tenant_id=${a.tenantId} AND c.id=${callId} AND c.provider='twilio' AND c.direction='inbound'
   AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL AND ch.product_mode='general' AND ch.routing_mode<>'msp'
   AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts m WHERE m.tenant_id=c.tenant_id AND m.call_id=c.id)
   FOR UPDATE OF c`);
 const row=r.rows[0];if(!row)throw missing();
 const failureKind=row.realtime_status==='failed'?'ai-failure':row.transfer_failed===true?'transfer-failure':
  row.terminal_reconciled_at&&['failed','busy','no_answer','canceled','refused'].includes(String(row.provider_outcome))?'carrier-failure':null;
 return {callId,sourceVersion:iso(row.updated_at),failureKind};
}
async function priorTask(tx:Tx,a:Actor,callId:string){
 const r=await tx.execute(sql`SELECT task.id,task.status,task.title,task.assigned_user_id,task.updated_at,run.safe_result->>'investigationOutcome' AS outcome FROM callcommand_action_runs run
   JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
   WHERE run.tenant_id=${a.tenantId} AND run.call_id=${callId} AND run.idempotency_key=${key(callId)}
   AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed' LIMIT 2`);
 if(r.rows.length>1)throw stale();const row=r.rows[0];return row?{id:String(row.id),status:String(row.status),assignedToMe:row.assigned_user_id===a.userId,
  title:String(row.title),updatedAt:iso(row.updated_at),outcome:outcome.safeParse(row.outcome).success?String(row.outcome):null}:null;
}
export function registerCallCommandFailureFollowupRoutes(app:FastifyInstance){
 const opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:512};
 const actor=(raw:unknown):Actor=>{
  const r=raw as {tenantContext:{tenantId:string;viaPlatformRole?:boolean};user:{id:string};authTokenFingerprint?:string};
  if(r.tenantContext.viaPlatformRole||!r.authTokenFingerprint)throw missing();return {tenantId:r.tenantContext.tenantId,userId:r.user.id};
 };
 async function transaction<T>(a:Actor,callId:string,fn:(tx:Tx)=>Promise<T>){
  return db.transaction(async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-failure-followup:'+a.tenantId+':'+callId},0))`);
   const members=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
    eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
   if(members.length!==1)throw missing();return fn(tx);
  });
 }
 function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Select the exact recorded call and confirm the internal task.'});
  throw e;
 }
 // Dedicated current investigation workday; not the generic capped task
 // snapshot. Return only the signed native investigation and original call refs.
 app.get(base+'/workday',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req);
  return await transaction(a,'workday',async tx=>{
   const limit=100;
   const r=await tx.execute(sql`SELECT task.id,task.call_id,task.status,task.assigned_user_id,task.updated_at,task.created_at,
     run.safe_result->>'failureKind' AS failure_kind,ch.name AS line_name
     FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.id=task.action_run_id AND run.call_id=task.call_id
     JOIN callcommand_calls c ON c.tenant_id=task.tenant_id AND c.id=task.call_id
     JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
     WHERE task.tenant_id=${a.tenantId} AND task.status IN ('open','in_progress') AND run.idempotency_key=task.call_id::text||':manual-native-failure-followup:v1'
     AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed'
     AND c.provider='twilio' AND c.direction='inbound' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
     AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts m WHERE m.tenant_id=c.tenant_id AND m.call_id=c.id)
     ORDER BY (task.assigned_user_id=${a.userId}) DESC NULLS LAST,task.created_at,task.id LIMIT ${limit+1}`);
   return {truncated:r.rows.length>limit,work:r.rows.slice(0,limit).map(row=>({taskId:String(row.id),callId:String(row.call_id),status:String(row.status),assignedToMe:row.assigned_user_id===a.userId,
      updatedAt:iso(row.updated_at),createdAt:iso(row.created_at),lineName:String(row.line_name??'Business number'),failureKind:command.shape.failureKind.safeParse(row.failure_kind).success?String(row.failure_kind):null}))};
  });
 }catch(e){return fail(reply,e);}});
 app.get(base+'/:id',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params);
  return await transaction(a,callId,async tx=>({...await recorded(tx,a,callId),task:await priorTask(tx,a,callId)}));
 }catch(e){return fail(reply,e);}});
 // Caller-requested human follow-up is distinct from a technical failure
 // investigation. The operator may take and disposition the actual native task;
 // this does not dial, deliver, or establish that a person received a response.
 const callerOutcome=z.enum(['no-further-action','operator-reported-handled']);
 const callerAction=z.discriminatedUnion('action',[
  z.object({action:z.literal('claim'),taskId:id,expectedUpdatedAt:sourceVersion,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('release'),taskId:id,expectedUpdatedAt:sourceVersion,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('complete'),taskId:id,expectedUpdatedAt:sourceVersion,outcome:callerOutcome,confirmed:z.literal(true)}).strict()
 ]);
 async function callerTasks(tx:Tx,a:Actor,callId:string){
  const rows=(await tx.execute(sql`SELECT task.id,task.status,task.assigned_user_id,task.updated_at,run.id AS run_id,run.safe_result->>'callerReviewOutcome' AS outcome
    FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.call_id=task.call_id AND run.id=task.action_run_id
    WHERE task.tenant_id=${a.tenantId} AND task.call_id=${callId} AND run.provider='operatoros' AND run.action_type='task'
    AND run.status='completed' AND run.reservation_status='completed' AND run.safe_result->>'callerRequestedFollowup'='true'
    AND run.idempotency_key LIKE task.call_id::text||':%:caller-requested-transfer-fallback:v1'
    ORDER BY task.created_at,task.id LIMIT 11 FOR UPDATE OF task,run`)).rows;
  if(rows.length>10)throw stale();
  return rows;
 }
 const callerTaskView=(a:Actor,row:Record<string,unknown>)=>({id:String(row.id),status:String(row.status),assignedToMe:row.assigned_user_id===a.userId,unassigned:!row.assigned_user_id,updatedAt:iso(row.updated_at),outcome:callerOutcome.safeParse(row.outcome).success?String(row.outcome):null});
 app.get(base+'/:id/caller-requests',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params);
  return await transaction(a,callId,async tx=>{await recorded(tx,a,callId);return {callId,tasks:(await callerTasks(tx,a,callId)).map(row=>callerTaskView(a,row))};});
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id/caller-requests',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=callerAction.parse(req.body);
  return await transaction(a,callId,async tx=>{
   await recorded(tx,a,callId);const row=(await callerTasks(tx,a,callId)).find(r=>r.id===input.taskId);
   if(!row)throw missing();
   if(input.action==='claim'?row.assigned_user_id!==null:row.assigned_user_id!==a.userId)throw missing();
   const expected=input.action==='claim'?'open':'in_progress',next=input.action==='claim'?'in_progress':input.action==='release'?'open':'completed';
   if(row.status!==expected||iso(row.updated_at)!==input.expectedUpdatedAt)throw stale();
   const saved=(await tx.execute(sql`UPDATE callcommand_tasks SET status=${next},assigned_user_id=${input.action==='release'?null:a.userId},updated_at=NOW()
      WHERE tenant_id=${a.tenantId} AND id=${input.taskId} AND status=${expected} RETURNING id`)).rows[0];
   if(!saved)throw stale();
   if(input.action==='complete')await tx.execute(sql`UPDATE callcommand_action_runs SET safe_result=safe_result||${JSON.stringify({callerReviewOutcome:input.outcome})}::jsonb,updated_at=NOW()
     WHERE tenant_id=${a.tenantId} AND id=${String(row.run_id)}`);
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.caller_request.'+input.action,entityType:'task',entityId:input.taskId,
     metadata:{moduleSlug:slug,...(input.action==='complete'?{outcome:input.outcome}:{})}});
   return {callId,tasks:(await callerTasks(tx,a,callId)).map(r=>callerTaskView(a,r))};
  });
 }catch(e){return fail(reply,e);}});
 // Admin may explicitly take over an existing unfinished investigation; never
 // create a second task, restart a completed task, or imply a provider repair.
 const takeover=z.object({taskId:id,expectedUpdatedAt:sourceVersion,expectedSourceVersion:sourceVersion,expectedStatus:z.enum(['open','in_progress']),reason:z.enum(['operator-unavailable','manager-escalation','responsibility-changed']),confirmed:z.literal(true)}).strict();
 app.post(base+'/:id/take-over',{...opts,preHandler:[...opts.preHandler,requireTenantAdmin]},async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=takeover.parse(req.body);
  return await transaction(a,callId,async tx=>{
   const current=await recorded(tx,a,callId);if(current.sourceVersion!==input.expectedSourceVersion)throw stale();
   const rows=await tx.execute(sql`SELECT task.id,task.status,task.assigned_user_id,task.updated_at FROM callcommand_action_runs run
     JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
     WHERE run.tenant_id=${a.tenantId} AND run.call_id=${callId} AND run.idempotency_key=${key(callId)}
     AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed'
     AND task.id=${input.taskId} FOR UPDATE OF task,run`);
   const row=rows.rows[0];if(rows.rows.length!==1||row.assigned_user_id===a.userId||row.status!==input.expectedStatus||iso(row.updated_at)!==input.expectedUpdatedAt)throw stale();
   const updated=await tx.execute(sql`UPDATE callcommand_tasks SET assigned_user_id=${a.userId},updated_at=NOW()
     WHERE tenant_id=${a.tenantId} AND id=${input.taskId} AND status=${input.expectedStatus} RETURNING id`);
   if(updated.rows.length!==1)throw stale();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.failure_followup.taken_over',
     entityType:'task',entityId:input.taskId,metadata:{moduleSlug:slug,reason:input.reason,previousAssignee:row.assigned_user_id??null,status:input.expectedStatus}});
   return {...current,task:await priorTask(tx,a,callId)};
  });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id/progress',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=progress.parse(req.body);
  return await transaction(a,callId,async tx=>{
   const current=await recorded(tx,a,callId);
   const rows=await tx.execute(sql`SELECT task.id,task.status,task.assigned_user_id,task.updated_at,run.id AS run_id
     FROM callcommand_action_runs run JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
     WHERE run.tenant_id=${a.tenantId} AND run.call_id=${callId} AND run.idempotency_key=${key(callId)}
     AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed'
     AND task.id=${input.taskId} FOR UPDATE OF task,run`);
   const row=rows.rows[0];if(rows.rows.length!==1||row.assigned_user_id!==a.userId)throw missing();
   const expected=input.action==='start'?'open':'in_progress',next=input.action==='start'?'in_progress':'completed';
   if(row.status!==expected||iso(row.updated_at)!==input.expectedUpdatedAt)throw stale();
   const [updated]=(await tx.execute(sql`UPDATE callcommand_tasks SET status=${next},updated_at=NOW()
     WHERE tenant_id=${a.tenantId} AND id=${input.taskId} AND status=${expected} AND assigned_user_id=${a.userId} RETURNING id`)).rows;
   if(!updated)throw stale();
   if(input.action==='complete')await tx.execute(sql`UPDATE callcommand_action_runs SET safe_result=safe_result||${JSON.stringify({investigationOutcome:input.outcome})}::jsonb,
     updated_at=NOW() WHERE tenant_id=${a.tenantId} AND id=${String(row.run_id)}`);
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.failure_followup.'+input.action,
     entityType:'task',entityId:input.taskId,metadata:{moduleSlug:slug,...(input.action==='complete'?{outcome:input.outcome}:{})}});
   return {...current,task:await priorTask(tx,a,callId)};
  });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=command.parse(req.body);
  const result=await transaction(a,callId,async tx=>{
   const current=await recorded(tx,a,callId),prior=await priorTask(tx,a,callId);
   if(prior)return {created:false,body:{...current,task:prior}};
   if(current.sourceVersion!==input.sourceVersion||current.failureKind!==input.failureKind)throw stale();
   const title='Review unsuccessful inbound call';
   const description=current.failureKind==='ai-failure'?'Review recorded AI connection failure, saved phone line routing and connection health.':
     current.failureKind==='transfer-failure'?'Review recorded human transfer failure and current saved transfer configuration.':
     'Review recorded carrier failure and current saved phone line configuration.';
   // A completed native action records only task creation; it does not certify
   // carrier termination, an AI conversation, a repair, or external delivery.
   const run=(await tx.execute(sql`INSERT INTO callcommand_action_runs(tenant_id,call_id,action_type,status,idempotency_key,provider,safe_result,
    reservation_status,completed_at) VALUES(${a.tenantId},${callId},'task','completed',${key(callId)},'operatoros',
    ${JSON.stringify({objectType:'task',failureKind:current.failureKind,externalDelivery:false})}::jsonb,'completed',NOW()) RETURNING id`)).rows[0];
   const task=(await tx.execute(sql`INSERT INTO callcommand_tasks(tenant_id,call_id,title,description,priority,assigned_user_id,action_run_id)
    VALUES(${a.tenantId},${callId},${title},${description},'high',${a.userId},${String(run.id)}) RETURNING id`)).rows[0];
   await tx.execute(sql`UPDATE callcommand_action_runs SET provider_reference=${String(task.id)},
    safe_result=${JSON.stringify({objectType:'task',objectId:String(task.id),failureKind:current.failureKind,externalDelivery:false})}::jsonb
    WHERE tenant_id=${a.tenantId} AND id=${String(run.id)}`);
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.failure_followup.recorded',
    entityType:'task',entityId:String(task.id),metadata:{moduleSlug:slug,failureKind:current.failureKind}});
   return {created:true,body:{...current,task:await priorTask(tx,a,callId)}};
  });
  return reply.code(result.created?201:200).send(result.body);
 }catch(e){return fail(reply,e);}});
}
