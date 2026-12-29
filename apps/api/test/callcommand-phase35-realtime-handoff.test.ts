process.env.SESSION_SECRET ||= 'operatoros-callcommand-phase35-realtime-handoff-test-v1';
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';
process.env.TWILIO_ACCOUNT_SID = `AC${'2'.repeat(32)}`;
process.env.TWILIO_AUTH_TOKEN = 'phase35realtimehandoffauthtoken123456';
process.env.TWILIO_FROM_NUMBER = '+15550109998';
process.env.TWILIO_PUBLIC_BASE_URL = 'https://voice.operatoros.test';
process.env.OPENAI_API_KEY = 'sk-proj-callcommand-realtime-handoff-test';
process.env.OPENAI_PROJECT_ID = 'proj_OperatorOSRealtimeTest';
process.env.OPENAI_WEBHOOK_SECRET = 'whsec_callcommand_realtime_handoff_test';
process.env.CALLCOMMAND_SIP_ROUTE_SECRET = 'callcommand-realtime-route-secret-for-handoff-tests';
process.env.CALLCOMMAND_REALTIME_MODEL = 'gpt-realtime-2.1-mini';

import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {signToken} from '../src/lib/auth.js';
import {registerCallCommandFailureFollowupRoutes} from '../src/routes/callcommand-failure-followup-routes.js';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { clearTelephonyCache } from '../src/lib/telephony.js';
import { storeEncryptedSecretReference } from '../src/lib/shared-secret-vault.js';
import {
  cleanupModule,
  cleanupUser,
  createTestModule,
  createTestUser,
  ensureSchemaReady,
  uniqueId,
} from './_setup.js';

type User = Awaited<ReturnType<typeof createTestUser>>;
type Row = Record<string, any>;

const PUBLIC_BASE = process.env.TWILIO_PUBLIC_BASE_URL!;
const TENANT_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN!;
const INCOMING_PATH = '/v1/modules/callcommand-ai/twilio/voice/incoming';
const PHONE_SEED = randomInt(100_000, 899_990);
const phone = (offset: number) => `+1555${String(PHONE_SEED + offset).padStart(7, '0')}`;
const SID_SEED = randomBytes(16).toString('hex');
const callSid = (marker: string) => `CA${SID_SEED.slice(0, 31)}${marker}`;
const SIP_DESTINATION = 'sip:proj_OperatorOSRealtimeTest@sip.api.openai.com;transport=tls';

let app: ReturnType<typeof Fastify>;
let owner: User;
let dispatchOperator: User|undefined;
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;
let createdTechdeckModuleId:string|undefined;
let profileId = '';
let flowId = '';
let consentChannelId = '';
let flowlessChannelId = '';
let incompatibleLiveChannelId = '';
let incompatibleAfterHoursChannelId = '';
let telephonyAccountId = '';

function sign(path: string, payload: Record<string, string>) {
  let signed = `${PUBLIC_BASE}${path}`;
  for (const key of Object.keys(payload).sort()) signed += key + payload[key];
  return createHmac('sha1', TENANT_AUTH_TOKEN).update(signed).digest('base64');
}

async function injectSigned(path: string, payload: Record<string, string>) {
  return app.inject({
    method: 'POST',
    url: path,
    headers: {
      'x-twilio-signature': sign(path, payload),
      'content-type': 'application/json',
    },
    payload,
  });
}

async function createChannel(input: {
  phone: string;
  activeFlowId?: string | null;
  liveBehavior: 'ai_receptionist' | 'forward_only';
  afterHoursBehavior: 'ai_intake' | 'voicemail';
  businessHours: Record<string, unknown>;
}) {
  const created = await db.execute(sql`
    INSERT INTO callcommand_channels(
      tenant_id,created_by_user_id,name,phone_e164,timezone,consent_script,recording_enabled,status,
      business_hours,live_behavior,after_hours_behavior,require_recording_consent,profile_id,active_flow_id,
      product_mode,routing_mode,telephony_account_id,acquisition_mode,provider_number_sid,
      provider_number_status,provider_verified_at,health_status,health_checked_at,number_type,lifecycle_state,billing_status
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('realtime-handoff-channel')},${input.phone},'UTC',
      'Consent is required for automated transcription.',FALSE,'active',${JSON.stringify(input.businessHours)}::jsonb,
      ${input.liveBehavior},${input.afterHoursBehavior},FALSE,${profileId},${input.activeFlowId ?? null},'general','general',
      ${telephonyAccountId},'platform_provisioned',${`PN${randomBytes(16).toString('hex')}`},
      'active',NOW(),'healthy',NOW(),'local','ACTIVE','included'
    ) RETURNING id
  `);
  return String(created.rows[0].id);
}

async function callBySid(sid: string): Promise<Row> {
  const result = await db.execute(sql`
    SELECT * FROM callcommand_calls
    WHERE tenant_id=${owner.currentTenantId} AND provider='twilio' AND provider_call_sid=${sid}
    LIMIT 1
  `);
  assert.equal(result.rows.length, 1, `expected one tenant call for ${sid}`);
  return result.rows[0] as Row;
}

async function cleanupTenant(tenantId: string) {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`SET LOCAL operatoros.allow_callcommand_usage_delete='on'`));
    await tx.execute(sql`UPDATE callcommand_calls SET capacity_lease_id=NULL WHERE tenant_id=${tenantId}`);
    for (const table of [
      'module_workflow_items','techdeck_tickets','techdeck_ticket_sequences','callcommand_usage_events', 'callcommand_transfer_logs', 'callcommand_reports', 'callcommand_flow_traces',
      'callcommand_tickets', 'callcommand_leads', 'callcommand_tasks', 'callcommand_action_runs',
      'callcommand_ingestion_events', 'callcommand_live_sessions', 'callcommand_lane_leases',
      'callcommand_events', 'callcommand_followups', 'callcommand_calls', 'callcommand_consents',
      'callcommand_agent_knowledge', 'callcommand_automation_rules', 'callcommand_transfer_targets',
      'callcommand_channels', 'callcommand_telephony_accounts', 'shared_secret_references',
      'callcommand_flow_versions', 'callcommand_flows',
      'callcommand_capacity_entitlements', 'callcommand_tenant_runtime_settings', 'callcommand_profiles',
      'shared_usage_events', 'shared_activity_events',
    ]) {
      await tx.execute(sql.raw(`DELETE FROM ${table} WHERE tenant_id='${tenantId.replaceAll("'", "''")}'`));
    }
  });
}

before(async () => {
  await ensureSchemaReady();
  owner = await createTestUser();
  const [existingModule] = await db.select().from(modules).where(eq(modules.slug, 'callcommand-ai')).limit(1);
  moduleRow = existingModule ?? await createTestModule('callcommand-ai');
  createdModule = !existingModule;
  await db.insert(tenantModules).values({
    tenantId: owner.currentTenantId,
    moduleId: moduleRow.id,
    status: 'enabled',
    source: 'admin',
    allowAllMembers: true,
  });

  const profile = await db.execute(sql`
    INSERT INTO callcommand_profiles(
      tenant_id,created_by_user_id,name,mode,greeting,intake_fields,status,product_mode,
      business_name,business_description,recording_policy,transcription_policy
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('realtime-handoff-profile')},'receptionist',
      'Welcome to Realtime Handoff Works.','[]'::jsonb,'active','general','Realtime Handoff Works',
      'Tenant-owned appliance support.','disabled','consent_required'
    ) RETURNING id
  `);
  profileId = String(profile.rows[0].id);

  const flow = await db.execute(sql`
    INSERT INTO callcommand_flows(
      tenant_id,created_by_user_id,name,product_mode,status,active_version,start_node_key
    ) VALUES (${owner.currentTenantId},${owner.id},${uniqueId('realtime-handoff-flow')},'general','active',1,'start')
    RETURNING id
  `);
  flowId = String(flow.rows[0].id);
  await db.execute(sql`
    INSERT INTO callcommand_flow_versions(
      tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id
    ) VALUES (
      ${owner.currentTenantId},${flowId},1,
      ${JSON.stringify({ start: 'start', nodes: [{ key: 'start', type: 'prompt', config: {} }] })}::jsonb,
      '{"valid":true}'::jsonb,${owner.id}
    )
  `);

  const providerAccountSid = `AC${randomBytes(16).toString('hex')}`;
  const secret = await storeEncryptedSecretReference({
    tenantId: owner.currentTenantId,
    moduleId: moduleRow.id,
    purpose: 'callcommand.realtime-handoff-test-credential',
    reference: JSON.stringify({
      provider: 'twilio',
      providerAccountId: providerAccountSid,
      authToken: process.env.TWILIO_AUTH_TOKEN,
    }),
    actorUserId: owner.id,
  });
  const account = await db.execute(sql`
    INSERT INTO callcommand_telephony_accounts(
      tenant_id,created_by_user_id,provider,account_mode,provider_account_sid,
      secret_reference_id,status,health_status,last_health_at,verified_at
    ) VALUES (
      ${owner.currentTenantId},${owner.id},'twilio','platform',${providerAccountSid},
      ${String(secret.id)},'active','healthy',NOW(),NOW()
    ) RETURNING id
  `);
  telephonyAccountId = String(account.rows[0].id);

  consentChannelId = await createChannel({
    phone: phone(1), activeFlowId: flowId, liveBehavior: 'ai_receptionist',
    afterHoursBehavior: 'voicemail', businessHours: { always: true },
  });
  flowlessChannelId = await createChannel({
    phone: phone(2), activeFlowId: null, liveBehavior: 'ai_receptionist',
    afterHoursBehavior: 'voicemail', businessHours: { always: true },
  });
  incompatibleLiveChannelId = await createChannel({
    phone: phone(3), activeFlowId: flowId, liveBehavior: 'forward_only',
    afterHoursBehavior: 'voicemail', businessHours: { always: true },
  });
  incompatibleAfterHoursChannelId = await createChannel({
    phone: phone(4), activeFlowId: flowId, liveBehavior: 'ai_receptionist',
    afterHoursBehavior: 'voicemail', businessHours: { always: false },
  });
  assert.ok(consentChannelId && flowlessChannelId && incompatibleLiveChannelId && incompatibleAfterHoursChannelId);

  await db.execute(sql`
    INSERT INTO callcommand_tenant_runtime_settings(
      tenant_id,overflow_policy,default_lease_seconds,maximum_lease_seconds,realtime_enabled
    ) VALUES (${owner.currentTenantId},'refuse',120,600,TRUE)
  `);
  await db.execute(sql`
    INSERT INTO callcommand_capacity_entitlements(
      tenant_id,base_lanes,additional_lanes,pending_additional_lanes,billing_status
    ) VALUES (${owner.currentTenantId},5,0,0,'inactive')
  `);

  clearTelephonyCache();
  app = Fastify();
  await app.register(cookie);
  registerCallCommandFailureFollowupRoutes(app);
  const { registerCallCommandPhase35Routes } = await import('../src/routes/callcommand-phase35-routes.js');
  await registerCallCommandPhase35Routes(app);
  await app.ready();
});

test('signed legacy voicemail refuses disabled or unconsented recording and preserves explicit permitted voicemail',async()=>{
  const savedFetch=globalThis.fetch;let providerReads=0;
  globalThis.fetch=async()=>{providerReads+=1;throw Error('Unexpected provider call');};
  try{
    const disabled=await injectSigned(INCOMING_PATH,{CallSid:callSid('1'),From:phone(81),To:phone(4)});
    assert.equal(disabled.statusCode,200,disabled.body);assert.doesNotMatch(disabled.body,/<Record\b/);
    assert.equal((await callBySid(callSid('1'))).recording_status,'disabled');
    await db.execute(sql`UPDATE callcommand_channels SET recording_enabled=TRUE,require_recording_consent=TRUE WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleAfterHoursChannelId}`);
    await db.execute(sql`UPDATE callcommand_profiles SET recording_policy='consent_required',transcription_policy='consent_required' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);
    const unconsented=await injectSigned(INCOMING_PATH,{CallSid:callSid('2'),From:phone(82),To:phone(4)});
    assert.equal(unconsented.statusCode,200,unconsented.body);assert.doesNotMatch(unconsented.body,/<Record\b/);
    assert.equal((await callBySid(callSid('2'))).error_code,'CALLCOMMAND_VOICEMAIL_RECORDING_NOT_ALLOWED');
    await db.execute(sql`UPDATE callcommand_channels SET after_hours_behavior='forward',forward_phone_e164=${phone(84)} WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleAfterHoursChannelId}`);
    const unavailableSid='CA'+randomBytes(16).toString('hex'),unavailablePayload={CallSid:unavailableSid,From:phone(85),To:phone(4)};
    const unverifiedForward=await injectSigned(INCOMING_PATH,unavailablePayload);
    assert.equal(unverifiedForward.statusCode,200,unverifiedForward.body);assert.doesNotMatch(unverifiedForward.body,/<Dial|<Gather|<Record\b/);assert.match(unverifiedForward.body,/forwarding destination is currently unavailable/);
    const unavailableCall=await callBySid(unavailableSid);assert.equal(unavailableCall.error_code,'CALLCOMMAND_DIRECT_FORWARD_UNAVAILABLE');assert.equal(unavailableCall.recording_status,'disabled');
    const verifiedDirect=(await db.execute(sql`INSERT INTO callcommand_transfer_targets(tenant_id,created_by_user_id,label,kind,phone_e164,verified_at,status,business_hours)
      VALUES(${owner.currentTenantId},${owner.id},'Synthetic verified direct human destination','external',${phone(84)},NOW(),'active','{"always":true}'::jsonb) RETURNING id`)).rows[0].id;
    assert.doesNotMatch((await injectSigned(INCOMING_PATH,unavailablePayload)).body,/<Dial/);
    const forwarded=await injectSigned(INCOMING_PATH,{CallSid:callSid('4'),From:phone(85),To:phone(4)});
    assert.equal(forwarded.statusCode,200,forwarded.body);assert.match(forwarded.body,/<Dial>/);assert.doesNotMatch(forwarded.body,/<Gather|<Record\b/);
    const forwardedCall=await callBySid(callSid('4'));assert.equal(forwardedCall.recording_status,'disabled');
    await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${forwardedCall.id}`,{CallSid:callSid('4'),CallStatus:'completed',SequenceNumber:'1',CallDuration:'5'});
    await db.execute(sql`UPDATE callcommand_transfer_targets SET business_hours='{"always":false}'::jsonb WHERE tenant_id=${owner.currentTenantId} AND id=${verifiedDirect}`);
    const closedTargetSid='CA'+randomBytes(16).toString('hex'),closedTarget=await injectSigned(INCOMING_PATH,{CallSid:closedTargetSid,From:phone(85),To:phone(4)});
    assert.equal(closedTarget.statusCode,200,closedTarget.body);assert.doesNotMatch(closedTarget.body,/<Dial|<Record\b/);assert.equal((await callBySid(closedTargetSid)).error_code,'CALLCOMMAND_DIRECT_FORWARD_UNAVAILABLE');
    await db.execute(sql`UPDATE callcommand_transfer_targets SET business_hours='{"always":true}'::jsonb,status='archived' WHERE tenant_id=${owner.currentTenantId} AND id=${verifiedDirect}`);
    const revokedTargetSid='CA'+randomBytes(16).toString('hex'),revokedTarget=await injectSigned(INCOMING_PATH,{CallSid:revokedTargetSid,From:phone(85),To:phone(4)});
    assert.equal(revokedTarget.statusCode,200,revokedTarget.body);assert.doesNotMatch(revokedTarget.body,/<Dial|<Record\b/);assert.equal((await callBySid(revokedTargetSid)).error_code,'CALLCOMMAND_DIRECT_FORWARD_UNAVAILABLE');
    // Explicit verified business-hours direct forwarding is preserved too.
    await db.execute(sql`UPDATE callcommand_transfer_targets SET status='active' WHERE tenant_id=${owner.currentTenantId} AND id=${verifiedDirect}`);
    await db.execute(sql`UPDATE callcommand_channels SET forward_phone_e164=${phone(84)} WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleLiveChannelId}`);
    const directLiveSid='CA'+randomBytes(16).toString('hex'),directLive=await injectSigned(INCOMING_PATH,{CallSid:directLiveSid,From:phone(85),To:phone(3)});
    assert.equal(directLive.statusCode,200,directLive.body);assert.match(directLive.body,/<Dial>/);assert.doesNotMatch(directLive.body,/<Record\b/);
    const directLiveCall=await callBySid(directLiveSid);await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${directLiveCall.id}`,{CallSid:directLiveSid,CallStatus:'completed',SequenceNumber:'1',CallDuration:'5'});
    await db.execute(sql`UPDATE callcommand_channels SET forward_phone_e164=NULL WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleLiveChannelId}`);
    await db.execute(sql`DELETE FROM callcommand_transfer_targets WHERE tenant_id=${owner.currentTenantId} AND id=${verifiedDirect}`);
    await db.execute(sql`UPDATE callcommand_channels SET after_hours_behavior='hangup' WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleAfterHoursChannelId}`);
    const hungUp=await injectSigned(INCOMING_PATH,{CallSid:callSid('5'),From:phone(86),To:phone(4)});
    assert.equal(hungUp.statusCode,200,hungUp.body);assert.match(hungUp.body,/<Hangup\/>/);assert.doesNotMatch(hungUp.body,/<Gather|<Record\b|<Dial>/);
    const hungUpCall=await callBySid(callSid('5'));assert.equal(hungUpCall.recording_status,'disabled');
    await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${hungUpCall.id}`,{CallSid:callSid('5'),CallStatus:'completed',SequenceNumber:'1',CallDuration:'5'});
    await db.execute(sql`UPDATE callcommand_channels SET after_hours_behavior='voicemail',forward_phone_e164=NULL WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleAfterHoursChannelId}`);
    await db.execute(sql`UPDATE callcommand_channels SET require_recording_consent=FALSE WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleAfterHoursChannelId}`);
    await db.execute(sql`UPDATE callcommand_profiles SET recording_policy='jurisdiction_policy',transcription_policy='recording_only' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);
    const allowed=await injectSigned(INCOMING_PATH,{CallSid:callSid('3'),From:phone(83),To:phone(4)});
    assert.equal(allowed.statusCode,200,allowed.body);
    const authorized=await callBySid(callSid('3'));assert.match(allowed.body,/<Record\b/);assert.ok(allowed.body.includes(`recording?call_id=${authorized.id}`));
    const marker=(await db.execute(sql`SELECT call_id FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND provider_event_id=${`${callSid('3')}:voicemail-authorized`}`)).rows[0];assert.equal(marker.call_id,authorized.id);
    const duplicate=await injectSigned(INCOMING_PATH,{CallSid:callSid('3'),From:phone(83),To:phone(4)});assert.doesNotMatch(duplicate.body,/<Record\b/);
    await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${authorized.id}`,{CallSid:callSid('3'),CallStatus:'completed',SequenceNumber:'1',CallDuration:'5'});
    assert.equal(providerReads,0);
  }finally{
    globalThis.fetch=savedFetch;
    await db.execute(sql`UPDATE callcommand_channels SET recording_enabled=FALSE,require_recording_consent=FALSE,after_hours_behavior='voicemail',forward_phone_e164=NULL WHERE tenant_id=${owner.currentTenantId} AND id=${incompatibleAfterHoursChannelId}`);
    await db.execute(sql`UPDATE callcommand_profiles SET recording_policy='disabled',transcription_policy='consent_required' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);
  }
});

test('recording callbacks after terminal status reach post-call processing and failed processing remains retryable', async () => {
  const sid=callSid('f');
  const incoming=await injectSigned(INCOMING_PATH,{CallSid:sid,From:phone(71),To:phone(1)});
  assert.equal(incoming.statusCode,200,incoming.body);
  const call=await callBySid(sid);
  // Model an explicitly authorized prior real recording, not just an arbitrary
  // pending flag on a recording-disabled profile. All provider access remains stubbed.
  const authorizedSid=`RE${'8'.repeat(32)}`;
  await db.execute(sql`UPDATE callcommand_profiles SET recording_policy='jurisdiction_policy',transcription_policy='recording_only' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);
  await db.execute(sql`UPDATE callcommand_channels SET recording_enabled=TRUE WHERE tenant_id=${owner.currentTenantId} AND id=${consentChannelId}`);
  await db.execute(sql`UPDATE callcommand_calls SET recording_status='pending',recording_sid=${authorizedSid} WHERE tenant_id=${owner.currentTenantId} AND id=${call.id}`);
  const statusPath=`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${call.id}`;
  const ended=await injectSigned(statusPath,{CallSid:sid,CallStatus:'completed',SequenceNumber:'1',CallDuration:'5'});
  assert.equal(ended.statusCode,200,ended.body);
  assert.equal((await db.execute(sql`SELECT status FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id}`)).rows[0].status,'released');
  const originalFetch=globalThis.fetch;
  let recordingReads=0;
  globalThis.fetch=async ()=>{recordingReads+=1;return new Response('',{status:503});};
  try {
    const recordingPath=`/v1/modules/callcommand-ai/twilio/voice/recording?call_id=${call.id}`;
    const recordingPayload={CallSid:sid,RecordingSid:authorizedSid};
    const unsolicited=await injectSigned(recordingPath,{...recordingPayload,RecordingSid:`RE${'6'.repeat(32)}`});
    assert.equal(unsolicited.statusCode,400,unsolicited.body);assert.equal(unsolicited.json().code,'CALLCOMMAND_RECORDING_NOT_CONSENTED');assert.equal(recordingReads,0);
    const first=await injectSigned(recordingPath,recordingPayload);
    assert.equal(first.statusCode,503,first.body);assert.equal(first.json().code,'CALLCOMMAND_RECORDING_PROVIDER_UNAVAILABLE');
    const retry=await injectSigned(recordingPath,recordingPayload);
    assert.equal(retry.statusCode,503,retry.body);assert.equal(retry.json().duplicate,undefined);
    assert.equal(recordingReads,2,'failed post-call processing must not be poisoned as a completed duplicate');
    const receipt=(await db.execute(sql`SELECT status,error_code FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND provider_event_id=${`${sid}:recording:${recordingPayload.RecordingSid}`}`)).rows[0];
    assert.equal(receipt.status,'failed');assert.equal(receipt.error_code,'CALLCOMMAND_RECORDING_PROVIDER_UNAVAILABLE');
  } finally {
    globalThis.fetch=originalFetch;
    await db.execute(sql`UPDATE callcommand_profiles SET recording_policy='disabled',transcription_policy='consent_required' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);
    await db.execute(sql`UPDATE callcommand_channels SET recording_enabled=FALSE WHERE tenant_id=${owner.currentTenantId} AND id=${consentChannelId}`);
  }
});

after(async () => {
  if (app) await app.close();
  if (owner) await cleanupTenant(owner.currentTenantId);
  if (owner) await db.delete(tenantModules).where(eq(tenantModules.tenantId, owner.currentTenantId));
  if (dispatchOperator) await cleanupUser(dispatchOperator.id);
  if (owner) await cleanupUser(owner.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
  if(createdTechdeckModuleId)await cleanupModule(createdTechdeckModuleId);
});

test('consent-required eligible Realtime call gathers consent before SIP and DTMF consent creates tenant evidence before handoff', async () => {
  const sid = callSid('a');
  const incoming = await injectSigned(INCOMING_PATH, { CallSid: sid, From: phone(50), To: phone(1) });
  assert.equal(incoming.statusCode, 200, incoming.body);
  assert.match(incoming.body, /<Gather input="dtmf"/);
  assert.match(incoming.body, /Press 1 to consent/i);
  assert.doesNotMatch(incoming.body, /sip\.api\.openai\.com/i, 'SIP must not be emitted before required consent');

  const call = await callBySid(sid);
  assert.equal(call.channel_id, consentChannelId);
  assert.equal(call.recording_status, 'disabled', 'recording-disabled calls must not start in pending state');
  assert.equal(call.realtime_status, 'disabled', 'Realtime must not become pending before consent');

  const consentPath = `/v1/modules/callcommand-ai/twilio/voice/consent?call_id=${encodeURIComponent(String(call.id))}`;
  const consent = await injectSigned(consentPath, { CallSid: sid, Digits: '1' });
  assert.equal(consent.statusCode, 200, consent.body);
  assert.match(consent.body, new RegExp(SIP_DESTINATION.replaceAll('.', '\\.')));
  assert.match(consent.body,/referUrl="https:\/\/voice\.operatoros\.test\/v1\/modules\/callcommand-ai\/twilio\/voice\/refer\?call_id=/);
  assert.doesNotMatch(consent.body, /<Gather input="speech"/);

  const persisted = await db.execute(sql`
    SELECT c.tenant_id,c.consent_id,c.recording_status,c.realtime_status,
      consent.tenant_id AS consent_tenant_id,consent.phone_fingerprint,consent.phone_e164
    FROM callcommand_calls c
    JOIN callcommand_consents consent ON consent.tenant_id=c.tenant_id AND consent.id=c.consent_id
    WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${call.id}
  `);
  assert.equal(persisted.rows.length, 1, 'successful DTMF consent must persist and bind one consent row');
  assert.equal(persisted.rows[0].tenant_id, owner.currentTenantId);
  assert.equal(persisted.rows[0].consent_tenant_id, owner.currentTenantId);
  assert.ok(persisted.rows[0].consent_id);
  assert.equal(persisted.rows[0].recording_status, 'disabled');
  assert.equal(persisted.rows[0].realtime_status, 'pending');
  assert.equal(persisted.rows[0].phone_e164, phone(50));
  assert.match(consent.body,/sip_leg=1/);
  assert.match(consent.body,/action="https:\/\/voice\.operatoros\.test\/v1\/modules\/callcommand-ai\/twilio\/voice\/status\?call_id=.+&amp;sip_result=1"/);
  const childSid=callSid('9');
  const childPath=`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${call.id}&sip_leg=1`;
  const resultPath=`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${call.id}&sip_result=1`;
  const ringing={CallSid:childSid,ParentCallSid:sid,CallStatus:'ringing',SequenceNumber:'43',To:SIP_DESTINATION};
  assert.equal((await app.inject({method:'POST',url:childPath,payload:ringing})).statusCode,403);
  assert.equal((await injectSigned(childPath,{...ringing,ParentCallSid:callSid('8')})).statusCode,404);
  const child=await injectSigned(childPath,ringing);
  assert.equal(child.statusCode,200,child.body);
  assert.equal((await injectSigned(childPath,ringing)).json().duplicate,true);
  assert.equal((await callBySid(sid)).provider_sequence,call.provider_sequence,'child sequence cannot contaminate parent sequence');
  assert.equal((await callBySid(sid)).realtime_status,'pending','ringing is not accepted AI connection');
  const missed={...ringing,CallStatus:'failed',SequenceNumber:'44',SipResponseCode:'400',ErrorCode:'13224',CallDuration:'99',Price:'-99.00'};
  assert.equal((await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${call.id}`,missed)).statusCode,200,'legacy production callback with ParentCallSid must work');
  assert.equal((await injectSigned(childPath,{...missed,CallStatus:'busy'})).statusCode,409);
  const actionPayload={CallSid:sid,DialCallSid:childSid,DialCallStatus:'failed',DialSipResponseCode:'400'};
  const priorFallback=(await db.execute(sql`SELECT fallback_behavior FROM callcommand_profiles WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`)).rows[0].fallback_behavior;
  await db.execute(sql`UPDATE callcommand_profiles SET fallback_behavior='callback' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);
  const action=await injectSigned(resultPath,actionPayload);
  assert.equal(action.statusCode,200,action.body);
  assert.match(action.body,/assistant could not connect/);
  assert.doesNotMatch(action.body,/<Dial|<Redirect|recorded and routed/i);
  assert.equal((await injectSigned(resultPath,actionPayload)).body,action.body);
  assert.match(action.body,/<Gather/);assert.match(action.body,/Press 1 to record a request/);
  const sipChoicePath='/v1/modules/callcommand-ai/twilio/voice/transfer-callback-choice?call_id='+call.id+'&kind=sip-failure';
  const sipChoice={CallSid:sid,Digits:'1'};
  const countSipRequests=async()=>Number((await db.execute(sql`SELECT count(*)::int n FROM callcommand_tasks WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id}`)).rows[0].n);
  try{
    assert.equal(await countSipRequests(),0);assert.equal((await app.inject({method:'POST',url:sipChoicePath,payload:sipChoice})).statusCode,403);
    const differentKind=await injectSigned(sipChoicePath.replace('sip-failure','capacity'),sipChoice);assert.equal(differentKind.statusCode,200,differentKind.body);assert.match(differentKind.body,/No follow-up request was recorded/);assert.equal(await countSipRequests(),0);
    const sipRequest=await injectSigned(sipChoicePath,sipChoice);assert.equal(sipRequest.statusCode,200,sipRequest.body);assert.match(sipRequest.body,/request for human follow-up has been recorded/);
    assert.equal((await injectSigned(sipChoicePath,sipChoice)).body,sipRequest.body);assert.equal(await countSipRequests(),1);
    assert.equal((await injectSigned(sipChoicePath,{...sipChoice,Digits:'2'})).statusCode,409);
    const nativeReview=(await db.execute(sql`SELECT task.status,run.safe_result FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.id=task.action_run_id WHERE task.tenant_id=${owner.currentTenantId} AND task.call_id=${call.id}`)).rows[0];
    assert.equal(nativeReview.status,'open');assert.equal((nativeReview.safe_result as Row).callerRequestSource,'sip-failure');assert.equal((nativeReview.safe_result as Row).externalDelivery,false);
    const h={authorization:'Bearer '+signToken({userId:owner.id,email:owner.email,role:owner.role,tokenVersion:owner.tokenVersion,sessionType:'platform'}),'x-tenant-id':owner.currentTenantId};
    const workday=await app.inject({method:'GET',url:'/v1/modules/callcommand-ai/product/failure-followup/caller-workday',headers:h});
    assert.equal(workday.statusCode,200,workday.body);assert.equal(workday.json().work.find((r:Row)=>r.callId===call.id)?.requestSource,'sip-failure');
  }finally{await db.execute(sql`UPDATE callcommand_profiles SET fallback_behavior=${priorFallback} WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);}
  assert.equal((await callBySid(sid)).status,'failed');
  assert.equal((await callBySid(sid)).realtime_error_code,'CALLCOMMAND_SIP_FAILED');
  assert.equal((await db.execute(sql`SELECT status FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id}`)).rows[0].status,'released');
  const parentPath='/v1/modules/callcommand-ai/twilio/voice/status';
  const parentPayload={CallSid:sid,CallStatus:'completed',SequenceNumber:'1',CallDuration:'5'};
  const platformToken=process.env.TWILIO_AUTH_TOKEN;
  process.env.TWILIO_AUTH_TOKEN='isolatedSyntheticPlatformSigningToken';clearTelephonyCache();
  try {
    let forgedMaterial=PUBLIC_BASE+parentPath;
    for(const key of Object.keys(parentPayload).sort())forgedMaterial+=key+parentPayload[key as keyof typeof parentPayload];
    const forgedSig=createHmac('sha1',process.env.TWILIO_AUTH_TOKEN).update(forgedMaterial).digest('base64');
    assert.equal((await app.inject({method:'POST',url:parentPath,headers:{'x-twilio-signature':forgedSig},payload:parentPayload})).statusCode,403);
    const parentEnd=await injectSigned(parentPath,parentPayload);
    assert.equal(parentEnd.statusCode,200,parentEnd.body);
    // An archived managed account cannot silently switch to the platform
    // signer even though the original carrier SID is uniquely known.
    await db.execute(sql`UPDATE callcommand_telephony_accounts SET archived_at=NOW() WHERE tenant_id=${owner.currentTenantId} AND id=${telephonyAccountId}`);
    try {
      assert.equal((await app.inject({method:'POST',url:parentPath,headers:{'x-twilio-signature':forgedSig},payload:parentPayload})).statusCode,403);
    }finally{await db.execute(sql`UPDATE callcommand_telephony_accounts SET archived_at=NULL WHERE tenant_id=${owner.currentTenantId} AND id=${telephonyAccountId}`);}
  }finally{process.env.TWILIO_AUTH_TOKEN=platformToken;clearTelephonyCache();}
  const final=await callBySid(sid);
  assert.equal(final.status,'failed','completed carrier parent is not successful AI intake');
  assert.equal(final.provider_outcome,'completed','parent carrier outcome remains accurate');
  assert.equal(Number(final.provider_sequence),1);
  assert.equal(Number(final.billable_seconds),5);
  assert.notEqual(Number(final.telephony_cost_minor),9900);
  const events=await db.execute(sql`SELECT event_type,safe_payload FROM callcommand_events WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id} AND event_type LIKE 'provider.twilio.sip_%'`);
  assert.equal(events.rows.length,3,'only one fact for each signed event');
  assert.ok(events.rows.every(row=>row.safe_payload.aiConnectionConfirmed===false));
  assert.ok(events.rows.some(row=>row.safe_payload.sipResponseCode==='400' && row.safe_payload.carrierErrorCode==='13224'));
});

test('signed REFER dials only the preauthorized tenant target and no-answer records fallback without connection claims', async () => {
  const sid=callSid('e');
  const incoming=await injectSigned(INCOMING_PATH,{CallSid:sid,From:phone(70),To:phone(1)});
  assert.equal(incoming.statusCode,200,incoming.body);
  const call=await callBySid(sid);
  await db.execute(sql`UPDATE callcommand_calls SET status='in_progress',openai_realtime_call_id='call_carrier_transfer_fixture' WHERE tenant_id=${owner.currentTenantId} AND id=${call.id}`);
  const target=(await db.execute(sql`INSERT INTO callcommand_transfer_targets(tenant_id,created_by_user_id,label,kind,phone_e164,verified_at,status) VALUES (${owner.currentTenantId},${owner.id},'Synthetic test target','external',${phone(90)},NOW(),'active') RETURNING id`)).rows[0];
  const transfer=(await db.execute(sql`INSERT INTO callcommand_transfer_logs(tenant_id,call_id,target_id,requested_by_user_id,provider,status,reason) VALUES (${owner.currentTenantId},${call.id},${target.id},${owner.id},'openai','requested','Synthetic reserved transfer') RETURNING id`)).rows[0];
  const referPath=`/v1/modules/callcommand-ai/twilio/voice/refer?call_id=${call.id}`;
  const forged=await app.inject({method:'POST',url:referPath,payload:{CallSid:sid,ReferTransferTarget:`tel:${phone(90)}`}});
  assert.equal(forged.statusCode,403);
  const wrong=await injectSigned(referPath,{CallSid:sid,ReferTransferTarget:`tel:${phone(91)}`});
  assert.equal(wrong.statusCode,403);assert.doesNotMatch(wrong.body,/<Dial/);
  const payload={CallSid:sid,To:SIP_DESTINATION,ReferTransferTarget:`tel:${phone(90)}`};
  const platformToken=process.env.TWILIO_AUTH_TOKEN;
  process.env.TWILIO_AUTH_TOKEN='differentSyntheticPlatformTokenForIsolation';clearTelephonyCache();
  const redirected=await injectSigned(referPath,payload);
  process.env.TWILIO_AUTH_TOKEN=platformToken;clearTelephonyCache();
  assert.equal(redirected.statusCode,200,redirected.body);
  assert.match(redirected.body,/<Dial answerOnBridge="true" timeout="20"/);
  assert.ok(redirected.body.includes(`<Number>${phone(90)}</Number>`));
  assert.equal((await injectSigned(referPath,payload)).body,redirected.body);
  const resultPath=`/v1/modules/callcommand-ai/twilio/voice/transfer-result?call_id=${call.id}&transfer_id=${transfer.id}`;
  const resultPayload={CallSid:sid,DialCallStatus:'no-answer'};
  await db.execute(sql`UPDATE callcommand_profiles SET fallback_behavior='callback' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);
  const fallback=await injectSigned(resultPath,resultPayload);
  assert.equal(fallback.statusCode,200,fallback.body);assert.match(fallback.body,/unavailable/);assert.match(fallback.body,/<Hangup\/>/);
  assert.equal((await injectSigned(resultPath,resultPayload)).statusCode,200);
  const saved=(await db.execute(sql`SELECT c.status,c.disposition,log.status AS transfer_status,lease.status AS lease_status FROM callcommand_calls c JOIN callcommand_transfer_logs log ON log.tenant_id=c.tenant_id AND log.call_id=c.id JOIN callcommand_lane_leases lease ON lease.tenant_id=c.tenant_id AND lease.call_id=c.id WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${call.id}`)).rows[0];
  assert.equal(saved.status,'completed');assert.equal(saved.disposition,'follow_up_required');assert.equal(saved.transfer_status,'failed');assert.equal(saved.lease_status,'released');
  const fact=(await db.execute(sql`SELECT safe_payload FROM callcommand_events WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id} AND event_type='provider.twilio.transfer_result'`)).rows[0];
  assert.deepEqual(fact.safe_payload,{carrierConnectionConfirmed:false,humanConnectionConfirmed:false,outcome:'no-answer'});
  const callbackChoicePath=`/v1/modules/callcommand-ai/twilio/voice/transfer-callback-choice?call_id=${call.id}&transfer_id=${transfer.id}`;
  assert.match(fallback.body,/<Gather/);assert.match(fallback.body,/Press 1 to record a request/);
  const countCallback=async()=>Number((await db.execute(sql`SELECT count(*)::int n FROM callcommand_tasks WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id} AND title='Caller requested human follow-up'`)).rows[0].n);
  assert.equal(await countCallback(),0);
  const forgedChoice=await app.inject({method:'POST',url:callbackChoicePath,payload:{CallSid:sid,Digits:'1'}});assert.equal(forgedChoice.statusCode,403);
  assert.equal(await countCallback(),0);
  const choice={CallSid:sid,Digits:'1'};
  const requested=await injectSigned(callbackChoicePath,choice);
  assert.equal(requested.statusCode,200,requested.body);assert.match(requested.body,/request for human follow-up has been recorded/);
  assert.equal(await countCallback(),1);
  assert.equal((await injectSigned(callbackChoicePath,choice)).body,requested.body);assert.equal(await countCallback(),1);
  assert.equal((await injectSigned(callbackChoicePath,{...choice,Digits:'2'})).statusCode,409);assert.equal(await countCallback(),1);
  const native=(await db.execute(sql`SELECT task.status,task.assigned_user_id,run.safe_result FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.id=task.action_run_id WHERE task.tenant_id=${owner.currentTenantId} AND task.call_id=${call.id} AND task.title='Caller requested human follow-up'`)).rows[0];
  assert.equal(native.status,'open');assert.equal(native.assigned_user_id,null);assert.equal(native.safe_result.externalDelivery,false);
  assert.equal(native.safe_result.callerRequestedFollowup,true);
  await db.execute(sql`UPDATE callcommand_profiles SET fallback_behavior='voicemail' WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}`);

  // Actual OpenAI REFER logs retain provider='openai', even though the failed
  // carrier leg is signed by Twilio. Operators must be able to investigate it.
  const followupPath='/v1/modules/callcommand-ai/product/failure-followup/'+call.id;
  const headers={authorization:'Bearer '+signToken({userId:owner.id,email:owner.email,role:owner.role,tokenVersion:owner.tokenVersion,sessionType:'platform'}),'x-tenant-id':owner.currentTenantId};
  const callerPath=followupPath+'/caller-requests';
  const callerRead=await app.inject({method:'GET',url:callerPath,headers});
  assert.equal(callerRead.statusCode,200,callerRead.body);assert.equal(callerRead.json().tasks.length,1);
  const callerTask=callerRead.json().tasks[0];assert.equal(callerTask.unassigned,true);assert.equal(callerTask.status,'open');
  const callerQueuePath='/v1/modules/callcommand-ai/product/failure-followup/caller-workday';
  const loadCallerQueue=async()=>{const r=await app.inject({method:'GET',url:callerQueuePath,headers});assert.equal(r.statusCode,200,r.body);return r.json().work as Row[];};
  const queueStart=(await loadCallerQueue()).find(r=>r.taskId===callerTask.id);
  assert.equal(queueStart?.callId,call.id);assert.equal(queueStart?.status,'open');assert.equal(queueStart?.assignedToMe,false);
  assert.equal(queueStart?.lineRetired,false);assert.ok(!Object.hasOwn(queueStart??{},'providerCallSid'));

  const action=(payload:Row)=>app.inject({method:'POST',url:callerPath,headers,payload});
  dispatchOperator=await createTestUser();const assignedOperator=dispatchOperator;
  await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:assignedOperator.id,role:'member'});
  await db.insert(tenantUserModuleAccess).values({tenantId:owner.currentTenantId,userId:assignedOperator.id,moduleId:moduleRow.id,accessLevel:'user'});
  const operatorHeaders={authorization:'Bearer '+signToken({userId:assignedOperator.id,email:assignedOperator.email,role:assignedOperator.role,tokenVersion:assignedOperator.tokenVersion,sessionType:'platform'}),'x-tenant-id':owner.currentTenantId};
  const dispatchPath=callerPath+'/'+callerTask.id+'/assignment';
  const readDispatch=async()=>{const r=await app.inject({method:'GET',url:dispatchPath,headers});assert.equal(r.statusCode,200,r.body);return r.json();};
  assert.equal((await app.inject({method:'GET',url:dispatchPath,headers:operatorHeaders})).statusCode,403);
  const initialDispatch=await readDispatch();assert.equal(initialDispatch.currentAssigneeId,null);
  assert.ok(initialDispatch.candidates.some((m:Row)=>m.id===assignedOperator.id));
  assert.doesNotMatch(JSON.stringify(initialDispatch),/@test\.local/);
  const dispatch={reviewDigest:initialDispatch.reviewDigest,assigneeId:assignedOperator.id,reason:'initial-dispatch',confirmed:true};
  const doDispatch=(payload:Row,h=headers)=>app.inject({method:'POST',url:dispatchPath,headers:h,payload});
  assert.equal((await doDispatch(dispatch,operatorHeaders)).statusCode,403);
  assert.equal((await doDispatch({...dispatch,reviewDigest:'a'.repeat(64)})).statusCode,409);
  const assigned=await doDispatch(dispatch);assert.equal(assigned.statusCode,200,assigned.body);assert.equal(assigned.json().assignedUserId,assignedOperator.id);
  assert.equal((await doDispatch(dispatch)).statusCode,409);
  const managerQueue=(await loadCallerQueue()).find(r=>r.taskId===callerTask.id);assert.equal(managerQueue?.assignedToMe,false);assert.equal(managerQueue?.status,'in_progress');
  const operatorQueue=await app.inject({method:'GET',url:callerQueuePath,headers:operatorHeaders});assert.equal(operatorQueue.statusCode,200,operatorQueue.body);
  assert.equal(operatorQueue.json().work.find((r:Row)=>r.taskId===callerTask.id)?.assignedToMe,true);
  const schedulePath=callerPath+'/'+callerTask.id+'/schedule';
  const assignedState=(await app.inject({method:'GET',url:callerPath,headers:operatorHeaders})).json().tasks[0];
  assert.equal(assignedState.dueAt,null);assert.equal(assignedState.priority,'high');
  const dueAt=new Date(Date.now()+3600_000).toISOString();
  const schedule={expectedUpdatedAt:assignedState.updatedAt,priority:'urgent',dueAt,confirmed:true};
  const scheduleRequest=(payload:Row,h=operatorHeaders)=>app.inject({method:'PATCH',url:schedulePath,headers:h,payload});
  assert.equal((await scheduleRequest({...schedule,expectedUpdatedAt:'2000-01-01T00:00:00.000Z'})).statusCode,409);
  assert.equal((await scheduleRequest({...schedule,dueAt:'2000-01-01T00:00:00.000Z'})).statusCode,400);
  assert.equal((await scheduleRequest({...schedule,confirmed:false})).statusCode,400);
  const scheduled=await scheduleRequest(schedule);assert.equal(scheduled.statusCode,200,scheduled.body);assert.equal(scheduled.json().dueAt,dueAt);assert.equal(scheduled.json().priority,'urgent');
  const currentWork=(await app.inject({method:'GET',url:callerQueuePath,headers:operatorHeaders})).json().work.find((r:Row)=>r.taskId===callerTask.id);
  assert.equal(currentWork.dueAt,dueAt);assert.equal(currentWork.priority,'urgent');
  assert.equal((await scheduleRequest(schedule)).statusCode,409);

  const returnReview=await readDispatch();assert.equal(returnReview.currentAssigneeId,assignedOperator.id);
  const returnRequest={reviewDigest:returnReview.reviewDigest,assigneeId:null,reason:'operator-unavailable',confirmed:true};
  assert.equal((await doDispatch(returnRequest,operatorHeaders)).statusCode,403);
  const releasedByManager=await doDispatch(returnRequest);assert.equal(releasedByManager.statusCode,200,releasedByManager.body);
  assert.equal(releasedByManager.json().status,'open');assert.equal(releasedByManager.json().assignedUserId,null);
  assert.equal((await doDispatch(returnRequest)).statusCode,409);
  const afterReturn=(await loadCallerQueue()).find(r=>r.taskId===callerTask.id);assert.equal(afterReturn?.unassigned,true);assert.equal(afterReturn?.priority,'urgent');assert.equal(afterReturn?.dueAt,dueAt);
  const returnedReview=await readDispatch();assert.equal(returnedReview.currentAssigneeId,null);
  const dispatchAgain=await doDispatch({reviewDigest:returnedReview.reviewDigest,assigneeId:assignedOperator.id,reason:'initial-dispatch',confirmed:true});assert.equal(dispatchAgain.statusCode,200,dispatchAgain.body);
  const replacement=await readDispatch();assert.equal(replacement.currentAssigneeId,assignedOperator.id);
  const reassigned=await doDispatch({reviewDigest:replacement.reviewDigest,assigneeId:owner.id,reason:'responsibility-changed',confirmed:true});assert.equal(reassigned.statusCode,200,reassigned.body);
  const ownerAssigned=(await app.inject({method:'GET',url:callerPath,headers})).json().tasks[0];assert.equal(ownerAssigned.assignedToMe,true);
  const returned=await action({action:'release',taskId:callerTask.id,expectedUpdatedAt:ownerAssigned.updatedAt,confirmed:true});assert.equal(returned.statusCode,200,returned.body);
  assert.equal(await countCallback(),1);

  const generic=await app.inject({method:'PATCH',url:'/v1/modules/callcommand-ai/product/tasks/'+callerTask.id,headers,payload:{status:'completed'}});
  assert.equal(generic.statusCode,409,generic.body);
  const claim={action:'claim',taskId:callerTask.id,expectedUpdatedAt:returned.json().tasks[0].updatedAt,confirmed:true};
  const races=await Promise.all([action(claim),action(claim)]);assert.deepEqual(races.map(r=>r.statusCode).sort(),[200,404]);
  const claimed=races.find(r=>r.statusCode===200)!.json().tasks[0];assert.equal(claimed.status,'in_progress');assert.equal(claimed.assignedToMe,true);
  const queueClaimed=(await loadCallerQueue()).find(r=>r.taskId===callerTask.id);
  assert.equal(queueClaimed?.status,'in_progress');assert.equal(queueClaimed?.assignedToMe,true);

  const stale=await action({action:'complete',taskId:callerTask.id,expectedUpdatedAt:'2000-01-01T00:00:00.000Z',confirmed:true,outcome:'no-further-action'});assert.equal(stale.statusCode,409);
  const released=await action({action:'release',taskId:callerTask.id,expectedUpdatedAt:claimed.updatedAt,confirmed:true});assert.equal(released.statusCode,200,released.body);assert.equal(released.json().tasks[0].unassigned,true);
  assert.equal((await loadCallerQueue()).find(r=>r.taskId===callerTask.id)?.status,'open');

  const reclaimed=await action({...claim,expectedUpdatedAt:released.json().tasks[0].updatedAt});assert.equal(reclaimed.statusCode,200,reclaimed.body);
  // The signed caller opt-in can become exactly one reviewed native request
  // without inventing an analyzed call or identifying the caller.
  const [existingTechdeck]=await db.select().from(modules).where(eq(modules.slug,'techdeck')).limit(1);
  const techdeck=existingTechdeck??await createTestModule('techdeck');
  if(!existingTechdeck)createdTechdeckModuleId=techdeck.id;
  await db.insert(tenantModules).values({tenantId:owner.currentTenantId,moduleId:techdeck.id,status:'enabled',source:'admin',allowAllMembers:true});
  await db.execute(sql`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,status,title,data)
   VALUES(${owner.currentTenantId},${owner.id},'callcommand-ticket-routing-private','ticket_route_v1','recorded','Preferred reviewed ticket route',
    ${JSON.stringify({flowId,flowVersion:1,destination:'techdeck',email:null,endpointId:null,endpointVersion:null})}::jsonb)`);
  const destinationReview=await readDispatch();assert.equal(destinationReview.nativeDestination,'techdeck');
  assert.equal(destinationReview.candidates.find((m:Row)=>m.id===owner.id)?.canRouteCurrentDestination,true);
  assert.equal(destinationReview.candidates.find((m:Row)=>m.id===assignedOperator.id)?.canRouteCurrentDestination,false);
  const review=await app.inject({method:'GET',url:callerPath,headers});assert.equal(review.statusCode,200,review.body);
  assert.equal(review.json().nativeRoute.matchedIdentity,null);
  // Persist an isolated synthetic successful Security Confirmation result
  // matching the signed inbound call. No keypad code or digest is exposed to
  // the ticket workflow; the association's exact current revision must match.
  const ccIdentityLane='callcommand-security-confirmation-private';
  const identity=(await db.execute(sql`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,status,title,data)
   VALUES (${owner.currentTenantId},${owner.id},${ccIdentityLane},'security_confirmation_association_v1','active','Caller association',
   ${JSON.stringify({name:'Synthetic matched caller',company:'Synthetic business',email:'matched@example.invalid',codeDigest:'synthetic-private-code-fingerprint'})}::jsonb) RETURNING id,version`)).rows[0];
  const channel=(await db.execute(sql`SELECT channel_id FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND id=${call.id}`)).rows[0];
  const session=(await db.execute(sql`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,status,title,data)
   VALUES (${owner.currentTenantId},${owner.id},${ccIdentityLane},'security_confirmation_session_v1','recorded','Security Confirmation result',
   ${JSON.stringify({callId:call.id,channelId:channel.channel_id,providerSid:sid,flowId,flowVersion:1,attempt:1,outcome:'code_matched',associationId:identity.id,associationVersion:identity.version})}::jsonb) RETURNING id`)).rows[0];
  const currentIdentityReview=await app.inject({method:'GET',url:callerPath,headers});assert.equal(currentIdentityReview.statusCode,200,currentIdentityReview.body);
  const originalIdentity=currentIdentityReview.json().nativeRoute.matchedIdentity;assert.equal(originalIdentity.email,'matched@example.invalid');assert.doesNotMatch(JSON.stringify(originalIdentity),/synthetic-private-code-fingerprint|providerSid/);
  // Rotation after review must prevent copying the old contact.
  await db.execute(sql`UPDATE module_workflow_items SET version=version+1 WHERE tenant_id=${owner.currentTenantId} AND id=${identity.id}`);
  const identityStale=await action({action:'route-native',taskId:callerTask.id,expectedUpdatedAt:reclaimed.json().tasks[0].updatedAt,expectedSourceVersion:currentIdentityReview.json().sourceVersion,destination:'techdeck',routeDigest:currentIdentityReview.json().nativeRoute.digest,matchedIdentityDigest:originalIdentity.digest,confirmed:true,operationsOnlyApproved:false});
  assert.equal(identityStale.statusCode,409,identityStale.body);assert.equal((await db.execute(sql`SELECT count(*)::int n FROM techdeck_tickets WHERE tenant_id=${owner.currentTenantId}`)).rows[0].n,0);
  assert.equal((await app.inject({method:'GET',url:callerPath,headers})).json().nativeRoute.matchedIdentity,null);
  // Model a new current exact signed result as fixture evidence, not a
  // reversal of the directory rotation or a live identity operation.
  await db.execute(sql`UPDATE module_workflow_items SET data=jsonb_set(data,'{associationVersion}',to_jsonb(${Number(identity.version)+1}::int)),version=version+1 WHERE tenant_id=${owner.currentTenantId} AND id=${session.id}`);
  const view=(await app.inject({method:'GET',url:callerPath,headers})).json();assert.equal(view.nativeRoute.destination,'techdeck');
  assert.equal(view.nativeRoute.matchedIdentity.name,'Synthetic matched caller');assert.notEqual(view.nativeRoute.matchedIdentity.digest,originalIdentity.digest);
  const handoff={action:'route-native',taskId:callerTask.id,expectedUpdatedAt:reclaimed.json().tasks[0].updatedAt,expectedSourceVersion:view.sourceVersion,destination:'techdeck',routeDigest:view.nativeRoute.digest,matchedIdentityDigest:view.nativeRoute.matchedIdentity.digest,confirmed:true,operationsOnlyApproved:false};
  const wrongRoute=await action({...handoff,destination:'pulsedesk'});assert.equal(wrongRoute.statusCode,409,wrongRoute.body);
  const old=await action({...handoff,routeDigest:'a'.repeat(64)});assert.equal(old.statusCode,409,old.body);
  const raced=await Promise.all([action(handoff),action(handoff)]);assert.deepEqual(raced.map(r=>r.statusCode).sort(),[200,409]);
  const completed=raced.find(r=>r.statusCode===200)!;const result=completed.json().tasks[0];
  assert.equal(result.status,'completed');assert.equal(result.outcome,'native-request-created');
  assert.equal(result.nativeReceipt.destination,'techdeck');assert.match(result.nativeReceipt.path,/^\/modules\/techdeck\/tickets\/[a-f0-9-]{36}$/);
  const ticketId=result.nativeReceipt.path.split('/').at(-1);
  const ticket=(await db.execute(sql`SELECT title,description,priority FROM techdeck_tickets WHERE tenant_id=${owner.currentTenantId} AND id=${ticketId}`)).rows[0];
  assert.equal(ticket.title,'Caller requested human follow-up');assert.equal(ticket.priority,'critical');assert.match(String(ticket.description),/Code matched|code matched/);assert.match(String(ticket.description),/Synthetic business/);assert.match(String(ticket.description),/matched@example\.invalid/);assert.doesNotMatch(String(ticket.description),/synthetic-private-code-fingerprint/);
  assert.equal((await db.execute(sql`SELECT count(*)::int AS n FROM techdeck_tickets WHERE tenant_id=${owner.currentTenantId}`)).rows[0].n,1);
  const reopened=await app.inject({method:'GET',url:callerPath,headers});assert.deepEqual(reopened.json().tasks[0].nativeReceipt,result.nativeReceipt);
  assert.equal(result.nativeReceipt.currentStatus,'open');assert.equal(result.nativeReceipt.reviewDigest,null);
  assert.equal((await loadCallerQueue()).some(r=>r.taskId===callerTask.id),false);
  const loadHandoffs=async()=>{const r=await app.inject({method:'GET',url:callerQueuePath,headers});assert.equal(r.statusCode,200,r.body);return r.json().handoffs as Row[];};
  assert.equal((await loadHandoffs()).find(r=>r.taskId===callerTask.id)?.receipt.currentStatus,'open');
  // Synthetic native destination progression is deliberately separate from
  // the signed carrier receipt; review cannot close or contact a caller.
  await db.execute(sql`UPDATE techdeck_tickets SET status='resolved',version=2,resolved_at=NOW(),updated_at=NOW() WHERE tenant_id=${owner.currentTenantId} AND id=${ticketId}`);
  const terminal=(await app.inject({method:'GET',url:callerPath,headers})).json().tasks[0];
  assert.equal(terminal.nativeReceipt.currentStatus,'resolved');assert.equal(terminal.nativeReceipt.recordVersion,2);
  assert.equal(terminal.nativeReceipt.terminal,true);assert.match(terminal.nativeReceipt.reviewDigest,/^[a-f0-9]{64}$/);
  assert.equal((await loadHandoffs()).find(r=>r.taskId===callerTask.id)?.receipt.currentStatus,'resolved');
  const disposition={action:'review-native',taskId:callerTask.id,expectedUpdatedAt:terminal.updatedAt,reviewDigest:terminal.nativeReceipt.reviewDigest,confirmed:true};
  assert.equal((await action({...disposition,reviewDigest:'a'.repeat(64)})).statusCode,409);
  const reviewed=await action(disposition);assert.equal(reviewed.statusCode,200,reviewed.body);
  const first=reviewed.json().tasks[0].nativeReceipt;
  assert.equal(first.reviewed,true);assert.equal(first.lastReview.recordVersion,2);assert.equal(first.lastReview.status,'resolved');
  assert.deepEqual((await action(disposition)).json().tasks[0].nativeReceipt,first);
  assert.equal((await loadHandoffs()).some(r=>r.taskId===callerTask.id),false);
  await db.execute(sql`UPDATE techdeck_tickets SET status='open',version=3,updated_at=NOW() WHERE tenant_id=${owner.currentTenantId} AND id=${ticketId}`);
  const changed=(await app.inject({method:'GET',url:callerPath,headers})).json().tasks[0].nativeReceipt;
  assert.equal(changed.reviewed,false);assert.equal(changed.currentStatus,'open');assert.equal(changed.lastReview.recordVersion,2);assert.equal(changed.reviewDigest,null);
  assert.equal((await action(disposition)).statusCode,409);
  assert.equal((await loadHandoffs()).find(r=>r.taskId===callerTask.id)?.receipt.currentStatus,'open');
  await db.execute(sql`UPDATE techdeck_tickets SET status='closed',version=4,closed_at=NOW(),updated_at=NOW() WHERE tenant_id=${owner.currentTenantId} AND id=${ticketId}`);
  const terminalAgain=(await app.inject({method:'GET',url:callerPath,headers})).json().tasks[0].nativeReceipt;
  const reviewedAgain=await action({...disposition,reviewDigest:terminalAgain.reviewDigest});assert.equal(reviewedAgain.statusCode,200,reviewedAgain.body);
  assert.equal(reviewedAgain.json().tasks[0].nativeReceipt.lastReview.recordVersion,4);
  const receipts=(await db.execute(sql`SELECT safe_result->'callerNativeReviewReceipts' AS reviews FROM callcommand_action_runs WHERE tenant_id=${owner.currentTenantId}
   AND call_id=${call.id} AND safe_result->>'callerNativeRecordId'=${ticketId}`)).rows[0].reviews as Row[];
  assert.deepEqual(receipts.map(r=>[r.recordVersion,r.status]),[[2,'resolved'],[4,'closed']]);
  assert.equal((await db.execute(sql`SELECT version FROM techdeck_tickets WHERE tenant_id=${owner.currentTenantId} AND id=${ticketId}`)).rows[0].version,4);
  assert.equal((await loadHandoffs()).some(r=>r.taskId===callerTask.id),false);

  assert.equal(await countCallback(),1);
  const read=await app.inject({method:'GET',url:followupPath,headers});
  assert.equal(read.statusCode,200,read.body);const source=read.json();
  assert.equal(source.failureKind,'transfer-failure');assert.equal(source.task,null);
  const payloadForTask={sourceVersion:source.sourceVersion,failureKind:'transfer-failure',confirmed:true};
  const created=await app.inject({method:'POST',url:followupPath,headers,payload:payloadForTask});
  assert.equal(created.statusCode,201,created.body);const task=created.json().task;assert.equal(task.status,'open');assert.equal(task.assignedToMe,true);
  const repeated=await app.inject({method:'POST',url:followupPath,headers,payload:payloadForTask});
  assert.equal(repeated.statusCode,200,repeated.body);assert.equal(repeated.json().task.id,task.id);
  const queue=await app.inject({method:'GET',url:'/v1/modules/callcommand-ai/product/failure-followup/workday',headers});
  assert.equal(queue.statusCode,200,queue.body);assert.ok(queue.json().work.some((r:Row)=>r.callId===call.id&&r.taskId===task.id&&r.failureKind==='transfer-failure'));

});

test('signed general REFER outside a verified destination schedule does not dial and releases its lane',async()=>{
  const sid=callSid('7');
  const incoming=await injectSigned(INCOMING_PATH,{CallSid:sid,From:phone(70),To:phone(1)});
  assert.equal(incoming.statusCode,200,incoming.body);
  const call=await callBySid(sid);
  await db.execute(sql`UPDATE callcommand_calls SET status='in_progress',openai_realtime_call_id='call_carrier_closed_schedule_fixture' WHERE tenant_id=${owner.currentTenantId} AND id=${call.id}`);
  const target=(await db.execute(sql`INSERT INTO callcommand_transfer_targets(tenant_id,created_by_user_id,label,kind,phone_e164,verified_at,status,business_hours)
    VALUES (${owner.currentTenantId},${owner.id},'Synthetic closed schedule','external',${phone(92)},NOW(),'active','{"always":false,"timezone":"UTC","weekly":{}}'::jsonb) RETURNING id`)).rows[0];
  const transfer=(await db.execute(sql`INSERT INTO callcommand_transfer_logs(tenant_id,call_id,target_id,requested_by_user_id,provider,status,reason)
    VALUES (${owner.currentTenantId},${call.id},${target.id},${owner.id},'openai','requested','Synthetic scheduled transfer') RETURNING id`)).rows[0];
  const response=await injectSigned('/v1/modules/callcommand-ai/twilio/voice/refer?call_id='+call.id,{CallSid:sid,To:SIP_DESTINATION,ReferTransferTarget:'tel:'+phone(92)});
  assert.equal(response.statusCode,200,response.body);assert.doesNotMatch(response.body,/<Dial/);assert.match(response.body,/outside its scheduled hours/);
  const saved=(await db.execute(sql`SELECT c.disposition,l.status AS transfer_status,lease.status AS lease_status FROM callcommand_calls c
    JOIN callcommand_transfer_logs l ON l.tenant_id=c.tenant_id AND l.call_id=c.id JOIN callcommand_lane_leases lease ON lease.tenant_id=c.tenant_id AND lease.call_id=c.id
    WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${call.id} AND l.id=${transfer.id}`)).rows[0];
  assert.deepEqual(saved,{disposition:'follow_up_required',transfer_status:'failed',lease_status:'released'});
});

test('flowless and incompatible live or after-hours configurations never emit OpenAI SIP and recording-disabled calls remain disabled', async () => {
  const cases = [
    { marker: 'b', to: phone(2), channelId: flowlessChannelId, label: 'flowless' },
    { marker: 'c', to: phone(3), channelId: incompatibleLiveChannelId, label: 'incompatible-live' },
    { marker: 'd', to: phone(4), channelId: incompatibleAfterHoursChannelId, label: 'incompatible-after-hours' },
  ];
  for (const item of cases) {
    const sid = callSid(item.marker);
    const response = await injectSigned(INCOMING_PATH, { CallSid: sid, From: phone(60 + item.marker.charCodeAt(0)), To: item.to });
    assert.equal(response.statusCode, 200, `${item.label}: ${response.body}`);
    assert.doesNotMatch(response.body, /sip\.api\.openai\.com/i, `${item.label} configuration must not emit OpenAI SIP`);
    assert.doesNotMatch(response.body, /<Record\b/i, `${item.label} recording-disabled call must not record`);
    const call = await callBySid(sid);
    assert.equal(call.channel_id, item.channelId);
    assert.equal(call.recording_status, 'disabled', `${item.label} recording-disabled call must not remain pending`);
    assert.notEqual(call.realtime_status, 'pending', `${item.label} call is not eligible for a Realtime handoff`);
  }
});
