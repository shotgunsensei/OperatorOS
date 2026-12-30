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
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules } from '../src/schema.js';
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
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;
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
      'callcommand_usage_events', 'callcommand_transfer_logs', 'callcommand_reports', 'callcommand_flow_traces',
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
  if (owner) await cleanupUser(owner.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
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
  const action=await injectSigned(resultPath,actionPayload);
  assert.equal(action.statusCode,200,action.body);
  assert.match(action.body,/assistant could not connect/);
  assert.doesNotMatch(action.body,/<Dial|<Redirect|recorded and routed/i);
  assert.equal((await injectSigned(resultPath,actionPayload)).body,action.body);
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
  const fallback=await injectSigned(resultPath,resultPayload);
  assert.equal(fallback.statusCode,200,fallback.body);assert.match(fallback.body,/unavailable/);assert.match(fallback.body,/<Hangup\/>/);
  assert.equal((await injectSigned(resultPath,resultPayload)).statusCode,200);
  const saved=(await db.execute(sql`SELECT c.status,c.disposition,log.status AS transfer_status,lease.status AS lease_status FROM callcommand_calls c JOIN callcommand_transfer_logs log ON log.tenant_id=c.tenant_id AND log.call_id=c.id JOIN callcommand_lane_leases lease ON lease.tenant_id=c.tenant_id AND lease.call_id=c.id WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${call.id}`)).rows[0];
  assert.equal(saved.status,'completed');assert.equal(saved.disposition,'follow_up_required');assert.equal(saved.transfer_status,'failed');assert.equal(saved.lease_status,'released');
  const fact=(await db.execute(sql`SELECT safe_payload FROM callcommand_events WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id} AND event_type='provider.twilio.transfer_result'`)).rows[0];
  assert.deepEqual(fact.safe_payload,{carrierConnectionConfirmed:false,humanConnectionConfirmed:false,outcome:'no-answer'});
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
