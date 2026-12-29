import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {and,eq,sql,inArray} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess,modules} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
import {signToken} from '../src/lib/auth.js';
import {registerCallCommandFailureFollowupRoutes} from '../src/routes/callcommand-failure-followup-routes.js';
import {registerCallCommandTicketRoutingRoutes} from '../src/routes/callcommand-ticket-routing-routes.js';
import {registerCallCommandPhase35Routes} from '../src/routes/callcommand-phase35-routes.js';
import {createOutboundWebhookEndpoint,processOutboundWebhook} from '../src/lib/shared-outbound-webhooks.js';

test('signed preferred published workflow route and reviewed external ticket queue retain tenant/source/destination and never send',async()=>{
 await ensureSchemaReady();const app=Fastify(),people=await Promise.all([createTestUser(),createTestUser(),createTestUser()]);const [owner,staff,foreign]=people,tenant=owner.currentTenantId;
 const created:string[]=[];const module=async(slug:string)=>{const [found]=await db.select().from(modules).where(eq(modules.slug,slug));if(found)return found;const x=await createTestModule(slug);created.push(x.id);return x;};
 const cc=await module('callcommand-ai'),td=await module('techdeck');
 try{
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:cc.id,status:'enabled',source:'admin',allowAllMembers:true},{tenantId:foreign.currentTenantId,moduleId:cc.id,status:'enabled',source:'admin',allowAllMembers:true},{tenantId:tenant,moduleId:td.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId:cc.id,accessLevel:'user'});
  await app.register(cookie);await registerCallCommandPhase35Routes(app);registerCallCommandTicketRoutingRoutes(app);registerCallCommandFailureFollowupRoutes(app);await app.ready();
  const base='/v1/modules/callcommand-ai/product',route='/ticket-routing';
  const call=(method:'GET'|'POST'|'PUT'|'PATCH',path:string,expected:number,payload?:object,user=owner,target=tenant)=>app.inject({method,url:base+path,payload,headers:{authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),'x-tenant-id':target}}).then(r=>{assert.equal(r.statusCode,expected,r.body);return r.json();});
  const profile=(await call('POST','/profiles',201,{name:'Synthetic ticket receptionist',mode:'receptionist',productMode:'general',greeting:'Synthetic greeting',intakeSchema:[],escalationRules:[]})).profile.id;
  const channel=(await call('POST','/channels',201,{name:'Synthetic ticket line',phone:'+15550007731',profileId:profile,timezone:'UTC',productMode:'general',recordingEnabled:false,businessHours:{always:true}})).channel.id;
  const flowId=String((await db.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,product_mode,status,active_version) VALUES (${tenant},${owner.id},'Synthetic published flow','general','active',1) RETURNING id`)).rows[0].id);
  await db.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json) VALUES (${tenant},${flowId},1,'{}'::jsonb)`);
  const makeCall=async(key:string,provider='twilio')=>String((await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,provider,provider_call_sid,status,idempotency_key,analyzed_at,flow_id,flow_version,summary,transcript,priority) VALUES (${tenant},${channel},${profile},${'a'.repeat(64)},'***1234','+15550001234','inbound','support',${provider},${'CA'+key.repeat(32)},'completed',${'ticket-fixture-'+key},NOW(),${flowId},1,'Synthetic original private summary','Never export original transcript','high') RETURNING id`)).rows[0].id);
  const live=await makeCall('1'),webhookCall=await makeCall('2'),unchangedWebhookCall=await makeCall('4'),sim=await makeCall('3','simulator');const f=route+'/flows/'+flowId+'/1',c=route+'/calls/'+live;
  const config=(expectedRevision:number,destination:string,email:string|null=null,endpointId:string|null=null,endpointVersion:number|null=null)=>({expectedRevision,destination,email,endpointId,endpointVersion});
  await call('GET',f,403,undefined,staff);await call('GET',f,404,undefined,foreign,foreign.currentTenantId);await call('GET',route+'/flows/'+flowId+'/2',404);
  assert.equal((await call('GET',f,200)).configuration.destination,'none');await call('PUT',f,403,config(0,'techdeck'),staff);
  assert.equal((await call('PUT',f,200,config(0,'techdeck'))).configuration.destination,'techdeck');assert.equal((await call('GET',c,200,undefined,staff)).destination,'techdeck');
  await call('PUT',f,409,config(0,'email','intake@example.invalid'));await call('PUT',f,200,config(1,'email','intake@example.invalid'));
  const selected=await call('GET',c,200);assert.equal(selected.destination,'email');assert.equal(selected.canExternalReview,true);assert.equal((await call('GET',c,200,undefined,staff)).canExternalReview,false);await call('GET',route+'/calls/'+sim,404);await call('GET',c,404,undefined,foreign,foreign.currentTenantId);
  let data={text:'Redacted synthetic ticket request',sourceVersion:selected.sourceVersion};const count=async()=>Number((await db.execute(sql`SELECT count(*)::int n FROM shared_outbox_messages WHERE tenant_id=${tenant}`)).rows[0].n);
  const before=await count();let p=await call('POST',c+'/preview',200,data);assert.equal(await count(),before);assert.equal(p.delivery.destination,'intake@example.invalid');assert.ok(!JSON.stringify(p).includes('original private summary'));assert.ok(!JSON.stringify(p).includes('Never export'));await call('POST',c+'/preview',403,data,staff);
  await call('POST',c+'/queue',409,{...data,text:'Different redacted request',previewDigest:p.previewDigest,confirmed:true});await call('POST',c+'/queue',400,{...data,previewDigest:p.previewDigest,confirmed:false});assert.equal(await count(),before);
  await db.execute(sql`UPDATE callcommand_calls SET updated_at=updated_at+interval '1 second' WHERE tenant_id=${tenant} AND id=${live}`);
  await call('POST',c+'/queue',409,{...data,previewDigest:p.previewDigest,confirmed:true});assert.equal(await count(),before);
  data={...data,sourceVersion:(await call('GET',c,200)).sourceVersion};p=await call('POST',c+'/preview',200,data);
  const input={...data,previewDigest:p.previewDigest,confirmed:true};const saved=await call('POST',c+'/queue',201,input);assert.equal(saved.outcome,'queued');assert.equal(await count(),before+1);assert.deepEqual(await call('POST',c+'/queue',200,input),saved);assert.deepEqual(await call('GET',c+'/receipt',200),saved);await call('GET',c+'/receipt',403,undefined,staff);await call('POST',c+'/queue',409,{...input,text:'Another request'});
  const pendingState=await call('GET',c+'/delivery-state',200);assert.equal(pendingState.transportStatus,'pending');assert.equal(pendingState.destination,'email');assert.equal(pendingState.remoteTicketConfirmed,false);assert.equal(pendingState.receiptId,saved.receiptId);
  assert.doesNotMatch(JSON.stringify(pendingState),/intake@example|Redacted|synthetic-only/);await call('GET',c+'/delivery-state',403,undefined,staff);
  const out=(await db.execute(sql`SELECT subject,body,status FROM shared_outbox_messages WHERE tenant_id=${tenant} AND id=${saved.deliveryId}`)).rows[0];assert.equal(out.status,'pending');assert.equal(out.body,p.delivery.body);assert.equal(out.subject,p.delivery.subject);
  const ep=await createOutboundWebhookEndpoint({tenantId:tenant,moduleId:cc.id,actorUserId:owner.id,name:'Synthetic API',endpointUrl:'https://example.invalid/tickets',signingSecret:'synthetic-only-ticket-endpoint-secret',eventTypes:['callcommand.ticket.requested.v1']});
  const endpointId=String(ep.id);await call('PUT',f,200,config(2,'webhook',null,endpointId,1));const wc=route+'/calls/'+webhookCall,wsource=await call('GET',wc,200),wdata={text:'Redacted synthetic API ticket',sourceVersion:wsource.sourceVersion};const wp=await call('POST',wc+'/preview',200,wdata);
  const wr=await call('POST',wc+'/queue',201,{...wdata,previewDigest:wp.previewDigest,confirmed:true});const delivery=(await db.execute(sql`SELECT * FROM shared_webhook_deliveries WHERE tenant_id=${tenant} AND id=${wr.deliveryId}`)).rows[0];assert.deepEqual(delivery.payload_json,wp.delivery.payload);assert.equal(delivery.status,'pending');assert.match(String(delivery.correlation_id),/^cc-ticket:v1:[a-f0-9]{64}$/);
  const stable=route+'/calls/'+unchangedWebhookCall,stableData={text:'Redacted intact API request',sourceVersion:(await call('GET',stable,200)).sourceVersion},stablePreview=await call('POST',stable+'/preview',200,stableData),stableReceipt=await call('POST',stable+'/queue',201,{...stableData,previewDigest:stablePreview.previewDigest,confirmed:true});
  await db.execute(sql`UPDATE shared_webhook_deliveries SET status='processing',lease_owner='synthetic-worker' WHERE tenant_id=${tenant} AND id=${stableReceipt.deliveryId}`);
  const stableRow=(await db.execute(sql`SELECT * FROM shared_webhook_deliveries WHERE tenant_id=${tenant} AND id=${stableReceipt.deliveryId}`)).rows[0];assert.deepEqual(await processOutboundWebhook(stableRow,db,{APP_ENV:'test',NODE_ENV:'test'}),{status:'recorded',resultState:'recorded_not_delivered',externalDelivery:false});
  const recordedState=await call('GET',stable+'/delivery-state',200);assert.equal(recordedState.transportStatus,'recorded');assert.equal(recordedState.transportAcceptedAt,null);assert.equal(recordedState.remoteTicketConfirmed,false);
  // A changed destination after queue never reaches even deterministic transport.
  await db.execute(sql`UPDATE shared_webhook_endpoints SET version=version+1 WHERE tenant_id=${tenant} AND id=${endpointId}`);
  await db.execute(sql`UPDATE shared_webhook_deliveries SET status='processing',lease_owner='synthetic-worker' WHERE tenant_id=${tenant} AND id=${wr.deliveryId}`);
  const processed=await processOutboundWebhook({...delivery,status:'processing',lease_owner:'synthetic-worker'},db,{APP_ENV:'test',NODE_ENV:'test'});assert.equal(processed.status,'dead_letter');assert.equal(processed.externalDelivery,false);
  assert.equal((await db.execute(sql`SELECT last_error_code FROM shared_webhook_deliveries WHERE tenant_id=${tenant} AND id=${wr.deliveryId}`)).rows[0].last_error_code,'WEBHOOK_TICKET_ENDPOINT_CHANGED');

  const failedState=await call('GET',wc+'/delivery-state',200);assert.equal(failedState.transportStatus,'dead_letter');assert.equal(failedState.transportAcceptedAt,null);assert.equal(failedState.remoteTicketConfirmed,false);
  const oldRouteState=await call('GET',c+'/delivery-state',200);assert.equal(oldRouteState.destination,'email');assert.equal(oldRouteState.transportStatus,'pending');assert.equal(oldRouteState.receiptId,saved.receiptId);
  // Archive only unbound general records; the exact previous call's route and delivery receipt remain intact.
  await call('PATCH','/channels/'+channel,200,{activeFlowId:flowId});
  const lineEvidence=route+'/lines/'+channel+'/evidence';
  await call('GET',lineEvidence,403,undefined,staff);
  await call('GET',lineEvidence,404,undefined,foreign,foreign.currentTenantId);
  await db.execute(sql`UPDATE callcommand_calls SET created_at=NOW()+interval '1 minute',realtime_status='failed',
   realtime_error_code='CALLCOMMAND_SIP_FAILED',terminal_reconciled_at=NOW(),provider_outcome='completed'
   WHERE tenant_id=${tenant} AND id=${unchangedWebhookCall}`);
  await db.execute(sql`INSERT INTO callcommand_flow_traces(tenant_id,call_id,flow_id,flow_version,sequence,node_key,node_type,outcome)
   VALUES (${tenant},${unchangedWebhookCall},${flowId},1,1,'fixture','action','recorded')`);
  const evidence=await call('GET',lineEvidence,200);
  assert.equal(evidence.lineId,channel);assert.equal(evidence.profileId,profile);assert.equal(evidence.flowId,flowId);assert.equal(evidence.flowVersion,1);
  assert.equal(evidence.ticketDestination,'webhook');assert.equal(evidence.ticketDestinationState,'configuration-incomplete');
  assert.equal(evidence.lastInbound.callId,unchangedWebhookCall);assert.equal(evidence.lastInbound.profileMatch,'matches-id');
  assert.equal(evidence.lastInbound.workflowTrace,'matches-revision');assert.equal(evidence.lastInbound.realtimeStatus,'failed');assert.equal(evidence.lastInbound.providerOutcome,'completed');
  assert.doesNotMatch(JSON.stringify(evidence),/original private summary|Never export original transcript|example\.invalid|CA44444444|15550001234/);
  const failure='/failure-followup/'+unchangedWebhookCall;
  await call('GET','/failure-followup/'+sim,404);
  await call('GET',failure,404,undefined,foreign,foreign.currentTenantId);
  const noFailure=await call('GET','/failure-followup/'+live,200);
  assert.equal(noFailure.failureKind,null);assert.equal(noFailure.task,null);
  await call('POST','/failure-followup/'+live,409,{sourceVersion:noFailure.sourceVersion,failureKind:'ai-failure',confirmed:true});
  const failed=await call('GET',failure,200,undefined,staff);
  assert.equal(failed.failureKind,'ai-failure');assert.equal(failed.task,null);
  await call('POST',failure,409,{sourceVersion:failed.sourceVersion,failureKind:'transfer-failure',confirmed:true},staff);
  const followupInput={sourceVersion:failed.sourceVersion,failureKind:'ai-failure',confirmed:true};
  const taskResult=await call('POST',failure,201,followupInput,staff);
  assert.equal(taskResult.task.status,'open');assert.equal(taskResult.task.assignedToMe,true);
  assert.deepEqual(await call('POST',failure,200,followupInput,staff),taskResult);
  const otherReview=await call('GET',failure,200);
  assert.equal(otherReview.task.id,taskResult.task.id);assert.equal(otherReview.task.assignedToMe,false);
  assert.doesNotMatch(JSON.stringify(taskResult),/original private summary|Never export original transcript|example\.invalid|CA44444444|15550001234/);
  const storedTask=(await db.execute(sql`SELECT assigned_user_id,status,call_id FROM callcommand_tasks WHERE tenant_id=${tenant} AND id=${taskResult.task.id}`)).rows[0];
  assert.deepEqual(storedTask,{assigned_user_id:staff.id,status:'open',call_id:unchangedWebhookCall});
  await call('PATCH','/tasks/'+taskResult.task.id,409,{status:'completed'},staff);
  const start={action:'start',taskId:taskResult.task.id,expectedUpdatedAt:taskResult.task.updatedAt,confirmed:true};
  await call('POST',failure+'/progress',404,start,owner);
  await call('POST',failure+'/progress',409,{...start,expectedUpdatedAt:'2000-01-01T00:00:00.000Z'},staff);
  const started=await call('POST',failure+'/progress',200,start,staff);
  assert.equal(started.task.status,'in_progress');assert.equal(started.task.outcome,null);
  await call('POST',failure+'/progress',409,start,staff);
  const complete={action:'complete',taskId:taskResult.task.id,expectedUpdatedAt:started.task.updatedAt,outcome:'provider-review-needed',confirmed:true};
  await call('POST',failure+'/progress',400,{...complete,outcome:'fixed'},staff);
  const reviewedTask=await call('POST',failure+'/progress',200,complete,staff);
  assert.equal(reviewedTask.task.status,'completed');assert.equal(reviewedTask.task.outcome,'provider-review-needed');
  assert.deepEqual(await call('GET',failure,200,undefined,staff),reviewedTask);
  await call('POST',failure+'/progress',409,complete,staff);
  await call('PATCH','/tasks/'+taskResult.task.id,409,{status:'open'},owner);

  assert.equal(await count(),before+1);


  await call('POST','/profiles/'+profile+'/archive',409,{});
  await call('POST','/flows/'+flowId+'/archive',409,{});
  await call('POST','/profiles/'+profile+'/archive',403,{},staff);
  await call('POST','/flows/'+flowId+'/archive',404,{},foreign,foreign.currentTenantId);
  const replacement=(await call('POST','/profiles',201,{name:'Synthetic replacement',mode:'receptionist',productMode:'general',greeting:'Replacement greeting'})).profile.id;
  const another=(await call('POST','/flows',201,{name:'Replacement workflow',productMode:'general',graph:{start:'follow',nodes:[{key:'follow',type:'action',config:{actionType:'task',title:'Follow up'}}]}})).flow.id;
  await call('POST','/flows/'+another+'/publish',200,{});
  const lastLine=(await call('GET','/workspace',200)).channels.find((x:any)=>x.id===channel);
  await call('PATCH','/channels/'+channel,409,{profileId:replacement,activeFlowId:another,expectedVersion:lastLine.version-1});
  await db.execute(sql`UPDATE callcommand_calls SET status='in_progress' WHERE tenant_id=${tenant} AND id=${live}`);
  assert.equal((await call('PATCH','/channels/'+channel,409,{profileId:replacement,activeFlowId:another,expectedVersion:lastLine.version})).code,'CALLCOMMAND_LINE_OPEN_CALL');
  await db.execute(sql`UPDATE callcommand_calls SET status='completed' WHERE tenant_id=${tenant} AND id=${live}`);
  await call('PATCH','/channels/'+channel,200,{profileId:replacement,activeFlowId:another,expectedVersion:lastLine.version});
  assert.equal((await call('POST','/profiles/'+profile+'/archive',200,{})).archived,true);
  assert.equal((await call('POST','/flows/'+flowId+'/archive',200,{})).archived,true);
  await call('PATCH','/channels/'+channel,409,{profileId:profile});
  await call('PATCH','/channels/'+channel,409,{activeFlowId:flowId});
  await call('POST','/flows/'+flowId+'/publish',404,{});
  await call('GET',f,404);
  assert.equal((await call('GET',c,200)).destination,'webhook');
  assert.deepEqual(await call('GET',c+'/receipt',200),saved);
  assert.equal((await db.execute(sql`SELECT status FROM callcommand_profiles WHERE tenant_id=${tenant} AND id=${profile}`)).rows[0].status,'archived');

  const reassignedEvidence=await call('GET',lineEvidence,200);
  assert.equal(reassignedEvidence.profileId,replacement);assert.equal(reassignedEvidence.flowId,another);
  assert.equal(reassignedEvidence.lastInbound.profileMatch,'different-id');assert.equal(reassignedEvidence.lastInbound.workflowTrace,'different-revision');
  const emptyLine=(await call('POST','/channels',201,{name:'Empty synthetic line',phone:'+15550007732',profileId:replacement,timezone:'UTC',productMode:'general',recordingEnabled:false,businessHours:{always:true}})).channel.id;
  assert.equal((await call('GET',route+'/lines/'+emptyLine+'/evidence',200)).lastInbound,null);
  assert.equal((await db.execute(sql`SELECT count(*)::int n FROM callcommand_flow_versions WHERE tenant_id=${tenant} AND flow_id=${flowId}`)).rows[0].n,1);
 }finally{await app.close();for(const u of people){const t=u.currentTenantId;await db.delete(activityFeed).where(eq(activityFeed.tenantId,t));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,t));for(const table of ['shared_delivery_attempts','shared_webhook_deliveries','shared_outbox_messages','shared_webhook_endpoints','shared_secret_references','callcommand_tasks','callcommand_action_runs','callcommand_calls','callcommand_channels','callcommand_flow_versions','callcommand_flows','callcommand_profiles','shared_activity_events','shared_usage_events'])await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id=${t}`);await db.delete(tenantUserModuleAccess).where(eq(tenantUserModuleAccess.tenantId,t));await db.delete(tenantModules).where(eq(tenantModules.tenantId,t));}await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),inArray(tenantUsers.userId,[staff.id])));for(const u of people)await cleanupUser(u.id);for(const id of created)await cleanupModule(id);await databasePool.end();}
});
