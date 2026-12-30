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
const callerPriority=z.enum(['low','medium','high','urgent']);
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string;tenantManager?:boolean;nativeAccessCache?:Map<string,boolean>};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No eligible recorded business call is available.');
const stale=()=>new Refusal(409,'The source call changed. Load the current failure evidence again.');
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
export function registerCallCommandManualIntakeRoutes(app:FastifyInstance){
 const opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:512};
 const actor=(raw:unknown):Actor=>{
  const r=raw as {tenantContext:{tenantId:string;viaPlatformRole?:boolean};user:{id:string};authTokenFingerprint?:string};
  if(r.tenantContext.viaPlatformRole||!r.authTokenFingerprint)throw missing();return {tenantId:r.tenantContext.tenantId,userId:r.user.id};
 };
 async function transaction<T>(a:Actor,callId:string,fn:(tx:Tx)=>Promise<T>){
  return db.transaction(async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-failure-followup:'+a.tenantId+':'+callId},0))`);
   const members=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
    eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
   if(members.length!==1)throw missing();a.tenantManager=['owner','admin'].includes(members[0].role);return fn(tx);
  });
 }
 function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Select the exact recorded call and confirm the operator review.'});
  throw e;
 }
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
 const manualNoActionCommand=z.object({sourceVersion,destination:nativeDestination,routeDigest:z.string().regex(/^[a-f0-9]{64}$/),reason:noActionReason,confirmed:z.literal(true)}).strict();
 async function manualNoAction(tx:Tx,a:Actor,callId:string,source:string,routeDigest:string){
   const rows=await tx.execute(sql`SELECT id,status,created_at,data FROM module_workflow_items WHERE tenant_id=${a.tenantId} AND module_slug='callcommand-ticket-routing-private'
     AND item_type=${manualNoActionKind} AND deleted_at IS NULL AND data->>'callId'=${callId}
     AND data->>'sourceVersion'=${source} AND data->>'routeDigest'=${routeDigest} LIMIT 2`);
   if(rows.rows.length>1)throw stale();const row=rows.rows[0];if(!row)return null;
   const data=row.data as Record<string,unknown>,reason=noActionReason.safeParse(data.reason);
   if(row.status!=='recorded'||!id.safeParse(row.id).success||!reason.success||typeof data.commandDigest!=='string')throw stale();
   return {receiptId:String(row.id),reason:reason.data,reviewedAt:iso(row.created_at),noNativeWork:true as const};
 }

 const manualCommand=z.object({sourceVersion,destination:nativeDestination,routeDigest:z.string().regex(/^[a-f0-9]{64}$/),
   note:z.string().trim().min(3).max(500).refine(v=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v)),priority:callerPriority,
   confirmed:z.literal(true),operationsOnlyApproved:z.boolean(),matchedIdentityDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
 async function manualReceipt(tx:Tx,a:Actor,callId:string){
   const rows=await tx.execute(sql`SELECT id,safe_result,provider_reference FROM callcommand_action_runs WHERE tenant_id=${a.tenantId} AND call_id=${callId}
    AND idempotency_key=${manualKey(callId)} AND provider='operatoros' AND reservation_status='completed' AND status='completed'
    AND safe_result->>'operatorReviewedNativeIntake'='true' LIMIT 2`);
   if(rows.rows.length>1)throw stale();const row=rows.rows[0];if(!row)return null;
   const facts=row.safe_result as Record<string,unknown>,dest=nativeDestination.safeParse(facts.manualNativeDestination),record=id.safeParse(facts.manualNativeRecordId);
   if(!dest.success||!record.success||row.provider_reference!==record.data||!await nativeAccess(a,dest.data))throw missing();
   const kind=nativeKind[dest.data],found=await tx.execute(sql`SELECT id,status FROM ${sql.identifier(kind.table)} WHERE tenant_id=${a.tenantId} AND id=${record.data} AND ${sql.identifier(kind.removed)} IS NULL
     ${dest.data==='pulsedesk'?sql`AND is_patient_impacting=FALSE`:sql``} LIMIT 1`);
   return {destination:dest.data,recordId:found.rows.length===1?record.data:null,path:found.rows.length===1?'/modules/'+dest.data+'/'+kind.path+'/'+record.data:null,currentStatus:found.rows.length===1?String(found.rows[0].status):null,runId:String(row.id),externalDelivery:false,operatorReviewedOnly:true,matchedIdentityIncluded:facts.matchedIdentityIncluded===true};
 }
 async function manualIntakeView(tx:Tx,a:Actor,callId:string,write=false,includeIdentity=false){
   const original=await recorded(tx,a,callId,write),receipt=await manualReceipt(tx,a,callId);
   if(receipt)return {callId,sourceVersion:original.sourceVersion,eligible:false,destination:receipt.destination,routeDigest:null,receipt,noAction:null,matchedIdentity:null,reason:'Original reviewed native work already exists.'};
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
    // Retain current tenant grants during the exact reviewed write.
    await tx.execute(sql`SELECT tm.id FROM tenant_modules tm JOIN modules m ON m.id=tm.module_id WHERE tm.tenant_id=${a.tenantId} AND m.slug IN ('techdeck','tradeflowkit','pulsedesk') FOR SHARE OF tm`);
    await tx.execute(sql`SELECT g.id FROM tenant_user_module_access g JOIN modules m ON m.id=g.module_id WHERE g.tenant_id=${a.tenantId} AND g.user_id=${a.userId} AND m.slug IN ('techdeck','tradeflowkit','pulsedesk') FOR SHARE OF g`);
   }
   const eligibleEvidence=!!evidence&&evidence.signed_incoming===true&&evidence.open_admission===false&&evidence.current_line===true&&!!evidence.terminal_reconciled_at&&evidence.provider_outcome==='completed'
    &&['completed','failed','blocked','canceled'].includes(String(evidence.status))&&!evidence.analyzed_at&&evidence.existing_work===false;
   const route=eligibleEvidence?await nativeRoute(tx,a,callId,false,write):null;
   const noAction=route?await manualNoAction(tx,a,callId,original.sourceVersion,route.digest):null;
   const matchedIdentity=includeIdentity&&route&&!noAction&&route.destination!=='pulsedesk'?await matchedRoutingIdentity(tx,a,callId,route.digest,write,true):null;
   return {callId,sourceVersion:original.sourceVersion,eligible:eligibleEvidence&&!!route&&!noAction,destination:route?.destination??null,routeDigest:route?.digest??null,receipt:null,noAction,matchedIdentity,
     reason:noAction?'Operator reviewed this exact call and recorded no native work needed.':!eligibleEvidence?'A signed terminal completed-carrier call without prior analysis or follow-up is required. Open existing work if present.':!route?'Choose an accessible current native ticket destination for this number first.':null};
 }
 app.get(base+'/:id/manual-native-intake',opts,async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params);
  return await transaction(a,callId,tx=>manualIntakeView(tx,a,callId,false,true));
 }catch(e){return fail(reply,e);}});
 // Decline creating new work after an explicit operator review. This only
 // resolves the exact absent-analysis queue revision, not future real analysis.
 app.post(base+'/:id/manual-native-intake/no-action',{...opts,bodyLimit:1024},async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
   const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=manualNoActionCommand.parse(req.body);
   return await transaction(a,callId,async tx=>{
     await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-reviewed-request:'+a.tenantId+':'+callId},0))`);
     const current=await manualIntakeView(tx,a,callId,true),commandDigest=createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,callId,input])).digest('hex');
     if(current.noAction){
       const saved=(await tx.execute(sql`SELECT data->>'commandDigest' AS digest FROM module_workflow_items WHERE tenant_id=${a.tenantId} AND id=${current.noAction.receiptId}`)).rows[0];
       if(saved?.digest!==commandDigest)throw stale();return current;
     }
     if(!current.eligible||current.sourceVersion!==input.sourceVersion||current.destination!==input.destination||current.routeDigest!==input.routeDigest)throw stale();
     // The exact call/route rows were already locked by manualIntakeView.
     // Persist their scalar versions so a completed decision cannot consume
     // every bounded discovery slot, and a changed route/source is a new review.
     const source=(await tx.execute(sql`SELECT c.updated_at::text AS source_stamp,ch.version AS line_version,f.id AS flow_id,f.active_version AS flow_version,i.id AS route_id,i.version AS route_version
       FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
       JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id JOIN module_workflow_items i ON i.tenant_id=ch.tenant_id
       AND i.module_slug='callcommand-ticket-routing-private' AND i.item_type='ticket_route_v1' AND i.deleted_at IS NULL AND i.status='recorded'
       AND i.data->>'flowId'=f.id AND i.data->>'flowVersion'=f.active_version::text
       WHERE c.tenant_id=${a.tenantId} AND c.id=${callId} LIMIT 2`)).rows;
     if(source.length!==1)throw stale();const stamp=source[0];
     const [saved]=await tx.insert(moduleWorkflowItems).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:'callcommand-ticket-routing-private',itemType:manualNoActionKind,
       status:'recorded',title:'Reviewed call without new native work',data:{callId,sourceVersion:input.sourceVersion,routeDigest:input.routeDigest,destination:input.destination,reason:input.reason,commandDigest,
        sourceStamp:String(stamp.source_stamp),lineVersion:Number(stamp.line_version),flowId:String(stamp.flow_id),flowVersion:Number(stamp.flow_version),routeId:String(stamp.route_id),routeVersion:Number(stamp.route_version)}}).returning();
     if(!saved)throw stale();
     await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.operator_review.no_native_work',entityType:'callcommand_call',entityId:callId,metadata:{receiptId:saved.id,reason:input.reason}});
     const readback=await manualIntakeView(tx,a,callId);if(readback.noAction?.receiptId!==saved.id)throw stale();
     return readback;
   });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:id/manual-native-intake',{...opts,bodyLimit:3000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');try{
  const a=actor(req),{id:callId}=z.object({id}).strict().parse(req.params),input=manualCommand.parse(req.body);
  return await transaction(a,callId,async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-reviewed-request:'+a.tenantId+':'+callId},0))`);
   const current=await manualIntakeView(tx,a,callId,true),commandDigest=createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,callId,input])).digest('hex');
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
      ${JSON.stringify({operatorReviewedNativeIntake:true,manualNativeDestination:input.destination,manualNativeRecordId:recordId,manualNativeRouteDigest:input.routeDigest,commandDigest,externalDelivery:false,operationsOnlyApproved:input.destination==='pulsedesk',matchedIdentityIncluded:!!matched})}::jsonb,'completed',NOW()) RETURNING id`)).rows;
   if(!run)throw stale();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'callcommand.operator_review.native_handoff',entityType:'callcommand_call',entityId:callId,metadata:{destination:input.destination,recordId,operatorReviewedOnly:true}});
   const saved=await manualIntakeView(tx,a,callId);if(saved.receipt?.recordId!==recordId)throw stale();return saved;
  });
 }catch(e){return fail(reply,e);}});
}
