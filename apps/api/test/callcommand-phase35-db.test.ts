process.env.SESSION_SECRET ||= 'operatoros-callcommand-phase35-db-test-v1';
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

let app: ReturnType<typeof Fastify>;
let ownerA: Awaited<ReturnType<typeof createTestUser>>;
let ownerB: Awaited<ReturnType<typeof createTestUser>>;
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;
let signToken: typeof import('../src/lib/auth.js').signToken;
let profileId = '';
let channelId = '';
let flowId = '';
let callId = '';
let sessionId = '';

function headers(user: typeof ownerA, tenantId = user.currentTenantId) {
  return {
    authorization: `Bearer ${signToken({ userId: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion, sessionType: 'platform' })}`,
    'x-tenant-id': tenantId,
  };
}

async function clean(tenantId: string) {
  await db.execute(sql`DELETE FROM callcommand_reports WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_transfer_logs WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_flow_traces WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_live_sessions WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_ingestion_events WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_ingestion_tokens WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_tickets WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_leads WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_tasks WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_action_runs WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_automation_rules WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_events WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_followups WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_calls WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_channels WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_flow_versions WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_flows WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_transfer_targets WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_profiles WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_consents WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM callcommand_suppressions WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM shared_usage_events WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
  await db.execute(sql`DELETE FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
}

before(async () => {
  await ensureSchemaReady();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser(); ownerB = await createTestUser();
  const [existing] = await db.select().from(modules).where(eq(modules.slug, 'callcommand-ai')).limit(1);
  moduleRow = existing ?? await createTestModule('callcommand-ai'); createdModule = !existing;
  await db.insert(tenantModules).values([
    { tenantId: ownerA.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
    { tenantId: ownerB.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
  ]);
  app = Fastify(); await app.register(cookie);
  const { registerCallCommandPhase35Routes } = await import('../src/routes/callcommand-phase35-routes.js');
  await registerCallCommandPhase35Routes(app); await app.ready();
});

after(async () => {
  if (app) await app.close();
  if (ownerA) await clean(ownerA.currentTenantId);
  if (ownerB) await clean(ownerB.currentTenantId);
  if (moduleRow) await db.delete(tenantModules).where(eq(tenantModules.moduleId, moduleRow.id));
  if (ownerA) await cleanupUser(ownerA.id); if (ownerB) await cleanupUser(ownerB.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
});

test('Phase 35 enforces OperatorOS auth and builds tenant-scoped receptionist configuration', async () => {
  const anonymous = await app.inject({ method: 'GET', url: '/v1/modules/callcommand-ai/product/workspace' });
  assert.equal(anonymous.statusCode, 401, anonymous.body);
  const profile = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/profiles', headers: headers(ownerA), payload: {
    name: 'MSP operations receptionist', mode: 'receptionist', productMode: 'msp', greeting: 'Thank you for calling operations.',
    intakeSchema: [{ key: 'caller_name', label: 'Caller name' }, { key: 'request', label: 'Request' }], escalationRules: [],
  } });
  assert.equal(profile.statusCode, 201, profile.body); profileId = profile.json().profile.id;
  const channel = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/channels', headers: headers(ownerA), payload: {
    name: 'Primary MSP line', phone: '+15550003535', timezone: 'America/New_York', profileId,
    liveBehavior: 'ai_receptionist', afterHoursBehavior: 'voicemail', recordingEnabled: true,
    requireRecordingConsent: true, businessHours: { always: true }, productMode: 'msp', consentScript: 'This call may be recorded only with consent.',
  } });
  assert.equal(channel.statusCode, 201, channel.body); channelId = channel.json().channel.id;
  assert.equal(channel.json().channel.phoneE164, undefined, 'raw phone must not leave the API');
  const foreign = await app.inject({ method: 'GET', url: '/v1/modules/callcommand-ai/product/workspace', headers: headers(ownerB) });
  assert.equal(foreign.statusCode, 200, foreign.body); assert.equal(foreign.json().channels.length, 0);
});

test('Phase 35 versions and publishes a validated flow, then binds it to a channel', async () => {
  const graph = { start: 'priority', nodes: [
    { key: 'priority', type: 'condition', config: { field: 'priority', operator: 'equals', value: 'urgent' }, yes: 'ticket', no: 'task' },
    { key: 'ticket', type: 'action', config: { actionType: 'ticket', title: 'Urgent response' } },
    { key: 'task', type: 'action', config: { actionType: 'task', title: 'Review request' } },
  ] };
  const flow = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/flows', headers: headers(ownerA), payload: { name: 'Priority dispatch', productMode: 'msp', graph } });
  assert.equal(flow.statusCode, 201, flow.body); flowId = flow.json().flow.id; assert.equal(flow.json().validation.reachable, 3);
  const versioned = await app.inject({ method: 'PUT', url: `/v1/modules/callcommand-ai/product/flows/${flowId}`, headers: headers(ownerA), payload: { graph } });
  assert.equal(versioned.statusCode, 200, versioned.body); assert.equal(versioned.json().flow.version, 2);
  const published = await app.inject({ method: 'POST', url: `/v1/modules/callcommand-ai/product/flows/${flowId}/publish`, headers: headers(ownerA), payload: {} });
  assert.equal(published.statusCode, 200, published.body); assert.equal(published.json().flow.activeVersion, 2);
  const bound = await app.inject({ method: 'PATCH', url: `/v1/modules/callcommand-ai/product/channels/${channelId}`, headers: headers(ownerA), payload: { activeFlowId: flowId } });
  assert.equal(bound.statusCode, 200, bound.body); assert.equal(bound.json().channel.activeFlowId, flowId);
});

test('Phase 35 runs complete call intelligence, flow trace, rule actions, work queues, and PDF export', async () => {
  const rule = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/automation-rules', headers: headers(ownerA), payload: {
    name: 'Urgent ticket', priority: 1, conditions: { priority: 'urgent' }, actions: [{ actionType: 'ticket', title: 'Urgent caller response' }],
  } });
  assert.equal(rule.statusCode, 201, rule.body);
  const simulated = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/simulate', headers: headers(ownerA), payload: {
    channelId, profileId, callerPhone: '+14155550142', callerName: 'Jordan Lee',
    transcript: 'The production service is down. We cannot operate and need an urgent technician response. Call me at +1 415-555-0142.',
    idempotencyKey: 'phase35-complete-journey-1',
  } });
  assert.equal(simulated.statusCode, 201, simulated.body); callId = simulated.json().call.id; sessionId = simulated.json().session.id;
  assert.equal(simulated.json().simulation, true); assert.equal(simulated.json().providerActionConfirmed, false);
  const detail = await app.inject({ method: 'GET', url: `/v1/modules/callcommand-ai/product/calls/${callId}`, headers: headers(ownerA) });
  assert.equal(detail.statusCode, 200, detail.body); assert.equal(detail.json().call.priority, 'urgent');
  assert.ok(detail.json().traces.length >= 2); assert.ok(detail.json().actions.some((item: Record<string, unknown>) => item.actionType === 'ticket' && item.status === 'completed'));
  const workspace = await app.inject({ method: 'GET', url: '/v1/modules/callcommand-ai/product/workspace', headers: headers(ownerA) });
  assert.equal(workspace.statusCode, 200, workspace.body); assert.ok(workspace.json().tickets.length >= 1); assert.equal(workspace.json().analytics.totalCalls, 1);
  const report = await app.inject({ method: 'POST', url: `/v1/modules/callcommand-ai/product/calls/${callId}/report`, headers: headers(ownerA), payload: {} });
  assert.equal(report.statusCode, 200, report.body); assert.match(String(report.headers['content-type']), /application\/pdf/); assert.equal(report.rawPayload.subarray(0, 5).toString('ascii'), '%PDF-');
});

test('Phase 35 switchboard returns honest provider-unavailable transfer and supports session quick actions', async () => {
  const target = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/transfer-targets', headers: headers(ownerA), payload: { label: 'On-call operator', kind: 'external', phone: '+15550004545' } });
  assert.equal(target.statusCode, 201, target.body);
  await db.execute(sql`UPDATE callcommand_transfer_targets SET verified_at=NOW() WHERE tenant_id=${ownerA.currentTenantId} AND id=${target.json().target.id}`);
  const update = await app.inject({ method: 'PATCH', url: `/v1/modules/callcommand-ai/product/switchboard/sessions/${sessionId}`, headers: headers(ownerA), payload: { urgent: true, note: 'Operator acknowledged.' } });
  assert.equal(update.statusCode, 200, update.body); assert.equal(update.json().session.urgent, true);
  const transfer = await app.inject({ method: 'POST', url: `/v1/modules/callcommand-ai/product/switchboard/sessions/${sessionId}/transfer`, headers: headers(ownerA), payload: { targetId: target.json().target.id } });
  assert.equal(transfer.statusCode, 503, transfer.body); assert.equal(transfer.json().providerActionConfirmed, false); assert.equal(transfer.json().transfer.status, 'provider_unavailable');
});

test('Phase 35 ingestion token is one-time-visible, replay-safe, and tenant-routed', async () => {
  const token = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/ingestion-tokens', headers: headers(ownerA), payload: { label: 'Generic recorder', source: 'generic' } });
  assert.equal(token.statusCode, 201, token.body); assert.match(token.json().token, /^cci_/); assert.equal(token.json().configuration.tokenHash, undefined);
  const payload = { eventId: 'recorder-event-1', callerPhone: '+15551234567', customerName: 'Recording caller', transcript: 'Caller needs a normal support callback about a workstation issue.' };
  const first = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/ingest/generic', headers: { authorization: `Bearer ${token.json().token}` }, payload });
  assert.equal(first.statusCode, 202, first.body); assert.equal(first.json().duplicate, false);
  const replay = await app.inject({ method: 'POST', url: '/v1/modules/callcommand-ai/product/ingest/generic', headers: { authorization: `Bearer ${token.json().token}` }, payload });
  assert.equal(replay.statusCode, 200, replay.body); assert.equal(replay.json().duplicate, true);
  const leaked = await db.execute(sql`SELECT token_hash FROM callcommand_ingestion_tokens WHERE tenant_id=${ownerA.currentTenantId}`);
  assert.notEqual(String(leaked.rows[0]?.token_hash), token.json().token);
});

test('external help workspace resumes exact saved Verify state without sending, checking or leaking a challenge', async () => {
  const {phoneFingerprint}=await import('../src/lib/callcommand.js');
  const make=async(label:string,phone?:string,user=ownerA)=>{
    const response=await app.inject({method:'POST',url:'/v1/modules/callcommand-ai/product/transfer-targets',headers:headers(user),
      payload:phone?{label,kind:'external',phone}:{label,kind:'voicemail'}});
    assert.equal(response.statusCode,201);
    return response.json().target.id as string;
  };
  const pending=await make('Fixture pending','+15555550101');
  const expired=await make('Fixture expired','+15555550102');
  const failed=await make('Fixture failed','+15555550103');
  const changed=await make('Fixture changed','+15555550104');
  const verified=await make('Fixture verified','+15555550105');
  const fresh=await make('Fixture fresh','+15555550106');
  const internal=await make('Fixture internal');
  const inaccessible=await make('Other organization','+15555550107',ownerB);
  const save=async(targetId:string,phone:string,status:string,attempts:number,expiredAt:boolean)=>{
    await db.execute(sql`INSERT INTO callcommand_transfer_verifications(tenant_id,transfer_target_id,initiated_by_user_id,provider_reference,destination_fingerprint,destination_last4,status,attempt_count,created_at,expires_at,failed_at)
      VALUES (${ownerA.currentTenantId},${targetId},${ownerA.id},'fixture-private-provider-reference',${phoneFingerprint(phone)},${phone.slice(-4)},${status},${attempts},NOW()-INTERVAL '12 minutes',
        NOW()+(${expiredAt?-1:8}*INTERVAL '1 minute'),CASE WHEN ${status}='failed' THEN NOW() ELSE NULL END)`);
  };
  await save(pending,'+15555550101','pending',2,false);
  await save(expired,'+15555550102','pending',1,true);
  await save(failed,'+15555550103','failed',5,false);
  await save(changed,'+15555550199','pending',1,false);
  await db.execute(sql`UPDATE callcommand_transfer_targets SET verified_at=NOW() WHERE tenant_id=${ownerA.currentTenantId} AND id=${verified}`);
  const read=async(user=ownerA)=>{
    const response=await app.inject({method:'GET',url:'/v1/modules/callcommand-ai/product/workspace',headers:headers(user)});
    assert.equal(response.statusCode,200);
    return response.json().targets;
  };
  const initial=await read(), reopened=await read();
  assert.deepEqual(initial,reopened);
  const row=(id:string)=>initial.find((target:Record<string,unknown>)=>target.id===id);
  assert.equal(row(pending).verification.status,'pending');
  assert.equal(row(pending).verification.attemptsRemaining,3);
  assert.ok(Date.parse(row(pending).verification.expiresAt)>Date.now());
  for(const [id,status] of [[expired,'expired'],[failed,'failed'],[changed,'destination_changed'],[verified,'verified'],[fresh,'not_started'],[internal,'not_applicable']]){
    assert.equal(row(id).verification.status,status);
    assert.equal(row(id).verification.expiresAt,null);
    assert.equal(row(id).verification.attemptsRemaining,null);
  }
  assert.equal(row(pending).phoneMasked,'+15••••0101');
  assert.equal(row(pending).verification.smsDeliveryConfirmed,false);
  const safe=JSON.stringify(initial);
  for(const privateValue of ['fixture-private-provider-reference',phoneFingerprint('+15555550101'),'+15555550101','challengeFingerprint','challengeStatus'])assert.ok(!safe.includes(privateValue));
  assert.equal(row(inaccessible),undefined);
  assert.ok(!(await read(ownerB)).some((target:Record<string,unknown>)=>target.id===pending));
  const stored=await db.execute(sql`SELECT status,attempt_count FROM callcommand_transfer_verifications WHERE tenant_id=${ownerA.currentTenantId} AND transfer_target_id=${expired}`);
  assert.equal(stored.rows[0]?.status,'pending'); // status read is not a mutation
  assert.equal(stored.rows[0]?.attempt_count,1);
});


test('customer live inbound and outbound history filters before limit and retains failed and unfinished provider records',async()=>{
 const base='/v1/modules/callcommand-ai/product';const tenantId=ownerA.currentTenantId;
 const profile=await app.inject({method:'POST',url:base+'/profiles',headers:headers(ownerA),payload:{name:'History fixture',mode:'receptionist',productMode:'general',greeting:'Synthetic history fixture greeting.',intakeSchema:[],escalationRules:[]}});assert.equal(profile.statusCode,201,profile.body);
 const pid=profile.json().profile.id;
 const channel=await app.inject({method:'POST',url:base+'/channels',headers:headers(ownerA),payload:{name:'History line',phone:'+15550003536',profileId:pid,timezone:'UTC',productMode:'general',recordingEnabled:false,businessHours:{always:true}}});assert.equal(channel.statusCode,201,channel.body);
 const cid=channel.json().channel.id;
 const insert=async(provider:string,direction:string,sid:string|null,status:string,key:string)=>String((await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,provider,provider_call_sid,status,idempotency_key,created_at)
 VALUES (${tenantId},${cid},${pid},${'a'.repeat(64)},'***1234','+15550001234',${direction},'support',${provider},${sid},${status},${key},NOW()-interval '2 days') RETURNING id`)).rows[0].id);
 const failed=await insert('twilio','inbound','CA'+'1'.repeat(32),'failed','history-failed');const unfinished=await insert('twilio','inbound','CA'+'2'.repeat(32),'in_progress','history-in-progress');
 const outbound=await insert('twilio','outbound','CA'+'3'.repeat(32),'completed','history-outbound');const missingSid=await insert('twilio','inbound',null,'queued','history-no-sid');
 await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,provider,status,idempotency_key)
 SELECT ${tenantId},${cid},${pid},${'a'.repeat(64)},'***1234','+15550001234','inbound','support','simulator','completed','history-simulation-'||n FROM generate_series(1,105) n`);
 const latest=await db.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${tenantId} AND idempotency_key='history-simulation-1'`);const sim=String(latest.rows[0].id);
 await db.execute(sql`INSERT INTO callcommand_tickets(tenant_id,call_id,title) VALUES (${tenantId},${sim},'Hidden practice work'),(${tenantId},${failed},'Saved live follow-up')`);
 const native=await app.inject({method:'GET',url:base+'/workspace',headers:headers(ownerA)});assert.equal(native.statusCode,200,native.body);assert.equal(native.json().calls.length,100);assert.ok(!native.json().calls.some((r:any)=>r.id===failed));
 const result=await app.inject({method:'GET',url:base+'/workspace?history=live',headers:headers(ownerA)});assert.equal(result.statusCode,200,result.body);const data=result.json();
 const scoped=data.calls.filter((r:any)=>r.channelId===cid);assert.deepEqual(new Set(scoped.map((r:any)=>r.id)),new Set([failed,unfinished,outbound]));assert.equal(scoped.find((r:any)=>r.id===failed).status,'failed');assert.equal(scoped.find((r:any)=>r.id===unfinished).status,'in_progress');assert.ok(data.tickets.some((r:any)=>r.callId===failed));assert.ok(!data.tickets.some((r:any)=>r.callId===sim));
 assert.equal(scoped.find((r:any)=>r.id===outbound).direction,'outbound');
 for(const call of [sim,missingSid])assert.equal((await app.inject({method:'GET',url:base+'/calls/'+call+'?history=live',headers:headers(ownerA)})).statusCode,404);
 assert.equal((await app.inject({method:'GET',url:base+'/calls/'+sim,headers:headers(ownerA)})).statusCode,200);
 assert.equal((await app.inject({method:'GET',url:base+'/calls/'+failed+'?history=live',headers:headers(ownerA)})).statusCode,200);
 assert.equal((await app.inject({method:'GET',url:base+'/calls/'+outbound+'?history=live',headers:headers(ownerA)})).statusCode,200);
 assert.equal((await app.inject({method:'GET',url:base+'/calls/'+failed+'?history=live',headers:headers(ownerB)})).statusCode,404);
 const foreign=await app.inject({method:'GET',url:base+'/workspace?history=live',headers:headers(ownerB)});assert.equal(foreign.statusCode,200);assert.equal(foreign.json().calls.length,0);
 assert.equal((await app.inject({method:'GET',url:base+'/workspace?history=live'})).statusCode,401);
 const unchanged=await db.execute(sql`SELECT count(*)::int AS n FROM callcommand_calls WHERE tenant_id=${tenantId} AND channel_id=${cid} AND provider='simulator'`);assert.equal(unchanged.rows[0].n,105);
 const history=base+'/call-history',read=async(path:string,user=ownerA)=>{const r=await app.inject({method:'GET',url:history+path,headers:headers(user)});assert.equal(r.statusCode,200,r.body);assert.match(String(r.headers['cache-control']),/no-store/);return r.json();};
 assert.deepEqual((await read('?line='+cid+'&outcome=failed')).calls.map((r:any)=>r.id),[failed]);
 assert.deepEqual((await read('?line='+cid+'&direction=outbound')).calls.map((r:any)=>r.id),[outbound]);
 assert.equal((await read('?line='+cid,ownerB)).calls.length,0);
 await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,provider,provider_call_sid,status,idempotency_key,summary,created_at)
 SELECT ${tenantId},${cid},${pid},${'a'.repeat(64)},'***1234','+15550001234','inbound','support','twilio','CA'||lpad(n::text,32,'0'),'completed','history-page-'||n,'Synthetic continuity archive',NOW()-interval '1 day' FROM generate_series(100,154) n`);
 const first=await read('?line='+cid+'&search=continuity');assert.equal(first.calls.length,50);assert.ok(first.nextCursor);
 const continuityCreated=new Date(String((await db.execute(sql`SELECT created_at FROM callcommand_calls WHERE tenant_id=${tenantId} AND idempotency_key='history-page-100'`)).rows[0].created_at));
 const from=new Date(continuityCreated.getTime()-1000).toISOString(),before=new Date(continuityCreated.getTime()+1000).toISOString();
 const dateQuery='?line='+cid+'&search=continuity&from='+encodeURIComponent(from)+'&before='+encodeURIComponent(before);
 const datePage=await read(dateQuery);assert.equal(datePage.calls.length,50);assert.ok(datePage.nextCursor);
 assert.equal((await read(dateQuery+'&after='+datePage.nextCursor)).calls.length,5);
 assert.equal((await read('?line='+cid+'&before='+encodeURIComponent(from)+'&search=continuity')).calls.length,0);
 assert.equal((await read(dateQuery,ownerB)).calls.length,0);
 assert.equal((await app.inject({method:'GET',url:history+'?from='+encodeURIComponent(before)+'&before='+encodeURIComponent(from),headers:headers(ownerA)})).statusCode,400);
 const second=await read('?line='+cid+'&search=continuity&after='+first.nextCursor);assert.equal(second.calls.length,5);assert.equal(second.nextCursor,null);
 assert.equal(new Set([...first.calls,...second.calls].map((r:any)=>r.id)).size,55);
 assert.ok(!JSON.stringify(first).includes('providerCallSid'));assert.ok(!JSON.stringify(first).includes('+15550001234'));
 assert.equal((await read('?line='+cid+'&search=continuity&after='+failed)).calls.length,0);
 assert.equal((await app.inject({method:'GET',url:history,headers:{}})).statusCode,401);
 // A real completed carrier call with a signed unsuccessful transfer must
 // remain findable as failed, even after the original line was retired.
 const noAnswer=await insert('twilio','inbound','CA'+'8'.repeat(32),'completed','history-no-answer');
 await db.execute(sql`INSERT INTO callcommand_events(tenant_id,call_id,event_type,safe_payload) VALUES(${tenantId},${noAnswer},'provider.twilio.transfer_result','{"carrierConnectionConfirmed":false,"humanConnectionConfirmed":false,"outcome":"no-answer"}'::jsonb)`);
 const failedRows=(await read('?line='+cid+'&outcome=failed')).calls;
 assert.deepEqual(new Set(failedRows.map((r:any)=>r.id)),new Set([failed,noAnswer]));
 assert.equal(failedRows.find((r:any)=>r.id===noAnswer).transferOutcome,'no-answer');
 await db.execute(sql`UPDATE callcommand_channels SET deleted_at=NOW(),status='archived' WHERE tenant_id=${tenantId} AND id=${cid}`);
 const archived=(await read('?line='+cid+'&outcome=failed')).calls.find((r:any)=>r.id===noAnswer);
 assert.equal(archived.historicalLineRetired,true);assert.equal(archived.transferOutcome,'no-answer');
 const original=await app.inject({method:'GET',url:base+'/calls/'+noAnswer+'?history=live',headers:headers(ownerA)});
 assert.equal(original.statusCode,200,original.body);assert.equal(original.json().call.generalHistoryVerified,true);assert.equal(original.json().call.historicalLineRetired,true);
 assert.equal(original.json().call.transferOutcome,'no-answer');
 assert.equal((await app.inject({method:'GET',url:base+'/calls/'+noAnswer+'?history=live',headers:headers(ownerB)})).statusCode,404);
 const retained=await app.inject({method:'GET',url:base+'/workspace?history=live',headers:headers(ownerA)});
 assert.equal(retained.statusCode,200,retained.body);
 assert.ok(retained.json().calls.some((r:any)=>r.id===noAnswer&&r.generalHistoryVerified&&r.transferOutcome==='no-answer'));
 // The same retained provider record is not a general-history record if
 // its original line belongs to the protected MSP workspace.
 await db.execute(sql`UPDATE callcommand_channels SET product_mode='msp',routing_mode='msp' WHERE tenant_id=${tenantId} AND id=${cid}`);
 assert.deepEqual((await read('?line='+cid)).calls,[]);
 assert.equal((await app.inject({method:'GET',url:base+'/calls/'+noAnswer+'?history=live',headers:headers(ownerA)})).statusCode,404);
 const excluded=await app.inject({method:'GET',url:base+'/workspace?history=live',headers:headers(ownerA)});
 assert.equal(excluded.statusCode,200,excluded.body);assert.ok(!excluded.json().calls.some((r:any)=>r.channelId===cid));

});
