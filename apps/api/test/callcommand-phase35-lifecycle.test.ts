process.env.SESSION_SECRET ||= 'operatoros-callcommand-phase35-lifecycle-test-v1';
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';
process.env.TWILIO_ACCOUNT_SID = `AC${'1'.repeat(32)}`;
process.env.TWILIO_AUTH_TOKEN = 'phase35-lifecycle-test-auth-token';
process.env.TWILIO_FROM_NUMBER = '+15550109999';
process.env.TWILIO_PUBLIC_BASE_URL = 'https://callcommand-lifecycle.operatoros.test';
process.env.OPENAI_API_KEY = 'sk-proj-callcommand-lifecycle-test';
process.env.OPENAI_PROJECT_ID = 'proj_CallCommandLifecycleTest';
process.env.OPENAI_WEBHOOK_SECRET = 'whsec_callcommand_lifecycle_test';
process.env.CALLCOMMAND_SIP_ROUTE_SECRET = 'callcommand-lifecycle-route-secret-at-least-32-bytes';
process.env.CALLCOMMAND_REALTIME_MODEL = 'gpt-realtime-2.1-mini';

import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules, tenantUserModuleAccess } from '../src/schema.js';
import { clearTelephonyCache } from '../src/lib/telephony.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady, uniqueId } from './_setup.js';

type User = Awaited<ReturnType<typeof createTestUser>>;
type Row = Record<string, any>;
const INCOMING_PATH = '/v1/modules/callcommand-ai/twilio/voice/incoming';
const PHONE_BASE = randomInt(1_000, 9_996);
const GENERAL_PHONE = `+155501${String(PHONE_BASE).padStart(4, '0')}`;
const CONSENT_PHONE = `+155501${String(PHONE_BASE + 1).padStart(4, '0')}`;
const MSP_PHONE = `+155501${String(PHONE_BASE + 2).padStart(4, '0')}`;
const COMMERCIAL_UNREADY_PHONE = `+155501${String(PHONE_BASE + 3).padStart(4, '0')}`;
const SID_SEED = randomBytes(14).toString('hex');
const callSid = (marker: string) => `CA${SID_SEED}${marker.repeat(4)}`;
const INBOUND_SID = callSid('a');
const MSP_SID = callSid('b');
const OVERFLOW_SID = callSid('c');
const CONSENT_SID = callSid('d');
const GATHER_SID = callSid('e');
const COMPLETED_SID = callSid('f');
const MANUAL_END_SID = callSid('g');
const PROVIDER_UNREADY_REALTIME_SID = callSid('h');
let app: ReturnType<typeof Fastify>;
let owner: User;
let ownerB: User;
let profileId = '';
let channelId = '';
let managedChannelId = '';
let consentChannelId = '';
let mspChannelId = '';
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;
let signToken: typeof import('../src/lib/auth.js').signToken;

function sign(path: string, payload: Record<string, string>) {
  let signed = `${process.env.TWILIO_PUBLIC_BASE_URL!}${path}`;
  for (const key of Object.keys(payload).sort()) signed += key + payload[key];
  return createHmac('sha1', process.env.TWILIO_AUTH_TOKEN!).update(signed).digest('base64');
}

async function injectSigned(path: string, payload: Record<string, string>) {
  return app.inject({
    method: 'POST', url: path,
    headers: { 'x-twilio-signature': sign(path, payload), 'content-type': 'application/json' },
    payload,
  });
}

function authHeaders(user: User = owner) {
  return {
    authorization: `Bearer ${signToken({ userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform' })}`,
    'x-tenant-id': user.currentTenantId,
  };
}

async function createChannel(input: { phone: string; recording?: boolean; consent?: boolean; productMode?: string; routingMode?: string }) {
  const created = await db.execute(sql`
    INSERT INTO callcommand_channels(
      tenant_id,created_by_user_id,name,phone_e164,timezone,consent_script,recording_enabled,status,
      business_hours,live_behavior,after_hours_behavior,require_recording_consent,profile_id,product_mode,routing_mode
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('lifecycle-channel')},${input.phone},'UTC','Consent required.',
      ${input.recording === true},'active','{"always":true}'::jsonb,'ai_receptionist','voicemail',${input.consent !== false},
      ${profileId},${input.productMode ?? 'general'},${input.routingMode ?? 'general'}
    ) RETURNING id
  `);
  return String(created.rows[0].id);
}

async function cleanupTenant(tenantId: string) {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`SET LOCAL operatoros.allow_callcommand_usage_delete='on'`));
    await tx.execute(sql`UPDATE callcommand_calls SET capacity_lease_id=NULL WHERE tenant_id=${tenantId}`);
    for (const table of [
      'callcommand_usage_events','callcommand_transfer_logs','callcommand_reports','callcommand_flow_traces',
      'callcommand_tickets','callcommand_leads','callcommand_tasks','callcommand_action_runs','callcommand_ingestion_events',
      'callcommand_automation_rules',
      'callcommand_live_sessions','callcommand_lane_leases','callcommand_events','callcommand_followups','callcommand_calls',
      'callcommand_agent_knowledge','callcommand_capacity_entitlements','callcommand_tenant_runtime_settings',
      'callcommand_number_reconciliation_issues','callcommand_number_orders','callcommand_number_billing_entitlements',
      'callcommand_channels','callcommand_telephony_accounts','shared_secret_references',
      'callcommand_flow_versions','callcommand_flows','callcommand_profiles','shared_usage_events','shared_activity_events',
    ]) await tx.execute(sql.raw(`DELETE FROM ${table} WHERE tenant_id='${tenantId.replaceAll("'", "''")}'`));
  });
}

before(async () => {
  await ensureSchemaReady();
  owner = await createTestUser();
  ownerB = await createTestUser();
  const [existingModule] = await db.select().from(modules).where(eq(modules.slug, 'callcommand-ai')).limit(1);
  moduleRow = existingModule ?? await createTestModule('callcommand-ai');
  createdModule = !existingModule;
  await db.insert(tenantModules).values({
    tenantId:owner.currentTenantId,moduleId:moduleRow.id,status:'enabled',source:'admin',allowAllMembers:true,
  });
  await db.insert(tenantModules).values({
    tenantId:ownerB.currentTenantId,moduleId:moduleRow.id,status:'enabled',source:'admin',allowAllMembers:true,
  });
  ({ signToken } = await import('../src/lib/auth.js'));
  const profile = await db.execute(sql`
    INSERT INTO callcommand_profiles(
      tenant_id,created_by_user_id,name,mode,greeting,intake_fields,status,product_mode,
      business_name,business_description,advanced_prompt
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('lifecycle-profile')},'receptionist','Welcome to Lifecycle Works.',
      '[{"key":"request","label":"Request"}]'::jsonb,'active','general','Lifecycle Works','Tenant business context','Ask only for service needs.'
    ) RETURNING id
  `);
  profileId = String(profile.rows[0].id);
  await db.execute(sql`
    INSERT INTO callcommand_agent_knowledge(tenant_id,profile_id,created_by_user_id,title,content,priority)
    VALUES (${owner.currentTenantId},${profileId},${owner.id},'Hours','Open weekdays from nine to five.',1)
  `);
  channelId = await createChannel({ phone: GENERAL_PHONE, recording: false, consent: false });
  consentChannelId = await createChannel({ phone: CONSENT_PHONE, recording: true, consent: true });
  mspChannelId = await createChannel({ phone: MSP_PHONE, recording: false, consent: false, productMode: 'msp', routingMode: 'msp' });
  assert.ok(channelId && consentChannelId && mspChannelId);
  await db.execute(sql`
    INSERT INTO callcommand_tenant_runtime_settings(tenant_id,overflow_policy,default_lease_seconds,maximum_lease_seconds)
    VALUES (${owner.currentTenantId},'refuse',120,600)
  `);
  await db.execute(sql`
    INSERT INTO callcommand_capacity_entitlements(
      tenant_id,base_lanes,additional_lanes,pending_additional_lanes,billing_status,current_period_start,current_period_end
    ) VALUES (${owner.currentTenantId},1,4,8,'pending',NOW()-INTERVAL '1 day',NOW()+INTERVAL '30 days')
  `);
  clearTelephonyCache();
  app = Fastify();
  await app.register(cookie);
  const { registerCallCommandPhase35Routes } = await import('../src/routes/callcommand-phase35-routes.js');
  const { MockCallCommandNumberProvider } = await import('../src/lib/callcommand-number-provider.js');
  const commercialRoutes = await import('../src/routes/callcommand-commercial-routes.js');
  commercialRoutes.__setCallCommandNumberProviderForTests(new MockCallCommandNumberProvider([
    {
      provider: 'twilio', phoneNumber: '+19105550123', friendlyName: '(910) 555-0123',
      isoCountry: 'US', locality: 'Fayetteville', region: 'NC', postalCode: '28301', numberType: 'local',
      addressRequirement: 'none', capabilities: { voice: true, sms: true, mms: true, fax: false },
      cost: { pricingModel: 'provider_usage_based', currency: null, monthlyAmount: null, usageAmount: null, quoteRequired: true },
    },
    {
      provider: 'twilio', phoneNumber: '+19105550124', friendlyName: '(910) 555-0124',
      isoCountry: 'US', locality: 'Fayetteville', region: 'NC', postalCode: '28301', numberType: 'local',
      addressRequirement: 'none', capabilities: { voice: true, sms: true, mms: true, fax: false },
      cost: { pricingModel: 'provider_usage_based', currency: null, monthlyAmount: null, usageAmount: null, quoteRequired: true },
    },
    {
      provider: 'twilio', phoneNumber: '+18005550125', friendlyName: '(800) 555-0125',
      isoCountry: 'US', locality: null, region: null, postalCode: null, numberType: 'toll_free',
      addressRequirement: 'none', capabilities: { voice: true, sms: false, mms: false, fax: false },
      cost: { pricingModel: 'provider_usage_based', currency: null, monthlyAmount: null, usageAmount: null, quoteRequired: true },
    },
  ]));
  await registerCallCommandPhase35Routes(app);
  const {registerCallCommandSecurityConfirmationRoutes}=await import('../src/routes/callcommand-security-confirmation-routes.js');
  registerCallCommandSecurityConfirmationRoutes(app);
  const {registerCallCommandTicketRoutingRoutes}=await import('../src/routes/callcommand-ticket-routing-routes.js');
  registerCallCommandTicketRoutingRoutes(app);
  const {registerCallCommandFailureFollowupRoutes}=await import('../src/routes/callcommand-failure-followup-routes.js');
  registerCallCommandFailureFollowupRoutes(app);
  await commercialRoutes.registerCallCommandCommercialRoutes(app);
  await app.ready();
});

after(async () => {
  const commercialRoutes = await import('../src/routes/callcommand-commercial-routes.js');
  commercialRoutes.__setCallCommandNumberProviderForTests(null);
  if (app) await app.close();
  if(owner)await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${owner.currentTenantId} AND module_slug='callcommand-security-confirmation-private'`);
  if(owner)await db.execute(sql`DELETE FROM callcommand_msp_rate_limits WHERE tenant_id=${owner.currentTenantId} AND scope LIKE 'SECURITY_CONFIRMATION_%'`);
  if(owner)await db.execute(sql`DELETE FROM activity_feed WHERE tenant_id=${owner.currentTenantId} AND action LIKE 'callcommand.security_confirmation.%'`);
  if(owner)await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${owner.currentTenantId} AND module_slug='callcommand-ticket-routing-private'`);
  if(owner)await db.execute(sql`DELETE FROM techdeck_tickets WHERE tenant_id=${owner.currentTenantId}`);
  if(owner)await db.execute(sql`DELETE FROM techdeck_ticket_sequences WHERE tenant_id=${owner.currentTenantId}`);
  if (owner) await cleanupTenant(owner.currentTenantId);
  if (ownerB) await cleanupTenant(ownerB.currentTenantId);
  if (owner) await db.delete(tenantModules).where(eq(tenantModules.tenantId, owner.currentTenantId));
  if (ownerB) await db.delete(tenantModules).where(eq(tenantModules.tenantId, ownerB.currentTenantId));
  if (owner) await cleanupUser(owner.id);
  if (ownerB) await cleanupUser(ownerB.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
});

test('signed inbound is single-write, payload-conflict safe, and excludes MSP-routed channels', async () => {
  const sid = INBOUND_SID;
  const payload = { CallSid: sid, From: '+15550107111', To: GENERAL_PHONE };
  const first = await injectSigned(INCOMING_PATH, payload);
  assert.equal(first.statusCode, 200, first.body);
  assert.match(first.body, /Lifecycle Works/);
  const replay = await injectSigned(INCOMING_PATH, payload);
  assert.equal(replay.statusCode, 200, replay.body);
  const rows = await db.execute(sql`
    SELECT c.id,c.phone_masked,count(s.id)::int AS sessions
    FROM callcommand_calls c JOIN callcommand_live_sessions s ON s.tenant_id=c.tenant_id AND s.call_id=c.id
    WHERE c.tenant_id=${owner.currentTenantId} AND c.provider_call_sid=${sid}
    GROUP BY c.id,c.phone_masked
  `);
  assert.equal(rows.rows.length, 1);
  assert.equal(Number(rows.rows[0].sessions), 1);
  const conflictPayload = { ...payload, From: '+15550107999' };
  const conflict = await injectSigned(INCOMING_PATH, conflictPayload);
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.equal(conflict.json().code, 'CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT');
  const unchanged = await db.execute(sql`SELECT phone_masked FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${sid}`);
  assert.equal(unchanged.rows[0].phone_masked, rows.rows[0].phone_masked);

  const mspPayload = { CallSid: MSP_SID, From: '+15550107112', To: MSP_PHONE };
  const msp = await injectSigned(INCOMING_PATH, mspPayload);
  assert.equal(msp.statusCode, 200, msp.body);
  assert.match(msp.body, /line is unavailable/i);
  const mspCalls = await db.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${mspPayload.CallSid}`);
  assert.equal(mspCalls.rows.length, 0);
});

test('commercial workspace excludes MSP configuration and cost-bearing routes require explicit confirmation', async () => {
  const workspace = await app.inject({
    method: 'GET',
    url: '/v1/modules/callcommand-ai/product/commercial/workspace',
    headers: authHeaders(),
  });
  assert.equal(workspace.statusCode, 200, workspace.body);
  const channelIds = workspace.json().numbers.map((item: Row) => String(item.id));
  assert.ok(channelIds.includes(channelId));
  assert.ok(!channelIds.includes(mspChannelId));

  const numberPurchase = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/commercial/numbers/provision',
    headers: authHeaders(),
    payload: { phone: '+15550108888' },
  });
  assert.equal(numberPurchase.statusCode, 409, numberPurchase.body);
  assert.equal(numberPurchase.json().code, 'CALLCOMMAND_NUMBER_RECURRING_CHARGE_NOT_CONFIRMED');

  const lanePurchase = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/commercial/lane-checkout',
    headers: authHeaders(),
    payload: { quantity: 2 },
  });
  assert.equal(lanePurchase.statusCode, 409, lanePurchase.body);
  assert.equal(lanePurchase.json().code, 'CALLCOMMAND_LANE_QUANTITY_NOT_CONFIRMED');

  const activation = await app.inject({
    method: 'PATCH',
    url: '/v1/modules/callcommand-ai/product/commercial/runtime-settings',
    headers: authHeaders(),
    payload: {
      overflowPolicy: 'refuse',
      defaultLeaseSeconds: 120,
      maximumLeaseSeconds: 600,
      realtimeEnabled: true,
      activationChannelId: channelId,
    },
  });
  assert.equal(activation.statusCode, 409, activation.body);
  assert.equal(activation.json().code, 'CALLCOMMAND_CHANNEL_NOT_READY_FOR_LIVE');
  const unchangedRuntime = await db.execute(sql`
    SELECT realtime_enabled FROM callcommand_tenant_runtime_settings WHERE tenant_id=${owner.currentTenantId}
  `);
  assert.equal(unchangedRuntime.rows[0].realtime_enabled, false);
});

test('managed-number search, provisioning, replay, tenant isolation, reconciliation, and safe release scheduling are real', async () => {
  const searchPath = '/v1/modules/callcommand-ai/product/commercial/numbers/search';
  const query = { country: 'US', numberType: 'local', areaCode: '910', limit: 20 };
  const unlinked = await app.inject({ method: 'POST', url: searchPath, headers: authHeaders(ownerB), payload: query });
  assert.equal(unlinked.statusCode, 200, unlinked.body);
  assert.equal(unlinked.json().inventorySource, 'platform_public_catalog');
  assert.equal(unlinked.json().availabilityNotReserved, true);
  assert.deepEqual(unlinked.json().numbers.map((number: Row) => number.phoneE164), ['+19105550123', '+19105550124']);
  const nothingCreated = await db.execute(sql`SELECT id FROM callcommand_telephony_accounts WHERE tenant_id=${ownerB.currentTenantId}`);
  assert.equal(nothingCreated.rows.length, 0);
  const noOrders = await db.execute(sql`SELECT id FROM callcommand_number_orders WHERE tenant_id=${ownerB.currentTenantId}`);
  assert.equal(noOrders.rows.length, 0);
  const [prior] = (await db.execute(sql`
    INSERT INTO callcommand_telephony_accounts (tenant_id,created_by_user_id,provider,status)
    VALUES (${ownerB.currentTenantId},${ownerB.id},'twilio','disabled') RETURNING id
  `)).rows;
  try {
    for (const state of ['disabled','revoked','archived','incomplete'] as const) {
      await db.execute(sql`UPDATE callcommand_telephony_accounts SET status=${state === 'archived' || state === 'incomplete' ? 'active' : state},
        archived_at=CASE WHEN ${state === 'archived'} THEN NOW() ELSE NULL END WHERE id=${String(prior.id)} AND tenant_id=${ownerB.currentTenantId}`);
      const denied = await app.inject({ method:'POST', url:searchPath, headers:authHeaders(ownerB), payload:query });
      assert.equal(denied.statusCode,409,denied.body);
      assert.equal(denied.json().providerActionConfirmed,false);
      assert.equal(denied.json().numbers,undefined);
    }
  } finally {
    await db.execute(sql`DELETE FROM callcommand_telephony_accounts WHERE id=${String(prior.id)} AND tenant_id=${ownerB.currentTenantId}`);
  }

  const { storeEncryptedSecretReference } = await import('../src/lib/shared-secret-vault.js');
  const providerAccountSid = `AC${randomBytes(16).toString('hex')}`;
  const secret = await storeEncryptedSecretReference({
    tenantId: owner.currentTenantId,
    moduleId: moduleRow.id,
    purpose: 'callcommand.twilio-subaccount-auth-token',
    reference: JSON.stringify({ provider: 'twilio', providerAccountId: providerAccountSid, authToken: 'testinventorycredential12345678' }),
    actorUserId: owner.id,
  });
  await db.execute(sql`
    INSERT INTO callcommand_telephony_accounts(
      tenant_id,created_by_user_id,provider,account_mode,provider_account_sid,
      secret_reference_id,status,health_status,last_health_at,verified_at
    ) VALUES (${owner.currentTenantId},${owner.id},'twilio','platform',${providerAccountSid},
      ${String(secret.id)},'active','healthy',NOW(),NOW())
  `);
  const search = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/commercial/numbers/search',
    headers: authHeaders(),
    payload: { country: 'US', numberType: 'local', areaCode: '910', limit: 20 },
  });
  assert.equal(search.statusCode, 200, search.body);
  assert.equal(search.json().inventorySource, 'tenant_account');
  assert.equal(search.json().availabilityNotReserved, true);
  assert.deepEqual(search.json().numbers.map((number: Row) => number.phoneE164), ['+19105550123', '+19105550124']);
  assert.ok(search.json().numbers.every((number: Row) => number.capabilities.voice === true));

  const raced = await app.inject({
    method: 'POST', url: '/v1/modules/callcommand-ai/product/commercial/numbers/provision',
    headers: authHeaders(),
    payload: {
      phone: '+19105550999', numberType: 'local', areaCode: '910', region: 'NC',
      confirmRecurringProviderCharge: true, idempotencyKey: uniqueId('managed-number-race'),
    },
  });
  assert.equal(raced.statusCode, 409, raced.body);
  assert.equal(raced.json().code, 'CALLCOMMAND_NUMBER_INVENTORY_CHANGED');
  assert.equal(raced.json().refreshSearch, true);

  const idempotencyKey = uniqueId('managed-number-provision');
  const payload = {
    phone: '+19105550123', numberType: 'local', areaCode: '910', region: 'NC', locality: 'Fayetteville',
    friendlyName: 'Main CallCommand Line', confirmRecurringProviderCharge: true, idempotencyKey,
  };
  const provisioned = await app.inject({
    method: 'POST', url: '/v1/modules/callcommand-ai/product/commercial/numbers/provision',
    headers: authHeaders(), payload,
  });
  assert.equal(provisioned.statusCode, 201, provisioned.body);
  assert.equal(provisioned.json().providerActionConfirmed, true);
  assert.equal(provisioned.json().readyForLiveCalls, false);
  assert.equal(provisioned.json().readyForActivation, true);
  assert.equal(provisioned.json().lifecycleState, 'ACTIVE');
  managedChannelId = String(provisioned.json().channel.id);

  const stored = await db.execute(sql`
    SELECT c.tenant_id,c.profile_id,c.active_flow_id,c.lifecycle_state,c.billing_status,c.number_type,
      a.provider_account_sid,a.secret_reference_id,f.name AS flow_name,v.graph_json
    FROM callcommand_channels c
    JOIN callcommand_telephony_accounts a ON a.tenant_id=c.tenant_id AND a.id=c.telephony_account_id
    JOIN callcommand_flows f ON f.tenant_id=c.tenant_id AND f.id=c.active_flow_id
    JOIN callcommand_flow_versions v ON v.tenant_id=f.tenant_id AND v.flow_id=f.id AND v.version=f.active_version
    WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${managedChannelId}
  `);
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0].lifecycle_state, 'ACTIVE');
  assert.equal(stored.rows[0].billing_status, 'included');
  assert.equal(stored.rows[0].number_type, 'local');
  assert.equal(stored.rows[0].flow_name, 'General Reception');
  assert.equal(stored.rows[0].graph_json.nodes[0].type, 'action');
  assert.equal(stored.rows[0].graph_json.nodes[0].config.actionType, 'task');
  assert.match(String(stored.rows[0].provider_account_sid), /^AC[0-9a-f]{32}$/);
  assert.match(String(stored.rows[0].secret_reference_id), /^[0-9a-f-]{36}$/);

  const replay = await app.inject({
    method: 'POST', url: '/v1/modules/callcommand-ai/product/commercial/numbers/provision',
    headers: authHeaders(), payload,
  });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().duplicate, true);
  assert.equal(String(replay.json().channel.id), managedChannelId);
  const oneProviderPurchase = await db.execute(sql`
    SELECT count(*)::int AS count FROM callcommand_number_orders
    WHERE tenant_id=${owner.currentTenantId} AND operation_type='provision' AND requested_phone_e164='+19105550123'
  `);
  assert.equal(Number(oneProviderPurchase.rows[0].count), 1);

  const tenantBWorkspace = await app.inject({
    method: 'GET', url: '/v1/modules/callcommand-ai/product/commercial/workspace', headers: authHeaders(ownerB),
  });
  assert.equal(tenantBWorkspace.statusCode, 200, tenantBWorkspace.body);
  assert.equal(tenantBWorkspace.json().numbers.some((number: Row) => String(number.id) === managedChannelId), false);
  const tenantBHealth = await app.inject({
    method: 'POST', url: `/v1/modules/callcommand-ai/product/commercial/numbers/${managedChannelId}/health`,
    headers: authHeaders(ownerB), payload: {},
  });
  assert.equal(tenantBHealth.statusCode, 404, tenantBHealth.body);
  const tenantBRelease = await app.inject({
    method: 'POST', url: `/v1/modules/callcommand-ai/product/commercial/numbers/${managedChannelId}/release`,
    headers: authHeaders(ownerB), payload: { confirmRelease: true, confirmationText: 'RELEASE NUMBER' },
  });
  assert.equal(tenantBRelease.statusCode, 404, tenantBRelease.body);

  const reconciliation = await app.inject({
    method: 'POST', url: '/v1/modules/callcommand-ai/product/commercial/numbers/reconcile',
    headers: authHeaders(), payload: { autoRepair: true },
  });
  assert.equal(reconciliation.statusCode, 200, reconciliation.body);
  assert.equal(reconciliation.json().summary.findings, 0);

  const release = await app.inject({
    method: 'POST', url: `/v1/modules/callcommand-ai/product/commercial/numbers/${managedChannelId}/release`,
    headers: authHeaders(), payload: { confirmRelease: true, confirmationText: 'RELEASE NUMBER' },
  });
  assert.equal(release.statusCode, 202, release.body);
  assert.equal(release.json().released, false);
  assert.equal(release.json().providerActionConfirmed, false);
  assert.equal(release.json().lifecycleState, 'RELEASE_PENDING');
  const pending = await db.execute(sql`
    SELECT lifecycle_state,released_at FROM callcommand_channels
    WHERE tenant_id=${owner.currentTenantId} AND id=${managedChannelId}
  `);
  assert.equal(pending.rows[0].lifecycle_state, 'RELEASE_PENDING');
  assert.equal(pending.rows[0].released_at, null);

  const canceled = await app.inject({
    method: 'POST', url: `/v1/modules/callcommand-ai/product/commercial/numbers/${managedChannelId}/release/cancel`,
    headers: authHeaders(), payload: { confirmCancel: true },
  });
  assert.equal(canceled.statusCode, 200, canceled.body);
  assert.equal(canceled.json().canceled, true);

  await db.execute(sql`
    UPDATE callcommand_number_billing_entitlements SET billing_status='grace_period',grace_expires_at=NOW()-INTERVAL '1 minute'
    WHERE tenant_id=${owner.currentTenantId}
  `);
  await db.execute(sql`
    UPDATE callcommand_channels SET billing_status='grace_period',billing_grace_expires_at=NOW()-INTERVAL '1 minute'
    WHERE tenant_id=${owner.currentTenantId} AND id=${managedChannelId}
  `);
  const graceReconciliation = await app.inject({
    method: 'POST', url: '/v1/modules/callcommand-ai/product/commercial/numbers/reconcile',
    headers: authHeaders(), payload: { autoRepair: false },
  });
  assert.equal(graceReconciliation.statusCode, 200, graceReconciliation.body);
  assert.equal(graceReconciliation.json().summary.billingNumbersSuspended, 1);
  const suspended = await db.execute(sql`
    SELECT lifecycle_state,billing_status,provider_number_status,released_at
    FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND id=${managedChannelId}
  `);
  assert.equal(suspended.rows[0].lifecycle_state, 'SUSPENDED');
  assert.equal(suspended.rows[0].billing_status, 'suspended');
  assert.equal(suspended.rows[0].provider_number_status, 'active');
  assert.equal(suspended.rows[0].released_at, null);
});

test('profile and channel updates reject cross-product-mode reassignment', async () => {
  const created = await db.execute(sql`
    INSERT INTO callcommand_profiles(
      tenant_id,created_by_user_id,name,mode,greeting,intake_fields,status,product_mode
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('lifecycle-msp-profile')},'intake','MSP intake',
      '[]'::jsonb,'active','msp'
    ) RETURNING id
  `);
  const mspProfileId = String(created.rows[0].id);

  const convert = await app.inject({
    method: 'PATCH',
    url: `/v1/modules/callcommand-ai/product/profiles/${mspProfileId}`,
    headers: authHeaders(),
    payload: { productMode: 'general', name: 'Do not convert' },
  });
  assert.equal(convert.statusCode, 409, convert.body);
  assert.equal(convert.json().code, 'CALLCOMMAND_PROFILE_PRODUCT_MODE_IMMUTABLE');

  const crossMode = await app.inject({
    method: 'PATCH',
    url: `/v1/modules/callcommand-ai/product/channels/${channelId}`,
    headers: authHeaders(),
    payload: { profileId: mspProfileId },
  });
  assert.equal(crossMode.statusCode, 409, crossMode.body);
  assert.equal(crossMode.json().code, 'CALLCOMMAND_CHANNEL_PROFILE_MODE_MISMATCH');

  const compatible = await app.inject({
    method: 'PATCH',
    url: `/v1/modules/callcommand-ai/product/channels/${mspChannelId}`,
    headers: authHeaders(),
    payload: { profileId: mspProfileId },
  });
  assert.equal(compatible.statusCode, 200, compatible.body);
  assert.equal(compatible.json().channel.profileId, mspProfileId);

  const provisionWithMspProfile = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/commercial/numbers/provision',
    headers: authHeaders(),
    payload: {
      phone: '+15550108881', profileId: mspProfileId,
      confirmRecurringProviderCharge: true, idempotencyKey: uniqueId('msp-profile-provision'),
    },
  });
  assert.equal(provisionWithMspProfile.statusCode, 404, provisionWithMspProfile.body);
  assert.equal(provisionWithMspProfile.json().code, 'CALLCOMMAND_PROFILE_NOT_FOUND');

  const connectWithMspProfile = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/commercial/numbers/connect',
    headers: authHeaders(),
    payload: { phone: '+15550108882', profileId: mspProfileId, connectionType: 'forwarding' },
  });
  assert.equal(connectWithMspProfile.statusCode, 404, connectWithMspProfile.body);
  assert.equal(connectWithMspProfile.json().code, 'CALLCOMMAND_PROFILE_NOT_FOUND');

  const healthMspChannel = await app.inject({
    method: 'POST', url: `/v1/modules/callcommand-ai/product/commercial/numbers/${mspChannelId}/health`,
    headers: authHeaders(), payload: {},
  });
  assert.equal(healthMspChannel.statusCode, 404, healthMspChannel.body);
  assert.equal(healthMspChannel.json().code, 'CALLCOMMAND_NUMBER_NOT_FOUND');

  const releaseMspChannel = await app.inject({
    method: 'POST', url: `/v1/modules/callcommand-ai/product/commercial/numbers/${mspChannelId}/release`,
    headers: authHeaders(), payload: { confirmRelease: true, confirmationText: 'RELEASE NUMBER' },
  });
  assert.equal(releaseMspChannel.statusCode, 404, releaseMspChannel.body);
  assert.equal(releaseMspChannel.json().code, 'CALLCOMMAND_PROVIDER_NUMBER_NOT_FOUND');
});

test('BYO connection plans survive an incomplete health check and workspace reload', async () => {
  const connected = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/commercial/numbers/connect',
    headers: authHeaders(),
    payload: { phone: '+15550108883', profileId, connectionType: 'sip', friendlyName: 'Lifecycle BYO SIP' },
  });
  assert.equal(connected.statusCode, 201, connected.body);
  const byoChannelId = String(connected.json().channel.id);
  assert.equal(connected.json().connectionPlan.type, 'sip');

  const health = await app.inject({
    method: 'POST',
    url: `/v1/modules/callcommand-ai/product/commercial/numbers/${byoChannelId}/health`,
    headers: authHeaders(), payload: {},
  });
  assert.equal(health.statusCode, 200, health.body);
  assert.equal(health.json().health, 'action_required');

  const workspace = await app.inject({
    method: 'GET', url: '/v1/modules/callcommand-ai/product/commercial/workspace', headers: authHeaders(),
  });
  assert.equal(workspace.statusCode, 200, workspace.body);
  const number = workspace.json().numbers.find((item: Row) => String(item.id) === byoChannelId);
  assert.equal(number.connectionType, 'sip');
  assert.equal(number.connectionPlan.type, 'sip');
  assert.ok(number.connectionPlan.instructions.length > 0);
});

test('commercial alerts are channel-scoped, destination-validated, and repeat-safe', async () => {
  const invalidEmail = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/automation-rules',
    headers: authHeaders(),
    payload: { name: 'Invalid email', conditions: { channelId }, actions: [{ actionType: 'email', destination: 'not-an-email' }] },
  });
  assert.equal(invalidEmail.statusCode, 400, invalidEmail.body);
  assert.equal(invalidEmail.json().code, 'CALLCOMMAND_RULE_EMAIL_INVALID');

  const foreignEndpoint = await app.inject({
    method: 'POST',
    url: '/v1/modules/callcommand-ai/product/automation-rules',
    headers: authHeaders(),
    payload: { name: 'Unavailable endpoint', conditions: { channelId }, actions: [{ actionType: 'webhook', endpointId: randomUUID() }] },
  });
  assert.equal(foreignEndpoint.statusCode, 409, foreignEndpoint.body);
  assert.equal(foreignEndpoint.json().code, 'CALLCOMMAND_RULE_ENDPOINT_UNAVAILABLE');

  const payload = { actions: [{ actionType: 'email', destination: 'alerts@example.com', subject: 'Call summary' }] };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const saved = await app.inject({
      method: 'PUT',
      url: `/v1/modules/callcommand-ai/product/commercial/channels/${channelId}/alert-rule`,
      headers: authHeaders(), payload,
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json().rule.conditionsJson, { channelId });
  }
  const stored = await db.execute(sql`
    SELECT enabled,conditions_json,actions_json,count(*) OVER ()::int AS count
    FROM callcommand_automation_rules
    WHERE tenant_id=${owner.currentTenantId} AND managed_key=${`commercial_channel_alerts:${channelId}`}
  `);
  assert.equal(stored.rows.length, 1);
  assert.equal(Number(stored.rows[0].count), 1);
  assert.equal(stored.rows[0].enabled, true);
  assert.deepEqual(stored.rows[0].conditions_json, { channelId });

  const disabled = await app.inject({
    method: 'PUT',
    url: `/v1/modules/callcommand-ai/product/commercial/channels/${channelId}/alert-rule`,
    headers: authHeaders(), payload: { actions: [] },
  });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.equal(disabled.json().rule.enabled, false);
  const reviewedVersion=Number(disabled.json().rule.version);
  const lineVersion=Number((await db.execute(sql`SELECT version FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND id=${channelId}`)).rows[0].version);
  const reviewed={actions:payload.actions.map(action=>({...action,enabled:true})),expectedChannelVersion:lineVersion,expectedRuleVersion:reviewedVersion,confirmed:true};
  const writeReviewed=(body:object)=>app.inject({method:'PUT',url:`/v1/modules/callcommand-ai/product/commercial/channels/${channelId}/alert-rule`,headers:authHeaders(),payload:body});
  assert.equal((await writeReviewed({...reviewed,expectedChannelVersion:lineVersion+1})).statusCode,409);
  assert.equal((await writeReviewed({...reviewed,expectedRuleVersion:reviewedVersion-1})).statusCode,409);
  assert.equal((await writeReviewed({...reviewed,confirmed:false})).statusCode,400);
  const savedReviewed=await writeReviewed(reviewed);assert.equal(savedReviewed.statusCode,200,savedReviewed.body);
  assert.equal(savedReviewed.json().rule.version,reviewedVersion+1);assert.equal(savedReviewed.json().rule.conditionsJson.channelId,channelId);
  assert.equal(savedReviewed.json().rule.actionsJson[0].deliveryMode,'redacted-terminal-v1');
  assert.equal((await writeReviewed(reviewed)).statusCode,409);
});

test('workspace capabilities fail closed for an explicit module viewer grant', async () => {
  await db.insert(tenantUserModuleAccess).values({
    tenantId: owner.currentTenantId,
    userId: owner.id,
    moduleId: moduleRow.id,
    accessLevel: 'viewer',
    grantedByUserId: owner.id,
  });
  try {
    const workspace = await app.inject({
      method: 'GET', url: '/v1/modules/callcommand-ai/product/commercial/workspace', headers: authHeaders(),
    });
    assert.equal(workspace.statusCode, 200, workspace.body);
    assert.deepEqual(workspace.json().capabilities, {
      canWrite: false, canAdmin: false, moduleAccessLevel: 'viewer',
    });
    const blocked = await app.inject({
      method: 'PATCH',
      url: `/v1/modules/callcommand-ai/product/profiles/${profileId}`,
      headers: authHeaders(), payload: { name: 'Viewer must not write' },
    });
    assert.equal(blocked.statusCode, 403, blocked.body);
    assert.equal(blocked.json().code, 'TENANT_MODULE_WRITE_ACCESS_REQUIRED');
  } finally {
    await db.delete(tenantUserModuleAccess).where(eq(tenantUserModuleAccess.userId, owner.id));
  }
});

test('base lane remains usable while pending extras do not admit an N+1 live call', async () => {
  const active = await db.execute(sql`SELECT c.id,l.status,l.lane_number FROM callcommand_calls c JOIN callcommand_lane_leases l ON l.tenant_id=c.tenant_id AND l.call_id=c.id WHERE c.tenant_id=${owner.currentTenantId} AND c.provider_call_sid=${INBOUND_SID}`);
  assert.equal(active.rows[0].status, 'active');
  assert.equal(Number(active.rows[0].lane_number), 1);
  const overflowSid = OVERFLOW_SID;
  const overflow = await injectSigned(INCOMING_PATH, { CallSid: overflowSid, From: '+15550107113', To: GENERAL_PHONE });
  assert.equal(overflow.statusCode, 200, overflow.body);
  assert.match(overflow.body, /All live assistants are busy/);
  const lease = await db.execute(sql`SELECT id FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${overflowSid}`);
  assert.equal(lease.rows.length, 0);
});

test('signed terminal status is monotonic, reconciles once, appends one usage event, and releases the lane', async () => {
  const sid = INBOUND_SID;
  const callResult = await db.execute(sql`SELECT id,started_at FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${sid}`);
  const call = callResult.rows[0] as Row;
  const statusPath = `/v1/modules/callcommand-ai/twilio/voice/status?call_id=${encodeURIComponent(String(call.id))}`;
  const payload = {
    CallSid: sid, CallStatus: 'completed', SequenceNumber: '10', CallDuration: '2', Price: '-0.03', PriceUnit: 'USD',
    Timestamp: new Date(Math.max(Date.now() + 2_000, new Date(call.started_at).getTime() + 2_000)).toUTCString(),
  };
  const first = await injectSigned(statusPath, payload);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().reconciled, true);
  const replay = await injectSigned(statusPath, payload);
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().duplicate, true);
  const settled = await db.execute(sql`SELECT status,provider_sequence,provider_outcome,billable_seconds,telephony_cost_minor,terminal_reconciled_at FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND id=${call.id}`);
  assert.equal(settled.rows[0].status, 'completed');
  assert.equal(Number(settled.rows[0].provider_sequence), 10);
  assert.equal(settled.rows[0].provider_outcome, 'completed');
  assert.equal(Number(settled.rows[0].billable_seconds), 2);
  assert.equal(Number(settled.rows[0].telephony_cost_minor), 3);
  assert.ok(settled.rows[0].terminal_reconciled_at);
  const usage = await db.execute(sql`SELECT id FROM callcommand_usage_events WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id}`);
  assert.equal(usage.rows.length, 1);
  const released = await db.execute(sql`SELECT status,release_reason FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND call_id=${call.id}`);
  assert.equal(released.rows[0].status, 'released');
  assert.equal(released.rows[0].release_reason, 'terminal_reconciliation');

  const stale = await injectSigned(statusPath, { CallSid: sid, CallStatus: 'ringing', SequenceNumber: '9' });
  assert.equal(stale.statusCode, 409, stale.body);
  const conflictingTerminal = await injectSigned(statusPath, { ...payload, CallStatus: 'failed' });
  assert.equal(conflictingTerminal.statusCode, 409, conflictingTerminal.body);
  const unchanged = await db.execute(sql`SELECT provider_sequence,provider_outcome FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND id=${call.id}`);
  assert.equal(Number(unchanged.rows[0].provider_sequence), 10);
  assert.equal(unchanged.rows[0].provider_outcome, 'completed');
});

test('a provider-managed active line without exact commercial readiness cannot accept a live call', async () => {
  const originalPublicBase = process.env.TWILIO_PUBLIC_BASE_URL;
  try {
    process.env.TWILIO_PUBLIC_BASE_URL = 'https://callcommand-lifecycle.example.test';
    const connected = await app.inject({
      method: 'POST',url: '/v1/modules/callcommand-ai/product/commercial/numbers/connect',headers: authHeaders(),
      payload: { phone: COMMERCIAL_UNREADY_PHONE, profileId, connectionType: 'forwarding', friendlyName: 'Unready managed line' },
    });
    assert.equal(connected.statusCode, 201, connected.body);
    const managedChannelId = String(connected.json().channel.id);
    const graph = {
      start: 'start',
      nodes: [{ key: 'start', type: 'action', config: { actionType: 'task', title: 'Fallback follow-up' } }],
    };
    const createdFlow = await app.inject({
      method: 'POST',url: '/v1/modules/callcommand-ai/product/flows',headers: authHeaders(),
      payload: { name: uniqueId('provider-unready-flow'), productMode: 'general', graph },
    });
    assert.equal(createdFlow.statusCode, 201, createdFlow.body);
    const flowId = String(createdFlow.json().flow.id);
    const published = await app.inject({
      method: 'POST',url: `/v1/modules/callcommand-ai/product/flows/${flowId}/publish`,headers: authHeaders(),payload: {},
    });
    assert.equal(published.statusCode, 200, published.body);
    const activatedByGenericMutation = await app.inject({
      method: 'PATCH',url: `/v1/modules/callcommand-ai/product/channels/${managedChannelId}`,headers: authHeaders(),
      payload: { status: 'active', activeFlowId: flowId },
    });
    assert.equal(activatedByGenericMutation.statusCode, 200, activatedByGenericMutation.body);
    await db.execute(sql`
      UPDATE callcommand_tenant_runtime_settings SET realtime_enabled=TRUE,updated_at=NOW()
      WHERE tenant_id=${owner.currentTenantId}
    `);

    const incoming = await injectSigned(INCOMING_PATH, {
      CallSid: PROVIDER_UNREADY_REALTIME_SID,From: '+15550107118',To: COMMERCIAL_UNREADY_PHONE,
    });
    assert.equal(incoming.statusCode, 200, incoming.body);
    assert.match(incoming.body, /line is unavailable/i);
    assert.match(incoming.body, /<Hangup\s*\/>/);
    assert.doesNotMatch(incoming.body, /<Gather\b|<Sip\b|sip:/i);
    const call = await db.execute(sql`
      SELECT id FROM callcommand_calls
      WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${PROVIDER_UNREADY_REALTIME_SID}
    `);
    assert.equal(call.rows.length, 0, 'an unready provider-managed line must fail before call/session/lane creation');
  } finally {
    process.env.TWILIO_PUBLIC_BASE_URL = originalPublicBase;
    await db.execute(sql`
      UPDATE callcommand_tenant_runtime_settings SET realtime_enabled=FALSE,updated_at=NOW()
      WHERE tenant_id=${owner.currentTenantId}
    `);
  }
});

test('consent decline plus gather failure and completion release capacity without leaking compiled instructions', async () => {
  const consentSid = CONSENT_SID;
  const incoming = await injectSigned(INCOMING_PATH, { CallSid: consentSid, From: '+15550107114', To: CONSENT_PHONE });
  assert.equal(incoming.statusCode, 200, incoming.body);
  assert.match(incoming.body, /Press 1 to consent/);
  const consentCall = await db.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${consentSid}`);
  const consentPath = `/v1/modules/callcommand-ai/twilio/voice/consent?call_id=${encodeURIComponent(String(consentCall.rows[0].id))}`;
  const declined = await injectSigned(consentPath, { CallSid: consentSid, Digits: '2' });
  assert.equal(declined.statusCode, 200, declined.body);
  assert.match(declined.body, /Consent was declined/);
  const declinedLease = await db.execute(sql`SELECT status,release_reason FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND call_id=${String(consentCall.rows[0].id)}`);
  assert.equal(declinedLease.rows[0].status, 'released');
  assert.equal(declinedLease.rows[0].release_reason, 'consent_declined');

  const gatherSid = GATHER_SID;
  await injectSigned(INCOMING_PATH, { CallSid: gatherSid, From: '+15550107115', To: GENERAL_PHONE });
  const gatherCall = await db.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${gatherSid}`);
  const gatherPath = `/v1/modules/callcommand-ai/twilio/voice/gather?call_id=${encodeURIComponent(String(gatherCall.rows[0].id))}`;
  const noSpeech = await injectSigned(gatherPath, { CallSid: gatherSid, SpeechResult: '' });
  assert.equal(noSpeech.statusCode, 200, noSpeech.body);
  assert.match(noSpeech.body, /did not receive a response/i);
  const gatherLease = await db.execute(sql`SELECT status,release_reason FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND call_id=${String(gatherCall.rows[0].id)}`);
  assert.equal(gatherLease.rows[0].status, 'released');
  assert.equal(gatherLease.rows[0].release_reason, 'gather_no_response');

  const completedSid = COMPLETED_SID;
  await injectSigned(INCOMING_PATH, { CallSid: completedSid, From: '+15550107116', To: GENERAL_PHONE });
  const completedCall = await db.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND provider_call_sid=${completedSid}`);
  const completedGatherPath = `/v1/modules/callcommand-ai/twilio/voice/gather?call_id=${encodeURIComponent(String(completedCall.rows[0].id))}`;
  const completed = await injectSigned(completedGatherPath, { CallSid: completedSid, SpeechResult: 'I need help scheduling service.' });
  assert.equal(completed.statusCode, 200, completed.body);
  assert.match(completed.body, /recorded and routed/i);
  const completedLease = await db.execute(sql`SELECT status,release_reason FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND call_id=${String(completedCall.rows[0].id)}`);
  assert.equal(completedLease.rows[0].status, 'released');
  assert.equal(completedLease.rows[0].release_reason, 'gather_completed');
  const completedSession = await db.execute(sql`SELECT transcript_tail FROM callcommand_live_sessions WHERE tenant_id=${owner.currentTenantId} AND call_id=${String(completedCall.rows[0].id)}`);
  assert.doesNotMatch(String(completedSession.rows[0].transcript_tail), /OPERATOROS_CALLCOMMAND_COMMERCIAL_V1|Lifecycle Works|Open weekdays/);
});

test('explicit session end is replay-safe and releases the admitted lane', async () => {
  await injectSigned(INCOMING_PATH, { CallSid: MANUAL_END_SID, From: '+15550107117', To: GENERAL_PHONE });
  const sessionResult = await db.execute(sql`
    SELECT s.id,s.call_id FROM callcommand_live_sessions s
    JOIN callcommand_calls c ON c.tenant_id=s.tenant_id AND c.id=s.call_id
    WHERE s.tenant_id=${owner.currentTenantId} AND c.provider_call_sid=${MANUAL_END_SID}
  `);
  const session = sessionResult.rows[0] as Row;
  const path = `/v1/modules/callcommand-ai/product/switchboard/sessions/${session.id}/end`;
  const ended = await app.inject({ method:'POST',url:path,headers:authHeaders(),payload:{} });
  assert.equal(ended.statusCode, 200, ended.body);
  assert.equal(ended.json().duplicate, false);
  const replay = await app.inject({ method:'POST',url:path,headers:authHeaders(),payload:{} });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().duplicate, true);
  const lease = await db.execute(sql`SELECT status,release_reason FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND call_id=${String(session.call_id)}`);
  assert.equal(lease.rows[0].status, 'released');
  assert.equal(lease.rows[0].release_reason, 'operator_session_end');
});

test('route contract compiles stored profile knowledge and keeps simulation outside lane admission', () => {
  const route = readFileSync(new URL('../src/routes/callcommand-phase35-routes.ts', import.meta.url), 'utf8');
  assert.match(route, /compiledCallInstructions/);
  assert.match(route, /callcommand_agent_knowledge/);
  assert.match(route, /reconcileCallCommandTerminalUsage/);
  assert.match(route, /operator_session_end/);
  const twiml = readFileSync(new URL('../src/lib/callcommand-phase35.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(route, /<Record(?:\s|\/?>)/);
  assert.match(twiml, /<Record maxLength="180" playBeep="true" recordingStatusCallback="\$\{xml\(input\.recordingCallback\)\}"/);
  assert.match(twiml, /input\.voicemailAllowed\s*===\s*true\s*&&\s*input\.recordingCallback/);
  assert.match(twiml, /input\.voicemailAllowed\s*!==\s*true\s*\|\|\s*!input\.recordingCallback/);
  assert.match(route, /!legacyVoicemailPermitted\(channel,call\)\s*\|\|\s*duplicate/);
  assert.match(route, /eventId:`\$\{sid\}:voicemail-authorized`/);
  assert.match(route, /recordingCallback:recording,voicemailAllowed:true/);
  assert.match(route, /!issued\s*\|\|\s*!legacyVoicemailPermitted\(saved,saved\)/);
  assert.match(route, /<Dial answerOnBridge="true">/);
  assert.match(route, /<Enqueue>/);
  const simulation = route.slice(route.indexOf("app.post(`${base}/simulate`"), route.indexOf("app.post(`${base}/switchboard/sessions/:id/end`"));
  assert.ok(simulation.length > 0);
  assert.doesNotMatch(simulation, /acquireCallCommandLane|callcommand_lane_leases/);
});

test('Security Confirmation uses signed keypad input and tenant-admin associations before normal reception',async()=>{
  const t=owner.currentTenantId;const base='/v1/modules/callcommand-ai/product/security-confirmation';
  const req=(method:'GET'|'POST'|'PUT',url:string,payload?:object,user=owner)=>app.inject({method,url,headers:authHeaders(user),payload});
  const f=String((await db.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,product_mode,status,active_version) VALUES(${t},${owner.id},'Security reception fixture','general','active',1) RETURNING id`)).rows[0].id);
  await db.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json) VALUES(${t},${f},1,'{}'::jsonb)`);
  await db.execute(sql`UPDATE callcommand_channels SET active_flow_id=${f} WHERE tenant_id=${t} AND id=${channelId}`);
  const association={name:'Synthetic Caller',email:'caller@example.invalid',company:'Fixture Company',code:'061392',expectedRevision:0};
  const saved=await req('POST',base+'/associations',association);assert.equal(saved.statusCode,201,saved.body);assert.doesNotMatch(saved.body,/061392|codeDigest/);
  assert.equal((await req('POST',base+'/associations',{...association,email:'other@example.invalid'})).statusCode,409);
  const foreign=await req('GET',base,undefined,ownerB);assert.equal(foreign.statusCode,200,foreign.body);assert.equal(foreign.json().associations.length,0);
  // Ending an operator session releases an assistant lane, but does not prove the
  // carrier has ended the phone call. Preserve the unfinished-call config fence
  // until the exact signed parent terminal event arrives.
  const enablePolicy={enabled:true,expectedRevision:0,flowId:f,flowVersion:1};
  assert.equal((await req('PUT',base+'/lines/'+channelId,enablePolicy)).statusCode,409);
  const manualCall=(await db.execute(sql`SELECT id,started_at FROM callcommand_calls WHERE tenant_id=${t} AND provider_call_sid=${MANUAL_END_SID}`)).rows[0];
  const terminal=await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${manualCall.id}`,{CallSid:MANUAL_END_SID,CallStatus:'completed',SequenceNumber:'10',CallDuration:'2',Price:'-0.03',PriceUnit:'USD',Timestamp:new Date(Math.max(Date.now()+2000,new Date(String(manualCall.started_at)).getTime()+2000)).toUTCString()});
  assert.equal(terminal.statusCode,200,terminal.body);assert.equal(terminal.json().reconciled,true);
  const enabled=await req('PUT',base+'/lines/'+channelId,enablePolicy);assert.equal(enabled.statusCode,200,enabled.body);
  const {securityIdentityForCall}=await import('../src/lib/callcommand-security-confirmation-service.js');
  async function start(marker:string,phone:string){const payload={CallSid:callSid(marker),From:phone,To:GENERAL_PHONE};const incoming=await injectSigned(INCOMING_PATH,payload);assert.equal(incoming.statusCode,200,incoming.body);assert.match(incoming.body,/Security confirmation/i);assert.doesNotMatch(incoming.body,/Lifecycle Works|Synthetic Caller|061392/);const id=String((await db.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${t} AND provider_call_sid=${payload.CallSid}`)).rows[0].id);return {id,payload,path:(attempt:number)=>`/v1/modules/callcommand-ai/twilio/voice/security-confirmation?call_id=${id}&attempt=${attempt}`};}
  async function end(callId:string){
    const session=(await db.execute(sql`SELECT id FROM callcommand_live_sessions WHERE tenant_id=${t} AND call_id=${callId}`)).rows[0];
    const done=await app.inject({method:'POST',url:`/v1/modules/callcommand-ai/product/switchboard/sessions/${session.id}/end`,headers:authHeaders(),payload:{}});assert.equal(done.statusCode,200,done.body);
    const parent=(await db.execute(sql`SELECT provider_call_sid,started_at FROM callcommand_calls WHERE tenant_id=${t} AND id=${callId}`)).rows[0];
    const terminal=await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${callId}`,{CallSid:String(parent.provider_call_sid),CallStatus:'completed',SequenceNumber:'10',CallDuration:'2',Price:'-0.03',PriceUnit:'USD',Timestamp:new Date(Math.max(Date.now()+2000,new Date(String(parent.started_at)).getTime()+2000)).toUTCString()});
    assert.equal(terminal.statusCode,200,terminal.body);assert.equal(terminal.json().reconciled,true);
  }
  const matched=await start('i','+15550107120');
  const duringMatching=(await req('GET',base)).json().lines.find((l:Row)=>l.id===channelId);assert.equal(duringMatching.policyChangeBlocked,true);
  const disableWhileMatching={enabled:false,expectedRevision:enabled.json().revision,flowId:f,flowVersion:1};
  assert.equal((await req('PUT',base+'/lines/'+channelId,disableWhileMatching)).statusCode,409);
  assert.equal((await req('GET',base)).json().lines.find((l:Row)=>l.id===channelId).enabled,true);
  const forged=await app.inject({method:'POST',url:matched.path(1),payload:{...matched.payload,Digits:'061392'},headers:{'x-twilio-signature':'forged'}});assert.equal(forged.statusCode,403);
  const match=await injectSigned(matched.path(1),{...matched.payload,Digits:'061392'});assert.equal(match.statusCode,200,match.body);assert.match(match.body,/Lifecycle Works/);assert.doesNotMatch(match.body,/Synthetic Caller|caller@example.invalid|Fixture Company|061392/);
  assert.deepEqual(await securityIdentityForCall(db,t,matched.id),{outcome:'code_matched',name:'Synthetic Caller',email:'caller@example.invalid',company:'Fixture Company'});assert.equal(await securityIdentityForCall(db,ownerB.currentTenantId,matched.id),null);
  assert.equal((await injectSigned(matched.path(1),{...matched.payload,Digits:'*'})).statusCode,200);assert.equal((await securityIdentityForCall(db,t,matched.id))?.outcome,'code_matched');await end(matched.id);
  const guest=await start('j','+15550107121');const bad=await injectSigned(guest.path(1),{...guest.payload,Digits:'111111'});assert.match(bad.body,/try once more/i);const retried=await injectSigned(guest.path(2),{...guest.payload,Digits:'222222'});assert.match(retried.body,/Lifecycle Works/);assert.equal((await securityIdentityForCall(db,t,guest.id))?.outcome,'guest');await end(guest.id);
  const skip=await start('k','+15550107122');assert.match((await injectSigned(skip.path(1),{...skip.payload,Digits:'*'})).body,/Lifecycle Works/);assert.equal((await securityIdentityForCall(db,t,skip.id))?.outcome,'guest');await end(skip.id);
  const visible=await req('GET',base);assert.doesNotMatch(visible.body,/061392|codeDigest/);
  const analyzed=(await db.execute(sql`UPDATE callcommand_calls SET status='completed',analyzed_at=NOW(),updated_at=NOW(),flow_id=${f},flow_version=1,summary='Synthetic support summary' WHERE tenant_id=${t} AND id=${matched.id} RETURNING updated_at`)).rows[0];
  const sourceVersion=(analyzed.updated_at instanceof Date?analyzed.updated_at:new Date(String(analyzed.updated_at))).toISOString();
  const ticketBase='/v1/modules/callcommand-ai/product/ticket-routing';
  const route=await req('PUT',ticketBase+'/flows/'+f+'/1',{expectedRevision:0,destination:'email',email:'technicians@example.invalid',endpointId:null,endpointVersion:null});assert.equal(route.statusCode,200,route.body);
  const previewPath=ticketBase+'/calls/'+matched.id+'/preview';const basic={text:'Reviewed synthetic summary',sourceVersion};
  const redacted=await req('POST',previewPath,basic);assert.equal(redacted.statusCode,200,redacted.body);assert.doesNotMatch(redacted.body,/caller@example.invalid/);
  const withIdentity=await req('POST',previewPath,{...basic,includeIdentity:true});assert.equal(withIdentity.statusCode,200,withIdentity.body);assert.match(withIdentity.json().delivery.body,/Caller: Synthetic Caller/);assert.match(withIdentity.json().delivery.body,/Company: Fixture Company/);assert.match(withIdentity.json().delivery.body,/Contact email: caller@example.invalid/);assert.notEqual(withIdentity.json().previewDigest,redacted.json().previewDigest);
  const {deliverNativeWorkflow}=await import('../src/lib/cross-module-workflow-adapters.js');
  const native=await deliverNativeWorkflow('callcommand.analysis_to_techdeck',{tenantId:t,actorUserId:owner.id,eventId:randomUUID(),workflowRunId:randomUUID(),sourceModuleId:moduleRow.id,destinationModuleId:moduleRow.id,aggregateId:matched.id,sourceCanReviewAll:false,payload:{destinationType:'techdeck_ticket',expectedSourceVersion:sourceVersion},executor:db});
  const ticket=(await db.execute(sql`SELECT description FROM techdeck_tickets WHERE tenant_id=${t} AND id=${native.references[0].resourceId}`)).rows[0];assert.match(String(ticket.description),/Caller: Synthetic Caller/);assert.match(String(ticket.description),/Company: Fixture Company/);assert.match(String(ticket.description),/Contact email: caller@example.invalid/);
  const editPath=base+'/associations/'+saved.json().id;
  const sameCode=await req('PUT',editPath,{...association,name:'Synthetic changed caller',expectedRevision:saved.json().revision});
  assert.equal(sameCode.statusCode,409);assert.doesNotMatch(sameCode.body,/061392|codeDigest/);
  assert.equal((await securityIdentityForCall(db,t,matched.id))?.outcome,'code_matched');
  const rotated=await req('PUT',editPath,{...association,code:'082963',expectedRevision:saved.json().revision});
  assert.equal(rotated.statusCode,200,rotated.body);assert.equal(rotated.json().revision,saved.json().revision+1);
  assert.doesNotMatch(rotated.body,/082963|codeDigest/);
  assert.equal((await securityIdentityForCall(db,t,matched.id))?.outcome,'association_changed');
  const storedCode=(await db.execute(sql`SELECT data->>'codeDigest' AS digest FROM module_workflow_items WHERE tenant_id=${t} AND id=${saved.json().id}`)).rows[0].digest;
  const {securityCodeDigest}=await import('../src/lib/callcommand-security-confirmation.js');
  assert.equal(storedCode,securityCodeDigest(t,'082963'));assert.notEqual(storedCode,securityCodeDigest(t,'061392'));
  assert.equal((await req('PUT',editPath,{...association,code:'013974',expectedRevision:saved.json().revision})).statusCode,409);
  const revoked=await req('POST',editPath+'/revoke',{expectedRevision:rotated.json().revision});assert.equal(revoked.statusCode,200,revoked.body);assert.equal((await securityIdentityForCall(db,t,matched.id))?.outcome,'association_changed');
  const withheld=await req('POST',previewPath,{...basic,includeIdentity:true});assert.equal(withheld.statusCode,409);
  const stateAfterRevoke=await req('GET',base);assert.equal(stateAfterRevoke.json().lines.find((line:Row)=>line.id===channelId).configurationState,'enabled');
  await db.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json) VALUES(${t},${f},2,'{}'::jsonb)`);
  await db.execute(sql`UPDATE callcommand_flows SET active_version=2 WHERE tenant_id=${t} AND id=${f}`);
  const changed=await req('GET',base);
  assert.equal(changed.json().lines.find((line:Row)=>line.id===channelId).configurationState,'workflow-changed');
  assert.equal(changed.json().lines.find((line:Row)=>line.id===channelId).enabled,false);
  const stalePayload={CallSid:callSid('l'),From:'+15550107123',To:GENERAL_PHONE};
  const staleIncoming=await injectSigned(INCOMING_PATH,stalePayload);
  assert.equal(staleIncoming.statusCode,200);assert.match(staleIncoming.body,/configuration review/i);assert.doesNotMatch(staleIncoming.body,/Lifecycle Works|Security confirmation/i);
  const blocked=(await db.execute(sql`SELECT c.id,c.status,c.error_code,c.terminal_reconciled_at,l.status AS lease_status,l.release_reason FROM callcommand_calls c JOIN callcommand_lane_leases l ON l.tenant_id=c.tenant_id AND l.call_id=c.id WHERE c.tenant_id=${t} AND c.provider_call_sid=${stalePayload.CallSid}`)).rows[0];
  assert.equal(blocked.status,'blocked');assert.equal(blocked.error_code,'CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED');assert.equal(blocked.lease_status,'released');assert.equal(blocked.release_reason,'security_confirmation_review_required');assert.equal(blocked.terminal_reconciled_at,null);
  assert.equal((await injectSigned(INCOMING_PATH,stalePayload)).body,staleIncoming.body);
  const policyFailure='/v1/modules/callcommand-ai/product/failure-followup/'+String(blocked.id);
  const policyReview=await app.inject({method:'GET',url:policyFailure,headers:authHeaders()});
  assert.equal(policyReview.statusCode,200,policyReview.body);assert.equal(policyReview.json().failureKind,'local-configuration-blocked');assert.equal(policyReview.json().task,null);
  const policyCreated=await app.inject({method:'POST',url:policyFailure,headers:authHeaders(),payload:{sourceVersion:policyReview.json().sourceVersion,failureKind:'local-configuration-blocked',confirmed:true}});
  assert.equal(policyCreated.statusCode,201,policyCreated.body);assert.equal(policyCreated.json().task.status,'open');
  assert.equal((await app.inject({method:'GET',url:policyFailure,headers:authHeaders(ownerB)})).statusCode,404);

  await db.execute(sql`UPDATE callcommand_flows SET active_version=1 WHERE tenant_id=${t} AND id=${f}`);

  const enrollmentBase=base+'/associations/enroll';
  const enrollment={requestId:randomUUID(),associations:[
    {name:'Synthetic enrolled A',email:'enroll-a@example.invalid',company:'Fixture Company',code:'037492',expectedRevision:0},
    {name:'Synthetic enrolled B',email:'enroll-b@example.invalid',company:'Fixture Company',code:'079183',expectedRevision:0}]};
  assert.equal((await req('POST',enrollmentBase,{...enrollment,associations:[enrollment.associations[0],{...enrollment.associations[1],code:'037492'}]})).statusCode,400);
  const enrollmentRace=await Promise.all([req('POST',enrollmentBase,enrollment),req('POST',enrollmentBase,enrollment)]);
  assert.deepEqual(enrollmentRace.map(r=>r.statusCode).sort(),[201,409]);
  const enrolled=enrollmentRace.find(r=>r.statusCode===201)!;
  assert.doesNotMatch(enrolled.body,/037492|079183|codeDigest/);
  assert.equal(enrolled.json().associations.length,2);
  const original=await req('GET',enrollmentBase+'/'+enrollment.requestId);
  assert.equal(original.statusCode,200);assert.deepEqual(original.json(),enrolled.json());
  assert.equal((await req('GET',enrollmentBase+'/'+enrollment.requestId,undefined,ownerB)).statusCode,404);
  assert.equal((await req('POST',enrollmentBase,{requestId:randomUUID(),associations:[
    {...enrollment.associations[0],email:'fresh-enroll@example.invalid',code:'054123'},enrollment.associations[1]]})).statusCode,409);
  assert.ok(!(await req('GET',base)).json().associations.some((a:Row)=>a.email==='fresh-enroll@example.invalid'));
  const lineBatchA=await createChannel({phone:'+15550107851'}),lineBatchB=await createChannel({phone:'+15550107852'});
  await db.execute(sql`UPDATE callcommand_channels SET active_flow_id=${f} WHERE tenant_id=${t} AND id IN (${lineBatchA},${lineBatchB})`);
  const currentDirectory=(await req('GET',base)).json();
  const lineBatch={requestId:randomUUID(),expectedActiveCount:currentDirectory.associations.filter((row:Row)=>row.status==='active').length,confirmed:true,
    lines:[lineBatchA,lineBatchB].map(id=>({id,flowId:f,flowVersion:1,expectedRevision:0}))};
  const lineBatchPath=base+'/lines/enable-batch';
  assert.equal((await req('POST',lineBatchPath,{...lineBatch,expectedActiveCount:lineBatch.expectedActiveCount+1})).statusCode,409);
  assert.equal((await req('POST',lineBatchPath,{...lineBatch,lines:[lineBatch.lines[0],{...lineBatch.lines[1],flowVersion:2}]})).statusCode,409);
  assert.equal((await req('POST',lineBatchPath,lineBatch,ownerB)).statusCode,409);
  assert.ok((await req('GET',base)).json().lines.filter((l:Row)=>[lineBatchA,lineBatchB].includes(String(l.id))).every((l:Row)=>!l.enabled&&l.revision===0));
  const busyPolicySid=callSid('p');
  const busyPolicyCall=String((await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,provider,provider_call_sid,status,idempotency_key,recording_status)
    SELECT tenant_id,id,profile_id,${'a'.repeat(64)},'***0000','+15550107000','inbound','support','twilio',${busyPolicySid},'queued',${'twilio:'+busyPolicySid},'disabled' FROM callcommand_channels WHERE tenant_id=${t} AND id=${lineBatchA} RETURNING id`)).rows[0].id);
  assert.equal((await req('POST',lineBatchPath,lineBatch)).statusCode,409);
  assert.ok((await req('GET',base)).json().lines.filter((l:Row)=>[lineBatchA,lineBatchB].includes(String(l.id))).every((l:Row)=>!l.enabled&&l.revision===0));
  assert.equal((await req('GET',base)).json().lines.find((l:Row)=>l.id===lineBatchA).policyChangeBlocked,true);
  await db.execute(sql`UPDATE callcommand_calls SET status='failed',updated_at=NOW() WHERE tenant_id=${t} AND id=${busyPolicyCall}`);
  const enabledBatch=await req('POST',lineBatchPath,lineBatch);assert.equal(enabledBatch.statusCode,200,enabledBatch.body);
  const batchReplay=await req('POST',lineBatchPath,lineBatch);assert.equal(batchReplay.statusCode,200,batchReplay.body);assert.deepEqual(batchReplay.json(),enabledBatch.json());
  assert.ok(enabledBatch.json().lines.every((l:Row)=>l.enabled===true&&l.revision===1));
  assert.equal((await req('POST',lineBatchPath,{...lineBatch,requestId:randomUUID()})).statusCode,409);
  assert.equal((await req('POST',lineBatchPath,{...lineBatch,expectedActiveCount:lineBatch.expectedActiveCount+1})).statusCode,409);
  const replacementFlow=String((await db.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,product_mode,status,active_version) VALUES(${t},${owner.id},'Reviewed replacement caller workflow','general','active',1) RETURNING id`)).rows[0].id);
  await db.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json) VALUES(${t},${replacementFlow},1,'{}'::jsonb)`);
  const workspaceBefore=await req('GET','/v1/modules/callcommand-ai/product/workspace?history=live');
  assert.equal(workspaceBefore.json().channels.find((l:Row)=>l.id===lineBatchB).callerConfirmationEnabled,true);
  const originalAssociations=(await req('GET',base)).json().associations;
  const preservePath=base+'/lines/'+lineBatchB+'/preserve-assignment',preserveQuery=preservePath+'?profileId='+profileId+'&flowId='+replacementFlow;
  const preserveReview=await req('GET',preserveQuery);assert.equal(preserveReview.statusCode,200,preserveReview.body);
  const reviewedAssignment=preserveReview.json();assert.equal(reviewedAssignment.eligible,true);assert.equal(reviewedAssignment.oldFlowId,f);assert.equal(reviewedAssignment.flowId,replacementFlow);
  assert.doesNotMatch(preserveReview.body,/codeDigest|example\.invalid/);
  const carryCommand={profileId,flowId:replacementFlow,digest:reviewedAssignment.digest,confirmed:true,keepCallerConfirmation:true};
  assert.equal((await req('POST',preservePath,{...carryCommand,keepCallerConfirmation:false})).statusCode,409);
  assert.equal((await req('POST',preservePath,{...carryCommand,digest:'0'.repeat(64)})).statusCode,409);
  assert.notEqual((await req('POST',preservePath,carryCommand,ownerB)).statusCode,200);
  const busyCarrySid=callSid('q');
  const held=String((await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,provider,provider_call_sid,status,idempotency_key,recording_status)
    SELECT tenant_id,id,profile_id,${'b'.repeat(64)},'***0001','+15550107001','inbound','support','twilio',${busyCarrySid},'queued',${'twilio:'+busyCarrySid},'disabled' FROM callcommand_channels WHERE tenant_id=${t} AND id=${lineBatchB} RETURNING id`)).rows[0].id);
  assert.equal((await req('POST',preservePath,carryCommand)).statusCode,409);
  const stillBound=(await req('GET',base)).json().lines.find((l:Row)=>l.id===lineBatchB);assert.equal(stillBound.flowId,f);assert.equal(stillBound.enabled,true);assert.equal(stillBound.revision,1);
  await db.execute(sql`UPDATE callcommand_calls SET status='failed',updated_at=NOW() WHERE tenant_id=${t} AND id=${held}`);
  const carried=await req('POST',preservePath,carryCommand);assert.equal(carried.statusCode,200,carried.body);assert.equal(carried.json().flowId,replacementFlow);assert.equal(carried.json().enabled,true);assert.equal(carried.json().policyRevision,2);
  const afterCarry=(await req('GET',base)).json();assert.deepEqual(afterCarry.associations,originalAssociations);
  const currentCarry=afterCarry.lines.find((l:Row)=>l.id===lineBatchB);assert.equal(currentCarry.flowId,replacementFlow);assert.equal(currentCarry.configurationState,'enabled');assert.equal(currentCarry.revision,2);
  assert.equal((await req('POST',preservePath,carryCommand)).statusCode,409);
  assert.equal((await req('PUT',base+'/lines/'+lineBatchA,{enabled:false,expectedRevision:1,flowId:f,flowVersion:1})).statusCode,200);
  assert.equal((await req('POST',lineBatchPath,lineBatch)).statusCode,409);
  await db.execute(sql`UPDATE callcommand_channels SET status='archived' WHERE tenant_id=${t} AND id IN (${lineBatchA},${lineBatchB})`);
  const afterArchived=(await req('GET',base)).json();assert.ok(!afterArchived.lines.some((l:Row)=>[lineBatchA,lineBatchB].includes(String(l.id))));
  const revokeBatchPath=base+'/associations/revoke-batch';
  const revokeBatch={requestId:randomUUID(),expectedActiveCount:(await req('GET',base)).json().associations.filter((a:Row)=>a.status==='active').length,confirmed:true,
    selections:enrolled.json().associations.map((a:Row)=>({id:a.id,expectedRevision:a.revision}))};
  assert.equal((await req('POST',revokeBatchPath,{...revokeBatch,expectedActiveCount:revokeBatch.expectedActiveCount+1})).statusCode,409);
  assert.equal((await req('POST',revokeBatchPath,{...revokeBatch,selections:[revokeBatch.selections[0],{...revokeBatch.selections[1],expectedRevision:2}]})).statusCode,409);
  assert.equal((await req('POST',revokeBatchPath,revokeBatch,ownerB)).statusCode,409);
  assert.equal((await req('GET',enrollmentBase+'/'+enrollment.requestId)).statusCode,200);
  const revokedRace=await Promise.all([req('POST',revokeBatchPath,revokeBatch),req('POST',revokeBatchPath,revokeBatch)]);
  assert.deepEqual(revokedRace.map(r=>r.statusCode),[200,200]);assert.deepEqual(revokedRace[0].json(),revokedRace[1].json());
  assert.equal(revokedRace[0].json().remainingAtCommit,revokeBatch.expectedActiveCount-2);
  assert.ok(revokedRace[0].json().associations.every((a:Row)=>a.status==='revoked'&&a.revision===2));
  assert.doesNotMatch(revokedRace[0].body,/037492|079183|codeDigest/);
  assert.equal((await req('POST',revokeBatchPath,{...revokeBatch,expectedActiveCount:revokeBatch.expectedActiveCount+1})).statusCode,409);
  assert.equal((await req('GET',base)).json().lines.find((line:Row)=>line.id===channelId).enabled,true);

  assert.equal((await req('GET',enrollmentBase+'/'+enrollment.requestId)).statusCode,404);

  const rotationEnrollment={requestId:randomUUID(),associations:[
    {name:'Rotation fixture A',email:'rotate-a@example.invalid',company:'Rotation Fixture',code:'041637',expectedRevision:0},
    {name:'Rotation fixture B',email:'rotate-b@example.invalid',company:'Rotation Fixture',code:'094825',expectedRevision:0}]};
  const rotationEnrolled=await req('POST',enrollmentBase,rotationEnrollment);assert.equal(rotationEnrolled.statusCode,201,rotationEnrolled.body);
  const priorRotation=rotationEnrolled.json().associations as Row[];
  const rotationPath=base+'/associations/rotate-batch';
  const rotationCommand={requestId:randomUUID(),confirmed:true,associations:priorRotation.map((a,i)=>({id:a.id,expectedRevision:a.revision,code:['028461','075923'][i]}))};
  assert.equal((await req('POST',rotationPath,{...rotationCommand,associations:[rotationCommand.associations[0],{...rotationCommand.associations[1],code:'028461'}]})).statusCode,400);
  assert.equal((await req('POST',rotationPath,{...rotationCommand,associations:[rotationCommand.associations[0],{...rotationCommand.associations[1],code:'041637'}]})).statusCode,409);
  assert.equal((await req('POST',rotationPath,{...rotationCommand,associations:[rotationCommand.associations[0],{...rotationCommand.associations[1],expectedRevision:2}]})).statusCode,409);
  for(const a of priorRotation){const unchanged=(await db.execute(sql`SELECT version,data->>'codeDigest' AS digest FROM module_workflow_items WHERE tenant_id=${t} AND id=${a.id}`)).rows[0];assert.equal(unchanged.version,1);assert.equal(unchanged.digest,securityCodeDigest(t,rotationEnrollment.associations.find(i=>i.email===a.email)!.code));}
  const rotationRace=await Promise.all([req('POST',rotationPath,rotationCommand),req('POST',rotationPath,rotationCommand)]);assert.deepEqual(rotationRace.map(r=>r.statusCode).sort(),[200,409]);
  const rotatedGroup=rotationRace.find(r=>r.statusCode===200)!;
  assert.ok(rotatedGroup.json().associations.every((a:Row)=>a.status==='active'&&a.revision===2));assert.doesNotMatch(rotatedGroup.body,/"028461"|"075923"|codeDigest/);
  const rotationReceipt=await req('GET',rotationPath+'/'+rotationCommand.requestId);assert.equal(rotationReceipt.statusCode,200);assert.deepEqual(rotationReceipt.json(),rotatedGroup.json());
  assert.equal((await req('GET',rotationPath+'/'+rotationCommand.requestId,undefined,ownerB)).statusCode,404);
  for(const [i,a] of priorRotation.entries()){
    const actual=(await db.execute(sql`SELECT version,data FROM module_workflow_items WHERE tenant_id=${t} AND id=${a.id}`)).rows[0];
    assert.equal(actual.version,2);assert.equal((actual.data as Row).codeDigest,securityCodeDigest(t,rotationCommand.associations[i].code));assert.notEqual((actual.data as Row).codeDigest,securityCodeDigest(t,rotationEnrollment.associations.find(entry=>entry.email===a.email)!.code));assert.equal((actual.data as Row).email,a.email);assert.equal((actual.data as Row).company,a.company);
    assert.doesNotMatch(JSON.stringify(actual.data),/"028461"|"075923"/);
  }
  const cleanRotation={requestId:randomUUID(),expectedActiveCount:(await req('GET',base)).json().associations.filter((a:Row)=>a.status==='active').length,confirmed:true,selections:rotatedGroup.json().associations.map((a:Row)=>({id:a.id,expectedRevision:a.revision}))};
  assert.equal((await req('POST',revokeBatchPath,cleanRotation)).statusCode,200);assert.equal((await req('GET',rotationPath+'/'+rotationCommand.requestId)).statusCode,404);

  const privateRows=await db.execute(sql`SELECT data FROM module_workflow_items WHERE tenant_id=${t} AND module_slug='callcommand-security-confirmation-private'`);assert.doesNotMatch(JSON.stringify(privateRows.rows),/061392|111111|222222|082963|013974|037492|079183|054123/);
});

test('expired rejected realtime parent requires exact provider terminal evidence, then next signed inbound continues without changing unknown billing',async()=>{
  const tenantId=owner.currentTenantId;
  const oldSid=`CA${randomBytes(16).toString('hex')}`;
  const oldIncoming=await injectSigned(INCOMING_PATH,{CallSid:oldSid,From:'+15550107130',To:GENERAL_PHONE});
  assert.equal(oldIncoming.statusCode,200,oldIncoming.body);
  const old=(await db.execute(sql`SELECT c.id,l.id lease_id FROM callcommand_calls c JOIN callcommand_lane_leases l ON l.tenant_id=c.tenant_id AND l.call_id=c.id
    WHERE c.tenant_id=${tenantId} AND c.provider_call_sid=${oldSid} AND l.status='active'`)).rows[0];
  assert.ok(old,'original signed call acquired the base lane');
  const started=new Date(Date.now()-20*60_000),ended=new Date(started.getTime()+30_000);
  await db.execute(sql`UPDATE callcommand_calls SET started_at=${started},realtime_status='failed',openai_realtime_call_id=${`rtc_${randomBytes(16).toString('hex')}`} WHERE tenant_id=${tenantId} AND id=${old.id}`);
  await db.execute(sql`UPDATE callcommand_lane_leases SET acquired_at=${started},expires_at=${new Date(started.getTime()+900_000)} WHERE tenant_id=${tenantId} AND id=${old.lease_id}`);
  const priorFallback=(await db.execute(sql`SELECT fallback_behavior FROM callcommand_profiles WHERE tenant_id=${tenantId} AND id=${profileId}`)).rows[0].fallback_behavior;
  await db.execute(sql`UPDATE callcommand_profiles SET fallback_behavior='callback' WHERE tenant_id=${tenantId} AND id=${profileId}`);
  const originalFetch=globalThis.fetch;let providerStatus='in-progress';let calls=0;
  globalThis.fetch=(async (url,options)=>{
    assert.equal(String(url),`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Calls/${oldSid}.json`);
    assert.equal(options?.method,'GET');assert.equal(options?.redirect,'error');calls+=1;
    return Response.json({sid:oldSid,account_sid:process.env.TWILIO_ACCOUNT_SID,parent_call_sid:null,direction:'inbound',to:GENERAL_PHONE,
      status:providerStatus,start_time:started.toUTCString(),end_time:ended.toUTCString(),duration:'30',price:null,price_unit:null});
  }) as typeof fetch;
  try{
    const blockedSid=`CA${randomBytes(16).toString('hex')}`;
    const blocked=await injectSigned(INCOMING_PATH,{CallSid:blockedSid,From:'+15550107131',To:GENERAL_PHONE});
    assert.match(blocked.body,/All live assistants are busy/);assert.equal(calls,1);
    const oldBefore=(await db.execute(sql`SELECT status FROM callcommand_lane_leases WHERE id=${old.lease_id}`)).rows[0];assert.equal(oldBefore.status,'active');
    const blockedCall=(await db.execute(sql`SELECT id,started_at,created_at FROM callcommand_calls WHERE tenant_id=${tenantId} AND provider_call_sid=${blockedSid}`)).rows[0];
    assert.match(blocked.body,/<Gather/);assert.match(blocked.body,/Press 1 to record a request/);
    const choicePath='/v1/modules/callcommand-ai/twilio/voice/transfer-callback-choice?call_id='+blockedCall.id+'&kind=capacity',choice={CallSid:blockedSid,Digits:'1'};
    const beforeTask=async()=>Number((await db.execute(sql`SELECT count(*)::int n FROM callcommand_tasks WHERE tenant_id=${tenantId} AND call_id=${blockedCall.id}`)).rows[0].n);
    assert.equal(await beforeTask(),0);
    const forged=await app.inject({method:'POST',url:choicePath,payload:choice});assert.equal(forged.statusCode,403);
    assert.equal(await beforeTask(),0);
    const choiceResult=await injectSigned(choicePath,choice);assert.equal(choiceResult.statusCode,200,choiceResult.body);assert.match(choiceResult.body,/request for human follow-up has been recorded/);
    assert.equal((await injectSigned(choicePath,choice)).body,choiceResult.body);assert.equal(await beforeTask(),1);
    assert.equal((await injectSigned(choicePath,{...choice,Digits:'2'})).statusCode,409);
    const busyTask=(await db.execute(sql`SELECT task.status,run.safe_result FROM callcommand_tasks task JOIN callcommand_action_runs run ON run.tenant_id=task.tenant_id AND run.id=task.action_run_id WHERE task.tenant_id=${tenantId} AND task.call_id=${blockedCall.id}`)).rows[0];
    assert.equal(busyTask.status,'open');assert.equal((busyTask.safe_result as any).callerRequestSource,'capacity-busy');assert.equal((busyTask.safe_result as any).externalDelivery,false);
    assert.equal(Number((await db.execute(sql`SELECT count(*)::int n FROM callcommand_lane_leases WHERE tenant_id=${tenantId} AND call_id=${blockedCall.id} AND status='active'`)).rows[0].n),0);
    const workday=await app.inject({method:'GET',url:'/v1/modules/callcommand-ai/product/failure-followup/caller-workday',headers:authHeaders()});assert.equal(workday.statusCode,200,workday.body);
    assert.equal(workday.json().work.find((r:any)=>r.callId===blockedCall.id)?.requestSource,'capacity-busy');
    assert.equal(calls,1,'Busy caller opt-in did not perform provider read, admission, or outbound contact.');

    const blockedTerminal=await injectSigned(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${blockedCall.id}`,{CallSid:blockedSid,CallStatus:'completed',SequenceNumber:'1',CallDuration:'4',Timestamp:new Date(Date.now()+5_000).toUTCString()});assert.equal(blockedTerminal.statusCode,200,blockedTerminal.body);
    const denied=(await db.execute(sql`SELECT status,error_code,provider_outcome FROM callcommand_calls WHERE id=${blockedCall.id}`)).rows[0];assert.equal(denied.status,'blocked');assert.equal(denied.error_code,'CAPACITY_CALLCOMMAND_RECONCILIATION_REQUIRED');assert.equal(denied.provider_outcome,'completed');
    const capacityFailure='/v1/modules/callcommand-ai/product/failure-followup/'+String(blockedCall.id);
    const capacityReview=await app.inject({method:'GET',url:capacityFailure,headers:authHeaders()});
    assert.equal(capacityReview.statusCode,200,capacityReview.body);assert.equal(capacityReview.json().failureKind,'local-admission-refused');assert.equal(capacityReview.json().task,null);
    const capacityInvestigationInput={sourceVersion:capacityReview.json().sourceVersion,failureKind:'local-admission-refused',confirmed:true};
    const capacityInvestigation=await app.inject({method:'POST',url:capacityFailure,headers:authHeaders(),payload:capacityInvestigationInput});
    assert.equal(capacityInvestigation.statusCode,201,capacityInvestigation.body);assert.equal(capacityInvestigation.json().task.status,'open');assert.equal(await beforeTask(),2);
    const capacityReplay=await app.inject({method:'POST',url:capacityFailure,headers:authHeaders(),payload:capacityInvestigationInput});
    assert.equal(capacityReplay.statusCode,200,capacityReplay.body);assert.equal(capacityReplay.json().task.id,capacityInvestigation.json().task.id);assert.equal(await beforeTask(),2);
    assert.equal(calls,1,'Local refusal investigation never contacts provider or releases existing admitted call.');
    const admissionWorkday=await app.inject({method:'GET',url:'/v1/modules/callcommand-ai/product/failure-followup/workday',headers:authHeaders()});
    assert.equal(admissionWorkday.statusCode,200,admissionWorkday.body);assert.equal(admissionWorkday.json().work.find((x:Row)=>x.callId===String(blockedCall.id))?.failureKind,'local-admission-refused');

    const evidencePath='/v1/modules/callcommand-ai/product/ticket-routing/lines/'+channelId+'/evidence';
    const beforeEvidence=await app.inject({method:'GET',url:evidencePath,headers:authHeaders()});
    assert.equal(beforeEvidence.statusCode,200,beforeEvidence.body);
    const admissionEvidence=beforeEvidence.json();
    assert.equal(admissionEvidence.lastInbound.callId,String(blockedCall.id));
    assert.equal(admissionEvidence.lastInbound.admissionBlock,'CAPACITY_CALLCOMMAND_RECONCILIATION_REQUIRED');
    assert.deepEqual({...admissionEvidence.capacity,checkedAt:undefined},{checkedAt:undefined,admittedLanes:1,occupiedLanes:1,unresolvedExpired:1,locallyExpirable:0,availableWithoutExpiry:0,availableAfterLocalExpiry:0,overflowPolicy:'refuse'});
    assert.equal(calls,1,'read-only evidence did not contact carrier');assert.doesNotMatch(beforeEvidence.body,/15550107130|15550107131|rtc_|providerCallSid/);
    assert.equal((await db.execute(sql`SELECT status FROM callcommand_lane_leases WHERE id=${old.lease_id}`)).rows[0].status,'active');
    const foreignEvidence=await app.inject({method:'GET',url:evidencePath,headers:authHeaders(ownerB)});assert.equal(foreignEvidence.statusCode,404);
    providerStatus='completed';
    const admittedSid=`CA${randomBytes(16).toString('hex')}`;
    const admitted=await injectSigned(INCOMING_PATH,{CallSid:admittedSid,From:'+15550107132',To:GENERAL_PHONE});
    assert.equal(admitted.statusCode,200,admitted.body);assert.doesNotMatch(admitted.body,/All live assistants are busy/);assert.equal(calls,2);
    const recovered=(await db.execute(sql`SELECT c.status,c.error_code,c.provider_outcome,c.terminal_reconciled_at,c.ended_at,l.status AS lease_status,l.release_reason,s.state AS session_state,s.ended_at AS session_end,
      (SELECT count(*)::int FROM callcommand_usage_events e WHERE e.call_id=c.id AND e.event_type='call.terminal') AS usage_count
      FROM callcommand_calls c JOIN callcommand_lane_leases l ON l.tenant_id=c.tenant_id AND l.call_id=c.id JOIN callcommand_live_sessions s ON s.tenant_id=c.tenant_id AND s.call_id=c.id WHERE c.id=${old.id}`)).rows[0];
    assert.equal(recovered.status,'failed');assert.equal(recovered.error_code,'CALLCOMMAND_REALTIME_FAILED_BEFORE_CONNECTION');assert.equal(recovered.provider_outcome,'completed');assert.equal(recovered.terminal_reconciled_at,null);assert.equal(recovered.usage_count,0);assert.equal(recovered.lease_status,'released');assert.equal(recovered.release_reason,'provider_terminal_confirmed_recovery');assert.equal(recovered.session_state,'failed');assert.ok(recovered.ended_at&&recovered.session_end);
    const [{id:newId}]=(await db.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${tenantId} AND provider_call_sid=${admittedSid}`)).rows;
    const { releaseCallCommandLane }=await import('../src/lib/callcommand-capacity.js');await releaseCallCommandLane({tenantId,callId:String(newId),reason:'test_completed'});
    const recoveredCapacity=(await app.inject({method:'GET',url:evidencePath,headers:authHeaders()})).json().capacity;
    assert.equal(recoveredCapacity.unresolvedExpired,0);assert.equal(recoveredCapacity.availableWithoutExpiry,1);
    assert.equal(calls,2,'post-recovery evidence did not contact carrier');

  }finally{globalThis.fetch=originalFetch;await db.execute(sql`UPDATE callcommand_profiles SET fallback_behavior=${priorFallback} WHERE tenant_id=${tenantId} AND id=${profileId}`);}
});

test('managed stale lane uses exact tenant account and fences same-row generation changes before known-cost settlement',async()=>{
  const tenantId=owner.currentTenantId;
  const channel=(await db.execute(sql`SELECT c.id,c.profile_id,c.phone_e164,a.provider_account_sid FROM callcommand_channels c
    JOIN callcommand_telephony_accounts a ON a.tenant_id=c.tenant_id AND a.id=c.telephony_account_id
    WHERE c.tenant_id=${tenantId} AND c.id=${managedChannelId}`)).rows[0];assert.ok(channel);
  const parentSid=`CA${randomBytes(16).toString('hex')}`,startedAt=new Date(Date.now()-25*60_000),endedAt=new Date(startedAt.getTime()+30_000);
  const old=(await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,provider,provider_call_sid,status,idempotency_key,recording_status,realtime_status,openai_realtime_call_id,started_at)
    VALUES(${tenantId},${channel.id},${channel.profile_id},${randomUUID()},'***0133','+15550107133','inbound','support','twilio',${parentSid},'in_progress',${randomUUID()},'disabled','failed',${`rtc_${randomBytes(16).toString('hex')}`},${startedAt}) RETURNING id`)).rows[0];
  await db.execute(sql`INSERT INTO callcommand_live_sessions(tenant_id,call_id,channel_id,provider_call_sid,state,caller_phone_masked)
    VALUES(${tenantId},${old.id},${channel.id},${parentSid},'failed','***0133')`);
  const {acquireCallCommandLane}=await import('../src/lib/callcommand-capacity.js');
  const admission=await acquireCallCommandLane({tenantId,callId:String(old.id),idempotencyKey:randomUUID(),providerCallSid:parentSid,now:startedAt});assert.equal(admission.admitted,true);
  if(!admission.admitted)throw new Error('fixture missing lane');
  const leaseId=String(admission.lease!.id);
  const {recoverCallCommandExpiredFailedLane}=await import('../src/lib/callcommand-expired-lane-recovery.js');
  const basePayload={sid:parentSid,account_sid:channel.provider_account_sid,parent_call_sid:null,direction:'inbound',to:channel.phone_e164,status:'completed',start_time:startedAt.toUTCString(),end_time:endedAt.toUTCString(),duration:'30',price:'-0.03',price_unit:'USD'};
  let mode:'wrong-account'|'generation-race'|'correct'='wrong-account';let requests=0;
  const fetcher=(async (url,options)=>{
    requests+=1;assert.equal(String(url),`https://api.twilio.com/2010-04-01/Accounts/${channel.provider_account_sid}/Calls/${parentSid}.json`);assert.equal(options?.method,'GET');
    if(mode==='generation-race')await db.execute(sql`UPDATE callcommand_lane_leases SET acquired_at=acquired_at+INTERVAL '1 millisecond' WHERE id=${leaseId}`);
    return Response.json(mode==='wrong-account'?{...basePayload,account_sid:`AC${'f'.repeat(32)}`}:basePayload);
  }) as typeof fetch;
  const state=async()=>(await db.execute(sql`SELECT c.status,c.terminal_reconciled_at,c.telephony_cost_minor,l.status AS lease_status,(SELECT count(*)::int FROM callcommand_usage_events e WHERE e.call_id=c.id AND e.event_type='call.terminal') AS usage_count
    FROM callcommand_calls c JOIN callcommand_lane_leases l ON l.tenant_id=c.tenant_id AND l.call_id=c.id WHERE c.id=${old.id}`)).rows[0];
  assert.equal(await recoverCallCommandExpiredFailedLane(tenantId,fetcher),false);assert.equal((await state()).lease_status,'active');
  mode='generation-race';assert.equal(await recoverCallCommandExpiredFailedLane(tenantId,fetcher),false);assert.equal((await state()).lease_status,'active');assert.equal((await state()).usage_count,0);
  mode='correct';assert.equal(await recoverCallCommandExpiredFailedLane(tenantId,fetcher),true);
  const done=await state();assert.equal(done.status,'failed');assert.ok(done.terminal_reconciled_at);assert.equal(Number(done.telephony_cost_minor),3);assert.equal(done.lease_status,'released');assert.equal(done.usage_count,1);assert.equal(requests,3);
  assert.equal(await recoverCallCommandExpiredFailedLane(tenantId,fetcher),false);assert.equal(requests,3);
});
