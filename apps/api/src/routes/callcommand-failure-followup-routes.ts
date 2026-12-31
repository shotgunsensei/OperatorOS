import type {FastifyInstance,FastifyReply} from 'fastify';
import {createHash} from 'node:crypto';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {securityIdentityForCall,securityIdentityText} from '../lib/callcommand-security-confirmation-service.js';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,requireTenantAdmin} from '../lib/tenant-auth.js';

const slug='callcommand-ai',base='/v1/modules/'+slug+'/product/failure-followup';
const id=z.string().uuid(),sourceVersion=z.string().max(40).refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const command=z.object({sourceVersion,failureKind:z.enum(['ai-failure','transfer-failure','carrier-failure','local-admission-refused','local-configuration-blocked']),confirmed:z.literal(true)}).strict();
const outcome=z.enum(['configuration-reviewed','provider-review-needed','operator-review-needed']);
const unresolvedOutcome=z.enum(['provider-review-needed','operator-review-needed']);
const investigationReopenHistory=z.array(z.object({priorOutcome:unresolvedOutcome,priorTaskVersion:sourceVersion,reopenedAt:sourceVersion,reason:z.enum(['additional-evidence','review-incomplete','provider-response-received'])}).strict()).max(12);
const callerPriority=z.enum(['low','medium','high','urgent']);
const taskPriority=(v:unknown)=>callerPriority.safeParse(v).success?String(v):'medium';
const taskDue=(v:unknown)=>v==null?null:iso(v);
const progress=z.discriminatedUnion('action',[
 z.object({action:z.literal('start'),taskId:id,expectedUpdatedAt:sourceVersion,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('complete'),taskId:id,expectedUpdatedAt:sourceVersion,outcome,confirmed:z.literal(true)}).strict(),
]);
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string;tenantManager?:boolean;manualReview?:boolean;nativeAccessCache?:Map<string,boolean>};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No eligible recorded business call is available.');
const stale=()=>new Refusal(409,'The source call changed. Load the current failure evidence again.');
const key=(callId:string)=>callId+':manual-native-failure-followup:v1';
const iso=(v:unknown)=>new Date(v instanceof Date?v:String(v)).toISOString();
async function recorded(tx:Tx,a:Actor,callId:string,lock=true){
 const r=await tx.execute(sql`SELECT c.id,c.updated_at,c.realtime_status,c.realtime_connected_at,c.provider_outcome,c.terminal_reconciled_at,c.status,c.error_code,
   EXISTS(SELECT 1 FROM callcommand_ingestion_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.source='twilio' AND e.provider_event_id=c.provider_call_sid||':incoming' AND e.status='processed') AS signed_incoming,
   EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active') AS active_admission,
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
   ${lock?sql`FOR UPDATE OF c`:sql``}`);
 const row=r.rows[0];if(!row)throw missing();
 // Local refusal is a persisted signed inbound fact, not necessarily a
 // failed carrier or confirmed failed conversation. A carrier may complete
 // normally after hearing the unavailable message. Never claim a provider
 // outage or release an admission from this investigation path.
 const locallyBlocked=row.status==='blocked'&&row.signed_incoming===true&&row.active_admission===false&&!row.realtime_connected_at;
 const admissionRefused=locallyBlocked&&['CAPACITY_NO_ACTIVE_CAPACITY','CAPACITY_CAPACITY_EXHAUSTED','CAPACITY_CALLCOMMAND_RECONCILIATION_REQUIRED','CAPACITY_REFUSED'].includes(String(row.error_code));
 const configurationBlocked=locallyBlocked&&['CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED','CALLCOMMAND_VOICEMAIL_RECORDING_NOT_ALLOWED','CALLCOMMAND_DIRECT_FORWARD_UNAVAILABLE'].includes(String(row.error_code));
 const failureKind=admissionRefused?'local-admission-refused':configurationBlocked?'local-configuration-blocked':row.realtime_status==='failed'?'ai-failure':row.transfer_failed===true?'transfer-failure':
  row.terminal_reconciled_at&&['failed','busy','no_answer','canceled','refused'].includes(String(row.provider_outcome))?'carrier-failure':null;
 return {callId,sourceVersion:iso(row.updated_at),failureKind};
}
async function priorTask(tx:Tx,a:Actor,callId:string){
 const r=await tx.execute(sql`SELECT task.id,task.status,task.title,task.assigned_user_id,task.updated_at,task.priority,task.due_at AT TIME ZONE 'UTC' AS due_at,run.safe_result->>'investigationOutcome' AS outcome,run.safe_result->'investigationReopenHistory' AS reopen_history FROM callcommand_action_runs run
   JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
   WHERE run.tenant_id=${a.tenantId} AND run.call_id=${callId} AND run.idempotency_key=${key(callId)}
   AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed' LIMIT 2`);
 if(r.rows.length>1)throw stale();const row=r.rows[0];if(!row)return null;
 const history=investigationReopenHistory.safeParse(row.reopen_history??[]);if(!history.success)throw stale();
 return {id:String(row.id),status:String(row.status),assignedToMe:row.assigned_user_id===a.userId,
  title:String(row.title),updatedAt:iso(row.updated_at),priority:taskPriority(row.priority),dueAt:taskDue(row.due_at),outcome:outcome.safeParse(row.outcome).success?String(row.outcome):null,
  previousReviews:history.data,canReopen:row.status==='completed'&&row.assigned_user_id===a.userId&&unresolvedOutcome.safeParse(row.outcome).success&&history.data.length<12};
}
export function registerCallCommandFailureFollowupRoutes(app:FastifyInstance){
 const opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:512};
 const actor=(raw:unknown,manualReview=false):Actor=>{
  const r=raw as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string|null};user:{id:string};authTokenFingerprint?:string};
  if(!r.authTokenFingerprint||r.tenantContext.viaPlatformRole&&(!manualReview||!['owner','admin','member'].includes(r.tenantContext.membershipRole??'')))throw missing();return {tenantId:r.tenantContext.tenantId,userId:r.user.id,manualReview};
 };
 async function transaction<T>(a:Actor,callId:string,fn:(tx:Tx)=>Promise<T>){
  return db.transaction(async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-failure-followup:'+a.tenantId+':'+callId},0))`);
   const members=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
    eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
   if(members.length!==1)throw missing();
   if(a.manualReview){
    // A platform administrator can also be a genuine tenant member. Review
    // strictly as that active member, never through synthetic platform rights.
    await tx.execute(sql`SELECT tm.id FROM tenant_modules tm JOIN modules m ON m.id=tm.module_id WHERE tm.tenant_id=${a.tenantId} AND m.slug=${slug} FOR SHARE OF tm`);
    await tx.execute(sql`SELECT g.id FROM tenant_user_module_access g JOIN modules m ON m.id=g.module_id WHERE g.tenant_id=${a.tenantId} AND g.user_id=${a.userId} AND m.slug=${slug} FOR SHARE OF g`);
    const access=await resolveTenantModuleAccess(a.userId,a.tenantId,slug,{requireTenantGrants:true});
    if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
   }
   a.tenantManager=['owner','admin'].includes(members[0].role);return fn(tx);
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
   const r=await tx.execute(sql`SELECT task.id,task.call_id,task.status,task.assigned_user_id,task.updated_at,task.created_at,task.priority,task.due_at AT TIME ZONE 'UTC' AS due_at,
     run.safe_result->>'failureKind' AS failure_kind,ch.name AS line_name
     FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.id=task.action_run_id AND run.call_id=task.call_id
     JOIN callcommand_calls c ON c.tenant_id=task.tenant_id AND c.id=task.call_id
     JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
     WHERE task.tenant_id=${a.tenantId} AND task.status IN ('open','in_progress') AND run.idempotency_key=task.call_id::text||':manual-native-failure-followup:v1'
     AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed'
     AND c.provider='twilio' AND c.direction='inbound' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
     AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts m WHERE m.tenant_id=c.tenant_id AND m.call_id=c.id)
     ORDER BY (task.assigned_user_id=${a.userId}) DESC NULLS LAST,(task.due_at IS NOT NULL AND task.due_at<=NOW() AT TIME ZONE 'UTC') DESC,
        CASE task.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,task.due_at ASC NULLS LAST,task.created_at,task.id LIMIT ${limit+1}`);
   return {truncated:r.rows.length>limit,work:r.rows.slice(0,limit).map(row=>({taskId:String(row.id),callId:String(row.call_id),status:String(row.status),assignedToMe:row.assigned_user_id===a.userId,
      updatedAt:iso(row.updated_at),createdAt:iso(row.created_at),priority:taskPriority(row.priority),dueAt:taskDue(row.due_at),lineName:String(row.line_name??'Business number'),failureKind:command.shape.failureKind.safeParse(row.failure_kind).success?String(row.failure_kind):null}))};
  });
 }catch(e){return fail(reply,e);}});
 // A recovery desk is not a technical investigation or generic action list.
 // The caller explicitly requested human follow-up; show only its actual
 // uncompleted signed native work, including historical retired general lines.
 app.get(base+'/caller-workday',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req);
  return await transaction(a,'caller-workday',async tx=>{
   const limit=100;
   const r=await tx.execute(sql`SELECT task.id,task.call_id,task.status,task.assigned_user_id,task.created_at,task.updated_at,task.priority,task.due_at AT TIME ZONE 'UTC' AS due_at,run.safe_result->>'callerRequestSource' AS caller_source,
     ch.name AS line_name,ch.deleted_at IS NOT NULL OR ch.status='archived' OR ch.lifecycle_state='RELEASED' AS line_retired
     FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.id=task.action_run_id AND run.call_id=task.call_id
     JOIN callcommand_calls c ON c.tenant_id=task.tenant_id AND c.id=task.call_id
     JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
     WHERE task.tenant_id=${a.tenantId} AND ((task.status='open' AND task.assigned_user_id IS NULL) OR (task.status='in_progress' AND (task.assigned_user_id=${a.userId} OR ${a.tenantManager===true})))
     AND run.idempotency_key LIKE task.call_id::text||':%:caller-requested-transfer-fallback:v1'
     AND run.safe_result->>'callerRequestedFollowup'='true' AND run.provider='operatoros' AND run.action_type='task'
     AND run.reservation_status='completed' AND run.status='completed'
     AND c.provider='twilio' AND c.direction='inbound' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
     AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts m WHERE m.tenant_id=c.tenant_id AND m.call_id=c.id)
     ORDER BY (task.assigned_user_id=${a.userId}) DESC NULLS LAST,CASE WHEN task.due_at<=(NOW() AT TIME ZONE 'UTC') THEN 0 ELSE 1 END,
       CASE task.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,task.due_at NULLS LAST,task.created_at,task.id LIMIT ${limit+1}`);
   const routed=await tx.execute(sql`SELECT task.id,task.call_id,task.status,task.assigned_user_id,task.updated_at,task.created_at,run.id AS run_id,
     run.safe_result->>'callerNativeDestination' AS native_destination,run.safe_result->>'callerNativeRecordId' AS native_record,
     run.safe_result->'callerNativeReviewReceipts' AS native_reviews,ch.name AS line_name,
     ch.deleted_at IS NOT NULL OR ch.status='archived' OR ch.lifecycle_state='RELEASED' AS line_retired
     FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.id=task.action_run_id AND run.call_id=task.call_id
     JOIN callcommand_calls c ON c.tenant_id=task.tenant_id AND c.id=task.call_id
     JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
     LEFT JOIN techdeck_tickets td ON td.tenant_id=task.tenant_id AND td.id=run.safe_result->>'callerNativeRecordId' AND run.safe_result->>'callerNativeDestination'='techdeck' AND td.deleted_at IS NULL
     LEFT JOIN pulsedesk_requests pd ON pd.tenant_id=task.tenant_id AND pd.id=run.safe_result->>'callerNativeRecordId' AND run.safe_result->>'callerNativeDestination'='pulsedesk' AND pd.archived_at IS NULL AND pd.is_patient_impacting=FALSE
     LEFT JOIN tradeflowkit_leads tf ON tf.tenant_id=task.tenant_id AND tf.id=run.safe_result->>'callerNativeRecordId' AND run.safe_result->>'callerNativeDestination'='tradeflowkit' AND tf.deleted_at IS NULL
     WHERE task.tenant_id=${a.tenantId} AND task.status='completed' AND (task.assigned_user_id=${a.userId} OR ${a.tenantManager===true})
     AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(run.safe_result->'callerNativeReviewReceipts')='array'
       THEN run.safe_result->'callerNativeReviewReceipts' ELSE '[]'::jsonb END) review
       WHERE review->>'recordVersion'=COALESCE(td.version,pd.version,tf.version)::text AND review->>'status'=COALESCE(td.status,pd.status,tf.status))
     AND run.idempotency_key LIKE task.call_id::text||':%:caller-requested-transfer-fallback:v1'
     AND run.safe_result->>'callerRequestedFollowup'='true' AND run.safe_result->>'callerReviewOutcome'='native-request-created'
     AND run.provider='operatoros' AND run.action_type='task' AND run.reservation_status='completed' AND run.status='completed'
     AND c.provider='twilio' AND c.direction='inbound' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
     AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts m WHERE m.tenant_id=c.tenant_id AND m.call_id=c.id)
     ORDER BY task.updated_at DESC,task.id LIMIT ${limit+1}`);
   const handoffs=[];
   for(const row of routed.rows.slice(0,limit)){
    const receipt=await nativeReceipt(tx,a,row);
    if(!receipt||receipt.reviewed)continue;
    handoffs.push({taskId:String(row.id),callId:String(row.call_id),assignedToMe:row.assigned_user_id===a.userId,updatedAt:iso(row.updated_at),createdAt:iso(row.created_at),
      lineName:String(row.line_name??'Business number'),lineRetired:row.line_retired===true,receipt});
   }
   return {truncated:r.rows.length>limit,work:r.rows.slice(0,limit).map(row=>({taskId:String(row.id),callId:String(row.call_id),status:String(row.status),
     assignedToMe:row.assigned_user_id===a.userId,unassigned:row.assigned_user_id===null,updatedAt:iso(row.updated_at),createdAt:iso(row.created_at),priority:taskPriority(row.priority),dueAt:taskDue(row.due_at),requestSource:row.caller_source==='capacity-busy'?'capacity-busy':row.caller_source==='sip-failure'?'sip-failure':'transfer-failure',
     lineName:String(row.line_name??'Business number'),lineRetired:row.line_retired===true})),handoffs,handoffsTruncated:routed.rows.length>limit};
  });
 }catch(e){return fail(reply,e);}});
 app.get(base+'/:id',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params);
  return await transaction(a,callId,async tx=>({...await recorded(tx,a,callId),task:await priorTask(tx,a,callId)}));
 }catch(e){return fail(reply,e);}});
 // Caller-requested human follow-up is distinct from a technical failure
 // investigation. The operator may take and disposition the actual native task;
 // this does not dial, deliver, or establish that a person received a response.
 const callerOutcome=z.enum(['no-further-action','operator-reported-handled','native-request-created']);
 const nativeDestination=z.enum(['techdeck','tradeflowkit','pulsedesk']);
 type NativeDestination=z.infer<typeof nativeDestination>;
 const nativeAccess=async(a:Actor,destination:NativeDestination)=>{const cache=a.nativeAccessCache??(a.nativeAccessCache=new Map());if(cache.has(destination))return cache.get(destination)===true;const access=await resolveTenantModuleAccess(a.userId,a.tenantId,destination,{requireTenantGrants:true});const allowed=access.hasAccess&&!access.viaPlatformRole&&(access.accessLevel==='manager'||access.accessLevel==='user'&&a.tenantManager===true);cache.set(destination,allowed);return allowed;};
 const nativeKind={techdeck:{table:'techdeck_tickets',removed:'deleted_at',path:'tickets'},pulsedesk:{table:'pulsedesk_requests',removed:'archived_at',path:'tickets'},tradeflowkit:{table:'tradeflowkit_leads',removed:'deleted_at',path:'leads'}} as const;
 // A current code match can optionally accompany the actual signed caller
 // request. The original match revision and active association are both
 // locked for the reviewed copy; never rely on a caller-supplied identity.
 async function matchedRoutingIdentity(tx:Tx,a:Actor,callId:string,routeDigest:string,write=false,manual=false){
  if(manual&&!a.tenantManager)return null;
  const matches=await tx.execute(sql`SELECT s.id AS session_id,s.version AS session_version,d.id AS association_id,d.version AS association_version
    FROM module_workflow_items s JOIN callcommand_calls c ON c.tenant_id=s.tenant_id AND c.id=${callId}
      AND c.direction='inbound' AND c.provider='twilio' AND c.provider_call_sid=s.data->>'providerSid' AND c.channel_id=s.data->>'channelId'
    JOIN module_workflow_items d ON d.tenant_id=s.tenant_id AND d.module_slug='callcommand-security-confirmation-private'
      AND d.item_type='security_confirmation_association_v1' AND d.id=s.data->>'associationId' AND d.version::text=s.data->>'associationVersion'
      AND d.status='active' AND d.deleted_at IS NULL
    WHERE s.tenant_id=${a.tenantId} AND s.module_slug='callcommand-security-confirmation-private' AND s.item_type='security_confirmation_session_v1'
      AND s.deleted_at IS NULL AND s.data->>'callId'=${callId} AND s.data->>'outcome'='code_matched'
      AND ${manual?sql`s.status='recorded' AND c.terminal_reconciled_at IS NOT NULL AND c.provider_outcome='completed' AND c.analyzed_at IS NULL AND EXISTS(
        SELECT 1 FROM callcommand_ingestion_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.source='twilio' AND e.provider_event_id=c.provider_call_sid||':incoming' AND e.status='processed')`:sql`EXISTS(SELECT 1 FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.call_id=task.call_id AND run.id=task.action_run_id
        WHERE task.tenant_id=c.tenant_id AND task.call_id=c.id AND task.status='in_progress' AND task.assigned_user_id=${a.userId}
          AND run.provider='operatoros' AND run.action_type='task' AND run.status='completed' AND run.reservation_status='completed'
          AND run.safe_result->>'callerRequestedFollowup'='true' AND COALESCE(run.safe_result->>'callerRequestSource','transfer-failure')<>'capacity-busy' AND run.idempotency_key LIKE task.call_id::text||':%:caller-requested-transfer-fallback:v1')`}
    LIMIT 2 ${write?sql`FOR SHARE OF s,d`:sql``}`);
  if(matches.rows.length!==1)return null;
  const identity=await securityIdentityForCall(tx,a.tenantId,callId);
  if(identity?.outcome!=='code_matched'||typeof identity.name!=='string'||typeof identity.company!=='string'||typeof identity.email!=='string')return null;
  const facts={name:identity.name,company:identity.company,email:identity.email};
  return {...facts,digest:createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,callId,routeDigest,matches.rows[0],facts])).digest('hex')};
 }
 async function nativeRoute(tx:Tx,a:Actor,callId:string,includeIdentity=true,lock=true){
  const r=await tx.execute(sql`SELECT ch.id AS line_id,ch.version AS line_version,f.id AS flow_id,f.active_version AS flow_version,i.id AS route_id,i.version AS route_version,i.data->>'destination' AS destination
   FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
   JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id AND f.product_mode='general' AND f.status='active' AND f.deleted_at IS NULL
   JOIN callcommand_flow_versions fv ON fv.tenant_id=f.tenant_id AND fv.flow_id=f.id AND fv.version=f.active_version
   JOIN module_workflow_items i ON i.tenant_id=ch.tenant_id AND i.module_slug='callcommand-ticket-routing-private' AND i.item_type='ticket_route_v1' AND i.deleted_at IS NULL
    AND i.status='recorded' AND i.data->>'flowId'=f.id::text AND i.data->>'flowVersion'=f.active_version::text
   WHERE c.tenant_id=${a.tenantId} AND c.id=${callId} AND ch.deleted_at IS NULL AND ch.status='active' AND ch.lifecycle_state<>'RELEASED'
   AND ch.product_mode='general' AND ch.routing_mode<>'msp' LIMIT 2 ${lock?sql`FOR SHARE OF ch,f,i`:sql``}`);
  if(r.rows.length!==1)return null;const row=r.rows[0],dest=nativeDestination.safeParse(row.destination);
  if(!dest.success||!await nativeAccess(a,dest.data))return null;
  const routeDigest=createHash('sha256').update(JSON.stringify([a.tenantId,callId,row.line_id,row.line_version,row.flow_id,row.flow_version,row.route_id,row.route_version,dest.data])).digest('hex');
  return {destination:dest.data,digest:routeDigest,matchedIdentity:includeIdentity?await matchedRoutingIdentity(tx,a,callId,routeDigest):null};
 }
 // A genuine carrier-completed inbound call may need a human technician
 // ticket before an AI summary exists. This is a separate operator-authored
 // native record; never manufacture analysis, caller identity or caller request.
 const manualKey=(callId:string)=>callId+':operator-reviewed-native-intake:v1';
 const manualNoActionKind='operator_reviewed_no_native_intake_v1';
 const noActionReason=z.enum(['information-only','no-business-followup-needed','unrelated-to-business']);
 const manualNoActionCommand=z.object({sourceVersion,destination:nativeDestination.nullable(),manualDestination:z.literal(true).optional(),routeDigest:z.string().regex(/^[a-f0-9]{64}$/),reason:noActionReason,confirmed:z.literal(true)}).strict().refine(v=>v.destination!==null||v.manualDestination===true);
 async function manualNoAction(tx:Tx,a:Actor,callId:string,source:string,routeDigest:string){
   const rows=await tx.execute(sql`SELECT id,status,created_at,data FROM module_workflow_items WHERE tenant_id=${a.tenantId} AND module_slug='callcommand-ticket-routing-private'
     AND item_type=${manualNoActionKind} AND deleted_at IS NULL AND data->>'callId'=${callId}
     AND data->>'sourceVersion'=${source} AND data->>'routeDigest'=${routeDigest} LIMIT 2`);
   if(rows.rows.length>1)throw stale();const row=rows.rows[0];if(!row)return null;
   const data=row.data as Record<string,unknown>,reason=noActionReason.safeParse(data.reason);
   if(row.status!=='recorded'||!id.safeParse(row.id).success||!reason.success||typeof data.commandDigest!=='string')throw stale();
   return {receiptId:String(row.id),reason:reason.data,reviewedAt:iso(row.created_at),noNativeWork:true as const};
 }

 const manualCommand=z.object({sourceVersion,destination:nativeDestination,manualDestination:z.literal(true).optional(),routeDigest:z.string().regex(/^[a-f0-9]{64}$/),
   note:z.string().trim().min(3).max(500).refine(v=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v)),priority:callerPriority,
   confirmed:z.literal(true),operationsOnlyApproved:z.boolean(),matchedIdentityDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
 async function manualReceipt(tx:Tx,a:Actor,callId:string){
   const rows=await tx.execute(sql`SELECT id,safe_result,provider_reference FROM callcommand_action_runs WHERE tenant_id=${a.tenantId} AND call_id=${callId}
    AND idempotency_key=${manualKey(callId)} AND provider='operatoros' AND reservation_status='completed' AND status='completed'
    AND safe_result->>'operatorReviewedNativeIntake'='true' LIMIT 2`);
   if(rows.rows.length>1)throw stale();const row=rows.rows[0];if(!row)return null;
   const facts=row.safe_result as Record<string,unknown>,dest=nativeDestination.safeParse(facts.manualNativeDestination),record=id.safeParse(facts.manualNativeRecordId);
   if(!dest.success||!record.success||row.provider_reference!==record.data)throw stale();
   if(!await nativeAccess(a,dest.data))throw new Refusal(403,'An original native handoff already exists. Current destination access is required to open it.');
   const kind=nativeKind[dest.data],found=await tx.execute(sql`SELECT id,status FROM ${sql.identifier(kind.table)} WHERE tenant_id=${a.tenantId} AND id=${record.data} AND ${sql.identifier(kind.removed)} IS NULL
     ${dest.data==='pulsedesk'?sql`AND is_patient_impacting=FALSE`:sql``} LIMIT 1`);
   return {destination:dest.data,recordId:found.rows.length===1?record.data:null,path:found.rows.length===1?'/modules/'+dest.data+'/'+kind.path+'/'+record.data:null,currentStatus:found.rows.length===1?String(found.rows[0].status):null,runId:String(row.id),externalDelivery:false,operatorReviewedOnly:true,matchedIdentityIncluded:facts.matchedIdentityIncluded===true,internalTaskIds:Array.isArray(facts.internalTaskIds)?facts.internalTaskIds.filter(v=>id.safeParse(v).success):[]};
 }
 // Manual choice is a one-call operator decision, not a saved routing change.
 // Hold the exact active flow/line and routing configuration stable at write.
 async function manualRouteChoices(tx:Tx,a:Actor,callId:string,selected:NativeDestination|undefined,write:boolean){
   const rows=(await tx.execute(sql`SELECT ch.id AS line_id,ch.version AS line_version,f.id AS flow_id,f.active_version AS flow_version
     FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
     JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id AND f.product_mode='general' AND f.status='active' AND f.deleted_at IS NULL
     JOIN callcommand_flow_versions fv ON fv.tenant_id=f.tenant_id AND fv.flow_id=f.id AND fv.version=f.active_version
     WHERE c.tenant_id=${a.tenantId} AND c.id=${callId} AND ch.deleted_at IS NULL AND ch.status='active'
       AND ch.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') AND ch.product_mode='general' AND ch.routing_mode<>'msp'
     LIMIT 2 ${write?sql`FOR SHARE OF ch,f`:sql``}`)).rows;
   if(rows.length!==1)return null;
   const row=rows[0],routes=(await tx.execute(sql`SELECT id,version,data->>'destination' AS destination FROM module_workflow_items
     WHERE tenant_id=${a.tenantId} AND module_slug='callcommand-ticket-routing-private' AND item_type='ticket_route_v1' AND deleted_at IS NULL AND status='recorded'
       AND data->>'flowId'=${String(row.flow_id)} AND data->>'flowVersion'=${String(row.flow_version)}
     LIMIT 2 ${write?sql`FOR SHARE`:sql``}`)).rows;
   if(routes.length>1)return null;
   const saved=routes[0],preferred=nativeDestination.safeParse(saved?.destination);
   // Respect actual external or native preferences: only explicit none or no
   // preference offers a separate manual destination. Never reroute delivery.
   const manual=!saved||saved.destination==='none';
   const choices:NativeDestination[]=[];
   if(manual){for(const dest of nativeDestination.options)if(await nativeAccess(a,dest))choices.push(dest);}
   const dest=manual?(selected&&choices.includes(selected)?selected:null):preferred.success&&await nativeAccess(a,preferred.data)?preferred.data:null;
   if(!manual&&selected)return null;
   const facts=[a.tenantId,callId,row.line_id,row.line_version,row.flow_id,row.flow_version,saved?.id??null,saved?.version??0];
   const scopeDigest=createHash('sha256').update(JSON.stringify([...facts,'manual-choice-no-work'])).digest('hex');
   return {choices,manual,destination:dest,digest:dest?createHash('sha256').update(JSON.stringify([...facts,dest])).digest('hex'):null,
     noActionDigest:manual?scopeDigest:dest?createHash('sha256').update(JSON.stringify([...facts,dest])).digest('hex'):null};
 }
 async function manualIntakeView(tx:Tx,a:Actor,callId:string,write=false,includeIdentity=false,selected?:NativeDestination){
   const original=await recorded(tx,a,callId,write),receipt=await manualReceipt(tx,a,callId);
   if(receipt)return {callId,sourceVersion:original.sourceVersion,eligible:false,destination:receipt.destination,routeDigest:null,receipt,noAction:null,matchedIdentity:null,manualDestination:false,manualSelectionAvailable:false,choices:[],internalTasks:[],noActionDigest:null,reason:'Original reviewed native work already exists.'};
   const evidence=(await tx.execute(sql`SELECT c.status,c.analyzed_at,c.provider_outcome,c.terminal_reconciled_at,c.channel_id,
    EXISTS(SELECT 1 FROM callcommand_ingestion_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.source='twilio' AND e.provider_event_id=c.provider_call_sid||':incoming' AND e.status='processed') AS signed_incoming,
    EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active') AS open_admission,
    EXISTS(SELECT 1 FROM callcommand_channels ch WHERE ch.tenant_id=c.tenant_id AND ch.id=c.channel_id AND ch.status='active' AND ch.deleted_at IS NULL AND ch.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING')) AS current_line,
    (EXISTS(SELECT 1 FROM callcommand_action_runs r WHERE r.tenant_id=c.tenant_id AND r.call_id=c.id AND
      (r.safe_result->>'callerRequestedFollowup'='true' OR r.safe_result->>'callerNativeDestination' IS NOT NULL OR r.safe_result->>'operatorReviewedNativeIntake'='true')) OR
     EXISTS(SELECT 1 FROM shared_resource_links l JOIN shared_resource_references src ON src.tenant_id=l.tenant_id AND src.id=l.source_reference_id
      WHERE l.tenant_id=c.tenant_id AND src.resource_type='callcommand_call' AND src.resource_id=c.id AND l.relationship IN ('call_generated_ticket','call_generated_job','call_generated_lead')) OR
     EXISTS(SELECT 1 FROM module_workflow_items i WHERE i.tenant_id=c.tenant_id AND i.module_slug='callcommand-ticket-routing-private' AND i.item_type='ticket_external_receipt_v1' AND i.deleted_at IS NULL AND i.data->>'callId'=c.id) OR
     EXISTS(SELECT 1 FROM callcommand_tickets t WHERE t.tenant_id=c.tenant_id AND t.call_id=c.id) OR
     EXISTS(SELECT 1 FROM callcommand_leads d WHERE d.tenant_id=c.tenant_id AND d.call_id=c.id)) AS existing_work
    FROM callcommand_calls c WHERE c.tenant_id=${a.tenantId} AND c.id=${callId}`)).rows[0];
   if(write){
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-ticket-routing:'+a.tenantId},0))`);
    // Retain current tenant grants during the exact reviewed write.
    await tx.execute(sql`SELECT tm.id FROM tenant_modules tm JOIN modules m ON m.id=tm.module_id WHERE tm.tenant_id=${a.tenantId} AND m.slug IN ('techdeck','tradeflowkit','pulsedesk') FOR SHARE OF tm`);
    await tx.execute(sql`SELECT g.id FROM tenant_user_module_access g JOIN modules m ON m.id=g.module_id WHERE g.tenant_id=${a.tenantId} AND g.user_id=${a.userId} AND m.slug IN ('techdeck','tradeflowkit','pulsedesk') FOR SHARE OF g`);
   }
   const eligibleEvidence=!!evidence&&evidence.signed_incoming===true&&evidence.open_admission===false&&evidence.current_line===true&&!!evidence.terminal_reconciled_at&&evidence.provider_outcome==='completed'
    &&['completed','failed','blocked','canceled'].includes(String(evidence.status))&&!evidence.analyzed_at&&evidence.existing_work===false;
   const route=eligibleEvidence?await manualRouteChoices(tx,a,callId,selected,write):null;
   // Generic internally recorded workflow tasks can supply the context for
   // a single native handoff. Explicit caller requests and existing native
   // work remain excluded by the protected-work evidence above.
   const taskRows=eligibleEvidence?(await tx.execute(sql`SELECT task.id,task.status,task.updated_at FROM callcommand_tasks task
     JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.call_id=task.call_id AND run.id=task.action_run_id
     WHERE task.tenant_id=${a.tenantId} AND task.call_id=${callId} AND run.action_type='task' AND run.provider='operatoros'
       AND run.status='completed' AND run.reservation_status='completed'
     ORDER BY task.id LIMIT 11 ${write?sql`FOR SHARE OF task,run`:sql``}`)).rows:[];
   const internalTasks=taskRows.slice(0,10).map(task=>({id:String(task.id),status:String(task.status),updatedAt:iso(task.updated_at)}));
   const taskDigest=(base:string|null)=>base&&internalTasks.length?createHash('sha256').update(JSON.stringify([base,internalTasks])).digest('hex'):base;
   const routeDigest=taskDigest(route?.digest??null),noActionDigest=taskDigest(route?.noActionDigest??null);
   const noAction=noActionDigest?await manualNoAction(tx,a,callId,original.sourceVersion,noActionDigest):null;
   const eligible=eligibleEvidence&&!!route?.destination&&!!routeDigest&&!noAction&&taskRows.length<=10;
   // No saved preference is not a failed intake. It means a reviewer must
   // choose an accessible native destination before any command is eligible.
   const manualSelectionAvailable=eligibleEvidence&&route?.manual===true&&route.choices.length>0&&!!noActionDigest&&!noAction&&taskRows.length<=10;
   const matchedIdentity=includeIdentity&&eligible&&routeDigest&&route?.destination!=='pulsedesk'?await matchedRoutingIdentity(tx,a,callId,routeDigest,write,true):null;
   const reason=noAction?'Operator reviewed this exact call and recorded no native work needed.':!evidence?'Current recorded call evidence is unavailable.':
     evidence.existing_work===true?'Existing caller-requested, native or external work is already recorded. Open the existing work or caller-requested human follow-up instead.':
     evidence.analyzed_at?'AI analysis already exists. Use the recorded analysis ticket review instead.':
     evidence.signed_incoming!==true?'Signed incoming provider evidence is not recorded; this call cannot create reviewed native work.':
     evidence.open_admission!==false?'The call still has an open or unreconciled admission.':
     evidence.current_line!==true?'The original phone line is not current.':
     !eligibleEvidence?'The provider and local call must both have completed terminal reconciliation.':
     taskRows.length>10?'Multiple existing internal tasks require an administrator to review the call before handoff.':
     !route?.destination?(route?.manual&&route.choices.length?'Choose a native destination for this call only. The saved phone line preference will not change.':'No accessible current native destination is available for this number.'):null;
   return {callId,sourceVersion:original.sourceVersion,eligible,destination:route?.destination??null,routeDigest,receipt:null,noAction,matchedIdentity,
     manualDestination:route?.manual===true,manualSelectionAvailable,choices:route?.choices??[],internalTasks,noActionDigest,reason};
 }
 // The existing ticket review desk must find actual signed completed-carrier
 // calls with absent analysis instead of forcing staff to search every call.
 // Only a redacted current eligible destination or an explicit per-call
 // manual-selection requirement is returned; neither authorizes a write.
 app.get(base+'/manual-intake-workday',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
   const a=actor(req,true);
   return await transaction(a,'manual-intake-workday',async tx=>{
     const limit=25;
     const candidates=await tx.execute(sql`SELECT c.id,c.created_at,ch.name AS line_name FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
       WHERE c.tenant_id=${a.tenantId} AND c.provider='twilio' AND c.direction='inbound' AND c.status IN ('completed','failed','blocked','canceled')
       AND c.provider_outcome='completed' AND c.terminal_reconciled_at IS NOT NULL AND c.analyzed_at IS NULL
       AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND ch.deleted_at IS NULL AND ch.status='active' AND ch.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING')
       AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts m WHERE m.tenant_id=c.tenant_id AND m.call_id=c.id)
       AND NOT EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active')
       AND EXISTS(SELECT 1 FROM callcommand_ingestion_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.source='twilio' AND e.provider_event_id=c.provider_call_sid||':incoming' AND e.status='processed')
       AND NOT EXISTS(SELECT 1 FROM callcommand_action_runs r WHERE r.tenant_id=c.tenant_id AND r.call_id=c.id AND (r.safe_result->>'callerRequestedFollowup'='true' OR r.safe_result->>'callerNativeDestination' IS NOT NULL OR r.safe_result->>'operatorReviewedNativeIntake'='true'))
       AND NOT EXISTS(SELECT 1 FROM module_workflow_items decision
         JOIN callcommand_flows f ON f.tenant_id=c.tenant_id AND f.id=ch.active_flow_id
         JOIN module_workflow_items route ON route.tenant_id=c.tenant_id AND route.module_slug='callcommand-ticket-routing-private' AND route.item_type='ticket_route_v1' AND route.deleted_at IS NULL
           AND route.data->>'flowId'=f.id AND route.data->>'flowVersion'=f.active_version::text
         WHERE decision.tenant_id=c.tenant_id AND decision.module_slug='callcommand-ticket-routing-private' AND decision.item_type=${manualNoActionKind}
           AND decision.deleted_at IS NULL AND decision.status='recorded' AND decision.data->>'callId'=c.id AND decision.data->>'sourceStamp'=c.updated_at::text
           AND decision.data->>'lineVersion'=ch.version::text AND decision.data->>'flowId'=f.id AND decision.data->>'flowVersion'=f.active_version::text
           AND decision.data->>'routeId'=route.id::text AND decision.data->>'routeVersion'=route.version::text)
       ORDER BY c.created_at DESC,c.id DESC LIMIT ${limit+1}`);
     const work:{callId:string;lineName:string;createdAt:string;destination:NativeDestination|null}[]=[];
     for(const row of candidates.rows.slice(0,limit)){
       const callId=id.safeParse(row.id);if(!callId.success)continue;
       // Reuse exact eligibility and all existing-work checks. This read has
       // no call or route row write lock; the reviewed action rechecks them.
       try{const v=await manualIntakeView(tx,a,callId.data);if((v.eligible&&v.destination)||v.manualSelectionAvailable)work.push({callId:callId.data,lineName:String(row.line_name??'Business number'),createdAt:iso(row.created_at),destination:v.destination});}
       catch(e){if(!(e instanceof Refusal))throw e;}
     }
     return {items:work,truncated:candidates.rows.length>limit};
   });
 }catch(e){return fail(reply,e);}});
 app.get(base+'/:id/manual-native-intake',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req,true),{id:callId}=z.object({id}).strict().parse(req.params);
  const query=z.object({destination:nativeDestination.optional()}).strict().parse(req.query);
  return await transaction(a,callId,tx=>manualIntakeView(tx,a,callId,false,true,query.destination));
 }catch(e){return fail(reply,e);}});
 // Decline creating new work after an explicit operator review. This only
 // resolves the exact absent-analysis queue revision, not future real analysis.
 app.post(base+'/:id/manual-native-intake/no-action',{...opts,bodyLimit:1024},async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
   const a=actor(req,true),{id:callId}=z.object({id}).strict().parse(req.params),input=manualNoActionCommand.parse(req.body);
   return await transaction(a,callId,async tx=>{
     await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-reviewed-request:'+a.tenantId+':'+callId},0))`);
     const selected=input.manualDestination?input.destination??undefined:undefined;
     const current=await manualIntakeView(tx,a,callId,true,false,selected),commandDigest=createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,callId,input])).digest('hex');
     if(current.noAction){
       const saved=(await tx.execute(sql`SELECT data->>'commandDigest' AS digest FROM module_workflow_items WHERE tenant_id=${a.tenantId} AND id=${current.noAction.receiptId}`)).rows[0];
       if(saved?.digest!==commandDigest)throw stale();return current;
     }
     const exactNoWorkScope=input.destination===null
       ? current.manualSelectionAvailable&&current.manualDestination&&current.destination===null&&current.noActionDigest===input.routeDigest
       : current.eligible&&current.destination===input.destination&&current.routeDigest===input.routeDigest;
     if(!exactNoWorkScope||current.sourceVersion!==input.sourceVersion)throw stale();
     // The exact call/route rows were already locked by manualIntakeView.
     // Persist their scalar versions so a completed decision cannot consume
     // every bounded discovery slot, and a changed route/source is a new review.
     const source=(await tx.execute(sql`SELECT c.updated_at::text AS source_stamp,ch.version AS line_version,f.id AS flow_id,f.active_version AS flow_version,i.id AS route_id,i.version AS route_version
       FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
       JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id LEFT JOIN module_workflow_items i ON i.tenant_id=ch.tenant_id
       AND i.module_slug='callcommand-ticket-routing-private' AND i.item_type='ticket_route_v1' AND i.deleted_at IS NULL AND i.status='recorded'
       AND i.data->>'flowId'=f.id AND i.data->>'flowVersion'=f.active_version::text
       WHERE c.tenant_id=${a.tenantId} AND c.id=${callId} LIMIT 2`)).rows;
     if(source.length!==1)throw stale();const stamp=source[0];
     const [saved]=await tx.insert(moduleWorkflowItems).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:'callcommand-ticket-routing-private',itemType:manualNoActionKind,
       status:'recorded',title:'Reviewed call without new native work',data:{callId,sourceVersion:input.sourceVersion,routeDigest:current.noActionDigest??input.routeDigest,destination:input.destination,reason:input.reason,commandDigest,
        sourceStamp:String(stamp.source_stamp),lineVersion:Number(stamp.line_version),flowId:String(stamp.flow_id),flowVersion:Number(stamp.flow_version),routeId:stamp.route_id==null?null:String(stamp.route_id),routeVersion:Number(stamp.route_version??0)}}).returning();
     if(!saved)throw stale();
     await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.operator_review.no_native_work',entityType:'callcommand_call',entityId:callId,metadata:{receiptId:saved.id,reason:input.reason}});
     const readback=await manualIntakeView(tx,a,callId,false,false,selected);if(readback.noAction?.receiptId!==saved.id)throw stale();
     return readback;
   });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id/manual-native-intake',{...opts,bodyLimit:3000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req,true),{id:callId}=z.object({id}).strict().parse(req.params),input=manualCommand.parse(req.body);
  return await transaction(a,callId,async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-reviewed-request:'+a.tenantId+':'+callId},0))`);
   const current=await manualIntakeView(tx,a,callId,true,false,input.manualDestination?input.destination:undefined),commandDigest=createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,callId,input])).digest('hex');
   if(current.receipt){
    const saved=(await tx.execute(sql`SELECT safe_result->>'commandDigest' AS digest FROM callcommand_action_runs WHERE tenant_id=${a.tenantId} AND id=${current.receipt.runId}`)).rows[0];
    if(saved?.digest!==commandDigest)throw stale();return current;
   }
   if(!current.eligible||current.sourceVersion!==input.sourceVersion||current.destination!==input.destination||current.routeDigest!==input.routeDigest||input.destination==='pulsedesk'&&!input.operationsOnlyApproved)throw stale();
   const matched=input.matchedIdentityDigest&&input.destination!=='pulsedesk'?await matchedRoutingIdentity(tx,a,callId,input.routeDigest,true,true):null;
   if(input.matchedIdentityDigest&&matched?.digest!==input.matchedIdentityDigest)throw new Refusal(409,'The current matched caller association changed. Reload the exact saved call before including it.');
   const identityNote=matched?securityIdentityText({outcome:'code_matched',name:matched.name,company:matched.company,email:matched.email}):'No caller identity is asserted.';
   const title='Operator-reviewed inbound call',description='Operator-authored review; no AI analysis, caller-requested follow-up or completed contact is asserted. Original CallCommand call: '+callId+'\n\n'+identityNote+'\n\n'+input.note;
   let recordId:string;
   if(input.destination==='tradeflowkit'){
    const created=await tx.execute(sql`INSERT INTO tradeflowkit_leads(tenant_id,created_by_user_id,source,status,name,email,service_type,description,urgency,source_id)
      VALUES(${a.tenantId},${a.userId},'phone','new',${matched?.name??'Unverified inbound caller'},${matched?.email??null},'Human intake review',${description},${input.priority==='urgent'?'urgent':'normal'},${'operator-reviewed:'+callId}) RETURNING id`);
    recordId=String(created.rows[0]?.id);
   }else if(input.destination==='techdeck'){
    const seq=await tx.execute(sql`INSERT INTO techdeck_ticket_sequences(tenant_id,last_number) VALUES(${a.tenantId},1)
      ON CONFLICT(tenant_id) DO UPDATE SET last_number=techdeck_ticket_sequences.last_number+1,updated_at=NOW() RETURNING last_number`);
    const created=await tx.execute(sql`INSERT INTO techdeck_tickets(tenant_id,number,created_by_user_id,title,description,priority,status)
      VALUES(${a.tenantId},${Number(seq.rows[0]?.last_number)},${a.userId},${title},${description},${input.priority==='urgent'?'critical':input.priority},'open') RETURNING id`);
    recordId=String(created.rows[0]?.id);
   }else{
    const seq=await tx.execute(sql`INSERT INTO pulsedesk_request_sequences(tenant_id,last_number) VALUES(${a.tenantId},1)
      ON CONFLICT(tenant_id) DO UPDATE SET last_number=pulsedesk_request_sequences.last_number+1,updated_at=NOW() RETURNING last_number`);
    const created=await tx.execute(sql`INSERT INTO pulsedesk_requests(tenant_id,number,created_by_user_id,summary,description,category,priority,status,location_label)
      VALUES(${a.tenantId},${Number(seq.rows[0]?.last_number)},${a.userId},${title},${description},'administrative',${input.priority==='urgent'?'critical':input.priority==='medium'?'normal':input.priority},'new','CallCommand intake') RETURNING id`);
    recordId=String(created.rows[0]?.id);
   }
   if(!id.safeParse(recordId).success)throw stale();
   const [run]=(await tx.execute(sql`INSERT INTO callcommand_action_runs(tenant_id,call_id,action_type,status,idempotency_key,provider,provider_reference,safe_result,reservation_status,completed_at)
     VALUES(${a.tenantId},${callId},${input.destination==='tradeflowkit'?'lead':'ticket'},'completed',${manualKey(callId)},'operatoros',${recordId},
      ${JSON.stringify({operatorReviewedNativeIntake:true,manualNativeDestination:input.destination,manualNativeRecordId:recordId,manualNativeRouteDigest:input.routeDigest,commandDigest,externalDelivery:false,operationsOnlyApproved:input.destination==='pulsedesk',matchedIdentityIncluded:!!matched,internalTaskIds:current.internalTasks?.map(t=>t.id)??[]})}::jsonb,'completed',NOW()) RETURNING id`)).rows;
   if(!run)throw stale();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.operator_review.native_handoff',entityType:'callcommand_call',entityId:callId,metadata:{destination:input.destination,recordId,operatorReviewedOnly:true}});
   const saved=await manualIntakeView(tx,a,callId);if(saved.receipt?.recordId!==recordId)throw stale();return saved;
  });
 }catch(e){return fail(reply,e);}});
 const nativeStatuses:Record<NativeDestination,readonly string[]>={techdeck:['open','in_progress','waiting_on_client','resolved','closed'],
  pulsedesk:['new','triage','assigned','waiting_department','waiting_vendor','in_progress','escalated','resolved','closed'],
  tradeflowkit:['new','contacted','qualified','follow_up','converted','lost']};
 const terminalNative=(destination:NativeDestination,status:string)=>destination==='tradeflowkit'?['converted','lost'].includes(status):['resolved','closed'].includes(status);
 const nativeReviewItem=z.object({recordVersion:z.number().int().positive(),status:z.string().max(40),reviewedAt:sourceVersion,digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
 const nativeReviewHistory=z.array(nativeReviewItem).max(12);
 async function nativeReceipt(tx:Tx,a:Actor,row:Record<string,unknown>,locked=false){
  const d=nativeDestination.safeParse(row.native_destination),r=id.safeParse(row.native_record);if(!d.success||!r.success||!await nativeAccess(a,d.data))return null;
  const kind=nativeKind[d.data],history=nativeReviewHistory.safeParse(row.native_reviews??[]);
  if(!history.success||new Set(history.data.map(x=>x.recordVersion+':'+x.status)).size!==history.data.length||
     history.data.some(x=>!terminalNative(d.data,x.status)))throw stale();
  const found=await tx.execute(sql`SELECT id,status,version,updated_at FROM ${sql.identifier(kind.table)}
    WHERE tenant_id=${a.tenantId} AND id=${r.data} AND ${sql.identifier(kind.removed)} IS NULL
    ${d.data==='pulsedesk'?sql`AND is_patient_impacting=FALSE`:sql``} LIMIT 1 ${locked?sql`FOR SHARE`:sql``}`);
  const latest=history.data.at(-1),receipt=found.rows[0],status=String(receipt?.status??''),recordVersion=Number(receipt?.version);
  const available=found.rows.length===1&&nativeStatuses[d.data].includes(status)&&Number.isSafeInteger(recordVersion)&&recordVersion>0;
  const terminal=available&&terminalNative(d.data,status),reviewed=available&&history.data.some(x=>x.recordVersion===recordVersion&&x.status===status);
  const mayReview=(row.assigned_user_id===a.userId||a.tenantManager===true)&&terminal&&(locked||!reviewed&&history.data.length<12);
  const reviewDigest=mayReview?createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,row.id,row.run_id,d.data,r.data,status,recordVersion,iso(receipt.updated_at)])).digest('hex'):null;
  return {destination:d.data,path:available?'/modules/'+d.data+'/'+kind.path+'/'+r.data:null,
    currentStatus:available?status:null,recordVersion:available?recordVersion:null,terminal,reviewed,reviewDigest,
    lastReview:latest?{status:latest.status,recordVersion:latest.recordVersion,reviewedAt:latest.reviewedAt}:null};
 }
 const callerAction=z.discriminatedUnion('action',[
  z.object({action:z.literal('claim'),taskId:id,expectedUpdatedAt:sourceVersion,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('release'),taskId:id,expectedUpdatedAt:sourceVersion,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('complete'),taskId:id,expectedUpdatedAt:sourceVersion,outcome:z.enum(['no-further-action','operator-reported-handled']),confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('route-native'),taskId:id,expectedUpdatedAt:sourceVersion,expectedSourceVersion:sourceVersion,destination:nativeDestination,routeDigest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true),operationsOnlyApproved:z.boolean(),matchedIdentityDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict(),
  z.object({action:z.literal('review-native'),taskId:id,expectedUpdatedAt:sourceVersion,reviewDigest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict()
 ]);
 async function callerTasks(tx:Tx,a:Actor,callId:string){
  const rows=(await tx.execute(sql`SELECT task.id,task.status,task.assigned_user_id,task.updated_at,task.priority,task.due_at AT TIME ZONE 'UTC' AS due_at,run.id AS run_id,run.safe_result->>'callerRequestSource' AS caller_source,run.safe_result->>'callerReviewOutcome' AS outcome,run.safe_result->>'callerNativeDestination' AS native_destination,run.safe_result->>'callerNativeRecordId' AS native_record,run.safe_result->'callerNativeReviewReceipts' AS native_reviews
    FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.call_id=task.call_id AND run.id=task.action_run_id
    WHERE task.tenant_id=${a.tenantId} AND task.call_id=${callId} AND run.provider='operatoros' AND run.action_type='task'
    AND run.status='completed' AND run.reservation_status='completed' AND run.safe_result->>'callerRequestedFollowup'='true'
    AND run.idempotency_key LIKE task.call_id::text||':%:caller-requested-transfer-fallback:v1'
    ORDER BY task.created_at,task.id LIMIT 11 FOR UPDATE OF task,run`)).rows;
  if(rows.length>10)throw stale();
  return rows;
 }
 const callerTaskView=async(tx:Tx,a:Actor,row:Record<string,unknown>)=>({id:String(row.id),status:String(row.status),assignedToMe:row.assigned_user_id===a.userId,unassigned:!row.assigned_user_id,updatedAt:iso(row.updated_at),priority:taskPriority(row.priority),dueAt:taskDue(row.due_at),requestSource:row.caller_source==='capacity-busy'?'capacity-busy':row.caller_source==='sip-failure'?'sip-failure':'transfer-failure',outcome:callerOutcome.safeParse(row.outcome).success?String(row.outcome):null,nativeReceipt:await nativeReceipt(tx,a,row)});
 app.get(base+'/:id/caller-requests',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params);
  return await transaction(a,callId,async tx=>{const current=await recorded(tx,a,callId);return {callId,sourceVersion:current.sourceVersion,nativeRoute:await nativeRoute(tx,a,callId),tasks:await Promise.all((await callerTasks(tx,a,callId)).map(row=>callerTaskView(tx,a,row)))};});
 }catch(e){return fail(reply,e);}});
 // Persist an internal review commitment on the original caller task, not
 // a promised callback or scheduled dial. Current reviewer or tenant manager.
 const callerSchedule=z.object({expectedUpdatedAt:sourceVersion,priority:callerPriority,dueAt:sourceVersion.nullable(),confirmed:z.literal(true)}).strict();
 app.patch(base+'/:id/caller-requests/:taskId/schedule',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),p=z.object({id,taskId:id}).strict().parse(req.params),input=callerSchedule.parse(req.body);
  if(input.dueAt&&(Date.parse(input.dueAt)<=Date.now()||Date.parse(input.dueAt)>Date.now()+366*86400000))throw new Refusal(400,'Choose a future internal review deadline within one year, or leave it unset.');
  return await transaction(a,p.id,async tx=>{
   await recorded(tx,a,p.id);const row=(await callerTasks(tx,a,p.id)).find(r=>r.id===p.taskId);
   if(!row||!a.tenantManager&&row.assigned_user_id!==a.userId)throw missing();
   if(!['open','in_progress'].includes(String(row.status))||iso(row.updated_at)!==input.expectedUpdatedAt||
     taskPriority(row.priority)===input.priority&&taskDue(row.due_at)===input.dueAt)throw stale();
   const result=await tx.execute(sql`UPDATE callcommand_tasks SET priority=${input.priority},due_at=CASE WHEN ${input.dueAt}::text IS NULL THEN NULL ELSE ${input.dueAt}::timestamptz AT TIME ZONE 'UTC' END,updated_at=NOW()
      WHERE tenant_id=${a.tenantId} AND id=${p.taskId} AND status=${String(row.status)} RETURNING id`);
   if(result.rows.length!==1)throw stale();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.caller_request.schedule_reviewed',entityType:'task',entityId:p.taskId,
     metadata:{moduleSlug:slug,callId:p.id,previousPriority:taskPriority(row.priority),previousDueAt:taskDue(row.due_at),priority:input.priority,dueAt:input.dueAt}});
   const saved=(await callerTasks(tx,a,p.id)).find(r=>r.id===p.taskId);if(!saved||taskPriority(saved.priority)!==input.priority||taskDue(saved.due_at)!==input.dueAt)throw stale();
   return {callId:p.id,taskId:p.taskId,priority:taskPriority(saved.priority),dueAt:taskDue(saved.due_at),updatedAt:iso(saved.updated_at)};
  });
 }catch(e){return fail(reply,e);}});
 // Dispatch a real caller request to an existing authorized team member.
 // Only an actual tenant administrator may choose or replace its reviewer.
 const dispatchGuard={...opts,preHandler:[...opts.preHandler,requireTenantAdmin]};
 const dispatchParams=z.object({id,taskId:id}).strict();
 const dispatchInput=z.object({reviewDigest:z.string().regex(/^[a-f0-9]{64}$/),assigneeId:id.nullable(),reason:z.enum(['initial-dispatch','operator-unavailable','responsibility-changed']),confirmed:z.literal(true)}).strict();
 async function callerDispatch(tx:Tx,a:Actor,callId:string,taskId:string,write=false,assigneeId?:string|null){
  if(!a.tenantManager)throw missing();
  const current=await recorded(tx,a,callId),row=(await callerTasks(tx,a,callId)).find(r=>r.id===taskId);
  if(!row||!['open','in_progress'].includes(String(row.status))||row.status==='open'&&row.assigned_user_id!==null||row.status==='in_progress'&&!row.assigned_user_id)throw stale();
  const bound=100;
  const members=(await tx.execute<{id:string;name:string;role:string}>(sql`SELECT u.id,u.name,m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
   WHERE m.tenant_id=${a.tenantId} AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL
   ORDER BY u.id LIMIT ${bound+1} ${write?sql`FOR SHARE OF m,u`:sql``}`)).rows;
  if(members.length>bound)throw new Refusal(409,'This organization has too many operators for one bounded dispatch review.');
  if(write&&assigneeId){
   await tx.execute(sql`SELECT tm.id FROM tenant_modules tm JOIN modules mod ON mod.id=tm.module_id WHERE tm.tenant_id=${a.tenantId} AND mod.slug=${slug} FOR SHARE OF tm`);
   await tx.execute(sql`SELECT g.id FROM tenant_user_module_access g JOIN modules mod ON mod.id=g.module_id WHERE g.tenant_id=${a.tenantId} AND g.user_id=${assigneeId} AND mod.slug=${slug} FOR SHARE OF g`);
  }
  const currentRoute=await nativeRoute(tx,a,callId);
  const decisions=await Promise.all(members.map(async member=>({member,access:await resolveTenantModuleAccess(member.id,a.tenantId,slug,{requireTenantGrants:true})})));
  const eligible=decisions.filter(x=>x.access.hasAccess&&!x.access.viaPlatformRole&&['user','manager'].includes(x.access.accessLevel));
  const candidates=await Promise.all(eligible.map(async ({member})=>{
    const access=currentRoute?await resolveTenantModuleAccess(member.id,a.tenantId,currentRoute.destination,{requireTenantGrants:true}):null;
    const canRoute=access?access.hasAccess&&!access.viaPlatformRole&&(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(member.role)):null;
    return {id:member.id,name:member.name,canRouteCurrentDestination:canRoute};
  }));
  const basis={callId,taskId,sourceVersion:current.sourceVersion,taskVersion:iso(row.updated_at),status:String(row.status),currentAssigneeId:row.assigned_user_id?String(row.assigned_user_id):null,
    nativeDestination:currentRoute?.destination??null,routeDigest:currentRoute?.digest??null,candidates};
  return {row,basis,reviewDigest:createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,basis])).digest('hex')};
 }
 app.get(base+'/:id/caller-requests/:taskId/assignment',dispatchGuard,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),p=dispatchParams.parse(req.params);
  return await transaction(a,p.id,async tx=>{const v=await callerDispatch(tx,a,p.id,p.taskId);return {...v.basis,reviewDigest:v.reviewDigest};});
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id/caller-requests/:taskId/assignment',dispatchGuard,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),p=dispatchParams.parse(req.params),input=dispatchInput.parse(req.body);
  return await transaction(a,p.id,async tx=>{
   const v=await callerDispatch(tx,a,p.id,p.taskId,true,input.assigneeId),previous=v.basis.currentAssigneeId;
   if(v.reviewDigest!==input.reviewDigest||previous===input.assigneeId||input.assigneeId!==null&&!v.basis.candidates.some(m=>m.id===input.assigneeId)||
      (previous===null)!==(input.reason==='initial-dispatch'))throw stale();
   const nextStatus=input.assigneeId===null?'open':'in_progress';
   const result=await tx.execute(sql`UPDATE callcommand_tasks SET assigned_user_id=${input.assigneeId},status=${nextStatus},updated_at=NOW()
     WHERE tenant_id=${a.tenantId} AND id=${p.taskId} AND status=${v.basis.status} AND assigned_user_id IS NOT DISTINCT FROM ${previous} RETURNING id`);
   if(result.rows.length!==1)throw stale();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:input.assigneeId===null?'callcommand.caller_request.manager_returned_to_queue':'callcommand.caller_request.dispatched',entityType:'task',entityId:p.taskId,
    metadata:{moduleSlug:slug,callId:p.id,priorAssignee:previous,assignedUserId:input.assigneeId,reason:input.reason}});
   const saved=(await callerTasks(tx,a,p.id)).find(r=>r.id===p.taskId);
   if(!saved||saved.assigned_user_id!==input.assigneeId||saved.status!==nextStatus)throw stale();
   return {callId:p.id,taskId:p.taskId,assignedUserId:input.assigneeId,status:nextStatus,updatedAt:iso(saved.updated_at)};
  });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id/caller-requests',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=callerAction.parse(req.body);
  return await transaction(a,callId,async tx=>{
   const current=await recorded(tx,a,callId);const row=(await callerTasks(tx,a,callId)).find(r=>r.id===input.taskId);
   if(!row)throw missing();
   // A native request is not resolved merely because it was routed. Record
   // an independent review of its current terminal native row, not contact.
   if(input.action==='review-native'){
    if(row.status!=='completed'||row.outcome!=='native-request-created'||(row.assigned_user_id!==a.userId&&!a.tenantManager)||
      iso(row.updated_at)!==input.expectedUpdatedAt)throw stale();
    const receipt=await nativeReceipt(tx,a,row,true);
    if(!receipt||!receipt.path||!receipt.terminal)throw stale();
    const known=nativeReviewHistory.parse(row.native_reviews??[]);
    if(known.some(x=>x.digest===input.reviewDigest&&receipt.reviewDigest===input.reviewDigest&&x.recordVersion===receipt.recordVersion&&x.status===receipt.currentStatus)){
      return {callId,sourceVersion:current.sourceVersion,nativeRoute:await nativeRoute(tx,a,callId),tasks:await Promise.all((await callerTasks(tx,a,callId)).map(r=>callerTaskView(tx,a,r)))};
    }
    if(receipt.reviewed||receipt.reviewDigest!==input.reviewDigest||!receipt.recordVersion||!receipt.currentStatus||known.length>=12)throw stale();
    const reviewedAt=new Date().toISOString();
    const review=nativeReviewItem.parse({recordVersion:receipt.recordVersion,status:receipt.currentStatus,reviewedAt,digest:input.reviewDigest});
    await tx.execute(sql`UPDATE callcommand_action_runs SET safe_result=safe_result||${JSON.stringify({callerNativeReviewReceipts:[...known,review]})}::jsonb,updated_at=NOW()
      WHERE tenant_id=${a.tenantId} AND id=${String(row.run_id)}`);
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.caller_request.native_outcome_reviewed',entityType:'task',entityId:input.taskId,
      metadata:{moduleSlug:slug,callId,destination:receipt.destination,recordVersion:review.recordVersion,status:review.status}});
    return {callId,sourceVersion:current.sourceVersion,nativeRoute:await nativeRoute(tx,a,callId),tasks:await Promise.all((await callerTasks(tx,a,callId)).map(r=>callerTaskView(tx,a,r)))};
   }
   if(input.action==='claim'?row.assigned_user_id!==null:row.assigned_user_id!==a.userId)throw missing();
   const expected=input.action==='claim'?'open':'in_progress',next=input.action==='claim'?'in_progress':input.action==='release'?'open':'completed';
   if(row.status!==expected||iso(row.updated_at)!==input.expectedUpdatedAt)throw stale();
   if(input.action==='route-native'){
    if(current.sourceVersion!==input.expectedSourceVersion||input.destination==='pulsedesk'&&!input.operationsOnlyApproved)throw stale();
    // Serialize with analyzed native routing for the same call, and refuse existing
    // native outcomes. The new request describes only the signed follow-up fact.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-reviewed-request:'+a.tenantId+':'+callId},0))`);
    const route=await nativeRoute(tx,a,callId);
    if(!route||route.destination!==input.destination||route.digest!==input.routeDigest)throw stale();
    const prior=await tx.execute(sql`SELECT 1 FROM callcommand_action_runs WHERE tenant_id=${a.tenantId} AND call_id=${callId}
     AND (safe_result->>'callerNativeDestination' IS NOT NULL OR safe_result->>'operatorReviewedNativeIntake'='true') UNION ALL SELECT 1 FROM shared_resource_links l
     JOIN shared_resource_references r ON r.tenant_id=l.tenant_id AND r.id=l.source_reference_id
     WHERE l.tenant_id=${a.tenantId} AND r.resource_type='callcommand_call' AND r.resource_id=${callId}
       AND l.relationship IN ('call_generated_ticket','call_generated_lead','call_generated_job') LIMIT 1`);
    if(prior.rows.length)throw new Refusal(409,'An original native call handoff already exists. Open it instead of creating duplicate work.');
    const title='Caller requested human follow-up';
    const matched=input.matchedIdentityDigest?await matchedRoutingIdentity(tx,a,callId,route.digest,true):null;
    if(input.matchedIdentityDigest&&(row.caller_source==='capacity-busy'||matched?.digest!==input.matchedIdentityDigest))throw new Refusal(409,'The current matched caller association changed. Reload and review before including identity.');
    const identityNote=matched?securityIdentityText({outcome:'code_matched',name:matched.name,company:matched.company,email:matched.email}):'No caller identity is asserted.';
    const description='Recorded caller requested human follow-up after '+(row.caller_source==='capacity-busy'?'assistant admission was refused':row.caller_source==='sip-failure'?'the automated assistant connection was not confirmed':'an unsuccessful transfer')+'. No requested issue, AI summary, or completed contact is asserted. Original CallCommand call: '+callId+'\n\n'+identityNote;
    const destination=input.destination,priority=taskPriority(row.priority);
    let recordId:string;
    if(destination==='tradeflowkit'){
     const inserted=await tx.execute(sql`INSERT INTO tradeflowkit_leads(tenant_id,created_by_user_id,source,status,name,email,service_type,description,urgency,source_id)
      VALUES(${a.tenantId},${a.userId},'phone','new',${matched?.name??'Unverified inbound caller'},${matched?.email??null},'Human follow-up',${description},${priority==='urgent'?'urgent':'normal'},${'caller-request:'+callId}) RETURNING id`);
     recordId=String(inserted.rows[0]?.id);
    }else if(destination==='techdeck'){
     const seq=await tx.execute(sql`INSERT INTO techdeck_ticket_sequences(tenant_id,last_number) VALUES(${a.tenantId},1)
       ON CONFLICT(tenant_id) DO UPDATE SET last_number=techdeck_ticket_sequences.last_number+1,updated_at=NOW() RETURNING last_number`);
     const inserted=await tx.execute(sql`INSERT INTO techdeck_tickets(tenant_id,number,created_by_user_id,title,description,priority,status)
       VALUES(${a.tenantId},${Number(seq.rows[0]?.last_number)},${a.userId},${title},${description},${priority==='urgent'?'critical':priority},'open') RETURNING id`);
     recordId=String(inserted.rows[0]?.id);
    }else{
     const seq=await tx.execute(sql`INSERT INTO pulsedesk_request_sequences(tenant_id,last_number) VALUES(${a.tenantId},1)
       ON CONFLICT(tenant_id) DO UPDATE SET last_number=pulsedesk_request_sequences.last_number+1,updated_at=NOW() RETURNING last_number`);
     const inserted=await tx.execute(sql`INSERT INTO pulsedesk_requests(tenant_id,number,created_by_user_id,summary,description,category,priority,status,location_label)
       VALUES(${a.tenantId},${Number(seq.rows[0]?.last_number)},${a.userId},${title},${description},'administrative',${priority==='urgent'?'critical':priority==='medium'?'normal':priority},'new','CallCommand intake') RETURNING id`);
     recordId=String(inserted.rows[0]?.id);
    }
    if(!id.safeParse(recordId).success)throw stale();
    await tx.execute(sql`UPDATE callcommand_action_runs SET safe_result=safe_result||${JSON.stringify({callerReviewOutcome:'native-request-created',callerNativeDestination:destination,callerNativeRecordId:recordId,callerNativeRouteDigest:route.digest,operationsOnlyApproved:destination==='pulsedesk',matchedRoutingIdentityIncluded:!!matched})}::jsonb,updated_at=NOW()
      WHERE tenant_id=${a.tenantId} AND id=${String(row.run_id)}`);
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.caller_request.native_handoff',entityType:destination==='tradeflowkit'?'tradeflowkit_lead':destination==='pulsedesk'?'pulsedesk_request':'techdeck_ticket',entityId:recordId,metadata:{moduleSlug:slug,callId,taskId:input.taskId,matchedRoutingIdentityIncluded:!!matched}});
   }
   const saved=(await tx.execute(sql`UPDATE callcommand_tasks SET status=${next},assigned_user_id=${input.action==='release'?null:a.userId},updated_at=NOW()
      WHERE tenant_id=${a.tenantId} AND id=${input.taskId} AND status=${expected} RETURNING id`)).rows[0];
   if(!saved)throw stale();
   if(input.action==='complete')await tx.execute(sql`UPDATE callcommand_action_runs SET safe_result=safe_result||${JSON.stringify({callerReviewOutcome:input.outcome})}::jsonb,updated_at=NOW()
     WHERE tenant_id=${a.tenantId} AND id=${String(row.run_id)}`);
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.caller_request.'+input.action,entityType:'task',entityId:input.taskId,
     metadata:{moduleSlug:slug,...(input.action==='complete'?{outcome:input.outcome}:{})}});
   return {callId,sourceVersion:current.sourceVersion,nativeRoute:await nativeRoute(tx,a,callId),tasks:await Promise.all((await callerTasks(tx,a,callId)).map(r=>callerTaskView(tx,a,r)))};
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
 // A manager can delegate the original technical investigation directly to
 // an eligible technician without taking personal ownership or resetting it.
 const investigationDispatchInput=z.object({reviewDigest:z.string().regex(/^[a-f0-9]{64}$/),assigneeId:id,reason:z.enum(['operator-unavailable','responsibility-changed']),confirmed:z.literal(true)}).strict();
 async function investigationDispatch(tx:Tx,a:Actor,callId:string,taskId:string,assigneeId?:string){
  if(!a.tenantManager)throw missing();
  const current=await recorded(tx,a,callId);
  const rows=await tx.execute(sql`SELECT task.id,task.status,task.assigned_user_id,task.updated_at
   FROM callcommand_action_runs run JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
   WHERE run.tenant_id=${a.tenantId} AND run.call_id=${callId} AND run.idempotency_key=${key(callId)} AND task.id=${taskId}
   AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed' FOR UPDATE OF task,run`);
  const row=rows.rows[0];if(rows.rows.length!==1||!['open','in_progress'].includes(String(row.status))||!row.assigned_user_id)throw stale();
  const limit=100;
  const members=(await tx.execute<{id:string;name:string;role:string}>(sql`SELECT u.id,u.name,m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=${a.tenantId} AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL
    ORDER BY u.id LIMIT ${limit+1} ${assigneeId?sql`FOR SHARE OF m,u`:sql``}`)).rows;
  if(members.length>limit)throw new Refusal(409,'Too many existing operators for one bounded investigation review.');
  if(assigneeId){
   await tx.execute(sql`SELECT tm.id FROM tenant_modules tm JOIN modules mod ON mod.id=tm.module_id WHERE tm.tenant_id=${a.tenantId} AND mod.slug=${slug} FOR SHARE OF tm`);
   await tx.execute(sql`SELECT g.id FROM tenant_user_module_access g JOIN modules mod ON mod.id=g.module_id WHERE g.tenant_id=${a.tenantId} AND g.user_id=${assigneeId} AND mod.slug=${slug} FOR SHARE OF g`);
  }
  const candidates=(await Promise.all(members.map(async member=>({member,access:await resolveTenantModuleAccess(member.id,a.tenantId,slug,{requireTenantGrants:true})}))))
   .filter(x=>x.access.hasAccess&&!x.access.viaPlatformRole&&['user','manager'].includes(x.access.accessLevel))
   .map(({member})=>({id:member.id,name:member.name}));
  const basis={callId,taskId,sourceVersion:current.sourceVersion,taskVersion:iso(row.updated_at),status:String(row.status),currentAssigneeId:String(row.assigned_user_id),candidates};
  return {basis,reviewDigest:createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,basis])).digest('hex')};
 }
 app.get(base+'/:id/investigation/:taskId/assignment',dispatchGuard,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),p=dispatchParams.parse(req.params);
  return await transaction(a,p.id,async tx=>{const v=await investigationDispatch(tx,a,p.id,p.taskId);return {...v.basis,reviewDigest:v.reviewDigest};});
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id/investigation/:taskId/assignment',dispatchGuard,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),p=dispatchParams.parse(req.params),input=investigationDispatchInput.parse(req.body);
  return await transaction(a,p.id,async tx=>{
   const v=await investigationDispatch(tx,a,p.id,p.taskId,input.assigneeId),previous=v.basis.currentAssigneeId;
   if(v.reviewDigest!==input.reviewDigest||previous===input.assigneeId||!v.basis.candidates.some(m=>m.id===input.assigneeId))throw stale();
   const result=await tx.execute(sql`UPDATE callcommand_tasks SET assigned_user_id=${input.assigneeId},updated_at=NOW()
    WHERE tenant_id=${a.tenantId} AND id=${p.taskId} AND status=${v.basis.status} AND assigned_user_id=${previous} RETURNING id,status,assigned_user_id,updated_at`);
   const saved=result.rows[0];if(result.rows.length!==1||saved.status!==v.basis.status||saved.assigned_user_id!==input.assigneeId)throw stale();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.failure_followup.dispatched',entityType:'task',entityId:p.taskId,
    metadata:{moduleSlug:slug,callId:p.id,priorAssignee:previous,assignedUserId:input.assigneeId,status:v.basis.status,reason:input.reason}});
   return {callId:p.id,taskId:p.taskId,assignedUserId:input.assigneeId,status:v.basis.status,updatedAt:iso(saved.updated_at)};
  });
 }catch(e){return fail(reply,e);}});
 // Internal investigation deadlines are operational commitments, not a
 // promise of restored service or a scheduled customer/provider callback.
 app.patch(base+'/:id/investigation/:taskId/schedule',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),p=dispatchParams.parse(req.params),input=callerSchedule.parse(req.body);
  return await transaction(a,p.id,async tx=>{
   await recorded(tx,a,p.id);
   const rows=await tx.execute(sql`SELECT task.id,task.status,task.assigned_user_id,task.updated_at,task.priority,task.due_at AT TIME ZONE 'UTC' AS due_at
      FROM callcommand_action_runs run JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
      WHERE run.tenant_id=${a.tenantId} AND run.call_id=${p.id} AND run.idempotency_key=${key(p.id)} AND task.id=${p.taskId}
      AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed' FOR UPDATE OF task,run`);
   const row=rows.rows[0];if(rows.rows.length!==1||!a.tenantManager&&row.assigned_user_id!==a.userId)throw missing();
   const previousPriority=taskPriority(row.priority),previousDueAt=taskDue(row.due_at);
   if(!['open','in_progress'].includes(String(row.status))||iso(row.updated_at)!==input.expectedUpdatedAt||previousPriority===input.priority&&previousDueAt===input.dueAt)throw stale();
   if(input.dueAt!==previousDueAt&&input.dueAt&&(Date.parse(input.dueAt)<=Date.now()||Date.parse(input.dueAt)>Date.now()+366*86400000))throw new Refusal(400,'Choose a future internal investigation deadline within one year, or leave it unset.');
   const result=await tx.execute(sql`UPDATE callcommand_tasks SET priority=${input.priority},due_at=CASE WHEN ${input.dueAt}::text IS NULL THEN NULL ELSE ${input.dueAt}::timestamptz AT TIME ZONE 'UTC' END,updated_at=NOW()
    WHERE tenant_id=${a.tenantId} AND id=${p.taskId} AND status=${String(row.status)} RETURNING id,status,assigned_user_id,priority,due_at AT TIME ZONE 'UTC' AS due_at,updated_at`);
   const saved=result.rows[0];if(result.rows.length!==1||saved.status!==row.status||saved.assigned_user_id!==row.assigned_user_id||taskPriority(saved.priority)!==input.priority||taskDue(saved.due_at)!==input.dueAt)throw stale();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.failure_followup.schedule_reviewed',entityType:'task',entityId:p.taskId,
    metadata:{moduleSlug:slug,callId:p.id,previousPriority,previousDueAt,priority:input.priority,dueAt:input.dueAt}});
   return {callId:p.id,taskId:p.taskId,priority:taskPriority(saved.priority),dueAt:taskDue(saved.due_at),updatedAt:iso(saved.updated_at)};
  });
 }catch(e){return fail(reply,e);}});
 // A provider/operator review left unfinished can resume its original
 // investigation without inventing another task or deleting the prior review.
 const reopenInput=z.object({taskId:id,expectedUpdatedAt:sourceVersion,expectedSourceVersion:sourceVersion,priorOutcome:unresolvedOutcome,
    reason:z.enum(['additional-evidence','review-incomplete','provider-response-received']),confirmed:z.literal(true)}).strict();
 app.post(base+'/:id/reopen',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=reopenInput.parse(req.body);
  return await transaction(a,callId,async tx=>{
   const current=await recorded(tx,a,callId);if(current.sourceVersion!==input.expectedSourceVersion)throw stale();
   const rows=await tx.execute(sql`SELECT task.id,task.status,task.assigned_user_id,task.updated_at,run.id AS run_id,
      run.safe_result->>'investigationOutcome' AS outcome,run.safe_result->'investigationReopenHistory' AS reopen_history
    FROM callcommand_action_runs run JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
    WHERE run.tenant_id=${a.tenantId} AND run.call_id=${callId} AND run.idempotency_key=${key(callId)} AND task.id=${input.taskId}
    AND run.action_type='task' AND run.provider='operatoros' AND run.reservation_status='completed' AND run.status='completed' FOR UPDATE OF task,run`);
   const row=rows.rows[0];if(rows.rows.length!==1||row.assigned_user_id!==a.userId)throw missing();
   const history=investigationReopenHistory.safeParse(row.reopen_history??[]);
   if(!history.success||history.data.length>=12||row.status!=='completed'||iso(row.updated_at)!==input.expectedUpdatedAt||row.outcome!==input.priorOutcome)throw stale();
   const event={priorOutcome:input.priorOutcome,priorTaskVersion:input.expectedUpdatedAt,reopenedAt:new Date().toISOString(),reason:input.reason};
   const updated=await tx.execute(sql`UPDATE callcommand_tasks SET status='in_progress',updated_at=NOW() WHERE tenant_id=${a.tenantId} AND id=${input.taskId}
      AND assigned_user_id=${a.userId} AND status='completed' RETURNING id`);
   if(updated.rows.length!==1)throw stale();
   await tx.execute(sql`UPDATE callcommand_action_runs SET safe_result=(safe_result-'investigationOutcome')||${JSON.stringify({investigationReopenHistory:[...history.data,event]})}::jsonb,
    updated_at=NOW() WHERE tenant_id=${a.tenantId} AND id=${String(row.run_id)}`);
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.failure_followup.reopened',entityType:'task',entityId:input.taskId,
    metadata:{moduleSlug:slug,callId,...event}});
   const task=await priorTask(tx,a,callId);if(!task||task.id!==input.taskId||task.status!=='in_progress'||task.outcome!==null||task.previousReviews.length!==history.data.length+1)throw stale();
   return {...current,task};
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
   const description=current.failureKind==='local-admission-refused'?'Review recorded local assistant admission refusal and current local capacity evidence. Carrier or provider failure is not asserted.':
     current.failureKind==='local-configuration-blocked'?'Review recorded local routing policy refusal and current selected phone line configuration. Do not bypass caller verification, recording permission or consent.':
     current.failureKind==='ai-failure'?'Review recorded AI connection failure, saved phone line routing and connection health.':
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
