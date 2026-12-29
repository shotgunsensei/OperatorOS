import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantModuleAccess,requireTenantModuleWriteAccess,requireTenantAdmin} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {enqueueOutboxMessage} from '../lib/shared-notification-outbox.js';
import {enqueueOutboundWebhook,validateOutboundWebhookUrl} from '../lib/shared-outbound-webhooks.js';
import {sanitizeSharedMetadata} from '../lib/shared-service-safety.js';
import {CALLCOMMAND_LIVE_BEHAVIORS,CALLCOMMAND_AFTER_HOURS,isWithinBusinessHours,legacyVoicemailSetupState,validateFlowGraph} from '../lib/callcommand-phase35.js';
import {withCallCommandRoutingLock} from '../lib/callcommand-routing-controls.js';
import {inspectCallCommandAdmissionCapacity} from '../lib/callcommand-capacity.js';
import {securityIdentityForCall,securityIdentityText,securityLineReadiness} from '../lib/callcommand-security-confirmation-service.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor=Pick<typeof db,'execute'|'select'>;
type Row=typeof items.$inferSelect;
const slug='callcommand-ai',lane='callcommand-ticket-routing-private',configKind='ticket_route_v1',receiptKind='ticket_external_receipt_v1';
const root='/v1/modules/callcommand-ai/product/ticket-routing',eventType='callcommand.ticket.requested.v1';
const destinations=['none','techdeck','tradeflowkit','pulsedesk','email','webhook'] as const;
type Destination=typeof destinations[number];
const external=(value:unknown)=>value==='email'||value==='webhook';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483646;
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validEmail=(v:unknown):v is string=>typeof v==='string'&&v.length<=254&&/^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(v)&&!/[\x00-\x1f\x7f]/.test(v);
const scope=(tenant:string,kind:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,lane),eq(items.itemType,kind),isNull(items.deletedAt)];
const authority=(raw:unknown)=>{const r=raw as {tenantContext:{tenantId:string;role:string};user:{id:string};params:Record<string,string>};return {tenant:r.tenantContext.tenantId,actor:r.user.id,admin:['owner','admin'].includes(r.tenantContext.role),params:r.params};};
async function lock(tx:Tx,tenant:string){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-ticket-routing:'+tenant},0))`);}
async function flow(ex:Executor,tenant:string,id:string,v:number){const r=await ex.execute(sql`SELECT f.id FROM callcommand_flows f JOIN callcommand_flow_versions fv ON fv.tenant_id=f.tenant_id AND fv.flow_id=f.id AND fv.version=${v} WHERE f.tenant_id=${tenant} AND f.id=${id} AND f.product_mode='general' AND f.status='active' AND f.active_version=${v} AND f.deleted_at IS NULL LIMIT 1`);return !!r.rows[0];}
async function config(ex:Executor,tenant:string,id:string,v:number){const rows=await ex.select().from(items).where(and(...scope(tenant,configKind),sql`${items.data}->>'flowId'=${id}`,sql`${items.data}->>'flowVersion'=${String(v)}`)).limit(2);if(rows.length>1)throw new Error('Ambiguous ticket route');return rows[0];}
function configView(row:Row|undefined){return {revision:row?.version??0,destination:String(row?.data.destination??'none'),email:row?.data.email??null,endpointId:row?.data.endpointId??null,endpointVersion:row?.data.endpointVersion??null};}
async function routeLineReview(ex:Executor,tenant:string,id:string,v:number){
 const boundLimit=100;
 const rows=await ex.execute(sql`SELECT id,name,version,product_mode,routing_mode,lifecycle_state FROM callcommand_channels
   WHERE tenant_id=${tenant} AND active_flow_id=${id} AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state<>'RELEASED'
   ORDER BY id LIMIT ${boundLimit+1}`);
 if(rows.rows.length>boundLimit||rows.rows.some(r=>r.product_mode!=='general'||r.routing_mode==='msp'||!uuid(r.id)||!version(r.version)))return null;
 const affectedLines=rows.rows.map(r=>({id:String(r.id),name:String(r.name),version:Number(r.version),lifecycleState:String(r.lifecycle_state)}));
 return {affectedLines,reviewDigest:digest([tenant,id,v,affectedLines])};
}
async function endpointOptions(ex:Executor,tenant:string){const r=await ex.execute(sql`SELECT e.id,e.name,e.endpoint_url,e.version FROM shared_webhook_endpoints e JOIN modules m ON m.id=e.module_id AND m.slug=${slug} WHERE e.tenant_id=${tenant} AND e.enabled=TRUE AND e.archived_at IS NULL AND e.event_types_json ? ${eventType} ORDER BY e.name,e.id LIMIT 51`);if(r.rows.length>50)return [];
 return r.rows.flatMap(row=>{try{const url=validateOutboundWebhookUrl(String(row.endpoint_url));return [{id:String(row.id),label:String(row.name),host:url.host,version:Number(row.version),fingerprint:createHash('sha256').update(url.toString()).digest('hex')}];}catch{return [];}});}
async function call(ex:Executor,tenant:string,id:string,lockSource=false){const r=await ex.execute(sql`SELECT c.id,c.flow_id,c.flow_version,c.status,c.updated_at,c.analyzed_at,c.priority FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id WHERE c.tenant_id=${tenant} AND c.id=${id} AND c.provider='twilio' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL AND c.direction IN ('inbound','outbound') AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id) LIMIT 1 ${lockSource?sql`FOR SHARE OF c,ch`:sql``}`);return r.rows[0];}
async function routeForCall(ex:Executor,tenant:string,id:string,lockSource=false){const c=await call(ex,tenant,id,lockSource);if(!c)return null;const sourceVersion=(c.updated_at instanceof Date?c.updated_at:new Date(String(c.updated_at))).toISOString();const route=uuid(c.flow_id)&&version(c.flow_version)?await config(ex,tenant,c.flow_id,c.flow_version):undefined;return {c,route,sourceVersion};}
async function preview(ex:Executor,tenant:string,actor:string,id:string,text:string,sourceVersion:string,lockSource=false,includeIdentity=false){const source=await routeForCall(ex,tenant,id,lockSource);if(!source||source.c.status!=='completed'||!source.c.analyzed_at||source.sourceVersion!==sourceVersion||!source.route||!external(source.route.data.destination))return null;
 const existingManual=await ex.execute(sql`SELECT id FROM callcommand_action_runs WHERE tenant_id=${tenant} AND call_id=${id} AND provider='operatoros' AND status='completed' AND reservation_status='completed'
   AND idempotency_key=call_id::text||':operator-reviewed-native-intake:v1' AND safe_result->>'operatorReviewedNativeIntake'='true' LIMIT 1`);
 if(existingManual.rows.length)return null;
 const {route,c}=source,choice=configView(route);const endpoints=choice.destination==='webhook'?await endpointOptions(ex,tenant):[];const endpoint=endpoints.find(e=>e.id===choice.endpointId&&e.version===choice.endpointVersion);
 if(choice.destination==='email'?!validEmail(choice.email):!endpoint)return null;
 const priority=['low','medium','high','urgent'].includes(String(c.priority))?String(c.priority):'medium';
 const identity=includeIdentity?await securityIdentityForCall(ex,tenant,id):null;
 if(includeIdentity&&identity?.outcome!=='code_matched')return null;
 const payload=sanitizeSharedMetadata({title:'CallCommand ticket request',summary:text,priority,reference:id,...(identity?{callerIdentity:{assurance:'code_matched_for_routing_only',name:identity.name,email:identity.email,company:identity.company}}:{})});
 const delivery=choice.destination==='email'?{channel:'email' as const,destination:String(choice.email),subject:'CallCommand ticket request',body:`Priority: ${priority}\nReference: ${id}\n\n${text}${identity?`\n\n${securityIdentityText(identity)}`:''}`}:{channel:'webhook' as const,destination:endpoint!.label+' ('+endpoint!.host+')',eventType,payload};
 const basis={tenant,actor,id,sourceVersion,routeId:route.id,revision:route.version,endpointId:choice.endpointId,endpointVersion:choice.endpointVersion,endpointFingerprint:endpoint?.fingerprint??null,delivery};
 return {basis,previewDigest:digest(basis),delivery,route,choice};}
function parsePreview(raw:unknown,confirm:boolean){if(!exact(raw,confirm?['text','sourceVersion','previewDigest','confirmed']:['text','sourceVersion'])&&!exact(raw,confirm?['text','sourceVersion','previewDigest','confirmed','includeIdentity']:['text','sourceVersion','includeIdentity'])||Object.hasOwn(raw as object,'includeIdentity')&&typeof (raw as Record<string,unknown>).includeIdentity!=='boolean'||typeof raw.text!=='string'||raw.text!==raw.text.trim()||raw.text.length<3||raw.text.length>500||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw.text)||typeof raw.sourceVersion!=='string'||raw.sourceVersion.length>40)return null;
 if(confirm&&(raw.confirmed!==true||typeof raw.previewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.previewDigest)))return null;return {text:raw.text,sourceVersion:raw.sourceVersion,previewDigest:confirm?String(raw.previewDigest):'',...(raw.includeIdentity===true?{includeIdentity:true}:{})};}
function historic(row:Row|undefined,actor:string,id:string){if(!row||row.status!=='recorded'||row.createdByUserId!==actor||row.data.callId!==id||!uuid(row.data.deliveryId)||!external(row.data.destination)||typeof row.data.previewDigest!=='string'||!['queued','suppressed'].includes(String(row.data.outcome)))return null;return {receiptId:row.id,callId:id,deliveryId:row.data.deliveryId,destination:row.data.destination,outcome:row.data.outcome,previewDigest:row.data.previewDigest};}
export function registerCallCommandTicketRoutingRoutes(app:FastifyInstance){const read=[requireTenantModuleAccess(slug)],admin=[...read,requireTenantModuleWriteAccess,requireTenantAdmin];

 // Separate the organization overflow policy from live activation and leases.
 // This editor supports only the existing refusal and verified human forwarding
 // behavior; it never starts a call or enables recording/queuing.
 async function busyPolicyReview(tx:Tx,tenant:string,write=false){
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-activation:'+tenant},0))`);
  if(write)await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
  const settings=(await tx.execute(sql`SELECT overflow_policy,overflow_forward_target_id,version FROM callcommand_tenant_runtime_settings
    WHERE tenant_id=${tenant} ${write?sql`FOR UPDATE`:sql``}`)).rows[0];
  const limit=100;
  const lines=(await tx.execute(sql`SELECT id,name,version,product_mode,routing_mode,phone_e164 FROM callcommand_channels
    WHERE tenant_id=${tenant} AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state<>'RELEASED'
    ORDER BY id LIMIT ${limit+1} ${write?sql`FOR UPDATE`:sql``}`)).rows;
  const targets=(await tx.execute(sql`SELECT id,label,updated_at,verified_at,phone_e164 FROM callcommand_transfer_targets
    WHERE tenant_id=${tenant} AND kind='external' AND status='active' AND verified_at IS NOT NULL AND phone_e164 IS NOT NULL AND deleted_at IS NULL
    ORDER BY id LIMIT ${limit+1} ${write?sql`FOR UPDATE`:sql``}`)).rows;
  if(lines.length>limit||targets.length>limit||lines.some(l=>!uuid(l.id)||!version(l.version)))return null;
  const safeTargets=targets.filter(t=>uuid(t.id)&&/^\+[1-9]\d{7,14}$/.test(String(t.phone_e164))&&!lines.some(l=>l.phone_e164===t.phone_e164));
  const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND provider='twilio'
    AND status IN ('queued','ringing','in_progress','answered','connected') LIMIT 1`);
  const reasons:string[]=[];
  if(!lines.length)reasons.push('Save a business phone number first.');
  if(lines.some(l=>l.product_mode!=='general'||l.routing_mode==='msp'))reasons.push('A specialized phone service shares this organization. Its separate routing controls are required.');
  if(open.rows.length)reasons.push('An unfinished live call exists. Review again once calls have ended.');
  const policy=String(settings?.overflow_policy??'refuse'),targetId=settings?.overflow_forward_target_id??null;
  if(!['refuse','forward','queue','voicemail'].includes(policy)||(settings&&!version(settings.version)))return null;
  const basis={policy,targetId,runtimeVersion:settings?Number(settings.version):0,affectedLines:lines.map(l=>({id:String(l.id),name:String(l.name),version:Number(l.version)})),
    verifiedTargets:safeTargets.map(t=>({id:String(t.id),label:String(t.label)})),reasons,eligible:reasons.length===0};
  return {...basis,digest:digest([tenant,basis,targets.map(t=>[t.id,t.updated_at,t.verified_at,digest(t.phone_e164)]),lines.map(l=>[l.id,digest(l.phone_e164),l.product_mode,l.routing_mode])])};
 }
 app.get(root+'/busy-policy',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant}=authority(req);
  try{const result=await withCallCommandRoutingLock(tenant,tx=>busyPolicyReview(tx,tenant));return result??reply.code(409).send({error:'Exact busy policy review unavailable.'});}
  catch{return reply.code(409).send({error:'Another routing update is in progress. Refresh before reviewing.'});}
 });
 app.patch(root+'/busy-policy',{preHandler:admin,bodyLimit:2000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor}=authority(req),raw=req.body;
  if(!exact(raw,['digest','policy','targetId','confirmed'])||raw.confirmed!==true||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||
    !(raw.policy==='refuse'&&raw.targetId===null||raw.policy==='forward'&&uuid(raw.targetId)))return reply.code(400).send({error:'Review the organization busy fallback and exact verified human destination.'});
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
    const before=await busyPolicyReview(tx,tenant,true);
    if(!before?.eligible||before.digest!==raw.digest||raw.policy==='forward'&&!before.verifiedTargets.some(t=>t.id===raw.targetId)||
      raw.policy===before.policy&&raw.targetId===before.targetId)return null;
    if(before.runtimeVersion===0){
      const inserted=await tx.execute(sql`INSERT INTO callcommand_tenant_runtime_settings(tenant_id,overflow_policy,overflow_forward_target_id)
        VALUES (${tenant},${raw.policy},${raw.targetId}) ON CONFLICT (tenant_id) DO NOTHING RETURNING version`);
      if(!inserted.rows.length)return null;
    }else{
      const updated=await tx.execute(sql`UPDATE callcommand_tenant_runtime_settings SET overflow_policy=${raw.policy},overflow_forward_target_id=${raw.targetId},
        version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND version=${before.runtimeVersion} RETURNING version`);
      if(!updated.rows.length)return null;
    }
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.busy_policy.updated',entityType:'tenant_runtime_settings',entityId:tenant,
      metadata:{priorPolicy:before.policy,policy:raw.policy,targetId:raw.targetId,affectedLineCount:before.affectedLines.length}});
    return busyPolicyReview(tx,tenant);
  });return saved??reply.code(409).send({error:'Busy policy, destination or routing changed, or an unfinished call prevents the edit. Reload the current review.'});}
  catch{return reply.code(409).send({error:'Busy policy update unconfirmed. Reload current saved policy.'});}
 });
 // Reuse a reviewed basic workflow as a separate draft, including the exact published revision.
 // Never reactivate an old revision or copy its prior routing/security policy,
 // provider settings, external delivery destination or automation.
 async function archivedDraftReview(tx:Tx,tenant:string,id:string,published=false){
  const row=(await tx.execute(sql`SELECT f.id,f.name,f.version,f.updated_at,f.start_node_key,v.graph_json
    FROM callcommand_flows f JOIN callcommand_flow_versions v ON v.tenant_id=f.tenant_id AND v.flow_id=f.id AND v.version=f.version
    WHERE f.tenant_id=${tenant} AND f.id=${id} AND f.status=${published?'active':'archived'} AND f.product_mode='general' AND f.deleted_at IS NULL
    AND (${!published} OR f.active_version=f.version) LIMIT 1 FOR SHARE OF f,v`)).rows[0];
  if(!row||!version(row.version))return null;
  let graph:ReturnType<typeof validateFlowGraph>['graph']|null=null;try{graph=validateFlowGraph(row.graph_json).graph;}catch{/* not reusable */}
  const node=graph?.nodes[0];
  const eligible=!!graph&&graph.nodes.length===1&&!!node&&graph.start===node.key&&row.start_node_key===node.key&&node.type==='action'&&!node.next&&!node.yes&&!node.no&&
    exact(node.config,['actionType','title'])&&node.config.actionType==='task'&&typeof node.config.title==='string'&&node.config.title.trim().length>0;
  const facts={sourceId:String(row.id),sourceName:String(row.name),sourceVersion:Number(row.version),eligible,taskTitle:eligible?String(node!.config.title):null};
  return {facts,graph:eligible?graph:null,digest:digest([tenant,facts,String(row.updated_at),eligible?graph:null])};
 }
 for(const published of [false,true]){
 const copyPath=root+(published?'/published-workflows':'/archived-workflows')+'/:id/copy-draft',recoveredDraftKind=published?'published_basic_workflow_copy_v1':'archived_basic_workflow_copy_v1';
 app.get(copyPath,{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);
  if(!uuid(params.id))return reply.code(404).send({error:'Current source workflow unavailable.'});
  try{const review=await withCallCommandRoutingLock(tenant,tx=>archivedDraftReview(tx,tenant,params.id,published));return review?{...review.facts,digest:review.digest}:reply.code(404).send({error:'Current source workflow unavailable.'});}
  catch{return reply.code(409).send({error:'Current source workflow unavailable for review.'});}
 });
 app.post(copyPath,{preHandler:admin,bodyLimit:2048},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  if(!uuid(params.id)||!exact(raw,['name','digest','requestId','confirmed'])||!uuid(raw.requestId)||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||raw.confirmed!==true||
    typeof raw.name!=='string'||raw.name!==raw.name.trim()||raw.name.length<1||raw.name.length>160||/[\x00-\x1f\x7f]/.test(raw.name))return reply.code(400).send({error:'Review and name the exact basic workflow copy.'});
  const requestId=raw.requestId,name=raw.name,commandDigest=digest([params.id,raw]);
  try{const result=await withCallCommandRoutingLock(tenant,async tx=>{
    await lock(tx,tenant);const review=await archivedDraftReview(tx,tenant,params.id,published);
    if(!review?.graph||review.digest!==raw.digest)return null;
    const prior=await tx.select().from(items).where(and(...scope(tenant,recoveredDraftKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
    if(prior.length){
      const receipt=prior[0];if(prior.length!==1||receipt.createdByUserId!==actor||receipt.data.commandDigest!==commandDigest||!uuid(receipt.data.draftId))return null;
      const draft=(await tx.execute(sql`SELECT id,name,version,status,active_version FROM callcommand_flows WHERE tenant_id=${tenant} AND id=${receipt.data.draftId} AND status='draft' AND product_mode='general' AND deleted_at IS NULL`)).rows[0];
      if(!draft||draft.name!==name||draft.version!==1)return null;
      return {sourceId:params.id,sourceVersion:review.facts.sourceVersion,requestId,flow:{id:String(draft.id),name,status:'draft',version:1}};
    }
    const duplicate=await tx.execute(sql`SELECT id FROM callcommand_flows WHERE tenant_id=${tenant} AND lower(name)=lower(${name}) AND deleted_at IS NULL AND status<>'archived' LIMIT 1`);
    if(duplicate.rows.length)return null;
    const created=(await tx.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,product_mode,status,start_node_key)
      VALUES(${tenant},${actor},${name},'general','draft',${review.graph.start}) RETURNING id`)).rows[0];
    if(!created||!uuid(created.id))throw Error('Exact draft creation unconfirmed.');
    await tx.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id)
      VALUES(${tenant},${created.id},1,${JSON.stringify(review.graph)}::jsonb,${JSON.stringify({valid:true,reachable:1})}::jsonb,${actor})`);
    await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:recoveredDraftKind,status:'recorded',title:published?'Published workflow draft copy':'Archived workflow draft copy',data:{requestId,commandDigest,sourceId:params.id,sourceVersion:review.facts.sourceVersion,draftId:created.id}});
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:published?'callcommand.workflow.published_copy_draft':'callcommand.workflow.archive_copy_draft',entityType:'call_flow',entityId:created.id,metadata:{sourceId:params.id,sourceVersion:review.facts.sourceVersion}});
    return {sourceId:params.id,sourceVersion:review.facts.sourceVersion,requestId,flow:{id:created.id,name,status:'draft',version:1}};
  });return result??reply.code(409).send({error:'The source revision, name or exact draft receipt changed. Refresh before continuing.'});}
  catch{return reply.code(409).send({error:'Draft copy unconfirmed. Review the exact original request before trying again.'});}
 });
 }

 // Rename recognizable saved routing labels without republishing a graph
 // or changing any assigned number, security policy or provider configuration.
 async function configurationLabel(tx:Tx,tenant:string,kind:'line'|'workflow',id:string,write=false){
   if(kind==='line'){
     const row=(await tx.execute(sql`SELECT id,name,version,updated_at::text AS stamp,profile_id,active_flow_id,status,lifecycle_state FROM callcommand_channels
       WHERE tenant_id=${tenant} AND id=${id} AND product_mode='general' AND routing_mode<>'msp' AND deleted_at IS NULL AND status<>'archived'
       AND lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') LIMIT 1 ${write?sql`FOR UPDATE`:sql``}`)).rows[0];
     if(!row||!version(row.version))return null;
     const facts={kind,id,name:String(row.name),version:Number(row.version),activeVersion:null,affectedLines:[{id,name:String(row.name),version:Number(row.version)}]};
     return {...facts,digest:digest([tenant,facts,row.stamp,row.profile_id,row.active_flow_id,row.status,row.lifecycle_state])};
   }
   const row=(await tx.execute(sql`SELECT id,name,version,active_version,updated_at::text AS stamp FROM callcommand_flows WHERE tenant_id=${tenant} AND id=${id}
     AND product_mode='general' AND status='active' AND deleted_at IS NULL LIMIT 1 ${write?sql`FOR UPDATE`:sql``}`)).rows[0];
   if(!row||!version(row.version)||!version(row.active_version)||!await flow(tx,tenant,id,row.active_version))return null;
   const linked=await routeLineReview(tx,tenant,id,row.active_version);if(!linked||linked.affectedLines.some(l=>l.lifecycleState==='RELEASE_PENDING'))return null;
   const facts={kind,id,name:String(row.name),version:Number(row.version),activeVersion:Number(row.active_version),affectedLines:linked.affectedLines.map(l=>({id:l.id,name:l.name,version:l.version}))};
   return {...facts,digest:digest([tenant,facts,row.stamp,linked.reviewDigest])};
 }
 app.get(root+'/configuration-label/:kind/:id',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req),kind=params.kind;
   if(!uuid(params.id)||(kind!=='line'&&kind!=='workflow'))return reply.code(404).send({error:'Exact saved configuration unavailable.'});
   try{const v=await withCallCommandRoutingLock(tenant,tx=>configurationLabel(tx,tenant,kind,params.id));return v??reply.code(404).send({error:'Exact saved configuration unavailable.'});}
   catch{return reply.code(409).send({error:'Configuration changed. Refresh the current saved settings.'});}
 });
 app.patch(root+'/configuration-label/:kind/:id',{preHandler:admin,bodyLimit:1024},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),kind=params.kind,raw=req.body;
   if(!uuid(params.id)||(kind!=='line'&&kind!=='workflow')||!exact(raw,['digest','name','confirmed'])||raw.confirmed!==true||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||
      typeof raw.name!=='string'||raw.name!==raw.name.trim()||!raw.name.length||raw.name.length>(kind==='line'?120:160)||/[\x00-\x1f\x7f]/.test(raw.name))
     return reply.code(400).send({error:'Review this exact saved label and enter a recognizable name.'});
   const name=raw.name;
   try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
     await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
     const before=await configurationLabel(tx,tenant,kind,params.id,true);if(!before||before.digest!==raw.digest||before.name===name)return null;
     const active=await tx.execute(sql`SELECT 1 FROM callcommand_calls c WHERE c.tenant_id=${tenant} AND c.provider='twilio'
       AND ${kind==='line'?sql`c.channel_id=${params.id}`:sql`(c.flow_id=${params.id} OR c.channel_id IN (SELECT id FROM callcommand_channels WHERE tenant_id=${tenant} AND active_flow_id=${params.id} AND deleted_at IS NULL))`}
       AND (c.status IN ('queued','ringing','in_progress','answered','connected') OR EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active')) LIMIT 1`);
     if(active.rows.length)return null;
     const table=kind==='line'?'callcommand_channels':'callcommand_flows';
     const duplicate=await tx.execute(sql`SELECT id FROM ${sql.identifier(table)} WHERE tenant_id=${tenant} AND id<>${params.id} AND product_mode='general'
       AND deleted_at IS NULL AND status<>'archived' AND lower(name)=lower(${name}) LIMIT 1`);
     if(duplicate.rows.length)return null;
     const updated=await tx.execute(sql`UPDATE ${sql.identifier(table)} SET name=${name},updated_at=NOW()${kind==='line'?sql`,version=version+1`:sql``}
       WHERE tenant_id=${tenant} AND id=${params.id} AND version=${before.version} RETURNING id`);
     if(!updated.rows[0])throw Error('Exact label changed.');
     const after=await configurationLabel(tx,tenant,kind,params.id);if(!after||after.name!==name||after.activeVersion!==before.activeVersion||after.version!==before.version+(kind==='line'?1:0))throw Error('Exact label readback unavailable.');
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.configuration_label.updated',entityType:kind==='line'?'channel':'call_flow',entityId:params.id,metadata:{version:after.version,activeVersion:after.activeVersion,assignmentsUnchanged:true}});
     return after;
   });return saved??reply.code(409).send({error:'The saved configuration changed, a name is in use, or a call is still active. Review again.'});}
   catch{return reply.code(409).send({error:'Saved label unconfirmed. Refresh before retrying.'});}
 });
 // Create a published but unassigned native workflow as one exact operation.
 // A later explicit line assignment reviews its current caller security policy;
 // never silently replace the number's prior workflow or external destination.
 const createWorkflowKind='published_workflow_creation_v1';
 const newWorkflowTemplates={
   receptionist:{actionType:'task',title:'Review caller follow-up'},
   support:{actionType:'ticket',title:'Respond to support caller'},
   after_hours:{actionType:'task',title:'Review after-hours request'},
   lead_capture:{actionType:'lead',title:'Review new phone lead'}
 } as const;
 app.post(root+'/published-workflows/create',{preHandler:admin,bodyLimit:4096},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor}=authority(req),raw=req.body;
   const safe=(v:unknown,max:number,min=0):v is string=>typeof v==='string'&&v.trim()===v&&v.length>=min&&v.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
   if(!exact(raw,['requestId','name','description','template','confirmed'])||raw.confirmed!==true||!uuid(raw.requestId)||!safe(raw.name,160,1)||!safe(raw.description,2000)||
     typeof raw.template!=='string'||!Object.hasOwn(newWorkflowTemplates,raw.template))return reply.code(400).send({error:'Choose and review an exact native workflow template.'});
   const name=raw.name,description=raw.description,template=raw.template as keyof typeof newWorkflowTemplates,requestId=raw.requestId;
   try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
     const commandHash=digest([tenant,actor,requestId,name,description,template]);
     const prior=await tx.select().from(items).where(and(...scope(tenant,createWorkflowKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
     if(prior.length){
       if(prior.length!==1||prior[0].createdByUserId!==actor||prior[0].data.commandHash!==commandHash||!uuid(prior[0].data.flowId))return null;
       const original=(await tx.execute(sql`SELECT id,name,status,version,active_version FROM callcommand_flows WHERE tenant_id=${tenant} AND id=${prior[0].data.flowId}
         AND product_mode='general' AND deleted_at IS NULL LIMIT 1`)).rows[0];
       if(!original||original.name!==name||original.status!=='active'||original.version!==1||original.active_version!==1)return null;
       const assigned=await tx.execute(sql`SELECT id FROM callcommand_channels WHERE tenant_id=${tenant} AND active_flow_id=${original.id} AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state<>'RELEASED' LIMIT 1`);
       if(assigned.rows.length)return null;
       return {flowId:original.id,name,status:'active',activeVersion:1,assigned:false,template};
     }
     const duplicate=await tx.execute(sql`SELECT id FROM callcommand_flows WHERE tenant_id=${tenant} AND lower(name)=lower(${name}) AND deleted_at IS NULL AND status<>'archived' LIMIT 1`);
     if(duplicate.rows.length)return null;
     const graph=validateFlowGraph({start:'follow-up',nodes:[{key:'follow-up',type:'action',config:newWorkflowTemplates[template]}]}).graph;
     const made=(await tx.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,description,product_mode,status,active_version,start_node_key,version)
       VALUES(${tenant},${actor},${name},${description},'general','active',1,${graph.start},1) RETURNING id`)).rows[0];
     if(!uuid(made?.id))throw Error('Exact workflow creation unconfirmed.');
     const flowId=made.id;
     await tx.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id)
       VALUES(${tenant},${flowId},1,${JSON.stringify(graph)}::jsonb,'{"valid":true,"reachable":1}'::jsonb,${actor})`);
     await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:createWorkflowKind,status:'recorded',title:'Reviewed native workflow creation',
       data:{requestId,commandHash,flowId,template}});
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.workflow.created_published',entityType:'call_flow',entityId:flowId,metadata:{version:1,assigned:false,template}});
     return {flowId,name,status:'active',activeVersion:1,assigned:false,template};
   });return saved??reply.code(409).send({error:'The workflow name is in use or that exact request requires review. Open saved workflows before trying again.'});}
   catch{return reply.code(409).send({error:'Workflow creation unconfirmed. Review saved workflows before another request.'});}
 });
 // Publish an existing reviewed basic task draft without assigning a phone
 // number or turning on any prior external routing/security configuration.
 async function basicDraftPublishReview(tx:Tx,tenant:string,id:string,write=false){
  const row=(await tx.execute(sql`SELECT f.id,f.name,f.status,f.version,f.active_version,f.updated_at,f.start_node_key,v.graph_json
    FROM callcommand_flows f JOIN callcommand_flow_versions v ON v.tenant_id=f.tenant_id AND v.flow_id=f.id AND v.version=f.version
    WHERE f.tenant_id=${tenant} AND f.id=${id} AND f.status='draft' AND f.product_mode='general' AND f.deleted_at IS NULL LIMIT 1
    ${write?sql`FOR UPDATE OF f`:sql`FOR SHARE OF f`} FOR SHARE OF v`)).rows[0];
  if(!row||!version(row.version))return null;
  let graph:ReturnType<typeof validateFlowGraph>['graph']|null=null;try{graph=validateFlowGraph(row.graph_json).graph;}catch{/* Invalid drafts cannot publish here. */}
  const node=graph?.nodes[0],basic=!!graph&&graph.nodes.length===1&&!!node&&graph.start===node.key&&row.start_node_key===node.key&&node.type==='action'&&!node.next&&!node.yes&&!node.no&&
    exact(node.config,['actionType','title'])&&node.config.actionType==='task'&&typeof node.config.title==='string'&&node.config.title.trim().length>0;
  const refs=(await tx.execute(sql`SELECT
    EXISTS(SELECT 1 FROM callcommand_channels WHERE tenant_id=${tenant} AND active_flow_id=${id} AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state<>'RELEASED') AS assigned,
    (EXISTS(SELECT 1 FROM callcommand_setup_orders WHERE tenant_id=${tenant} AND flow_id=${id} AND status NOT IN ('ready','canceled')) OR
    EXISTS(SELECT 1 FROM callcommand_number_orders WHERE tenant_id=${tenant} AND requested_flow_id=${id} AND operation_type='provision' AND provisioning_state NOT IN ('ACTIVE','RELEASED'))) AS pending,
    EXISTS(SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND flow_id=${id}) AS history,
    EXISTS(SELECT 1 FROM module_workflow_items WHERE tenant_id=${tenant} AND deleted_at IS NULL AND
      ((module_slug=${lane} AND item_type=${configKind}) OR (module_slug='callcommand-security-confirmation-private' AND item_type='security_confirmation_config_v1'))
      AND data->>'flowId'=${id}) AS prior_policy`)).rows[0];
  if(!refs)return null;
  const reasons:string[]=[];
  if(!basic)reasons.push('This review supports only a single internal follow-up task. More complex workflows require their own reviewed setup.');
  if(refs.assigned)reasons.push('A saved phone line already references this draft.');
  if(refs.pending)reasons.push('An unfinished number setup references this draft.');
  if(refs.history)reasons.push('An original call references this draft.');
  if(refs.prior_policy)reasons.push('A prior caller confirmation or ticket-routing policy references this draft.');
  const facts={flowId:id,name:String(row.name),version:Number(row.version),eligible:reasons.length===0,taskTitle:basic?String(node!.config.title):null,reasons};
  return {...facts,reviewDigest:digest([tenant,facts,String(row.updated_at),row.active_version,graph]),graph:basic?graph:null};
 }
 app.get(root+'/draft-workflows/:id/publish',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);
  if(!uuid(params.id))return reply.code(404).send({error:'Draft workflow unavailable.'});
  const review=await db.transaction(tx=>basicDraftPublishReview(tx,tenant,params.id));
  if(!review)return reply.code(404).send({error:'Draft workflow unavailable.'});
  const {graph:_internalGraph,...view}=review;return view;
 });
 app.post(root+'/draft-workflows/:id/publish',{preHandler:admin,bodyLimit:1024},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  if(!uuid(params.id)||!exact(raw,['reviewDigest','confirmed'])||typeof raw.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.reviewDigest)||raw.confirmed!==true)return reply.code(400).send({error:'Review and confirm the exact existing draft.'});
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
   const review=await basicDraftPublishReview(tx,tenant,params.id,true);
   if(!review?.eligible||review.reviewDigest!==raw.reviewDigest)return null;
   const updated=(await tx.execute(sql`UPDATE callcommand_flows SET status='active',active_version=version,updated_at=NOW()
    WHERE tenant_id=${tenant} AND id=${params.id} AND status='draft' AND version=${review.version} RETURNING id,name,version,active_version,status`)).rows[0];
   if(!updated||updated.active_version!==review.version||updated.status!=='active')throw Error('Exact draft publication unconfirmed.');
   await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.workflow.basic_draft_published',entityType:'call_flow',entityId:params.id,
    metadata:{version:review.version,assigned:false}});
   return {flowId:params.id,name:String(updated.name),version:review.version,activeVersion:review.version,status:'active',assigned:false};
  });return saved??reply.code(409).send({error:'The exact draft, revision or current references changed. Review again; no assignment was changed.'});}
  catch{return reply.code(409).send({error:'Draft publication unconfirmed. Refresh saved workflows before retrying.'});}
 });
 // Edit the exact same unassigned basic draft, creating a new native revision.
 // The previous draft revision is preserved and nothing becomes published.
 app.patch(root+'/draft-workflows/:id/basic-details',{preHandler:admin,bodyLimit:2048},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  const bounded=(v:unknown,max:number):v is string=>typeof v==='string'&&v===v.trim()&&v.length>=1&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
  if(!uuid(params.id)||!exact(raw,['reviewDigest','confirmed','name','taskTitle'])||typeof raw.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.reviewDigest)||raw.confirmed!==true||!bounded(raw.name,160)||!bounded(raw.taskTitle,160))return reply.code(400).send({error:'Review the exact draft and enter a short name and internal task title.'});
  const name=raw.name,taskTitle=raw.taskTitle;
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
   const review=await basicDraftPublishReview(tx,tenant,params.id,true);
   if(!review?.eligible||!review.graph||review.reviewDigest!==raw.reviewDigest||review.name===name&&review.taskTitle===taskTitle||review.version>=2147483646)return null;
   const duplicate=await tx.execute(sql`SELECT id FROM callcommand_flows WHERE tenant_id=${tenant} AND id<>${params.id} AND lower(name)=lower(${name}) AND deleted_at IS NULL AND status<>'archived' LIMIT 1`);
   if(duplicate.rows.length)return null;
   const graph=validateFlowGraph({start:review.graph.start,nodes:[{...review.graph.nodes[0],config:{actionType:'task',title:taskTitle}}]}).graph,nextVersion=review.version+1;
   await tx.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id)
    VALUES(${tenant},${params.id},${nextVersion},${JSON.stringify(graph)}::jsonb,${JSON.stringify({valid:true,reachable:1})}::jsonb,${actor})`);
   const updated=(await tx.execute(sql`UPDATE callcommand_flows SET name=${name},version=${nextVersion},updated_at=NOW()
    WHERE tenant_id=${tenant} AND id=${params.id} AND status='draft' AND version=${review.version} RETURNING id,name,version,status`)).rows[0];
   if(!updated||updated.version!==nextVersion||updated.status!=='draft'||updated.name!==name)throw Error('Exact draft edit unconfirmed.');
   await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.workflow.basic_draft_versioned',entityType:'call_flow',entityId:params.id,
    metadata:{previousVersion:review.version,version:nextVersion,assigned:false}});
   return {flowId:params.id,name,taskTitle,version:nextVersion,status:'draft',assigned:false};
  });return saved??reply.code(409).send({error:'Draft changed, is referenced, or its new name is already in use. Reload before editing.'});}
  catch{return reply.code(409).send({error:'Draft edit unconfirmed. Refresh existing workflows before retrying.'});}
 });
 // Account-level live readiness is not evidence for the exact business number.
 // Read only persisted native call/trace and current route configuration, with no
 // provider probe, caller identifiers, transcript, destination address or secret.
 app.get(root+'/lines/:id/evidence',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  const {tenant,actor,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'General phone line not available.'});
  const requestedCall=(req.query as {callId?:unknown})?.callId;
  if(requestedCall!==undefined&&!uuid(requestedCall))return reply.code(404).send({error:'Exact recorded inbound call not available for this phone line.'});
  const r=await db.execute(sql`SELECT ch.id,ch.version,ch.profile_id,ch.active_flow_id,
    p.version AS profile_version,p.status AS profile_status,p.deleted_at AS profile_deleted_at,p.product_mode AS profile_mode,
    f.active_version AS flow_version,f.status AS flow_status,f.deleted_at AS flow_deleted_at,f.product_mode AS flow_mode
    FROM callcommand_channels ch
    LEFT JOIN callcommand_profiles p ON p.tenant_id=ch.tenant_id AND p.id=ch.profile_id
    LEFT JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id
    WHERE ch.tenant_id=${tenant} AND ch.id=${params.id} AND ch.deleted_at IS NULL AND ch.product_mode='general' AND ch.routing_mode<>'msp' LIMIT 1`);
  const line=r.rows[0];if(!line)return reply.code(404).send({error:'General phone line not available.'});
  const profileId=uuid(line.profile_id)?String(line.profile_id):null,flowId=uuid(line.active_flow_id)?String(line.active_flow_id):null;
  const profileReady=!!profileId&&line.profile_status==='active'&&line.profile_mode==='general'&&!line.profile_deleted_at;
  const flowVersion=version(line.flow_version)?Number(line.flow_version):null;
  const flowReady=!!flowId&&!!flowVersion&&line.flow_status==='active'&&line.flow_mode==='general'&&!line.flow_deleted_at&&await flow(db,tenant,flowId,flowVersion);
  const callerConfirmation=await securityLineReadiness(tenant,String(params.id),flowReady?flowId:null,flowReady?flowVersion:null);
  const route=flowReady&&flowId&&flowVersion?await config(db,tenant,flowId,flowVersion):undefined,choice=configView(route);
  const destination=destinations.includes(choice.destination as Destination)?choice.destination:null;
  let destinationState=flowReady?'manual':'no-published-flow';
  if(flowReady&&destination==='email')destinationState=validEmail(choice.email)?'review-required':'configuration-incomplete';
  else if(flowReady&&destination==='webhook')destinationState=(await endpointOptions(db,tenant)).some(e=>e.id===choice.endpointId&&e.version===choice.endpointVersion)?'review-required':'configuration-incomplete';
  else if(flowReady&&destination&&destination!=='none'){const access=await resolveTenantModuleAccess(actor,tenant,destination);
    destinationState=access.hasAccess&&['user','manager'].includes(String(access.accessLevel))?'review-required':'native-write-access-unavailable';}
  else if(flowReady&&!destination)destinationState='configuration-incomplete';
  const callResult=await db.execute(sql`SELECT c.id,c.profile_id,c.flow_id,c.flow_version,c.status,c.created_at,c.completed_at,c.ended_at,
    c.realtime_status,c.realtime_connected_at,c.realtime_error_code,c.error_code,c.terminal_reconciled_at,c.provider_outcome,
    EXISTS(SELECT 1 FROM callcommand_flow_traces t WHERE t.tenant_id=c.tenant_id AND t.call_id=c.id AND t.flow_id=c.flow_id AND t.flow_version=c.flow_version) AS flow_trace
    FROM callcommand_calls c WHERE c.tenant_id=${tenant} AND c.channel_id=${params.id} AND c.provider='twilio' AND c.direction='inbound'
    AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id)
    ${requestedCall===undefined?sql``:sql`AND c.id=${String(requestedCall)}`} ORDER BY c.created_at DESC,c.id DESC LIMIT 5`);
  if(requestedCall!==undefined&&callResult.rows.length!==1)return reply.code(404).send({error:'Exact recorded inbound call not available for this phone line.'});
  const safe=(v:unknown,allowed:string[])=>typeof v==='string'&&allowed.includes(v)?v:null;
  const ts=(v:unknown)=>{if(!v)return null;const t=new Date(String(v));return Number.isFinite(t.getTime())?t.toISOString():null;};
  const knownErrors=['CALLCOMMAND_REALTIME_ACCEPT_DECLINED','CALLCOMMAND_REALTIME_ACCEPT_FAILED','CALLCOMMAND_REALTIME_ACCEPT_OUTCOME_UNKNOWN','CALLCOMMAND_REALTIME_CONFIGURATION_INACTIVE',
    'CALLCOMMAND_REALTIME_POLICY_UNSATISFIED','CALLCOMMAND_REALTIME_CAPACITY_UNAVAILABLE','CALLCOMMAND_REALTIME_CUSTODIAN_MISSING','CALLCOMMAND_REALTIME_NOT_CONFIGURED',
    'CALLCOMMAND_REALTIME_RECORDING_UNAVAILABLE','CALLCOMMAND_REALTIME_SETUP_FAILED','CALLCOMMAND_REALTIME_OWNER_EXPIRED','CALLCOMMAND_REALTIME_TIMEOUT',
    'CALLCOMMAND_REALTIME_PROVIDER_ERROR','CALLCOMMAND_REALTIME_SOCKET_CLOSED','CALLCOMMAND_REALTIME_RECOVERY_EXHAUSTED','CALLCOMMAND_REALTIME_RECOVERY_OPEN_FAILED',
    'CALLCOMMAND_REALTIME_PROCESS_STOPPED','CALLCOMMAND_REALTIME_CALLBACK_FAILED','CALLCOMMAND_REALTIME_CALL_CONFLICT','CALLCOMMAND_REALTIME_WEBHOOK_CONFLICT',
    'CALLCOMMAND_COMMERCIAL_LINE_NOT_READY','CALLCOMMAND_SIP_FAILED','CALLCOMMAND_SIP_BUSY','CALLCOMMAND_SIP_NO_ANSWER','CALLCOMMAND_SIP_CANCELED','CALLCOMMAND_SIP_AI_UNCONFIRMED'];
  // Recheck the original line and current flow revision before presenting the evidence.
  const current=await db.execute(sql`SELECT ch.version,ch.profile_id,ch.active_flow_id,p.version AS profile_version,p.status AS profile_status,f.active_version,f.status AS flow_status FROM callcommand_channels ch
    LEFT JOIN callcommand_profiles p ON p.tenant_id=ch.tenant_id AND p.id=ch.profile_id
    LEFT JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id
    WHERE ch.tenant_id=${tenant} AND ch.id=${params.id} AND ch.deleted_at IS NULL AND ch.product_mode='general' AND ch.routing_mode<>'msp' LIMIT 1`);
  const latest=current.rows[0];if(!latest||latest.version!==line.version||latest.profile_id!==line.profile_id||latest.active_flow_id!==line.active_flow_id||latest.active_version!==line.flow_version||latest.profile_version!==line.profile_version||latest.profile_status!==line.profile_status||latest.flow_status!==line.flow_status)
    return reply.code(409).send({error:'The saved phone line assignment changed; reload and check again.'});
  const latestRoute=flowReady&&flowId&&flowVersion?await config(db,tenant,flowId,flowVersion):undefined;
  if(latestRoute?.id!==route?.id||latestRoute?.version!==route?.version)return reply.code(409).send({error:'The preferred destination changed; reload and check again.'});
  const latestConfirmation=await securityLineReadiness(tenant,String(params.id),flowReady?flowId:null,flowReady?flowVersion:null);
  if(latestConfirmation.state!==callerConfirmation.state||latestConfirmation.revision!==callerConfirmation.revision)return reply.code(409).send({error:'Caller confirmation changed; reload and check again.'});
  const capacity=await inspectCallCommandAdmissionCapacity(tenant).catch(()=>null);
  const recentInbound=callResult.rows.filter(c=>uuid(c.id)).map(c=>({callId:String(c.id),createdAt:ts(c.created_at),completedAt:ts(c.completed_at),endedAt:ts(c.ended_at),
      status:safe(c.status,['ringing','in_progress','answered','connected','completed','failed','canceled','blocked','pending','queued']),
      realtimeStatus:safe(c.realtime_status,['pending','connecting','connected','completed','failed','disabled']),realtimeConnectedAt:ts(c.realtime_connected_at),
      realtimeErrorCode:safe(c.realtime_error_code,knownErrors),admissionBlock:safe(c.error_code,['CAPACITY_NO_ACTIVE_CAPACITY','CAPACITY_CAPACITY_EXHAUSTED','CAPACITY_CALLCOMMAND_RECONCILIATION_REQUIRED','CAPACITY_CALL_ALREADY_RELEASED','CAPACITY_REFUSED']),setupBlockReason:c.error_code==='CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED'?'security-confirmation-review-required':null,terminalReconciledAt:ts(c.terminal_reconciled_at),
      providerOutcome:safe(c.provider_outcome,['completed','failed','busy','no_answer','canceled','refused','voicemail','transferred']),
      profileMatch:profileReady&&uuid(c.profile_id)?c.profile_id===profileId?'matches-id':'different-id':'unconfirmed',
      workflowTrace:flowReady&&c.flow_trace===true&&uuid(c.flow_id)&&version(c.flow_version)?c.flow_id===flowId&&c.flow_version===flowVersion?'matches-revision':'different-revision':'unconfirmed'
    }));
  return {lineId:params.id,lineVersion:Number(line.version),callerConfirmationState:callerConfirmation.state,profileId,profileReady,profileVersion:version(line.profile_version)?line.profile_version:null,
    flowId,flowVersion,flowReady,ticketDestination:flowReady?destination:null,ticketRouteRevision:flowReady?choice.revision:null,ticketDestinationState:destinationState,
    checkedAt:new Date().toISOString(),lastInbound:recentInbound[0]??null,recentInbound,capacity,...(requestedCall===undefined?{}:{reviewedCallId:String(requestedCall)})};
 });
 // Finish missing native saved defaults without buying, activating or changing
 // provider routing. A valid existing assigned component is never replaced.
 const starterKind='line_starter_receipt_v1';
 async function starterView(tx:Tx,tenant:string,id:string,write=false){
   const line=(await tx.execute(sql`SELECT id,name,version,profile_id,active_flow_id,status,lifecycle_state,live_behavior,after_hours_behavior,
     recording_enabled,require_recording_consent FROM callcommand_channels WHERE tenant_id=${tenant} AND id=${id}
     AND product_mode='general' AND routing_mode<>'msp' AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING')
     LIMIT 1 ${write?sql`FOR UPDATE`:sql``}`)).rows[0];
   if(!line||!version(line.version))return null;
   const profile=line.profile_id?(await tx.execute(sql`SELECT id,name,version,fallback_behavior FROM callcommand_profiles WHERE tenant_id=${tenant} AND id=${line.profile_id}
     AND product_mode='general' AND status='active' AND deleted_at IS NULL LIMIT 1`)).rows[0]:null;
   const workflow=line.active_flow_id?(await tx.execute(sql`SELECT id,name,active_version FROM callcommand_flows WHERE tenant_id=${tenant} AND id=${line.active_flow_id}
     AND product_mode='general' AND status='active' AND deleted_at IS NULL LIMIT 1`)).rows[0]:null;
   if(line.profile_id&&!profile||line.active_flow_id&&(!workflow||!version(workflow.active_version)||!await flow(tx,tenant,String(line.active_flow_id),Number(workflow.active_version))))return null;
   const basis={lineId:id,lineName:String(line.name),lineVersion:Number(line.version),profile:profile?{id:String(profile.id),name:String(profile.name),version:Number(profile.version)}:null,
     workflow:workflow?{id:String(workflow.id),name:String(workflow.name),version:Number(workflow.active_version)}:null,liveBehavior:String(line.live_behavior),afterHoursBehavior:String(line.after_hours_behavior),status:String(line.status),
     lifecycleState:String(line.lifecycle_state),recordingEnabled:line.recording_enabled===true,recordingConsentRequired:line.require_recording_consent===true};
   return {...basis,digest:digest(basis),profileFallback:profile?String(profile.fallback_behavior):null};
 }
 app.get(root+'/lines/:id/starter',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Exact saved line unavailable.'});
   try{const v=await withCallCommandRoutingLock(tenant,tx=>starterView(tx,tenant,params.id));return v??reply.code(404).send({error:'Saved line or assigned components unavailable. Review existing settings separately.'});}
   catch{return reply.code(409).send({error:'Another routing change is in progress.'});}
 });
 app.post(root+'/lines/:id/starter',{preHandler:admin,bodyLimit:4096},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
   const text=(v:unknown,max:number,min=0):v is string=>typeof v==='string'&&v===v.trim()&&v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
   if(!uuid(params.id)||!raw||typeof raw!=='object'||!exact(raw,['digest','requestId','businessName','greeting','confirmed',...(Object.hasOwn(raw,'fallbackBehavior')?['fallbackBehavior']:[])])||raw.confirmed!==true||!uuid(raw.requestId)||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||!text(raw.businessName,120)||!text(raw.greeting,1000)||Object.hasOwn(raw,'fallbackBehavior')&&(typeof raw.fallbackBehavior!=='string'||!['callback','end_call'].includes(raw.fallbackBehavior)))return reply.code(400).send({error:'Review this exact saved line and starter receptionist.'});
   try{const result=await withCallCommandRoutingLock(tenant,async tx=>{
     await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
     const current=await starterView(tx,tenant,params.id,true);if(!current)return null;
     const commandHash=digest(raw),prior=await tx.select().from(items).where(and(...scope(tenant,starterKind),sql`${items.data}->>'requestId'=${raw.requestId}`)).limit(2);
     if(prior.length){
       if(prior.length!==1||prior[0].createdByUserId!==actor||prior[0].data.lineId!==params.id||prior[0].data.commandHash!==commandHash||prior[0].data.savedDigest!==current.digest)return null;
       return current;
     }
     if(current.digest!==raw.digest||current.profile&&current.workflow||current.profile&&(raw.businessName!==''||raw.greeting!==''||Object.hasOwn(raw,'fallbackBehavior'))||!current.profile&&(!text(raw.businessName,120,1)||!text(raw.greeting,1000,1)))return null;
     const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls c WHERE c.tenant_id=${tenant} AND c.channel_id=${params.id} AND c.provider='twilio'
       AND (c.status IN ('queued','ringing','in_progress','answered','connected') OR EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active')) LIMIT 1`);if(open.rows[0])return null;
     const fallback=raw.fallbackBehavior==='end_call'?'end_call':'callback';
     let profileId=current.profile?.id,flowId=current.workflow?.id;
     if(!profileId){
       const made=await tx.execute(sql`INSERT INTO callcommand_profiles(tenant_id,created_by_user_id,name,mode,greeting,intake_fields,status,script,tone,
         escalation_rules,product_mode,is_default,business_name,voice_id,personality,agent_purpose,business_description,business_hours_config,primary_language,
         fallback_behavior,recording_policy,transcription_policy,retention_days)
         VALUES (${tenant},${actor},${String(raw.businessName).slice(0,100)+' receptionist'},'receptionist',${raw.greeting},'[]'::jsonb,'active','','professional','[]'::jsonb,
           'general',FALSE,${raw.businessName},'alloy','professional','Answer calls, collect caller details and route requests safely.','','{"always":true}'::jsonb,'en-US',${fallback},'consent_required','consent_required',30) RETURNING id`);
       profileId=String(made.rows[0].id);
     }
     if(!flowId){
       const graph=validateFlowGraph({start:'general-reception',nodes:[{key:'general-reception',type:'action',config:{actionType:'task',title:'Follow up with caller'}}]}).graph;
       const made=await tx.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,description,product_mode,status,active_version,start_node_key,version)
         VALUES (${tenant},${actor},${'Reception for '+current.lineName.slice(0,100)},'Basic internal follow-up for this saved line.','general','active',1,'general-reception',1) RETURNING id`);
       flowId=String(made.rows[0].id);
       await tx.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id)
         VALUES (${tenant},${flowId},1,${JSON.stringify(graph)}::jsonb,'{"valid":true,"source":"saved_line_starter"}'::jsonb,${actor})`);
     }
     const changed=await tx.execute(sql`UPDATE callcommand_channels SET profile_id=${profileId},active_flow_id=${flowId},version=version+1,updated_at=NOW()
       WHERE tenant_id=${tenant} AND id=${params.id} AND version=${current.lineVersion} RETURNING id`);
     if(!changed.rows[0])throw Error('Exact line changed.');
     const saved=await starterView(tx,tenant,params.id);if(!saved||saved.profile?.id!==profileId||saved.workflow?.id!==flowId||saved.lineVersion!==current.lineVersion+1||saved.profileFallback!==(current.profile?current.profileFallback:fallback))throw Error('Exact starter readback unavailable.');
     await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:starterKind,title:'Reviewed saved line starter',status:'recorded',createdByUserId:actor,data:{lineId:params.id,requestId:String(raw.requestId),commandHash,savedDigest:saved.digest}});
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.line.starter.saved',entityType:'channel',entityId:params.id,metadata:{lineVersion:saved.lineVersion,createdProfile:!current.profile,createdWorkflow:!current.workflow}});
     return saved;
   });return result??reply.code(409).send({error:'Line, default assignment or unfinished call changed. Review its current setup.'});}
   catch{return reply.code(409).send({error:'Exact starter configuration unconfirmed. Reload the saved line before another request.'});}
 });
 // Exact configuration-only receptionist editor for a saved general phone line.
 const voices=['alloy','ash','ballad','coral','echo','sage','shimmer','verse','marin','cedar'];
 const fallbacks=['voicemail','transfer','callback','end_call'];
 async function receptionist(tx:Tx,tenant:string,lineId:string,write=false){
   const r=await tx.execute(sql`SELECT ch.id,ch.version,ch.profile_id,p.version AS profile_version,p.name AS profile_name,p.greeting,p.script,p.voice_id,p.fallback_behavior,p.after_hours_instructions,p.voicemail_greeting,p.business_name,p.department_name,p.agent_purpose,p.business_description
     FROM callcommand_channels ch JOIN callcommand_profiles p ON p.tenant_id=ch.tenant_id AND p.id=ch.profile_id
     WHERE ch.tenant_id=${tenant} AND ch.id=${lineId} AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND ch.status<>'archived' AND ch.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') AND ch.deleted_at IS NULL
     AND p.product_mode='general' AND p.status='active' AND p.deleted_at IS NULL LIMIT 1 ${write?sql`FOR UPDATE OF ch,p`:sql``}`);
   const p=r.rows[0];if(!p||!uuid(p.profile_id)||!version(p.version)||!version(p.profile_version)||!voices.includes(String(p.voice_id))||!fallbacks.includes(String(p.fallback_behavior)))return null;
   const boundLimit=100;
   const lines=await tx.execute(sql`SELECT id,version,name,product_mode,routing_mode FROM callcommand_channels WHERE tenant_id=${tenant} AND profile_id=${p.profile_id}
     AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state<>'RELEASED' ORDER BY id LIMIT ${boundLimit+1} ${write?sql`FOR UPDATE`:sql``}`);
   if(lines.rows.length>boundLimit||lines.rows.some(x=>x.product_mode!=='general'||x.routing_mode==='msp'||!uuid(x.id)||!version(x.version)))return null;
   const basis={lineId,lineVersion:Number(p.version),profileId:String(p.profile_id),profileVersion:Number(p.profile_version),
     profileName:String(p.profile_name),businessContext:{businessName:String(p.business_name??''),department:String(p.department_name??''),purpose:String(p.agent_purpose??''),description:String(p.business_description??'')},greeting:String(p.greeting??''),callGuidance:String(p.script??''),voiceId:String(p.voice_id),fallbackBehavior:String(p.fallback_behavior),
     afterHoursInstructions:String(p.after_hours_instructions??''),voicemailGreeting:String(p.voicemail_greeting??''),
     affectedLines:lines.rows.map(x=>({id:String(x.id),version:Number(x.version),name:String(x.name??'Business number')}))};
   if(!basis.affectedLines.some(x=>x.id===lineId))return null;return {...basis,digest:digest(basis)};
 }
 app.get(root+'/lines/:id/receptionist',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Exact assigned receptionist unavailable.'});
  try{const current=await withCallCommandRoutingLock(tenant,tx=>receptionist(tx,tenant,params.id));return current??reply.code(404).send({error:'Exact assigned receptionist unavailable.'});}
  catch{return reply.code(409).send({error:'Another routing change is in progress. Refresh and review again.'});}
 });
 app.patch(root+'/lines/:id/receptionist',{preHandler:admin,bodyLimit:16384},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  const safeText=(value:unknown,max:number,min=0):value is string=>typeof value==='string'&&value===value.trim()&&value.length>=min&&value.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
  const fields=['digest','confirmed','greeting','voiceId','fallbackBehavior','afterHoursInstructions','voicemailGreeting'];
  if(!uuid(params.id)||!raw||typeof raw!=='object'||!exact(raw,[...fields,...['businessContext','callGuidance','profileName'].filter(key=>Object.hasOwn(raw,key))])||raw.confirmed!==true||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||
    !safeText(raw.greeting,1000,1)||typeof raw.voiceId!=='string'||!voices.includes(raw.voiceId)||typeof raw.fallbackBehavior!=='string'||!fallbacks.includes(raw.fallbackBehavior)||!safeText(raw.afterHoursInstructions,4000)||!safeText(raw.voicemailGreeting,2000))return reply.code(400).send({error:'Review the exact receptionist settings and affected phone lines.'});
  if(Object.hasOwn(raw,'callGuidance')&&!safeText(raw.callGuidance,4000))return reply.code(400).send({error:'Keep call handling guidance within the receptionist runtime limit.'});
  if(Object.hasOwn(raw,'profileName')&&(!safeText(raw.profileName,120,1)||/[\x00-\x1f\x7f]/.test(raw.profileName)))return reply.code(400).send({error:'Enter a short recognizable receptionist name.'});
  const profileName=typeof raw.profileName==='string'?raw.profileName:undefined,callGuidance=typeof raw.callGuidance==='string'?raw.callGuidance:undefined;
  const business=raw.businessContext;
  if(Object.hasOwn(raw,'businessContext')&&(!exact(business,['businessName','department','purpose','description'])||
    !safeText(business.businessName,160)||!safeText(business.department,120)||!safeText(business.purpose,1500)||!safeText(business.description,2000)))
    return reply.code(400).send({error:'Keep public business context within the receptionist runtime limits.'});
  const context=business as {businessName:string;department:string;purpose:string;description:string}|undefined;
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
    const before=await receptionist(tx,tenant,params.id,true);if(!before||before.digest!==raw.digest)return null;
    const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND (profile_id=${before.profileId} OR channel_id IN (SELECT id FROM callcommand_channels WHERE tenant_id=${tenant} AND profile_id=${before.profileId} AND deleted_at IS NULL)) AND provider='twilio' AND (status IN ('queued','ringing','in_progress','answered','connected') OR EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=callcommand_calls.tenant_id AND l.call_id=callcommand_calls.id AND l.status='active')) LIMIT 1`);
    if(open.rows[0])return null;
    if(profileName!==undefined&&profileName!==before.profileName){
      const duplicate=await tx.execute(sql`SELECT id FROM callcommand_profiles WHERE tenant_id=${tenant} AND id<>${before.profileId} AND product_mode='general' AND deleted_at IS NULL AND status<>'archived' AND lower(name)=lower(${profileName}) LIMIT 1`);
      if(duplicate.rows.length)return null;
    }
    const result=await tx.execute(sql`UPDATE callcommand_profiles SET ${profileName!==undefined?sql`name=${profileName},`:sql``}greeting=${raw.greeting as string},voice_id=${String(raw.voiceId)},fallback_behavior=${String(raw.fallbackBehavior)},after_hours_instructions=${raw.afterHoursInstructions as string},voicemail_greeting=${raw.voicemailGreeting as string}${callGuidance!==undefined?sql`,script=${callGuidance}`:sql``}${context?sql`,business_name=${context.businessName},department_name=${context.department},agent_purpose=${context.purpose},business_description=${context.description}`:sql``},version=version+1,updated_at=NOW()
      WHERE tenant_id=${tenant} AND id=${before.profileId} AND version=${before.profileVersion} AND status='active' AND deleted_at IS NULL RETURNING id`);
    if(!result.rows[0])return null;await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.receptionist.behavior.updated',entityType:'receptionist_profile',entityId:before.profileId,metadata:{lineId:params.id,profileVersion:before.profileVersion+1,...(profileName!==undefined&&profileName!==before.profileName?{renamed:true}: {})}});
    return receptionist(tx,tenant,params.id);
  });return saved??reply.code(409).send({error:'The receptionist, affected lines or unfinished live calls changed, or the new name is already in use. Reload before editing.'});}
  catch{return reply.code(409).send({error:'The exact receptionist change could not be confirmed. Refresh before retrying.'});}
 });
 // Split one number from a shared general receptionist, without widening its
 // policies or silently losing advanced knowledge/identity-dependent rules.
 const splitKind='line_receptionist_split_v1';
 async function splitReview(tx:Tx,tenant:string,id:string,write=false){
   const current=await receptionist(tx,tenant,id,write),line=await starterView(tx,tenant,id);if(!current||!line||!line.workflow||line.profile?.id!==current.profileId)return null;
   const source=(await tx.execute(sql`SELECT id,version,advanced_prompt,recording_policy,transcription_policy,retention_days,data_permissions
     FROM callcommand_profiles WHERE tenant_id=${tenant} AND id=${current.profileId} AND status='active' AND deleted_at IS NULL LIMIT 1`)).rows[0];
   if(!source)return null;
   const cap=50;
   const knowledge=await tx.execute(sql`SELECT id,version,knowledge_type,title,content,priority,source_label FROM callcommand_agent_knowledge WHERE tenant_id=${tenant} AND profile_id=${current.profileId}
     AND enabled=TRUE AND deleted_at IS NULL ORDER BY priority,id LIMIT ${cap+1} ${write?sql`FOR SHARE`:sql``}`);
   const referenced=(await tx.execute(sql`SELECT
     EXISTS(SELECT 1 FROM callcommand_automation_rules WHERE tenant_id=${tenant} AND enabled=TRUE AND deleted_at IS NULL AND (position(${current.profileId} in conditions_json::text)>0 OR position(${current.profileId} in actions_json::text)>0)) AS automation,
     EXISTS(SELECT 1 FROM callcommand_flow_versions WHERE tenant_id=${tenant} AND flow_id=${line.workflow.id} AND version=${line.workflow.version} AND position(${current.profileId} in graph_json::text)>0) AS workflow,
     EXISTS(SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND channel_id=${id} AND provider='twilio' AND status IN ('queued','ringing','in_progress')) AS open_call`)).rows[0];
   const reasons:string[]=[];
   if(current.affectedLines.length<2)reasons.push('This receptionist is not shared by multiple saved lines.');
   if(String(source.advanced_prompt??'').trim()||knowledge.rows.length>cap||knowledge.rows.some(k=>k.knowledge_type!=='faq'||k.source_label!=='Reviewed public business FAQ'))reasons.push('Advanced prompt or non-FAQ knowledge must be reviewed separately. This quick split cannot copy it.');
   if(referenced.automation||referenced.workflow)reasons.push('A saved rule or workflow references the original receptionist identity.');
   if(referenced.open_call)reasons.push('An unfinished live call exists on this number.');
   const facts={lineId:id,lineVersion:current.lineVersion,profileId:current.profileId,profileVersion:current.profileVersion,profileName:current.profileName,
     workflowId:line.workflow.id,workflowVersion:line.workflow.version,affectedLines:current.affectedLines,faqCount:knowledge.rows.length,reasons,eligible:reasons.length===0};
   return {facts,digest:digest([facts,current.digest,line.digest,source,knowledge.rows,referenced]),knowledge:knowledge.rows};
 }
 app.get(root+'/lines/:id/dedicated-receptionist',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Exact shared receptionist unavailable.'});
   try{const v=await withCallCommandRoutingLock(tenant,tx=>splitReview(tx,tenant,params.id));return v?{...v.facts,digest:v.digest}:reply.code(404).send({error:'Exact shared receptionist unavailable.'});}
   catch{return reply.code(409).send({error:'Shared receptionist review unavailable.'});}
 });
 app.post(root+'/lines/:id/dedicated-receptionist',{preHandler:admin,bodyLimit:2048},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
   if(!uuid(params.id)||!exact(raw,['name','digest','requestId','confirmed'])||raw.confirmed!==true||!uuid(raw.requestId)||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||typeof raw.name!=='string'||raw.name!==raw.name.trim()||!raw.name.length||raw.name.length>120||/[\x00-\x1f\x7f]/.test(raw.name))return reply.code(400).send({error:'Review the exact shared receptionist and name the separate copy.'});
   try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
     const line=await starterView(tx,tenant,params.id,true);if(!line)return null;
     const hash=digest(raw),prior=await tx.select().from(items).where(and(...scope(tenant,splitKind),sql`${items.data}->>'requestId'=${raw.requestId}`)).limit(2);
     if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==actor||prior[0].data.lineId!==params.id||prior[0].data.hash!==hash||prior[0].data.savedDigest!==line.digest)return null;return line;}
     const v=await splitReview(tx,tenant,params.id,true);if(!v?.facts.eligible||v.digest!==raw.digest)return null;
     const made=await tx.execute(sql`INSERT INTO callcommand_profiles(tenant_id,created_by_user_id,name,mode,greeting,intake_fields,status,script,tone,escalation_rules,
       product_mode,is_default,business_name,department_name,voice_id,personality,agent_purpose,business_description,faqs,business_hours_config,holiday_schedule,
       primary_language,additional_languages,fallback_behavior,voicemail_greeting,after_hours_instructions,data_permissions,recording_policy,transcription_policy,retention_days,advanced_prompt)
       SELECT tenant_id,${actor},${raw.name},mode,greeting,intake_fields,'active',script,tone,escalation_rules,product_mode,FALSE,business_name,department_name,voice_id,
       personality,agent_purpose,business_description,faqs,business_hours_config,holiday_schedule,primary_language,additional_languages,fallback_behavior,voicemail_greeting,
       after_hours_instructions,data_permissions,recording_policy,transcription_policy,retention_days,advanced_prompt FROM callcommand_profiles
       WHERE tenant_id=${tenant} AND id=${v.facts.profileId} AND version=${v.facts.profileVersion} AND status='active' RETURNING id`);
     const id=String(made.rows[0]?.id??'');if(!uuid(id))throw Error('New profile unconfirmed.');
     // Preserve relative ordering even where the original FAQs share priority.
     const copyIds=v.knowledge.map(()=>randomUUID()).sort();
     for(const [index,faq] of v.knowledge.entries())await tx.execute(sql`INSERT INTO callcommand_agent_knowledge(id,tenant_id,profile_id,created_by_user_id,updated_by_user_id,knowledge_type,title,content,enabled,priority,source_label)
       VALUES (${copyIds[index]},${tenant},${id},${actor},${actor},'faq',${faq.title},${faq.content},TRUE,${faq.priority},'Reviewed public business FAQ')`);
     const changed=await tx.execute(sql`UPDATE callcommand_channels SET profile_id=${id},version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${params.id}
       AND version=${line.lineVersion} AND profile_id=${v.facts.profileId} RETURNING id`);if(!changed.rows[0])throw Error('Exact line changed.');
     const result=await starterView(tx,tenant,params.id);if(!result||result.profile?.id!==id||result.workflow?.id!==v.facts.workflowId||result.workflow.version!==v.facts.workflowVersion||result.lineVersion!==line.lineVersion+1)throw Error('Exact dedicated assignment unconfirmed.');
     await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:splitKind,title:'Reviewed separate receptionist assignment',status:'recorded',createdByUserId:actor,data:{lineId:params.id,requestId:String(raw.requestId),hash,savedDigest:result.digest}});
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.line.receptionist_split',entityType:'channel',entityId:params.id,metadata:{oldProfileId:v.facts.profileId,newProfileId:id,lineVersion:result.lineVersion}});
     return result;
   });return saved??reply.code(409).send({error:'Shared receptionist, assigned workflow or unfinished call changed. Review again.'});}
   catch{return reply.code(409).send({error:'Dedicated receptionist assignment unconfirmed. Refresh the saved line.'});}
 });
 // Separate the basic internal-follow-up workflow on one shared number.
 // Never detach enabled caller confirmation, copy external delivery, or clone
 // custom automation/graph behavior that cannot be proven equivalent.
 const workflowSplitKind='line_workflow_split_v1';
 async function workflowSplitReview(tx:Tx,tenant:string,id:string,write=false){
   const line=await starterView(tx,tenant,id,write);if(!line?.workflow||!line.profile)return null;
   const f=line.workflow;
   const source=(await tx.execute(sql`SELECT f.name,f.version,f.active_version,f.start_node_key,v.graph_json FROM callcommand_flows f
     JOIN callcommand_flow_versions v ON v.tenant_id=f.tenant_id AND v.flow_id=f.id AND v.version=f.active_version
     WHERE f.tenant_id=${tenant} AND f.id=${f.id} AND f.status='active' AND f.product_mode='general' AND f.deleted_at IS NULL LIMIT 1 ${write?sql`FOR SHARE OF f,v`:sql``}`)).rows[0];
   if(!source)return null;
   const boundLimit=100;
   const affected=await tx.execute(sql`SELECT id,name,version,product_mode,routing_mode FROM callcommand_channels WHERE tenant_id=${tenant} AND active_flow_id=${f.id}
     AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state<>'RELEASED' ORDER BY id LIMIT ${boundLimit+1}`);
   if(affected.rows.length>boundLimit||affected.rows.some(r=>r.product_mode!=='general'||r.routing_mode==='msp'))return null;
   const security=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,'callcommand-security-confirmation-private'),eq(items.itemType,'security_confirmation_config_v1'),isNull(items.deletedAt),sql`${items.data}->>'channelId'=${id}`)).limit(2);
   const route=configView(await config(tx,tenant,f.id,f.version));
   const refs=(await tx.execute(sql`SELECT
     EXISTS(SELECT 1 FROM callcommand_automation_rules WHERE tenant_id=${tenant} AND enabled=TRUE AND deleted_at IS NULL AND (position(${f.id} in conditions_json::text)>0 OR position(${f.id} in actions_json::text)>0)) AS automation,
     EXISTS(SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND channel_id=${id} AND provider='twilio' AND status IN ('queued','ringing','in_progress')) AS open_call`)).rows[0];
   const reasons:string[]=[];
   let graph:ReturnType<typeof validateFlowGraph>['graph']|null=null;
   try{graph=validateFlowGraph(source.graph_json).graph;}catch{ /* no copy */ }
   const node=graph?.nodes[0];
   if(!graph||graph.nodes.length!==1||!node||graph.start!==node.key||source.start_node_key!==node.key||node.type!=='action'||node.next||node.yes||node.no||node.config.actionType!=='task'||!exact(node.config,['actionType','title'])||typeof node.config.title!=='string'||!node.config.title.trim())reasons.push('Only the basic internal follow-up workflow can be separated here. Review custom workflow behavior directly.');
   if(affected.rows.length<2)reasons.push('This workflow is not shared by multiple saved numbers.');
   if(security.length>1||security.some(r=>r.data.enabled!==false))reasons.push('Caller Security Confirmation requires the original exact workflow association. This quick separation cannot change it.');
   if(refs.automation)reasons.push('An enabled automation references the original workflow.');
   if(refs.open_call)reasons.push('An unfinished live call exists on this number.');
   const facts={lineId:id,lineVersion:line.lineVersion,profileId:line.profile.id,workflowId:f.id,workflowVersion:f.version,workflowName:f.name,previousDestination:route.destination,
     affectedLines:affected.rows.map(r=>({id:String(r.id),name:String(r.name),version:Number(r.version)})),reasons,eligible:reasons.length===0};
   return {facts,graph,digest:digest([facts,line.digest,source,route,security.map(r=>[r.id,r.version,r.data.enabled]),refs])};
 }
 async function lockWorkflowSplit(tx:Tx,tenant:string){
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-security-confirmation:'+tenant},0))`);
   await lock(tx,tenant);
 }
 app.get(root+'/lines/:id/dedicated-workflow',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Exact shared workflow unavailable.'});
   try{const v=await withCallCommandRoutingLock(tenant,async tx=>{await lockWorkflowSplit(tx,tenant);return workflowSplitReview(tx,tenant,params.id);});return v?{...v.facts,digest:v.digest}:reply.code(404).send({error:'Exact shared workflow unavailable.'});}
   catch{return reply.code(409).send({error:'Shared workflow review unavailable.'});}
 });
 app.post(root+'/lines/:id/dedicated-workflow',{preHandler:admin,bodyLimit:2048},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
   if(!uuid(params.id)||!exact(raw,['name','digest','requestId','confirmed'])||raw.confirmed!==true||!uuid(raw.requestId)||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||typeof raw.name!=='string'||raw.name!==raw.name.trim()||!raw.name.length||raw.name.length>120||/[\x00-\x1f\x7f]/.test(raw.name))return reply.code(400).send({error:'Review this shared workflow and name the separate copy.'});
   try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
     await lockWorkflowSplit(tx,tenant);
     const line=await starterView(tx,tenant,params.id,true);if(!line)return null;
     const hash=digest(raw),prior=await tx.select().from(items).where(and(...scope(tenant,workflowSplitKind),sql`${items.data}->>'requestId'=${raw.requestId}`)).limit(2);
     if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==actor||prior[0].data.lineId!==params.id||prior[0].data.hash!==hash||prior[0].data.savedDigest!==line.digest)return null;return line;}
     const v=await workflowSplitReview(tx,tenant,params.id,true);if(!v?.facts.eligible||!v.graph||v.digest!==raw.digest)return null;
     const made=await tx.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,description,product_mode,status,active_version,start_node_key,version)
         VALUES (${tenant},${actor},${raw.name},'Separate basic internal follow-up for one saved number.','general','active',1,${v.graph.start},1) RETURNING id`);
     const id=String(made.rows[0]?.id??'');if(!uuid(id))throw Error('New workflow unconfirmed.');
     await tx.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id)
         VALUES (${tenant},${id},1,${JSON.stringify(v.graph)}::jsonb,'{"valid":true,"source":"saved_line_workflow_split"}'::jsonb,${actor})`);
     const changed=await tx.execute(sql`UPDATE callcommand_channels SET active_flow_id=${id},version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${params.id}
       AND version=${line.lineVersion} AND active_flow_id=${v.facts.workflowId} RETURNING id`);if(!changed.rows[0])throw Error('Exact line changed.');
     const result=await starterView(tx,tenant,params.id);if(!result||result.workflow?.id!==id||result.profile?.id!==v.facts.profileId||result.lineVersion!==line.lineVersion+1)throw Error('Exact dedicated workflow unconfirmed.');
     await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:workflowSplitKind,title:'Reviewed separate basic workflow',status:'recorded',createdByUserId:actor,data:{lineId:params.id,requestId:String(raw.requestId),hash,savedDigest:result.digest}});
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.line.workflow_split',entityType:'channel',entityId:params.id,metadata:{oldFlowId:v.facts.workflowId,newFlowId:id,lineVersion:result.lineVersion}});
     return result;
   });return saved??reply.code(409).send({error:'Shared workflow, security setting or unfinished call changed. Review again.'});}
   catch{return reply.code(409).send({error:'Dedicated workflow assignment unconfirmed. Refresh the saved number.'});}
 });
 // Manage actual FAQ records consumed by the Realtime instruction compiler.
 // Only selected line's exact assigned profile and all affected lines, no caller
 // data, arbitrary prompt, tool permission or provider activation.
 async function faqView(tx:Tx,tenant:string,lineId:string,write=false){
  const profile=await receptionist(tx,tenant,lineId,write);if(!profile)return null;
  const bound=100;
  const rows=await tx.execute(sql`SELECT id,version,knowledge_type,title,content,enabled,priority FROM callcommand_agent_knowledge
    WHERE tenant_id=${tenant} AND profile_id=${profile.profileId} AND deleted_at IS NULL ORDER BY priority,id LIMIT ${bound+1} ${write?sql`FOR UPDATE`:sql``}`);
  if(rows.rows.length>bound)return null;
  const faqs=rows.rows.filter(r=>r.knowledge_type==='faq').map(r=>({id:String(r.id),version:Number(r.version),question:String(r.title),answer:String(r.content),enabled:r.enabled===true,priority:Number(r.priority)}));
  const basis={lineId,lineVersion:profile.lineVersion,profileId:profile.profileId,profileVersion:profile.profileVersion,
    profileName:profile.profileName,affectedLines:profile.affectedLines,faqs,knowledgeCount:rows.rows.length,enabledKnowledgeCount:rows.rows.filter(r=>r.enabled===true).length};
  return {...basis,digest:digest([profile.digest,basis,rows.rows.map(r=>[r.id,r.version,r.enabled,r.priority])])};
 }
 app.get(root+'/lines/:id/public-faq',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Exact saved receptionist unavailable.'});
  const v=await withCallCommandRoutingLock(tenant,tx=>faqView(tx,tenant,params.id));return v??reply.code(404).send({error:'Exact saved receptionist or bounded knowledge unavailable.'});
 });
 app.post(root+'/lines/:id/public-faq',{preHandler:admin,bodyLimit:4000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body as Record<string,unknown>;
  const create=exact(raw,['digest','action','question','answer','confirmed'])&&raw.action==='create',archive=exact(raw,['digest','action','faqId','faqVersion','confirmed'])&&raw.action==='disable',replace=exact(raw,['digest','action','faqId','faqVersion','question','answer','confirmed'])&&raw.action==='replace';
  const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v===v.trim()&&v.length>=3&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
  if(!uuid(params.id)||(!create&&!archive&&!replace)||!raw||typeof raw!=='object'||!('digest' in raw)||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||
    !('confirmed' in raw)||raw.confirmed!==true||(create||replace)&&(!text(raw.question,160)||!text(raw.answer,500))||(archive||replace)&&(!uuid(raw.faqId)||!version(raw.faqVersion)))return reply.code(400).send({error:'Review a short public business FAQ or exact current FAQ retirement.'});
  try{const result=await withCallCommandRoutingLock(tenant,async tx=>{
    const before=await faqView(tx,tenant,params.id,true);if(!before||before.digest!==raw.digest)return null;
    const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
      WHERE c.tenant_id=${tenant} AND (c.profile_id=${before.profileId} OR ch.profile_id=${before.profileId}) AND c.provider='twilio' AND c.status IN ('queued','ringing','in_progress') LIMIT 1`);
    if(open.rows[0])return null;
    let faqId:string,previousId:string|null=null;
    const prior=archive||replace?before.faqs.find(r=>r.id===raw.faqId&&r.version===raw.faqVersion&&r.enabled):undefined;
    if((archive||replace)&&!prior)return null;
    if(create||replace){
      if(before.knowledgeCount>=100||create&&before.enabledKnowledgeCount>=50||before.faqs.some(r=>r.enabled&&r.id!==prior?.id&&r.question.toLowerCase()===String(raw.question).toLowerCase())||
        replace&&prior?.question===raw.question&&prior?.answer===raw.answer)return null;
    }
    if(prior){
      const disabled=await tx.execute(sql`UPDATE callcommand_agent_knowledge SET enabled=FALSE,version=version+1,updated_by_user_id=${actor},updated_at=NOW()
        WHERE tenant_id=${tenant} AND profile_id=${before.profileId} AND id=${prior.id} AND version=${prior.version} AND enabled=TRUE RETURNING id`);
      if(!disabled.rows[0])return null;previousId=prior.id;
    }
    if(create||replace){
      const saved=await tx.execute(sql`INSERT INTO callcommand_agent_knowledge(tenant_id,profile_id,created_by_user_id,updated_by_user_id,knowledge_type,title,content,enabled,priority,source_label)
        VALUES(${tenant},${before.profileId},${actor},${actor},'faq',${String(raw.question)},${String(raw.answer)},TRUE,${prior?.priority??100},'Reviewed public business FAQ') RETURNING id`);
      if(!saved.rows[0])throw Error('New FAQ not recorded.');faqId=String(saved.rows[0].id);
    }else faqId=prior!.id;
    await tx.execute(sql`UPDATE callcommand_profiles SET version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${before.profileId} AND version=${before.profileVersion}`);
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:create?'callcommand.public_faq.created':replace?'callcommand.public_faq.replaced':'callcommand.public_faq.disabled',entityType:'agent_knowledge',entityId:faqId,metadata:{profileId:before.profileId,lineVersion:before.lineVersion,previousId}});
    const view=await faqView(tx,tenant,params.id);if(!view)throw Error('Saved FAQ readback unavailable.');return {faqId,view,previousId};
  });return result??reply.code(409).send({error:'Saved receptionist, FAQ, affected lines or open calls changed; review again. Duplicate questions are not added.'});}
  catch{return reply.code(409).send({error:'Exact FAQ update unconfirmed; reload saved FAQs before trying again.'});}
 });
 // New businesses can build actual reviewed public reference knowledge in one
 // setup pass. Never insert unanswered template fields or invented answers.
 const faqPackKind='reviewed_public_faq_pack_v1';
 app.post(root+'/lines/:id/public-faq/batch',{preHandler:admin,bodyLimit:24000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v===v.trim()&&v.length>=3&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
  if(!uuid(params.id)||!exact(raw,['digest','requestId','faqs','confirmed'])||raw.confirmed!==true||!uuid(raw.requestId)||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||
    !Array.isArray(raw.faqs)||raw.faqs.length<2||raw.faqs.length>8)return reply.code(400).send({error:'Review two to eight complete public business questions and answers.'});
  const entries:{question:string;answer:string}[]=[];
  for(const row of raw.faqs){if(!exact(row,['question','answer'])||!text(row.question,160)||!text(row.answer,500))return reply.code(400).send({error:'Each public reference must have a short actual question and answer.'});entries.push({question:row.question,answer:row.answer});}
  const canonical=(v:string)=>v.normalize('NFKC').toLowerCase();
  if(new Set(entries.map(r=>canonical(r.question))).size!==entries.length)return reply.code(400).send({error:'Duplicate questions cannot be added together.'});
  const requestId=raw.requestId,commandDigest=digest([params.id,raw.digest,entries]);
  try{const result=await withCallCommandRoutingLock(tenant,async tx=>{
    const before=await faqView(tx,tenant,params.id,true);if(!before)return null;
    const prior=await tx.select().from(items).where(and(...scope(tenant,faqPackKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
    if(prior.length){
      const receipt=prior[0];let ids:unknown;try{ids=typeof receipt.data.faqIds==='string'?JSON.parse(receipt.data.faqIds):null;}catch{return null;}
      if(prior.length!==1||receipt.createdByUserId!==actor||receipt.data.commandDigest!==commandDigest||receipt.data.savedDigest!==before.digest||
        !Array.isArray(ids)||ids.length!==entries.length||!ids.every((id,i)=>uuid(id)&&before.faqs.some(f=>f.id===id&&f.enabled&&f.question===entries[i].question&&f.answer===entries[i].answer)))return null;
      return {faqIds:ids,view:before};
    }
    if(before.digest!==raw.digest||before.knowledgeCount+entries.length>100||before.enabledKnowledgeCount+entries.length>50||
       entries.some(e=>before.faqs.some(f=>f.enabled&&canonical(f.question)===canonical(e.question))))return null;
    const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
      WHERE c.tenant_id=${tenant} AND (c.profile_id=${before.profileId} OR ch.profile_id=${before.profileId}) AND c.provider='twilio' AND c.status IN ('queued','ringing','in_progress','answered','connected') LIMIT 1`);
    if(open.rows[0])return null;
    const faqIds:string[]=[];
    for(const {question,answer} of entries){
      const saved=await tx.execute(sql`INSERT INTO callcommand_agent_knowledge(tenant_id,profile_id,created_by_user_id,updated_by_user_id,knowledge_type,title,content,enabled,priority,source_label)
        VALUES(${tenant},${before.profileId},${actor},${actor},'faq',${question},${answer},TRUE,100,'Reviewed public business FAQ') RETURNING id`);
      const id=saved.rows[0]?.id;if(!uuid(id))throw Error('Exact new public reference unavailable.');faqIds.push(id);
    }
    const changed=await tx.execute(sql`UPDATE callcommand_profiles SET version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${before.profileId} AND version=${before.profileVersion} RETURNING version`);
    if(!changed.rows[0])throw Error('Receptionist changed.');
    const view=await faqView(tx,tenant,params.id);if(!view||view.profileVersion!==before.profileVersion+1||!faqIds.every((id,i)=>view.faqs.some(f=>f.id===id&&f.enabled&&f.question===entries[i].question&&f.answer===entries[i].answer)))throw Error('Exact public FAQ readback unavailable.');
    const [receipt]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:faqPackKind,status:'recorded',title:'Reviewed public receptionist setup references',
      data:{lineId:params.id,profileId:before.profileId,requestId,commandDigest,savedDigest:view.digest,faqIds:JSON.stringify(faqIds)}}).returning();
    if(!receipt)throw Error('FAQ setup receipt unavailable.');
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.public_faq.setup_pack_created',entityType:faqPackKind,entityId:receipt.id,
      metadata:{profileId:before.profileId,lineVersion:before.lineVersion,faqIds,affectedLineCount:before.affectedLines.length}});
    return {faqIds,view};
  });return result??reply.code(409).send({error:'Current receptionist, affected lines, knowledge limits, open call or questions changed. Reload and review; no partial pack was saved.'});}
  catch{return reply.code(409).send({error:'Public reference setup unconfirmed. Reload the exact saved FAQ list before attempting another pack.'});}
 });
 // Exact existing-line answering path; editing it is not provider activation.
 // No new forwarding number, recording preference, SMS, or billing is changed.
 const editableLive=['ai_receptionist','ai_screen_then_transfer','forward_only'] as const;
 const editableAfter=['voicemail','ai_intake','hangup','forward'] as const;
 const days=['mon','tue','wed','thu','fri','sat','sun'] as const;
 type Schedule={always:boolean;timezone:string;weekly:Record<string,{open:string;close:string}[]>};
 function schedule(value:unknown):Schedule|null{
  if(!exact(value,['always','timezone','weekly'])||typeof value.always!=='boolean'||typeof value.timezone!=='string'||value.timezone.length>100||!exact(value.weekly,[...days]))return null;
  try{new Intl.DateTimeFormat('en-US',{timeZone:value.timezone});}catch{return null;}
  const weekly:Schedule['weekly']={};
  for(const day of days){
   const intervals=value.weekly[day];if(!Array.isArray(intervals)||intervals.length>4)return null;
   let previous='';weekly[day]=[];
   for(const interval of intervals){
    if(!exact(interval,['open','close'])||typeof interval.open!=='string'||typeof interval.close!=='string'||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(interval.open)||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(interval.close)||interval.open>=interval.close||interval.open<previous)return null;
    previous=interval.close;weekly[day].push({open:interval.open,close:interval.close});
   }
  }
  if(value.always&&days.some(day=>weekly[day].length))return null;
  return {always:value.always,timezone:value.timezone,weekly};
 }
 function savedSchedule(hours:Record<string,unknown>|null,timezone:string):Schedule|null{
  if(!hours||Object.keys(hours).some(k=>!['always','timezone','weekly'].includes(k))||hours.always!==undefined&&typeof hours.always!=='boolean'||hours.timezone!==undefined&&typeof hours.timezone!=='string')return null;
  const weekly=hours.weekly??{};
  if(!weekly||typeof weekly!=='object'||Array.isArray(weekly)||Object.keys(weekly).some(k=>!days.includes(k as typeof days[number])))return null;
  const filled=Object.fromEntries(days.map(day=>[day,(weekly as Record<string,unknown>)[day]??[]]));
  return schedule({always:hours.always===true,timezone:hours.timezone??timezone,weekly:filled});
 }
 async function answeringPolicy(tx:Tx,tenant:string,lineId:string,write=false){
  const r=await tx.execute(sql`
   SELECT ch.id,ch.version,ch.profile_id,ch.active_flow_id,ch.timezone,ch.business_hours,ch.live_behavior,ch.after_hours_behavior,
    ch.recording_enabled,ch.require_recording_consent,ch.forward_phone_e164,p.recording_policy,p.transcription_policy,p.version AS profile_version,p.fallback_behavior,f.active_version AS flow_version
   FROM callcommand_channels ch
   JOIN callcommand_profiles p ON p.tenant_id=ch.tenant_id AND p.id=ch.profile_id AND p.status='active' AND p.product_mode='general' AND p.deleted_at IS NULL
   JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id AND f.status='active' AND f.product_mode='general' AND f.deleted_at IS NULL
   WHERE ch.tenant_id=${tenant} AND ch.id=${lineId} AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND ch.status<>'archived'
    AND ch.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') AND ch.deleted_at IS NULL LIMIT 1 ${write?sql`FOR UPDATE OF ch,p,f`:sql``}`);
  const line=r.rows[0];
  if(!line||!version(line.version)||!version(line.profile_version)||!version(line.flow_version)||!uuid(line.profile_id)||!uuid(line.active_flow_id)||
    !CALLCOMMAND_LIVE_BEHAVIORS.includes(line.live_behavior as typeof CALLCOMMAND_LIVE_BEHAVIORS[number])||
    !CALLCOMMAND_AFTER_HOURS.includes(line.after_hours_behavior as typeof CALLCOMMAND_AFTER_HOURS[number])||
    !await flow(tx,tenant,String(line.active_flow_id),Number(line.flow_version)))return null;
  const targets=await tx.execute(sql`SELECT t.id,t.label,t.verified_at,t.updated_at,t.business_hours,t.phone_e164,
    NOT EXISTS(SELECT 1 FROM callcommand_channels other WHERE other.tenant_id=t.tenant_id AND other.phone_e164=t.phone_e164 AND other.deleted_at IS NULL AND other.status<>'archived' AND other.lifecycle_state<>'RELEASED')
    AND NOT EXISTS(SELECT 1 FROM callcommand_transfer_targets duplicate WHERE duplicate.tenant_id=t.tenant_id AND duplicate.phone_e164=t.phone_e164 AND duplicate.id<>t.id AND duplicate.kind='external' AND duplicate.status='active' AND duplicate.verified_at IS NOT NULL AND duplicate.deleted_at IS NULL) AS direct_eligible
    FROM callcommand_transfer_targets t WHERE t.tenant_id=${tenant} AND t.kind='external'
    AND t.status='active' AND t.verified_at IS NOT NULL AND t.phone_e164 IS NOT NULL AND t.deleted_at IS NULL ORDER BY t.created_at,t.id LIMIT 20 ${write?sql`FOR SHARE OF t`:sql``}`);
  const hours=line.business_hours as Record<string,unknown>|null;
  const savedForward=typeof line.forward_phone_e164==='string'&&line.forward_phone_e164.length>0;
  const forwardUses=[...(line.live_behavior==='forward_only'?['business-hours']:[]),...(line.after_hours_behavior==='forward'?['after-hours']:[])];
  const matches=savedForward?targets.rows.filter(t=>t.phone_e164===line.forward_phone_e164):[];
  const directChoices=targets.rows.filter(t=>t.direct_eligible===true&&typeof t.phone_e164==='string'&&/^\+[1-9]\d{7,14}$/.test(t.phone_e164));
  const directForward={configured:savedForward,usedBy:forwardUses,canClear:savedForward&&!forwardUses.length,
    targetLabel:matches.length===1?String(matches[0].label):null,verifiedMatch:matches.length===1,
    targetId:matches.length===1&&directChoices.some(t=>t.id===matches[0].id)?String(matches[0].id):null};
  const basis={lineId,lineVersion:Number(line.version),profileId:String(line.profile_id),profileVersion:Number(line.profile_version),
    flowId:String(line.active_flow_id),flowVersion:Number(line.flow_version),timezone:String(line.timezone),businessHours:hours,
    liveBehavior:String(line.live_behavior),afterHoursBehavior:String(line.after_hours_behavior),fallbackBehavior:String(line.fallback_behavior),
    recordingEnabled:line.recording_enabled===true,recordingConsentRequired:line.require_recording_consent===true,voicemailSetupState:legacyVoicemailSetupState(line),directForward,
    directForwardSetupAvailable:line.recording_enabled===false,
    verifiedTargets:targets.rows.map(t=>({id:String(t.id),label:String(t.label),directEligible:directChoices.some(candidate=>candidate.id===t.id),verifiedAt:new Date(String(t.verified_at)).toISOString(),updatedAt:new Date(String(t.updated_at)).toISOString()}))};
  const {businessHours:_ordinaryHours,...visible}=basis;
  const checkedAt=new Date();
  const verifiedTargets=basis.verifiedTargets.map((target,i)=>({...target,scheduleOpen:isWithinBusinessHours(targets.rows[i].business_hours,checkedAt,basis.timezone)}));
  // These observations are time-relative and never change the exact configuration
  // digest or promise anyone will answer. Runtime rechecks before offering a transfer.
  return {...visible,verifiedTargets,checkedAt:checkedAt.toISOString(),digest:digest([basis,line.forward_phone_e164??null,targets.rows.map(t=>[t.id,t.phone_e164,t.business_hours])]),alwaysOpen:hours?.always===true,businessHoursOpen:isWithinBusinessHours(hours,checkedAt,basis.timezone),schedule:savedSchedule(hours,basis.timezone)};
 }
 app.get(root+'/lines/:id/answering-policy',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Exact saved line policy unavailable.'});
  try{const view=await withCallCommandRoutingLock(tenant,tx=>answeringPolicy(tx,tenant,params.id));return view??reply.code(404).send({error:'Assign a current receptionist and published workflow first.'});}
  catch{return reply.code(409).send({error:'The saved answering policy could not be verified. Refresh and review.'});}
 });
 app.patch(root+'/lines/:id/answering-policy',{preHandler:admin,bodyLimit:2000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  if(!uuid(params.id)||!exact(raw,['digest','liveBehavior','afterHoursBehavior','confirmed',...(raw&&typeof raw==='object'&&Object.hasOwn(raw,'directTargetId')?['directTargetId']:[])])||raw.confirmed!==true||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||
    !editableLive.includes(raw.liveBehavior as typeof editableLive[number])||!editableAfter.includes(raw.afterHoursBehavior as typeof editableAfter[number])||
    ((raw.liveBehavior==='forward_only'||raw.afterHoursBehavior==='forward')?!uuid(raw.directTargetId):Object.hasOwn(raw,'directTargetId')))
    return reply.code(400).send({error:'Review an exact supported answering and after-hours policy.'});
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
    const before=await answeringPolicy(tx,tenant,params.id,true);
    if(!before||before.digest!==raw.digest||raw.liveBehavior==='ai_screen_then_transfer'&&!before.verifiedTargets.length)return null;
    if(raw.afterHoursBehavior==='voicemail'&&before.afterHoursBehavior!=='voicemail'&&before.voicemailSetupState!=='ready')return null;
    const direct=raw.liveBehavior==='forward_only'||raw.afterHoursBehavior==='forward';
    // Only the explicitly non-recording case has a complete direct-dial path.
    // Never silently modify a recording/consent policy or accept a raw number.
    if(direct&&(!before.directForwardSetupAvailable||!before.verifiedTargets.some(t=>t.id===raw.directTargetId&&t.directEligible)))return null;
    if(before.liveBehavior===raw.liveBehavior&&before.afterHoursBehavior===raw.afterHoursBehavior&&(!direct||before.directForward.targetId===raw.directTargetId))return null;
    const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls c WHERE c.tenant_id=${tenant} AND c.channel_id=${params.id}
      AND c.provider='twilio' AND (c.status IN ('queued','ringing','in_progress','answered','connected') OR EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active')) LIMIT 1`);
    if(open.rows[0])return null;
    const target=direct?(await tx.execute(sql`SELECT t.phone_e164 FROM callcommand_transfer_targets t WHERE t.tenant_id=${tenant} AND t.id=${String(raw.directTargetId)} AND t.kind='external' AND t.status='active' AND t.verified_at IS NOT NULL AND t.deleted_at IS NULL FOR SHARE`)).rows[0]:null;
    if(direct&&(!target||typeof target.phone_e164!=='string'))return null;
    const changed=await tx.execute(sql`UPDATE callcommand_channels SET live_behavior=${String(raw.liveBehavior)},after_hours_behavior=${String(raw.afterHoursBehavior)},
      ${direct?sql`forward_phone_e164=${target!.phone_e164},`:sql``} version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${params.id} AND version=${before.lineVersion} RETURNING id`);
    if(!changed.rows[0])return null;
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.line.answering_policy.updated',entityType:'channel',entityId:params.id,
      metadata:{lineVersion:before.lineVersion+1,liveBehavior:raw.liveBehavior,afterHoursBehavior:raw.afterHoursBehavior,...(direct?{directTargetId:String(raw.directTargetId)}:{})}});
    const saved=await answeringPolicy(tx,tenant,params.id);
    if(!saved||direct&&saved.directForward.targetId!==raw.directTargetId)throw Error('Exact saved destination unconfirmed.');
    return saved;
  });return saved??reply.code(409).send({error:'Line, workflow, verified targets, voicemail readiness or unfinished call changed. A verified transfer target and the saved recording/consent policy must support the selected options. Refresh and review.'});}
  catch{return reply.code(409).send({error:'The exact saved answering policy could not be confirmed. Refresh before retrying.'});}
 });
 // Release an unused saved legacy phone binding so a previously referenced
 // destination can be retired. Never alter a direct forwarding route in use.
 app.patch(root+'/lines/:id/unused-forward-destination',{preHandler:admin,bodyLimit:1000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  if(!uuid(params.id)||!exact(raw,['digest','confirmed'])||raw.confirmed!==true||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest))
    return reply.code(400).send({error:'Review the exact selected number and its unused saved direct forwarding binding.'});
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
    const before=await answeringPolicy(tx,tenant,params.id,true);
    if(!before?.directForward.canClear||before.digest!==raw.digest)return null;
    const active=await tx.execute(sql`SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND channel_id=${params.id}
      AND provider='twilio' AND status IN ('queued','ringing','in_progress','answered','connected') LIMIT 1`);
    if(active.rows[0])return null;
    const changed=await tx.execute(sql`UPDATE callcommand_channels SET forward_phone_e164=NULL,version=version+1,updated_at=NOW()
      WHERE tenant_id=${tenant} AND id=${params.id} AND version=${before.lineVersion} AND live_behavior<>'forward_only' AND after_hours_behavior<>'forward' AND forward_phone_e164 IS NOT NULL RETURNING id`);
    if(!changed.rows[0])return null;
    const view=await answeringPolicy(tx,tenant,params.id);
    if(!view||view.directForward.configured||view.lineVersion!==before.lineVersion+1||view.liveBehavior!==before.liveBehavior||view.afterHoursBehavior!==before.afterHoursBehavior||view.profileVersion!==before.profileVersion||view.flowVersion!==before.flowVersion)throw Error('Exact saved line cleanup unconfirmed.');
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.line.unused_forward_destination_cleared',entityType:'channel',entityId:params.id,metadata:{lineVersion:view.lineVersion}});
    return view;
  });return saved??reply.code(409).send({error:'The direct forwarding binding is still in use, routing changed, or a live call is unfinished. Refresh and review.'});}
  catch{return reply.code(409).send({error:'Unused forwarding binding cleanup unconfirmed. Reload the actual selected number.'});}
 });
 // Schedule-only edit: identical current line/profile/workflow digest and open-call guard.
 app.patch(root+'/lines/:id/business-hours',{preHandler:admin,bodyLimit:6000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  if(!uuid(params.id)||!exact(raw,['digest','schedule','confirmed'])||raw.confirmed!==true||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest))
    return reply.code(400).send({error:'Review the exact selected number and weekly schedule.'});
  const next=schedule(raw.schedule);if(!next)return reply.code(400).send({error:'Choose a valid timezone and up to four ordered, non-overlapping daytime intervals per day.'});
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
    const before=await answeringPolicy(tx,tenant,params.id,true);
    if(!before||before.digest!==raw.digest||JSON.stringify(before.schedule)===JSON.stringify(next))return null;
    const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND channel_id=${params.id}
      AND provider='twilio' AND status IN ('queued','ringing','in_progress') LIMIT 1`);
    if(open.rows[0])return null;
    const changed=await tx.execute(sql`UPDATE callcommand_channels SET business_hours=${JSON.stringify(next)}::jsonb,version=version+1,updated_at=NOW()
      WHERE tenant_id=${tenant} AND id=${params.id} AND version=${before.lineVersion} RETURNING id`);
    if(!changed.rows[0])return null;
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.line.business_hours.updated',entityType:'channel',entityId:params.id,
      metadata:{lineVersion:before.lineVersion+1,alwaysOpen:next.always,timezone:next.timezone}});
    return answeringPolicy(tx,tenant,params.id);
  });return saved??reply.code(409).send({error:'Saved line, workflow or unfinished call changed, or schedule is unchanged. Reload and review.'});}
  catch{return reply.code(409).send({error:'The exact weekly schedule could not be confirmed. Refresh before retrying.'});}
 });
 // Copy one exact saved schedule to explicitly reviewed existing business
 // numbers, atomically. This never copies receptionist, workflow or identity.
 app.post(root+'/lines/:id/copy-business-hours',{preHandler:admin,bodyLimit:6000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  if(!uuid(params.id)||!exact(raw,['sourceDigest','targets','confirmed'])||typeof raw.sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.sourceDigest)||raw.confirmed!==true||
    !Array.isArray(raw.targets)||raw.targets.length<1||raw.targets.length>12)return reply.code(400).send({error:'Review one current source and one to twelve exact destination numbers.'});
  const targets:{id:string;digest:string}[]=[];
  for(const target of raw.targets){if(!exact(target,['id','digest'])||!uuid(target.id)||target.id===params.id||typeof target.digest!=='string'||!/^[a-f0-9]{64}$/.test(target.digest)||targets.some(t=>t.id===target.id))return reply.code(400).send({error:'Each destination number must be distinct and current.'});targets.push({id:target.id,digest:target.digest});}
  try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
    const source=await answeringPolicy(tx,tenant,params.id,true);
    if(!source?.schedule||source.digest!==raw.sourceDigest)return null;
    const reviewed:NonNullable<Awaited<ReturnType<typeof answeringPolicy>>>[]=[];
    for(const target of [...targets].sort((a,b)=>a.id.localeCompare(b.id))){
      const current=await answeringPolicy(tx,tenant,target.id,true);
      if(!current||current.digest!==target.digest||JSON.stringify(current.schedule)===JSON.stringify(source.schedule)||
       !source.schedule.always&&current.afterHoursBehavior==='voicemail'&&current.voicemailSetupState!=='ready'||
       !source.schedule.always&&current.afterHoursBehavior==='forward'&&!current.directForward.configured)return null;
      const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND channel_id=${target.id} AND provider='twilio' AND status IN ('queued','ringing','in_progress','answered','connected') LIMIT 1`);
      if(open.rows[0])return null;reviewed.push(current);
    }
    const results=[];
    for(const current of reviewed){
      const changed=await tx.execute(sql`UPDATE callcommand_channels SET business_hours=${JSON.stringify(source.schedule)}::jsonb,version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${current.lineId} AND version=${current.lineVersion} RETURNING id`);
      if(!changed.rows[0])throw Error('Exact destination changed.');
      const view=await answeringPolicy(tx,tenant,current.lineId);
      if(!view||view.lineVersion!==current.lineVersion+1||view.profileId!==current.profileId||view.profileVersion!==current.profileVersion||view.flowId!==current.flowId||view.flowVersion!==current.flowVersion||
         view.liveBehavior!==current.liveBehavior||view.afterHoursBehavior!==current.afterHoursBehavior||view.recordingEnabled!==current.recordingEnabled||view.recordingConsentRequired!==current.recordingConsentRequired||
         JSON.stringify(view.schedule)!==JSON.stringify(source.schedule))throw Error('Exact copied hours unconfirmed.');
      await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.line.business_hours.copied',entityType:'channel',entityId:current.lineId,metadata:{sourceLineId:source.lineId,sourceLineVersion:source.lineVersion,lineVersion:view.lineVersion}});
      results.push(view);
    }
    return {sourceLineId:source.lineId,sourceLineVersion:source.lineVersion,targets:results};
  });return saved??reply.code(409).send({error:'Source or destination changed, schedule already matches, an unfinished call exists or a closed-hours policy is unavailable. Review each number again; nothing was copied.'});}
  catch{return reply.code(409).send({error:'Exact schedule copy unconfirmed. Reload the saved numbers before another attempt.'});}
 });
 // Retire an obsolete human destination without deleting verification or call
 // history. General tenant only; no active calls or live provider activity.
 async function transferRetirement(tx:Tx,tenant:string,targetId:string,write=false){
  if(write)await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-transfer-verification:'+tenant+':'+targetId},0))`);
  const target=(await tx.execute(sql`SELECT id,label,status,verified_at,phone_e164,updated_at FROM callcommand_transfer_targets
    WHERE tenant_id=${tenant} AND id=${targetId} AND kind='external' AND deleted_at IS NULL LIMIT 1 ${write?sql`FOR UPDATE`:sql``}`)).rows[0];
  if(!target||!uuid(target.id)||!['active','paused','archived'].includes(String(target.status)))return null;
  const bound=100;
  const lines=await tx.execute(sql`SELECT ch.id,ch.name,ch.version,ch.product_mode,ch.routing_mode,ch.live_behavior,ch.after_hours_behavior,ch.forward_phone_e164,p.fallback_behavior
    FROM callcommand_channels ch LEFT JOIN callcommand_profiles p ON p.tenant_id=ch.tenant_id AND p.id=ch.profile_id
    WHERE ch.tenant_id=${tenant} AND ch.deleted_at IS NULL AND ch.status<>'archived' AND ch.lifecycle_state<>'RELEASED'
    ORDER BY ch.id LIMIT ${bound+1} ${write?sql`FOR UPDATE OF ch`:sql``}`);
  if(lines.rows.length>bound)return null;
  const refs=await tx.execute(sql`SELECT
    EXISTS(SELECT 1 FROM callcommand_tenant_runtime_settings WHERE tenant_id=${tenant} AND overflow_forward_target_id=${targetId}) AS overflow,
    EXISTS(SELECT 1 FROM callcommand_flows f JOIN callcommand_flow_versions v ON v.tenant_id=f.tenant_id AND v.flow_id=f.id AND v.version=f.active_version WHERE f.tenant_id=${tenant} AND f.status='active' AND f.deleted_at IS NULL AND position(${targetId} in v.graph_json::text)>0) AS workflow,
    EXISTS(SELECT 1 FROM callcommand_automation_rules WHERE tenant_id=${tenant} AND enabled=TRUE AND deleted_at IS NULL AND (position(${targetId} in actions_json::text)>0 OR position(${targetId} in conditions_json::text)>0)) AS automation,
    EXISTS(SELECT 1 FROM callcommand_profiles WHERE tenant_id=${tenant} AND deleted_at IS NULL AND status='active' AND position(${targetId} in escalation_rules::text)>0) AS escalation,
    EXISTS(SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND provider='twilio' AND status IN ('queued','ringing','in_progress')) AS open_call,
    EXISTS(SELECT 1 FROM callcommand_transfer_verifications WHERE tenant_id=${tenant} AND transfer_target_id=${targetId} AND status='pending' AND expires_at>NOW()) AS pending_verification,
    EXISTS(SELECT 1 FROM callcommand_transfer_targets WHERE tenant_id=${tenant} AND id<>${targetId} AND kind='external' AND status='active' AND deleted_at IS NULL AND verified_at IS NOT NULL AND phone_e164 IS NOT NULL) AS alternate`);
  const r=refs.rows[0],reasons:string[]=[];
  if(target.status==='archived')reasons.push('Already retired.');
  if(lines.rows.some(l=>l.product_mode!=='general'||l.routing_mode==='msp'))reasons.push('A specialized phone service shares this organization; use its separate authorized routing controls.');
  if(r.overflow||r.workflow||r.automation||r.escalation||lines.rows.some(l=>l.forward_phone_e164===target.phone_e164))reasons.push('A saved routing configuration still references this destination.');
  if(r.open_call)reasons.push('An unfinished live call exists. Review when all calls have ended.');
  if(r.pending_verification)reasons.push('A verification challenge is still pending. Wait for it to expire.');
  if(target.verified_at&&target.status==='active'&&!r.alternate&&lines.rows.some(l=>l.live_behavior==='ai_screen_then_transfer'||l.fallback_behavior==='transfer'))reasons.push('This is the last verified human-help destination for a saved answering or fallback policy.');
  const directForwardReferences=lines.rows.filter(l=>target.phone_e164!=null&&l.forward_phone_e164===target.phone_e164).map(l=>({id:String(l.id),name:String(l.name??'Business number'),used:l.live_behavior==='forward_only'||l.after_hours_behavior==='forward'}));
  const basis={targetId,label:String(target.label),status:String(target.status),verified:!!target.verified_at,updatedAt:new Date(String(target.updated_at)).toISOString(),directForwardReferences,
    affectedLines:lines.rows.map(l=>({id:String(l.id),version:Number(l.version),name:String(l.name??'Business number')})),reasons};
  return {...basis,eligible:reasons.length===0,digest:digest([basis,refs.rows,lines.rows.map(l=>[l.live_behavior,l.fallback_behavior,l.forward_phone_e164===target.phone_e164])])};
 }
 app.get(root+'/transfer-targets/:id/retirement',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Saved human destination unavailable.'});
  const v=await withCallCommandRoutingLock(tenant,tx=>transferRetirement(tx,tenant,params.id));return v??reply.code(404).send({error:'Saved human destination or bounded routing review unavailable.'});
 });
 app.post(root+'/transfer-targets/:id/retirement',{preHandler:admin,bodyLimit:1000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
  if(!uuid(params.id)||!exact(raw,['digest','confirmed'])||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||raw.confirmed!==true)return reply.code(400).send({error:'Confirm exact destination retirement.'});
  try{const v=await withCallCommandRoutingLock(tenant,async tx=>{
    const before=await transferRetirement(tx,tenant,params.id,true);if(!before||!before.eligible||before.digest!==raw.digest)return null;
    const result=await tx.execute(sql`UPDATE callcommand_transfer_targets SET status='archived',updated_at=NOW() WHERE tenant_id=${tenant} AND id=${params.id} AND status=${before.status} RETURNING id`);
    if(!result.rows[0])return null;
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.transfer_target.retired',entityType:'transfer_target',entityId:params.id,metadata:{priorStatus:before.status,verified:before.verified}});
    const saved=await transferRetirement(tx,tenant,params.id);if(!saved||saved.status!=='archived')throw Error('Exact retirement readback unavailable.');return saved;
  });return v??reply.code(409).send({error:'Saved destination or routing changed, or an active dependency prevents retirement. Review again.'});}
  catch{return reply.code(409).send({error:'Destination retirement unconfirmed. Reload its saved status.'});}
 });
 // The saved schedule is used by general Realtime AI transfers, not physical
 // availability or unrelated explicit carrier forwarding routes.
 async function transferHours(tx:Tx,tenant:string,id:string,write=false){
   const review=await transferRetirement(tx,tenant,id,write);if(!review)return null;
   const target=(await tx.execute(sql`SELECT business_hours FROM callcommand_transfer_targets WHERE tenant_id=${tenant} AND id=${id} AND kind='external' AND deleted_at IS NULL`)).rows[0];if(!target)return null;
   const raw=target.business_hours as Record<string,unknown>|null;
   // A missing legacy timezone is line-relative. Require an explicit zone
   // before saving a new schedule; do not silently normalize the old one.
   const current=raw?.always===true?savedSchedule(raw,'UTC'):typeof raw?.timezone==='string'?savedSchedule(raw,raw.timezone):null;
   const reasons=review.reasons.filter(r=>!r.startsWith('This is the last verified'));
   if(!review.verified||review.status!=='active')reasons.push('Only an active, verified external destination can be scheduled.');
   return {targetId:id,label:review.label,affectedLines:review.affectedLines,eligible:!reasons.length,reasons,
     schedule:current,digest:digest([review.digest,raw]),legacyTimezoneRelative:raw?.always!==true&&typeof raw?.timezone!=='string'};
 }
 app.get(root+'/transfer-targets/:id/availability',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req);if(!uuid(params.id))return reply.code(404).send({error:'Saved human destination unavailable.'});
   const v=await withCallCommandRoutingLock(tenant,tx=>transferHours(tx,tenant,params.id));return v??reply.code(404).send({error:'Saved transfer schedule unavailable.'});
 });
 app.patch(root+'/transfer-targets/:id/availability',{preHandler:admin,bodyLimit:6000},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
   if(!uuid(params.id)||!exact(raw,['digest','schedule','confirmed'])||raw.confirmed!==true||typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest))return reply.code(400).send({error:'Review the exact human destination schedule.'});
   const next=schedule(raw.schedule);if(!next)return reply.code(400).send({error:'Choose valid weekly hours and an explicit timezone.'});
   try{const saved=await withCallCommandRoutingLock(tenant,async tx=>{
     const before=await transferHours(tx,tenant,params.id,true);if(!before?.eligible||before.digest!==raw.digest||JSON.stringify(before.schedule)===JSON.stringify(next))return null;
     const result=await tx.execute(sql`UPDATE callcommand_transfer_targets SET business_hours=${JSON.stringify(next)}::jsonb,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${params.id} AND status='active' AND verified_at IS NOT NULL RETURNING id`);
     if(!result.rows[0])return null;
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.transfer_target.hours.updated',entityType:'transfer_target',entityId:params.id,metadata:{alwaysOpen:next.always,timezone:next.timezone}});
     return transferHours(tx,tenant,params.id);
   });return saved??reply.code(409).send({error:'Destination, routing, or unfinished calls changed; review again.'});}catch{return reply.code(409).send({error:'Human destination schedule unconfirmed. Reload before editing.'});}
 });
 app.get(root+'/flows/:id/:version',{preHandler:admin},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,params}=authority(req),v=Number(params.version);if(!uuid(params.id)||!version(v)||!await flow(db,tenant,params.id,v))return reply.code(404).send({error:'Published general workflow revision not available.'});
  try{return await withCallCommandRoutingLock(tenant,async tx=>{await lock(tx,tenant);if(!await flow(tx,tenant,params.id,v))return reply.code(404).send({error:'Published general workflow revision not available.'});
    return {flowId:params.id,flowVersion:v,configuration:configView(await config(tx,tenant,params.id,v)),endpoints:(await endpointOptions(tx,tenant)).map(({id,label,host,version})=>({id,label,host,version})),eventType,lineReview:await routeLineReview(tx,tenant,params.id,v)};
  });}catch{return reply.code(409).send({error:'Current assigned lines could not be reviewed. Refresh destination settings.'});}});
 // The latest published revision starts with no preference. Explicitly inspect
 // the prior same-flow configuration; never copy implicitly or deliver anything.
 app.get(root+'/flows/:id/:version/prior-destination',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),v=Number(params.version);
  if(!uuid(params.id)||!version(v))return reply.code(404).send({error:'Published general workflow revision unavailable.'});
  return db.transaction(async tx=>{
    await lock(tx,tenant);
    if(!await flow(tx,tenant,params.id,v))return reply.code(404).send({error:'Published general workflow revision unavailable.'});
    const current=await config(tx,tenant,params.id,v);
    if(current)return {flowId:params.id,flowVersion:v,prior:null,reason:'already-configured'};
    const r=await tx.execute(sql`SELECT fv.version FROM callcommand_flow_versions fv WHERE fv.tenant_id=${tenant} AND fv.flow_id=${params.id}
      AND fv.version<${v} AND EXISTS(SELECT 1 FROM ${items} i WHERE i.tenant_id=${tenant} AND i.module_slug=${lane}
      AND i.item_type=${configKind} AND i.deleted_at IS NULL AND i.data->>'flowId'=${params.id} AND i.data->>'flowVersion'=fv.version::text)
      ORDER BY fv.version DESC LIMIT 1`);
    const priorVersion=Number(r.rows[0]?.version);
    if(!version(priorVersion))return {flowId:params.id,flowVersion:v,prior:null,reason:'no-prior-destination'};
    const prior=await config(tx,tenant,params.id,priorVersion),choice=configView(prior);
    const unavailable=(reason:string)=>({flowId:params.id,flowVersion:v,prior:null,reason});
    if(!prior||!destinations.includes(choice.destination as Destination)||choice.destination==='none')return unavailable('no-prior-destination');
    if(choice.destination==='email'&&!validEmail(choice.email))return unavailable('prior-destination-unavailable');
    if(choice.destination==='webhook'&&!(await endpointOptions(tx,tenant)).some(e=>e.id===choice.endpointId&&e.version===choice.endpointVersion))return unavailable('prior-destination-unavailable');
    if(!external(choice.destination)){const access=await resolveTenantModuleAccess(actor,tenant,choice.destination);if(!access.hasAccess||!['user','manager'].includes(String(access.accessLevel)))return unavailable('prior-destination-unavailable');}
    return {flowId:params.id,flowVersion:v,prior:{flowVersion:priorVersion,configuration:{...choice,revision:0}},reason:null};
  });
 });
 app.put(root+'/flows/:id/:version',{preHandler:admin,bodyLimit:2000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),v=Number(params.version),raw=req.body;
  const configKeys=['expectedRevision','destination','email','endpointId','endpointVersion'];
  if(!uuid(params.id)||!version(v)||!exact(raw,configKeys)&&!exact(raw,[...configKeys,'selectedLineId','lineReviewDigest'])||!Number.isSafeInteger(raw.expectedRevision)||Number(raw.expectedRevision)<0||!destinations.includes(raw.destination as Destination))return reply.code(400).send({error:'Choose an exact published workflow and ticket destination.'});
  const reviewed=Object.hasOwn(raw,'selectedLineId');
  if(reviewed&&(!uuid(raw.selectedLineId)||typeof raw.lineReviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.lineReviewDigest)))return reply.code(400).send({error:'Review the exact selected number and all affected lines.'});
  const dest=raw.destination as Destination;if((dest==='email'?!validEmail(raw.email):raw.email!==null)||(dest==='webhook'?!uuid(raw.endpointId)||!version(raw.endpointVersion):raw.endpointId!==null||raw.endpointVersion!==null))return reply.code(400).send({error:'Review the exact destination settings.'});
  if(!external(dest)&&dest!=='none'){const access=await resolveTenantModuleAccess(actor,tenant,dest);if(!access.hasAccess||!['user','manager'].includes(String(access.accessLevel)))return reply.code(403).send({error:'Choose a module with current write access.'});}
  const save=async(tx:Tx)=>{await lock(tx,tenant);if(!await flow(tx,tenant,params.id,v))return null;
   const lineReview=await routeLineReview(tx,tenant,params.id,v);
   if(reviewed&&(!lineReview||lineReview.reviewDigest!==raw.lineReviewDigest||!lineReview.affectedLines.some(l=>l.id===raw.selectedLineId&&!['RELEASE_PENDING','RELEASED'].includes(l.lifecycleState))))return null;
   const prior=await config(tx,tenant,params.id,v);if((prior?.version??0)!==raw.expectedRevision)return null;
   if(dest==='webhook'&&!(await endpointOptions(tx,tenant)).some(e=>e.id===raw.endpointId&&e.version===raw.endpointVersion))return null;
   const data={flowId:params.id,flowVersion:v,destination:dest,email:raw.email as string|null,endpointId:raw.endpointId as string|null,endpointVersion:raw.endpointVersion as number|null};
   const rows=prior?await tx.update(items).set({data,version:prior.version+1,updatedAt:new Date()}).where(and(...scope(tenant,configKind),eq(items.id,prior.id),eq(items.version,prior.version))).returning():await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:configKind,status:'recorded',title:'Preferred reviewed ticket route',data}).returning();
   if(!rows[0])return null;await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.ticket_route.configured',entityType:configKind,entityId:rows[0].id,metadata:{flowId:params.id,flowVersion:v,destination:dest}});return {configuration:configView(rows[0]),lineReview};};
  try{const result=reviewed?await withCallCommandRoutingLock(tenant,save):await db.transaction(save);
    return result?{flowId:params.id,flowVersion:v,...result}:reply.code(409).send({error:'Workflow, assigned numbers, destination or configuration changed. Refresh and review again.'});
  }catch{return reply.code(409).send({error:'Destination update unconfirmed. Refresh exact workflow and assigned numbers.'});}});
 // Apply a real current native destination to unconfigured published
 // workflows, with every affected saved number reviewed. No existing explicit
 // preference (including "none") is overwritten; no provider or ticket action.
 app.post(root+'/flows/:id/:version/copy-native-destination',{preHandler:admin,bodyLimit:8000},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),v=Number(params.version),raw=req.body;
  if(!uuid(params.id)||!version(v)||!exact(raw,['sourceLineId','sourceLineReviewDigest','sourceRevision','destination','targets','confirmed'])||!uuid(raw.sourceLineId)||typeof raw.sourceLineReviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.sourceLineReviewDigest)||!version(raw.sourceRevision)||!['techdeck','tradeflowkit','pulsedesk'].includes(String(raw.destination))||raw.confirmed!==true||!Array.isArray(raw.targets)||raw.targets.length<1||raw.targets.length>12)
    return reply.code(400).send({error:'Review one current native destination and one to twelve unconfigured published workflows.'});
  const dest=raw.destination as 'techdeck'|'tradeflowkit'|'pulsedesk';
  const targets:{flowId:string;flowVersion:number;lineId:string;reviewDigest:string}[]=[];
  for(const target of raw.targets){
    if(!exact(target,['flowId','flowVersion','lineId','reviewDigest'])||!uuid(target.flowId)||!version(target.flowVersion)||!uuid(target.lineId)||typeof target.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(target.reviewDigest)||target.flowId===params.id||targets.some(t=>t.flowId===target.flowId))
      return reply.code(400).send({error:'Every destination must be a distinct reviewed published workflow.'});
    targets.push({flowId:target.flowId,flowVersion:target.flowVersion,lineId:target.lineId,reviewDigest:target.reviewDigest});
  }
  const access=await resolveTenantModuleAccess(actor,tenant,dest);
  if(!access.hasAccess||!['user','manager'].includes(String(access.accessLevel)))return reply.code(403).send({error:'Current native module write access is required.'});
  try{const result=await withCallCommandRoutingLock(tenant,async tx=>{
    await lock(tx,tenant);if(!await flow(tx,tenant,params.id,v))return null;
    const source=await config(tx,tenant,params.id,v),sourceReview=await routeLineReview(tx,tenant,params.id,v);
    if(!source||source.version!==raw.sourceRevision||source.data.destination!==dest||!sourceReview||sourceReview.reviewDigest!==raw.sourceLineReviewDigest||!sourceReview.affectedLines.some(l=>l.id===raw.sourceLineId&&!['RELEASE_PENDING','RELEASED'].includes(l.lifecycleState)))return null;
    const reviewed:{target:typeof targets[number];lineReview:NonNullable<Awaited<ReturnType<typeof routeLineReview>>>}[]=[];
    for(const target of [...targets].sort((a,b)=>a.flowId.localeCompare(b.flowId))){
      if(!await flow(tx,tenant,target.flowId,target.flowVersion)||await config(tx,tenant,target.flowId,target.flowVersion))return null;
      const lineReview=await routeLineReview(tx,tenant,target.flowId,target.flowVersion);
      if(!lineReview||lineReview.reviewDigest!==target.reviewDigest||!lineReview.affectedLines.some(l=>l.id===target.lineId)||lineReview.affectedLines.some(l=>['RELEASE_PENDING','RELEASED'].includes(l.lifecycleState)))return null;
      const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
        WHERE c.tenant_id=${tenant} AND ch.active_flow_id=${target.flowId} AND c.provider='twilio' AND c.status IN ('queued','ringing','in_progress','answered','connected') LIMIT 1`);
      if(open.rows[0])return null;reviewed.push({target,lineReview});
    }
    const results=[];
    for(const {target,lineReview} of reviewed){
      const data={flowId:target.flowId,flowVersion:target.flowVersion,destination:dest,email:null,endpointId:null,endpointVersion:null};
      const [created]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:configKind,status:'recorded',title:'Preferred reviewed ticket route',data}).returning();
      if(!created)throw Error('Exact native destination unconfirmed.');
      const current=await config(tx,tenant,target.flowId,target.flowVersion);
      if(!current||current.id!==created.id||current.version!==1||current.data.destination!==dest)throw Error('Exact copied native destination unavailable.');
      await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.ticket_route.copied_native',entityType:configKind,entityId:created.id,metadata:{flowId:target.flowId,flowVersion:target.flowVersion,sourceFlowId:params.id,sourceFlowVersion:v,destination:dest}});
      results.push({flowId:target.flowId,flowVersion:target.flowVersion,configuration:configView(current),lineReview});
    }
    return {flowId:params.id,flowVersion:v,destination:dest,targets:results};
  });return result??reply.code(409).send({error:'Source, assigned numbers or destination changed, a target already has a preference, or a live call is unfinished. No preference was copied.'});}
  catch{return reply.code(409).send({error:'Exact native destination copy unconfirmed. Reload the reviewed workflows before another request.'});}
 });
 // Actual completed analyzed inbound calls with no original work or reviewed
 // no-ticket decision. A new analysis or route revision is a new review.
 const noTicketKind='call_no_ticket_review_v1';
 const noTicketReasons=['information-only','handled-without-ticket','no-action-needed'] as const;
 async function ticketReviewRows(ex:Executor,tenant:string,actor:string,callId?:string,includeRecorded=false){
  const bound=100;
  const rows=await ex.execute(sql`SELECT c.id,c.updated_at::text AS source_stamp,c.created_at,c.priority,ch.name AS line_name,
    ch.deleted_at IS NOT NULL OR ch.status='archived' OR ch.lifecycle_state='RELEASED' AS retired,
    route.id AS route_id,COALESCE(route.version,0) AS route_revision,COALESCE(route.data->>'destination','none') AS destination,
    reviewed.id AS review_id,reviewed.data->>'reason' AS review_reason,reviewed.created_at AS reviewed_at
   FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
   LEFT JOIN module_workflow_items route ON route.tenant_id=c.tenant_id AND route.module_slug=${lane} AND route.item_type=${configKind}
    AND route.deleted_at IS NULL AND route.status='recorded' AND route.data->>'flowId'=c.flow_id::text AND route.data->>'flowVersion'=c.flow_version::text
   LEFT JOIN module_workflow_items reviewed ON reviewed.tenant_id=c.tenant_id AND reviewed.module_slug=${lane} AND reviewed.item_type=${noTicketKind}
    AND reviewed.deleted_at IS NULL AND reviewed.status='recorded' AND reviewed.data->>'callId'=c.id::text AND reviewed.data->>'sourceStamp'=c.updated_at::text
    AND reviewed.data->>'routeRevision'=COALESCE(route.version,0)::text AND COALESCE(reviewed.data->>'routeId','')=COALESCE(route.id::text,'')
   WHERE c.tenant_id=${tenant} AND c.provider='twilio' AND c.direction='inbound' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
    AND c.status='completed' AND c.analyzed_at IS NOT NULL AND ch.product_mode='general' AND ch.routing_mode<>'msp'
    AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id)
    AND NOT EXISTS(SELECT 1 FROM callcommand_action_runs ar WHERE ar.tenant_id=c.tenant_id AND ar.call_id=c.id AND (ar.safe_result->>'callerRequestedFollowup'='true' OR ar.safe_result->>'operatorReviewedNativeIntake'='true'))
    AND NOT EXISTS(SELECT 1 FROM module_workflow_items receipt WHERE receipt.tenant_id=c.tenant_id AND receipt.module_slug=${lane}
      AND receipt.item_type=${receiptKind} AND receipt.deleted_at IS NULL AND receipt.data->>'callId'=c.id::text)
    AND NOT EXISTS(SELECT 1 FROM shared_resource_references src JOIN modules sm ON sm.id=src.module_id AND sm.slug=${slug}
      JOIN shared_workflow_runs run ON run.tenant_id=src.tenant_id AND run.source_reference_id=src.id
      WHERE src.tenant_id=c.tenant_id AND src.resource_type='callcommand_call' AND src.resource_id=c.id
      AND run.workflow_key IN ('callcommand.analysis_to_techdeck','callcommand.analysis_to_tradeflowkit','callcommand.analysis_to_pulsedesk'))
    AND NOT EXISTS(SELECT 1 FROM module_workflow_items other WHERE other.tenant_id=c.tenant_id AND other.module_slug=${lane}
      AND other.item_type=${configKind} AND other.deleted_at IS NULL AND other.status='recorded' AND other.data->>'flowId'=c.flow_id::text
      AND other.data->>'flowVersion'=c.flow_version::text AND other.id<>route.id)
    ${callId?sql`AND c.id=${callId}`:sql``} ${includeRecorded?sql``:sql`AND reviewed.id IS NULL`}
    ORDER BY CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,c.created_at,c.id LIMIT ${callId?2:bound+1}`);
  const observed=new Set<string>(),views=[];
  for(const row of rows.rows.slice(0,callId?2:bound)){
    if(!uuid(row.id)||observed.has(row.id)||!destinations.includes(row.destination as Destination)||!Number.isSafeInteger(Number(row.route_revision))||(row.route_id!=null&&!uuid(row.route_id)))return null;
    observed.add(row.id);
    if(['techdeck','tradeflowkit','pulsedesk'].includes(String(row.destination))){
      const access=await resolveTenantModuleAccess(actor,tenant,String(row.destination),{requireTenantGrants:true});
      if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))continue;
    }
    const facts={callId:row.id,sourceStamp:String(row.source_stamp),routeId:uuid(row.route_id)?row.route_id:null,routeRevision:Number(row.route_revision),destination:String(row.destination)};
    const reviewDigest=digest([tenant,actor,facts]);
    views.push({...facts,reviewDigest,createdAt:new Date(String(row.created_at)).toISOString(),priority:String(row.priority),lineName:String(row.line_name??'Business number'),lineRetired:row.retired===true,
      recorded:uuid(row.review_id)&&noTicketReasons.includes(row.review_reason as typeof noTicketReasons[number])?{receiptId:row.review_id,reason:String(row.review_reason),reviewedAt:new Date(String(row.reviewed_at)).toISOString()}:null});
  }
  return {items:views,truncated:!callId&&rows.rows.length>bound};
 }
 app.get(root+'/review-workday',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor}=authority(req);
   const result=await ticketReviewRows(db,tenant,actor);return result??reply.code(409).send({error:'Current exact ticket review queue unavailable.'});
 });
 app.get(root+'/calls/:id/no-ticket-review',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req);
   if(!uuid(params.id))return reply.code(404).send({error:'Recorded call unavailable.'});
   const result=await ticketReviewRows(db,tenant,actor,params.id,true);return result?.items.length===1?result.items[0]:reply.code(409).send({error:'This call already has work, is not ready, or is unavailable to this review.'});
 });
 app.post(root+'/calls/:id/no-ticket-review',{preHandler:admin,bodyLimit:1000},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
   if(!uuid(params.id)||!exact(raw,['reviewDigest','reason','confirmed'])||raw.confirmed!==true||typeof raw.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.reviewDigest)||
      !noTicketReasons.includes(raw.reason as typeof noTicketReasons[number]))return reply.code(400).send({error:'Review the exact completed call and choose why no new ticket is needed.'});
   try{const result=await db.transaction(async tx=>{
     if(!await call(tx,tenant,params.id,true))return null;
     await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-native-reviewed-request:'+tenant+':'+params.id},0))`);
     await lock(tx,tenant);
     const fresh=await ticketReviewRows(tx,tenant,actor,params.id,true);
     if(fresh?.items.length!==1)return null;
     const v=fresh.items[0];if(v.reviewDigest!==raw.reviewDigest)return null;
     if(v.recorded)return v.recorded.reason===raw.reason?v:null;
     const reason=String(raw.reason);
     const [saved]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:noTicketKind,status:'recorded',title:'Reviewed call - no new ticket needed',
       data:{callId:v.callId,sourceStamp:v.sourceStamp,routeId:v.routeId,routeRevision:v.routeRevision,destination:v.destination,reason}}).returning();
     if(!saved)throw Error('Exact decision receipt unavailable');
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.call_review.no_ticket_needed',entityType:noTicketKind,entityId:saved.id,
       metadata:{callId:v.callId,routeRevision:v.routeRevision,reason}});
     const readback=await ticketReviewRows(tx,tenant,actor,params.id,true);if(readback?.items[0]?.recorded?.receiptId!==saved.id)throw Error('Exact decision readback unavailable');
     return readback.items[0];
   });return result??reply.code(409).send({error:'Call analysis, destination, existing work or decision changed. Reload before reviewing.'});}
   catch{return reply.code(409).send({error:'Review decision unconfirmed. Reload the original call.'});}
 });
 // Reopen original native outcomes from a real call, independently of its
 // current preferred destination or later re-analysis. Exact delivered
 // fabric relationships or completed operator-created receipts require current destination-manager access.
 const nativeResolutionKind='ticket_native_resolution_review_v1';
 // The human-created ticket is anchored to its immutable completed native
 // action receipt, not an invented analysis event or fabric relationship.
 async function manualOutcomeLinks(ex:Executor,tenant:string,callId:string,module:string,kind:string,write=false){
   if(kind==='tradeflowkit_job')return [];
   const r=await ex.execute(sql`SELECT ar.id AS link_id,ar.safe_result->>'manualNativeRecordId' AS resource_id,'active' AS status,NULL::timestamp AS archived_at
     FROM callcommand_action_runs ar JOIN callcommand_calls c ON c.tenant_id=ar.tenant_id AND c.id=ar.call_id
     WHERE ar.tenant_id=${tenant} AND ar.call_id=${callId} AND c.direction='inbound' AND c.provider='twilio'
     AND c.provider_outcome='completed' AND c.terminal_reconciled_at IS NOT NULL
     AND EXISTS(SELECT 1 FROM callcommand_ingestion_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.source='twilio' AND e.provider_event_id=c.provider_call_sid||':incoming' AND e.status='processed')
     AND ar.idempotency_key=ar.call_id::text||':operator-reviewed-native-intake:v1' AND ar.provider='operatoros'
     AND ar.action_type=${module==='tradeflowkit'?'lead':'ticket'} AND ar.reservation_status='completed' AND ar.status='completed'
     AND ar.safe_result->>'operatorReviewedNativeIntake'='true' AND ar.safe_result->>'externalDelivery'='false'
     AND ar.safe_result->>'manualNativeDestination'=${module} AND ar.provider_reference=ar.safe_result->>'manualNativeRecordId'
     ${module==='pulsedesk'?sql`AND ar.safe_result->>'operationsOnlyApproved'='true'`:sql``}
     LIMIT 2 ${write?sql`FOR SHARE OF ar`:sql``}`);
   return r.rows;
 }

 async function nativeOutcomes(ex:Executor,tenant:string,actor:string,callId:string,review=false,write=false){
   if(!await call(ex,tenant,callId,write))return null;
   const kinds=[
     {terminal:['resolved','closed'],module:'techdeck',type:'techdeck_ticket',relationship:'call_generated_ticket',workflow:'callcommand.analysis_to_techdeck',table:'techdeck_tickets',removed:'deleted_at',path:'tickets'},
     {terminal:['resolved','closed'],module:'pulsedesk',type:'pulsedesk_request',relationship:'call_generated_ticket',workflow:'callcommand.analysis_to_pulsedesk',table:'pulsedesk_requests',removed:'archived_at',path:'tickets'},
     {terminal:['done','invoiced','paid','canceled'],module:'tradeflowkit',type:'tradeflowkit_job',relationship:'call_generated_job',workflow:'callcommand.analysis_to_tradeflowkit',table:'tradeflowkit_jobs',removed:'deleted_at',path:'jobs'},
     {terminal:['converted','lost'],module:'tradeflowkit',type:'tradeflowkit_lead',relationship:'call_generated_lead',workflow:'callcommand.analysis_to_tradeflowkit',table:'tradeflowkit_leads',removed:'deleted_at',path:'leads'}
   ];
   const results:{kind:string;state:'linked'|'unavailable'|'conflict';recordId:string|null;path:string|null;currentStatus?:string;recordVersion?:number;reviewDigest?:string|null;reviewedAt?:string|null;operatorReviewedOnly?:boolean}[]=[];
   for(const kind of kinds){
     if(review&&write){
       await ex.execute(sql`SELECT tm.id FROM tenant_modules tm JOIN modules m ON m.id=tm.module_id AND m.slug=${kind.module} WHERE tm.tenant_id=${tenant} FOR SHARE OF tm`);
       await ex.execute(sql`SELECT g.id FROM tenant_user_module_access g JOIN modules m ON m.id=g.module_id AND m.slug=${kind.module} WHERE g.tenant_id=${tenant} AND g.user_id=${actor} FOR SHARE OF g`);
     }
     const permission=await resolveTenantModuleAccess(actor,tenant,kind.module,review?{requireTenantGrants:true}:undefined);
     if(!permission.hasAccess||permission.accessLevel!=='manager'||review&&permission.viaPlatformRole)continue;
     const link=await ex.execute(sql`SELECT l.id AS link_id,d.resource_id,d.status,d.archived_at
       FROM shared_resource_links l
       JOIN shared_resource_references s ON s.tenant_id=l.tenant_id AND s.id=l.source_reference_id
       JOIN shared_resource_references d ON d.tenant_id=l.tenant_id AND d.id=l.destination_reference_id
       JOIN shared_workflow_runs r ON r.tenant_id=l.tenant_id AND r.id=l.workflow_run_id
       JOIN shared_domain_events e ON e.tenant_id=l.tenant_id AND e.id=l.event_id AND e.workflow_run_id=r.id
       JOIN modules sm ON sm.id=s.module_id AND sm.slug=${slug}
       JOIN modules dm ON dm.id=d.module_id AND dm.slug=${kind.module}
       WHERE l.tenant_id=${tenant} AND l.relationship=${kind.relationship}
       AND s.resource_type='callcommand_call' AND s.resource_id=${callId} AND d.resource_type=${kind.type}
       AND r.source_module_id=s.module_id AND r.destination_module_id=d.module_id AND r.source_reference_id=s.id AND r.destination_reference_id=d.id
       AND r.workflow_key=${kind.workflow} AND r.status='completed'
       AND e.aggregate_id=${callId} AND e.event_type='callcommand.call.analyzed.v1' AND e.status='delivered'
       ${kind.module==='pulsedesk'?sql`AND l.metadata_json->>'operationsOnlyApproved'='true'`:sql``} LIMIT 2 ${write?sql`FOR SHARE OF l,s,d,r,e`:sql``}`);
     // Manual receipts require an actual tenant grant even in the read-only
     // original outcomes view. Fabric authorization remains unchanged.
     const manualPermission=review?permission:await resolveTenantModuleAccess(actor,tenant,kind.module,{requireTenantGrants:true});
     const manualRows=manualPermission.hasAccess&&manualPermission.accessLevel==='manager'&&!manualPermission.viaPlatformRole?
       await manualOutcomeLinks(ex,tenant,callId,kind.module,kind.type,write):[];
     const sourceRows=[...link.rows,...manualRows],operatorReviewedOnly=manualRows.length===1&&link.rows.length===0;
     if(!sourceRows.length)continue;
     if(sourceRows.length!==1||!uuid(sourceRows[0].resource_id)){results.push({kind:kind.type,state:'conflict',recordId:null,path:null});continue;}
     const row=sourceRows[0],native=await ex.execute(sql`SELECT id,${sql.identifier(kind.removed)} AS removed ${review?sql`,status,version,updated_at`:sql``} FROM ${sql.identifier(kind.table)}
       WHERE tenant_id=${tenant} AND id=${row.resource_id} ${kind.module==='pulsedesk'?sql`AND is_patient_impacting=FALSE`:sql``} LIMIT 1 ${write?sql`FOR SHARE`:sql``}`);
     if(row.status!=='active'||row.archived_at||!native.rows[0]||native.rows[0].removed){results.push({kind:kind.type,state:'unavailable',recordId:null,path:null});continue;}
     const linked={kind:kind.type,state:'linked' as const,recordId:String(row.resource_id),path:'/modules/'+kind.module+'/'+kind.path+'/'+String(row.resource_id),...(operatorReviewedOnly?{operatorReviewedOnly:true}:{})};
     if(!review){results.push(linked);continue;}
     const current=native.rows[0],status=String(current.status),recordVersion=current.version;
     if(!version(recordVersion)||!/^[a-z_]{1,40}$/.test(status)||!uuid(row.link_id))return null;
     const updatedAt=(current.updated_at instanceof Date?current.updated_at:new Date(String(current.updated_at))).toISOString(),facts={callId,kind:kind.type,recordId:linked.recordId,linkId:row.link_id,recordVersion,status,updatedAt,...(operatorReviewedOnly?{sourceKind:'operator-reviewed'}:{})};
     const prior=await ex.select().from(items).where(and(...scope(tenant,nativeResolutionKind),sql`${items.data}->>'callId'=${callId}`,sql`${items.data}->>'kind'=${kind.type}`,sql`${items.data}->>'recordId'=${linked.recordId}`,sql`${items.data}->>'recordVersion'=${String(recordVersion)}`,sql`${items.data}->>'status'=${status}`,sql`${items.data}->>'updatedAt'=${updatedAt}`)).limit(2);
     if(prior.length>1||prior[0]&&(prior[0].status!=='recorded'||(prior[0].data.linkId!==row.link_id||operatorReviewedOnly&&prior[0].data.sourceKind!=='operator-reviewed')))return null;
     results.push({...linked,currentStatus:status,recordVersion,reviewedAt:prior[0]?.createdAt.toISOString()??null,reviewDigest:!prior.length&&kind.terminal.includes(status)?digest([tenant,actor,facts]):null});

   }
   return {callId,results};
 }
 // Work through original terminal native tickets without guessing delivery
 // from current routing preferences or changing any destination record.
 app.get(root+'/native-resolution-workday',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor}=authority(req);
   const authorized:string[]=[];
   for(const module of ['techdeck','tradeflowkit','pulsedesk']){
     const access=await resolveTenantModuleAccess(actor,tenant,module,{requireTenantGrants:true});
     if(access.hasAccess&&access.accessLevel==='manager'&&!access.viaPlatformRole)authorized.push(module);
   }
   if(!authorized.length)return {items:[],truncated:false};
   const limit=25;
   const rows=await db.execute(sql`SELECT DISTINCT original.id,original.created_at,original.line_name FROM (
     SELECT c.id,c.created_at,ch.name AS line_name
     FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
     JOIN shared_resource_references src ON src.tenant_id=c.tenant_id AND src.resource_id=c.id AND src.resource_type='callcommand_call'
     JOIN modules sm ON sm.id=src.module_id AND sm.slug=${slug}
     JOIN shared_resource_links l ON l.tenant_id=src.tenant_id AND l.source_reference_id=src.id
     JOIN shared_resource_references dst ON dst.tenant_id=l.tenant_id AND dst.id=l.destination_reference_id
     JOIN modules dm ON dm.id=dst.module_id
     JOIN shared_workflow_runs r ON r.tenant_id=l.tenant_id AND r.id=l.workflow_run_id
     JOIN shared_domain_events e ON e.tenant_id=l.tenant_id AND e.id=l.event_id AND e.workflow_run_id=r.id
     WHERE c.tenant_id=${tenant} AND c.provider='twilio' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
     AND c.direction IN ('inbound','outbound') AND ch.product_mode='general' AND ch.routing_mode<>'msp'
     AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id)
     AND dm.slug IN (${sql.join(authorized.map(m=>sql`${m}`),sql`, `)})
     AND r.source_module_id=src.module_id AND r.destination_module_id=dst.module_id AND r.source_reference_id=src.id AND r.destination_reference_id=dst.id
     AND r.status='completed' AND e.aggregate_id=c.id AND e.event_type='callcommand.call.analyzed.v1' AND e.status='delivered'
     AND ((dm.slug='techdeck' AND dst.resource_type='techdeck_ticket' AND l.relationship='call_generated_ticket' AND r.workflow_key='callcommand.analysis_to_techdeck') OR
          (dm.slug='pulsedesk' AND dst.resource_type='pulsedesk_request' AND l.relationship='call_generated_ticket' AND r.workflow_key='callcommand.analysis_to_pulsedesk' AND l.metadata_json->>'operationsOnlyApproved'='true') OR
          (dm.slug='tradeflowkit' AND r.workflow_key='callcommand.analysis_to_tradeflowkit' AND ((dst.resource_type='tradeflowkit_job' AND l.relationship='call_generated_job') OR (dst.resource_type='tradeflowkit_lead' AND l.relationship='call_generated_lead'))))
     UNION
     SELECT c.id,c.created_at,ch.name AS line_name FROM callcommand_calls c
     JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
     JOIN callcommand_action_runs ar ON ar.tenant_id=c.tenant_id AND ar.call_id=c.id
     WHERE c.tenant_id=${tenant} AND c.provider='twilio' AND c.direction='inbound' AND c.provider_outcome='completed'
     AND c.terminal_reconciled_at IS NOT NULL AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
     AND ch.product_mode='general' AND ch.routing_mode<>'msp'
     AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id)
     AND ar.idempotency_key=c.id::text||':operator-reviewed-native-intake:v1' AND ar.provider='operatoros'
     AND ar.reservation_status='completed' AND ar.status='completed' AND ar.safe_result->>'operatorReviewedNativeIntake'='true'
     AND ar.safe_result->>'manualNativeDestination' IN (${sql.join(authorized.map(m=>sql`${m}`),sql`, `)})
     ) original ORDER BY original.created_at DESC,original.id DESC LIMIT ${limit+1}`);
   const work=[];
   for(const row of rows.rows.slice(0,limit)){
    if(!uuid(row.id))return reply.code(409).send({error:'Original native relationship unavailable. Refresh saved call history.'});
    const exact=await nativeOutcomes(db,tenant,actor,row.id,true);
    if(!exact)continue;
    for(const outcome of exact.results){
     if(outcome.state==='linked'&&outcome.reviewDigest&&outcome.currentStatus&&outcome.recordId&&outcome.recordVersion){
      work.push({callId:row.id,lineName:String(row.line_name??'Business number'),createdAt:new Date(String(row.created_at)).toISOString(),
       kind:outcome.kind,recordId:outcome.recordId,currentStatus:outcome.currentStatus,recordVersion:outcome.recordVersion,reviewDigest:outcome.reviewDigest,...(outcome.operatorReviewedOnly?{operatorReviewedOnly:true}:{})});
     }
    }
   }
   return {items:work,truncated:rows.rows.length>limit};
 });
 app.get(root+'/calls/:id/native-outcomes',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req);
   const result=uuid(params.id)?await nativeOutcomes(db,tenant,actor,params.id):null;
   return result??reply.code(404).send({error:'Exact live call unavailable.'});
 });
 app.get(root+'/calls/:id/native-resolution',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req);
   const result=uuid(params.id)?await nativeOutcomes(db,tenant,actor,params.id,true):null;
   return result??reply.code(404).send({error:'Exact live call and native resolution unavailable.'});
 });
 app.post(root+'/calls/:id/native-resolution',{preHandler:admin,bodyLimit:1024},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
   if(!uuid(params.id)||!exact(raw,['kind','recordId','reviewDigest','confirmed'])||!uuid(raw.recordId)||typeof raw.kind!=='string'||!['techdeck_ticket','pulsedesk_request','tradeflowkit_job','tradeflowkit_lead'].includes(raw.kind)||typeof raw.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.reviewDigest)||raw.confirmed!==true)return reply.code(400).send({error:'Review an exact linked native terminal outcome.'});
   const recordId=raw.recordId,kind=raw.kind,reviewDigest=raw.reviewDigest;
   try{const result=await db.transaction(async tx=>{
     await lock(tx,tenant);
     const current=await nativeOutcomes(tx,tenant,actor,params.id,true,true),target=current?.results.find(x=>x.kind===kind&&x.recordId===recordId&&x.state==='linked');
     if(!target||target.reviewDigest!==reviewDigest||!target.currentStatus||!target.recordVersion)return null;
     // Rebind exact link and unchanged native row using the same immutable
     // digest basis; the prior helper locked the link and native row.
     const table=kind==='techdeck_ticket'?'techdeck_tickets':kind==='pulsedesk_request'?'pulsedesk_requests':kind==='tradeflowkit_job'?'tradeflowkit_jobs':'tradeflowkit_leads';
     const row=(await tx.execute(sql`SELECT updated_at FROM ${sql.identifier(table)} WHERE tenant_id=${tenant} AND id=${recordId}`)).rows[0];
     const links=await tx.execute(sql`SELECT l.id FROM shared_resource_links l JOIN shared_resource_references src ON src.tenant_id=l.tenant_id AND src.id=l.source_reference_id
      JOIN shared_resource_references dst ON dst.tenant_id=l.tenant_id AND dst.id=l.destination_reference_id WHERE l.tenant_id=${tenant} AND src.resource_type='callcommand_call'
      AND src.resource_id=${params.id} AND dst.resource_type=${kind} AND dst.resource_id=${recordId} LIMIT 2`);
     const module=kind==='techdeck_ticket'?'techdeck':kind==='pulsedesk_request'?'pulsedesk':'tradeflowkit';
     const manual=target.operatorReviewedOnly?await manualOutcomeLinks(tx,tenant,params.id,module,kind,true):[];
     const anchor=target.operatorReviewedOnly&&manual.length===1&&manual[0].resource_id===recordId&&!links.rows.length?manual[0].link_id:!target.operatorReviewedOnly&&links.rows.length===1?links.rows[0].id:null;
     if(!row||!uuid(anchor))return null;
     const facts={callId:params.id,kind,recordId,linkId:anchor,recordVersion:target.recordVersion,status:target.currentStatus,updatedAt:(row.updated_at instanceof Date?row.updated_at:new Date(String(row.updated_at))).toISOString(),...(target.operatorReviewedOnly?{sourceKind:'operator-reviewed'}:{})};
     if(digest([tenant,actor,facts])!==reviewDigest)return null;
     const [saved]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:nativeResolutionKind,status:'recorded',title:'Reviewed native ticket status',data:{...facts,reviewDigest}}).returning();
     if(!saved)throw Error('Native resolution review unconfirmed.');
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.ticket_route.native_resolution_reviewed',entityType:nativeResolutionKind,entityId:saved.id,metadata:{callId:params.id,kind,recordId,status:target.currentStatus,recordVersion:target.recordVersion}});
     const readback=await nativeOutcomes(tx,tenant,actor,params.id,true);
     if(!readback?.results.some(x=>x.kind===kind&&x.recordId===recordId&&x.reviewedAt&&x.reviewDigest===null))throw Error('Native review readback unavailable.');
     return readback;
   });return result??reply.code(409).send({error:'The linked native outcome changed or was already reviewed. Reload the original call.'});}
   catch{return reply.code(409).send({error:'Review unconfirmed. Reload the original native outcome; no ticket was changed.'});}
 });
 app.get(root+'/calls/:id',{preHandler:read},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,params,admin:canAdmin}=authority(req);const found=uuid(params.id)?await routeForCall(db,tenant,params.id):null;if(!found)return reply.code(404).send({error:'Exact live call unavailable.'});return {callId:params.id,flowId:found.c.flow_id,flowVersion:found.c.flow_version,sourceVersion:found.sourceVersion,destination:configView(found.route).destination,callerIdentity:await securityIdentityForCall(db,tenant,params.id),canCheckExternalReceipt:canAdmin,canExternalReview:canAdmin&&found.c.status==='completed'&&!!found.c.analyzed_at&&external(found.route?.data.destination)};});
 app.post(root+'/calls/:id/preview',{preHandler:admin,bodyLimit:3000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),input=parsePreview(req.body,false);if(!uuid(params.id)||!input)return reply.code(400).send({error:'Enter a reviewed, redacted ticket summary.'});const p=await preview(db,tenant,actor,params.id,input.text,input.sourceVersion,false,input.includeIdentity===true);return p?{callId:params.id,previewDigest:p.previewDigest,delivery:p.delivery}:reply.code(409).send({error:'Exact live call or configured external destination is unavailable.'});});
 app.get(root+'/calls/:id/receipt',{preHandler:admin},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req);if(!uuid(params.id))return reply.code(400).send({error:'Choose the original live call.'});const rows=await db.select().from(items).where(and(...scope(tenant,receiptKind),sql`${items.data}->>'callId'=${params.id}`)).limit(2);const r=rows.length===1?historic(rows[0],actor,params.id):null;return r??reply.code(404).send({error:'Original request receipt is not available.'});});
 // Reconcile the original reviewed request against its persisted transport row.
 // Never infer a remote ticket, rerun a send, or reveal the original body/address.
 const remoteReviewKind='ticket_external_operator_confirmation_v1';
 const externalReference=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_-]{2,39}$/.test(v);
 async function deliveryState(ex:Executor,tenant:string,actor:string,callId:string,write=false){
  if(!await call(ex,tenant,callId,write))return null;
  const rows=await ex.select().from(items).where(and(...scope(tenant,receiptKind),sql`${items.data}->>'callId'=${callId}`)).limit(2);
  const original=rows.length===1?historic(rows[0],actor,callId):null;
  if(!original)return null;
  const key='callcommand-human-ticket:'+callId;
  const delivery=original.destination==='email'?
    await ex.execute(sql`SELECT o.status,o.attempt_count,o.max_attempts,o.updated_at,o.delivered_at FROM shared_outbox_messages o JOIN modules m ON m.id=o.module_id AND m.slug=${slug}
      WHERE o.tenant_id=${tenant} AND o.id=${original.deliveryId} AND o.idempotency_key=${key} AND o.requested_by_user_id=${actor} AND o.channel='email' LIMIT 2 ${write?sql`FOR UPDATE OF o`:sql``}`):
    await ex.execute(sql`SELECT d.status,d.attempt_count,d.max_attempts,d.updated_at,d.delivered_at FROM shared_webhook_deliveries d JOIN modules m ON m.id=d.module_id AND m.slug=${slug}
      WHERE d.tenant_id=${tenant} AND d.id=${original.deliveryId} AND d.idempotency_key=${key} AND d.event_type=${eventType} LIMIT 2 ${write?sql`FOR UPDATE OF d`:sql``}`);
  const found=delivery.rows.length===1?delivery.rows[0]:null;
  const time=(v:unknown)=>{if(!v)return null;const date=new Date(String(v));return Number.isFinite(date.getTime())?date.toISOString():null;};
  const statuses=['pending','processing','retry','delivered','recorded','disabled','dead_letter','cancelled'];
  const status=found&&statuses.includes(String(found.status))?String(found.status):'unverified';
  const accepted=status==='delivered'&&!!time(found?.delivered_at);
  const consistent=!!found&&Number.isInteger(found.attempt_count)&&Number(found.attempt_count)>=0&&Number.isInteger(found.max_attempts)&&Number(found.max_attempts)>0&&
     (!found.delivered_at||accepted)&&(status!=='delivered'||accepted)&&!!time(found.updated_at)&&
     (original.outcome!=='suppressed'||status==='cancelled');
  const facts={callId,receiptId:original.receiptId,deliveryId:original.deliveryId,destination:original.destination,originalOutcome:original.outcome,
    transportStatus:consistent?status:'unverified',attempts:consistent?Number(found!.attempt_count):null,maxAttempts:consistent?Number(found!.max_attempts):null,
    updatedAt:consistent?time(found!.updated_at):null,transportAcceptedAt:consistent&&accepted?time(found!.delivered_at):null,remoteTicketConfirmed:false};
  const reviews=await ex.select().from(items).where(and(...scope(tenant,remoteReviewKind),sql`${items.data}->>'callId'=${callId}`)).limit(2);
  if(reviews.length>1)return null;
  const row=reviews[0];
  if(row&&(row.status!=='recorded'||row.createdByUserId!==actor||row.data.originalReceiptId!==original.receiptId||row.data.deliveryId!==original.deliveryId||
    !externalReference(row.data.remoteReference)||typeof row.data.reviewDigest!=='string'))return null;
  const operatorReportedTicket=row?{receiptId:row.id,reference:String(row.data.remoteReference),reportedAt:row.createdAt.toISOString(),assurance:'operator-reported-only'}:null;
  // A transport test record is not an external delivery; never make it eligible.
  const reviewDigest=!row&&original.outcome==='queued'&&consistent&&['delivered','dead_letter'].includes(status)?digest([tenant,actor,facts]):null;
  return {...facts,operatorReportedTicket,reviewDigest};
 }
 // Workday for original actor-owned external requests still awaiting
 // independent review. Never reveal target addresses, redacted body, remote
 // reference or credentials here, and never contact or retry a transport.
 app.get(root+'/external-delivery-workday',{preHandler:admin},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');const {tenant,actor}=authority(req);
  const limit=50;
  const found=await db.execute(sql`SELECT receipt.id,receipt.data->>'callId' AS call_id,receipt.created_at,ch.name AS line_name
    FROM module_workflow_items receipt JOIN callcommand_calls c ON c.tenant_id=receipt.tenant_id AND c.id::text=receipt.data->>'callId'
    JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
    WHERE receipt.tenant_id=${tenant} AND receipt.created_by_user_id=${actor} AND receipt.module_slug=${lane} AND receipt.item_type=${receiptKind}
    AND receipt.status='recorded' AND receipt.deleted_at IS NULL AND receipt.data->>'destination' IN ('email','webhook')
    AND c.provider='twilio' AND c.direction IN ('inbound','outbound') AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
    AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id)
    AND NOT EXISTS(SELECT 1 FROM module_workflow_items reviewed WHERE reviewed.tenant_id=receipt.tenant_id AND reviewed.created_by_user_id=${actor}
      AND reviewed.module_slug=${lane} AND reviewed.item_type=${remoteReviewKind} AND reviewed.deleted_at IS NULL AND reviewed.status='recorded'
      AND reviewed.data->>'originalReceiptId'=receipt.id::text AND reviewed.data->>'callId'=c.id::text AND reviewed.data->>'deliveryId'=receipt.data->>'deliveryId')
    ORDER BY receipt.created_at DESC,receipt.id DESC LIMIT ${limit+1}`);
  const work=[],seen=new Set<string>();
  for(const row of found.rows.slice(0,limit)){
   if(!uuid(row.call_id)||!uuid(row.id)||seen.has(row.call_id))return reply.code(409).send({error:'Ambiguous original external ticket receipt; review the original saved call.'});
   seen.add(row.call_id);
   const state=await deliveryState(db,tenant,actor,row.call_id);
   if(!state||state.receiptId!==row.id)return reply.code(409).send({error:'Original external ticket receipt changed or is unavailable. Refresh the workday.'});
   if(state.operatorReportedTicket)continue;
   work.push({callId:state.callId,receiptId:state.receiptId,destination:state.destination,originalOutcome:state.originalOutcome,
    transportStatus:state.transportStatus,attempts:state.attempts,maxAttempts:state.maxAttempts,updatedAt:state.updatedAt,transportAcceptedAt:state.transportAcceptedAt,
    independentReviewAvailable:!!state.reviewDigest,remoteTicketConfirmed:false,createdAt:new Date(String(row.created_at)).toISOString(),lineName:String(row.line_name??'Business number')});
  }
  const order=['dead_letter','unverified','delivered','disabled','cancelled','retry','processing','pending','recorded'];
  work.sort((a,b)=>order.indexOf(a.transportStatus)-order.indexOf(b.transportStatus)||b.createdAt.localeCompare(a.createdAt));
  return {items:work,truncated:found.rows.length>limit};
 });
 app.get(root+'/calls/:id/delivery-state',{preHandler:admin},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req);
   if(!uuid(params.id))return reply.code(400).send({error:'Choose the original live call.'});
   const result=await deliveryState(db,tenant,actor,params.id);
   return result??reply.code(404).send({error:'Original request receipt is not available.'});
 });
 app.post(root+'/calls/:id/delivery-state/operator-confirmation',{preHandler:admin,bodyLimit:1600},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),raw=req.body;
   if(!uuid(params.id)||!exact(raw,['reviewDigest','remoteReference','confirmed'])||raw.confirmed!==true||typeof raw.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.reviewDigest)||
     !externalReference(raw.remoteReference))return reply.code(400).send({error:'Enter only the external ticket reference after separately checking the receiving system.'});
   const remoteReference=raw.remoteReference;
   try{
     const result=await db.transaction(async tx=>{
       await lock(tx,tenant);
       const current=await deliveryState(tx,tenant,actor,params.id,true);
       if(!current)return null;
       if(current.operatorReportedTicket){
         const [prior]=await tx.select().from(items).where(and(...scope(tenant,remoteReviewKind),eq(items.id,current.operatorReportedTicket.receiptId))).limit(1);
         return prior?.data.reviewDigest===raw.reviewDigest&&prior.data.remoteReference===remoteReference?current:null;
       }
       if(!current.reviewDigest||current.reviewDigest!==raw.reviewDigest)return null;
       const [record]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:remoteReviewKind,status:'recorded',
         title:'Operator reported external ticket confirmation',data:{callId:params.id,originalReceiptId:current.receiptId,deliveryId:current.deliveryId,reviewDigest:current.reviewDigest,
           remoteReference,transportStatus:current.transportStatus,transportUpdatedAt:current.updatedAt}}).returning();
       if(!record)throw Error('Missing exact confirmation receipt');
       await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.ticket_route.operator_confirmed',entityType:remoteReviewKind,entityId:record.id,
         metadata:{callId:params.id,originalReceiptId:current.receiptId,transportStatus:current.transportStatus,assurance:'operator-reported-only'}});
       const readback=await deliveryState(tx,tenant,actor,params.id);
       if(readback?.operatorReportedTicket?.receiptId!==record.id)throw Error('Exact confirmation readback unavailable');
       return readback;
     });
     return result??reply.code(409).send({error:'Original delivery or review changed. Reload its saved state; do not send again.'});
   }catch{return reply.code(409).send({error:'Operator confirmation unconfirmed. Reload the original delivery; no new request was sent.'});}
 });
 app.post(root+'/calls/:id/queue',{preHandler:admin,bodyLimit:3000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,params}=authority(req),input=parsePreview(req.body,true);if(!uuid(params.id)||!input)return reply.code(400).send({error:'Confirm the exact reviewed external ticket request.'});
  const result=await db.transaction(async tx=>{await lock(tx,tenant);const rows=await tx.select().from(items).where(and(...scope(tenant,receiptKind),sql`${items.data}->>'callId'=${params.id}`)).limit(2);if(rows.length){const r=rows.length===1?historic(rows[0],actor,params.id):null;return r&&r.previewDigest===input.previewDigest&&rows[0].data.inputDigest===digest(input)?{status:200,r}:null;}
   const p=await preview(tx,tenant,actor,params.id,input.text,input.sourceVersion,true,input.includeIdentity===true);if(!p||p.previewDigest!==input.previewDigest)return null;
   const mod=await tx.execute(sql`SELECT id FROM modules WHERE slug=${slug} LIMIT 1`);if(!mod.rows[0])return null;const moduleId=String(mod.rows[0].id),key='callcommand-human-ticket:'+params.id;
   let deliveryId:string,outcome='queued';if(p.delivery.channel==='email'){const queued=await enqueueOutboxMessage({tenantId:tenant,moduleId,requestedByUserId:actor,channel:'email',destination:p.delivery.destination,subject:p.delivery.subject,body:p.delivery.body,idempotencyKey:key,maxAttempts:1},tx);if(queued.duplicate||!queued.message)throw new Error('Conflicting external ticket evidence');deliveryId=String(queued.message.id);if(queued.message.status==='cancelled')outcome='suppressed';}
   else{const queued=await enqueueOutboundWebhook({tenantId:tenant,moduleId,endpointId:String(p.choice.endpointId),eventType,payload:p.delivery.payload,idempotencyKey:key,correlationId:`cc-ticket:v${p.choice.endpointVersion}:${p.basis.endpointFingerprint}`,maxAttempts:1},tx);if(queued.duplicate)throw new Error('Conflicting external ticket evidence');deliveryId=String(queued.delivery.id);}
   const [saved]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:receiptKind,status:'recorded',title:'Reviewed external ticket request',data:{callId:params.id,deliveryId,destination:p.choice.destination,outcome,previewDigest:input.previewDigest,inputDigest:digest(input)}}).returning();await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.ticket_route.queued',entityType:receiptKind,entityId:saved.id,metadata:{callId:params.id,destination:p.choice.destination,outcome}});return {status:201,r:historic(saved,actor,params.id)};});
  return result?reply.code(result.status).send(result.r):reply.code(409).send({error:'Original request or reviewed source changed. No new ticket request was queued.'});});
}
