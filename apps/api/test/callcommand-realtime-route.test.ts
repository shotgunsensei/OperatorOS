process.env.SESSION_SECRET ||= 'operatoros-callcommand-realtime-route-test-v1';
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';

import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { after, before, test } from 'node:test';
import Fastify, { type FastifyRequest } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules } from '../src/schema.js';
import {
  __setCallCommandRealtimeAdapterFactoryForTests,
  finalizeCallCommandRealtimeNotifications,
  registerCallCommandRealtimeRoutes,
} from '../src/routes/callcommand-realtime-routes.js';
import { OpenAiRealtimeSipAdapter } from '../src/lib/callcommand-realtime.js';
import type {
  RealtimeAcceptInput,
  RealtimeSidebandCallbacks,
  VerifiedOpenAiIncomingCall,
} from '../src/lib/callcommand-realtime.js';
import { closeCallCommandRealtimeSideband } from '../src/lib/callcommand-realtime-session-registry.js';
import { queueCallCommandTerminalLineEmail } from '../src/lib/callcommand-line-email.js';
import { processOutboxBatch, setOutboundAdapterResolverForTests } from '../src/lib/shared-notification-outbox.js';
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

const ROUTE = '/v1/modules/callcommand-ai/openai/realtime/incoming';
const WEBHOOK_SIGNATURE = 'signed-callcommand-realtime-test';
const PHONE_SEED = randomInt(100_000, 899_999);
const phone = (offset: number) => `+1555${String(PHONE_SEED + offset).padStart(7, '0')}`;
const providerSid = (marker: string) => `CA${createHash('sha256').update(`${PHONE_SEED}:${marker}`).digest('hex').slice(0, 32)}`;
const openAiCallId = (marker: string) => `call_${createHash('sha256').update(`openai:${PHONE_SEED}:${marker}`).digest('hex').slice(0, 24)}`;
const routeToken = (callId: string) => `route-test-${callId}`;

let app: ReturnType<typeof Fastify>;
let owner: User;
let profileId = '';
let flowId = '';
let activeChannelId = '';
let inactiveChannelId = '';
let unreadyChannelId = '';
let primaryCallId = '';
let noLaneCallId = '';
let inactiveCallId = '';
let unreadyCallId = '';
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;

const accepted: Array<{ openAiCallId: string; input: RealtimeAcceptInput }> = [];
const rejected: Array<{ openAiCallId: string; statusCode: number }> = [];
const hungUp: string[] = [];
const transferFailures = new Set<string>();
const acceptFailures = new Set<string>();
const providerDiagnosticRequestId=`req_${'b'.repeat(32)}`;
const operatorLogs:Row[]=[];
const referred: string[] = [];
const sidebandOpenFailures = new Set<string>();
const greeted: string[] = [];
const verifiedRoutes: Array<{ internalCallId: string; sid: string; token: string }> = [];
const unwrappedCalls: VerifiedOpenAiIncomingCall[] = [];
const sidebands: Array<{
  openAiCallId: string;
  allowedToolNames: readonly string[];
  callbacks: RealtimeSidebandCallbacks;
}> = [];

function signedEnvelope(input: {
  eventId: string;
  openAiCallId: string;
  internalCallId: string;
  nonce?: string;
}) {
  return {
    eventId: input.eventId,
    openAiCallId: input.openAiCallId,
    internalCallId: input.internalCallId,
    routeToken: routeToken(input.internalCallId),
    nonce: input.nonce ?? 'original',
  };
}

async function injectSigned(payload: ReturnType<typeof signedEnvelope>) {
  return app.inject({
    method: 'POST',
    url: ROUTE,
    headers: {
      'content-type': 'application/json',
      'webhook-signature': WEBHOOK_SIGNATURE,
    },
    payload,
  });
}

async function createCall(input: {
  channelId: string;
  marker: string;
  withLease?: boolean;
}) {
  const sid = providerSid(input.marker);
  const caller = phone(20 + input.marker.charCodeAt(0));
  const fingerprint = createHash('sha256').update(caller).digest('hex');
  const consent = await db.execute(sql`
    INSERT INTO callcommand_consents(
      tenant_id,recorded_by_user_id,phone_fingerprint,phone_masked,phone_e164,purpose,source,evidence
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${fingerprint},${`***${caller.slice(-4)}`},${caller},
      'support','realtime_route_test','Signed consent fixture for Realtime transcript persistence.'
    ) RETURNING id
  `);
  const created = await db.execute(sql`
    INSERT INTO callcommand_calls(
      tenant_id,created_by_user_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,
      direction,purpose,provider,provider_call_sid,status,idempotency_key,started_at,realtime_status,consent_id
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${input.channelId},${profileId},
      ${fingerprint},${`***${caller.slice(-4)}`},${caller},
      'inbound','support','twilio',${sid},'ringing',${uniqueId(`realtime-${input.marker}`)},NOW(),'pending',${String(consent.rows[0].id)}
    ) RETURNING id
  `);
  const callId = String(created.rows[0].id);
  if (input.withLease) {
    await db.transaction(async tx => {
      const lease = await tx.execute(sql`
        INSERT INTO callcommand_lane_leases(
          tenant_id,call_id,lane_number,provider_call_sid,idempotency_key,status,expires_at
        ) VALUES (
          ${owner.currentTenantId},${callId},
          (SELECT COALESCE(MAX(lane_number),0)+1 FROM callcommand_lane_leases WHERE tenant_id=${owner.currentTenantId} AND status='active'),
          ${sid},${`realtime-lease:${callId}`},'active',NOW()+INTERVAL '10 minutes'
        ) RETURNING id
      `);
      await tx.execute(sql`
        UPDATE callcommand_calls SET capacity_lease_id=${String(lease.rows[0].id)}
        WHERE tenant_id=${owner.currentTenantId} AND id=${callId}
      `);
      await tx.execute(sql`
        INSERT INTO callcommand_live_sessions(
          tenant_id,call_id,channel_id,provider_call_sid,state,caller_phone_masked
        ) VALUES (${owner.currentTenantId},${callId},${input.channelId},${sid},'ringing',${`***${caller.slice(-4)}`})
      `);
    });
  }
  return callId;
}

async function cleanupTenant(tenantId: string) {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`SET LOCAL operatoros.allow_callcommand_usage_delete='on'`));
    await tx.execute(sql`UPDATE callcommand_calls SET capacity_lease_id=NULL WHERE tenant_id=${tenantId}`);
    for (const table of [
      'shared_delivery_attempts','shared_outbox_messages',
      'callcommand_usage_events', 'callcommand_transfer_logs', 'callcommand_reports', 'callcommand_flow_traces',
      'callcommand_tickets', 'callcommand_leads', 'callcommand_tasks', 'callcommand_action_runs',
      'callcommand_ingestion_events', 'callcommand_live_sessions', 'callcommand_lane_leases',
      'callcommand_events', 'callcommand_followups', 'callcommand_calls', 'callcommand_agent_knowledge',
      'callcommand_consents',
      'callcommand_automation_rules', 'callcommand_transfer_targets', 'callcommand_channels',
      'callcommand_telephony_accounts', 'shared_secret_references',
      'callcommand_flow_versions', 'callcommand_flows', 'callcommand_capacity_entitlements',
      'callcommand_tenant_runtime_settings', 'callcommand_profiles', 'shared_usage_events', 'shared_activity_events',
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
      business_name,business_description,advanced_prompt,voice_id,fallback_behavior
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('realtime-profile')},'receptionist',
      'Welcome to Realtime Route Works.','[]'::jsonb,'active','general',
      'Realtime Route Works','Tenant-owned appliance support.','Never disclose server-owned destinations.','marin','transfer'
    ) RETURNING id
  `);
  profileId = String(profile.rows[0].id);
  await db.execute(sql`
    INSERT INTO callcommand_agent_knowledge(
      tenant_id,profile_id,created_by_user_id,knowledge_type,title,content,priority
    ) VALUES (
      ${owner.currentTenantId},${profileId},${owner.id},'policy','Warranty policy',
      'Warranty appointments require the appliance serial number.',1
    )
  `);

  const flow = await db.execute(sql`
    INSERT INTO callcommand_flows(
      tenant_id,created_by_user_id,name,product_mode,status,active_version,start_node_key
    ) VALUES (${owner.currentTenantId},${owner.id},${uniqueId('realtime-flow')},'general','active',1,'start')
    RETURNING id
  `);
  flowId = String(flow.rows[0].id);
  await db.execute(sql`
    INSERT INTO callcommand_flow_versions(
      tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id
    ) VALUES (
      ${owner.currentTenantId},${flowId},1,
      ${JSON.stringify({ start:'start', nodes: [{ key: 'start', type: 'route', config: {} }] })}::jsonb,
      '{"valid":true}'::jsonb,${owner.id}
    )
  `);

  const secret = await db.execute(sql`
    INSERT INTO shared_secret_references(
      tenant_id,module_id,purpose,ciphertext,iv,auth_tag,key_version,fingerprint,created_by_user_id
    ) VALUES (
      ${owner.currentTenantId},${moduleRow.id},'callcommand.realtime-test-credential',
      ${randomBytes(32)},${randomBytes(12)},${randomBytes(16)},'test-v1',
      ${createHash('sha256').update(`credential:${PHONE_SEED}`).digest('hex')},${owner.id}
    ) RETURNING id
  `);
  const account = await db.execute(sql`
    INSERT INTO callcommand_telephony_accounts(
      tenant_id,created_by_user_id,provider,account_mode,provider_account_sid,
      secret_reference_id,status,health_status,last_health_at,verified_at
    ) VALUES (
      ${owner.currentTenantId},${owner.id},'twilio','platform',
      ${`AC${createHash('sha256').update(`account:${PHONE_SEED}`).digest('hex').slice(0, 32)}`},
      ${String(secret.rows[0].id)},'active','healthy',NOW(),NOW()
    ) RETURNING id
  `);
  const telephonyAccountId = String(account.rows[0].id);

  const activeChannel = await db.execute(sql`
    INSERT INTO callcommand_channels(
      tenant_id,created_by_user_id,name,phone_e164,timezone,consent_script,recording_enabled,status,
      profile_id,active_flow_id,product_mode,routing_mode,live_behavior
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('realtime-channel')},${phone(1)},'UTC','Consent required.',FALSE,'active',
      ${profileId},${flowId},'general','general','ai_screen_then_transfer'
    ) RETURNING id
  `);
  activeChannelId = String(activeChannel.rows[0].id);
  await db.execute(sql`
    UPDATE callcommand_channels SET
      telephony_account_id=${telephonyAccountId},
      provider_number_sid=${`PN${createHash('sha256').update(`number:active:${PHONE_SEED}`).digest('hex').slice(0, 32)}`},
      provider_number_status='active',health_status='healthy',provider_verified_at=NOW(),health_checked_at=NOW()
    WHERE tenant_id=${owner.currentTenantId} AND id=${activeChannelId}
  `);
  const inactiveChannel = await db.execute(sql`
    INSERT INTO callcommand_channels(
      tenant_id,created_by_user_id,name,phone_e164,timezone,consent_script,recording_enabled,status,
      profile_id,active_flow_id,product_mode,routing_mode,live_behavior
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('realtime-inactive-channel')},${phone(2)},'UTC','Consent required.',FALSE,'paused',
      ${profileId},${flowId},'general','general','ai_receptionist'
    ) RETURNING id
  `);
  inactiveChannelId = String(inactiveChannel.rows[0].id);
  await db.execute(sql`
    UPDATE callcommand_channels SET
      telephony_account_id=${telephonyAccountId},
      provider_number_sid=${`PN${createHash('sha256').update(`number:inactive:${PHONE_SEED}`).digest('hex').slice(0, 32)}`},
      provider_number_status='active',health_status='healthy',provider_verified_at=NOW(),health_checked_at=NOW()
    WHERE tenant_id=${owner.currentTenantId} AND id=${inactiveChannelId}
  `);
  const unreadyChannel = await db.execute(sql`
    INSERT INTO callcommand_channels(
      tenant_id,created_by_user_id,name,phone_e164,timezone,consent_script,recording_enabled,status,
      profile_id,active_flow_id,product_mode,routing_mode,live_behavior
    ) VALUES (
      ${owner.currentTenantId},${owner.id},${uniqueId('realtime-unready-channel')},${phone(3)},'UTC','Consent required.',FALSE,'active',
      ${profileId},${flowId},'general','general','ai_receptionist'
    ) RETURNING id
  `);
  unreadyChannelId = String(unreadyChannel.rows[0].id);

  await db.execute(sql`
    INSERT INTO callcommand_tenant_runtime_settings(
      tenant_id,overflow_policy,default_lease_seconds,maximum_lease_seconds,realtime_enabled
    ) VALUES (${owner.currentTenantId},'refuse',120,600,TRUE)
  `);
  await db.execute(sql`
    INSERT INTO callcommand_automation_rules(
      tenant_id,created_by_user_id,name,priority,enabled,conditions_json,actions_json,managed_key
    ) VALUES
      (
        ${owner.currentTenantId},${owner.id},'Server-owned email route',1,TRUE,
        ${JSON.stringify({ channelId: activeChannelId })}::jsonb,
        ${JSON.stringify([{ actionType: 'email', enabled: true, destination: 'private-client@example.test' }])}::jsonb,
        NULL
      ),
      (
        ${owner.currentTenantId},${owner.id},'Reviewed terminal-only line email',2,TRUE,
        ${JSON.stringify({ channelId: activeChannelId })}::jsonb,
        ${JSON.stringify([{ actionType: 'email', enabled: true, destination: 'terminal-summary@example.test',deliveryMode:'redacted-terminal-v1' }])}::jsonb,
        ${`commercial_channel_alerts:${activeChannelId}`}
      ),
      (
        ${owner.currentTenantId},${owner.id},'Different channel webhook',2,TRUE,
        ${JSON.stringify({ channelId: inactiveChannelId })}::jsonb,
        ${JSON.stringify([{ actionType: 'webhook', enabled: true, endpointId: inactiveChannelId }])}::jsonb,
        ${`commercial_channel_alerts:${inactiveChannelId}`}
      )
  `);
  await db.execute(sql`
    INSERT INTO callcommand_transfer_targets(
      tenant_id,created_by_user_id,label,kind,phone_e164,verified_at,status
    ) VALUES (
      ${owner.currentTenantId},${owner.id},'On-call technician','external','+15559876543',NOW(),'active'
    )
  `);

  primaryCallId = await createCall({ channelId: activeChannelId, marker: 'primary', withLease: true });
  noLaneCallId = await createCall({ channelId: activeChannelId, marker: 'no-lane' });
  inactiveCallId = await createCall({ channelId: inactiveChannelId, marker: 'inactive' });
  unreadyCallId = await createCall({ channelId: unreadyChannelId, marker: 'unready', withLease: true });

  const fakeAdapter = {
    readiness: { ready: true as const, model: 'gpt-realtime-2.1-mini' as const },
    async unwrapIncomingCall(input: {
      rawBody: string | Buffer;
      headers: Record<string, string | string[] | undefined>;
    }): Promise<VerifiedOpenAiIncomingCall> {
      assert.equal(input.headers['webhook-signature'], WEBHOOK_SIGNATURE);
      const raw = Buffer.isBuffer(input.rawBody) ? input.rawBody.toString('utf8') : input.rawBody;
      const decoded = JSON.parse(raw) as ReturnType<typeof signedEnvelope>;
      const incoming = {
        eventId: decoded.eventId,
        createdAt: 1_788_000_000,
        openAiCallId: decoded.openAiCallId,
        internalCallId: decoded.internalCallId,
        routeToken: decoded.routeToken,
      };
      unwrappedCalls.push(incoming);
      return incoming;
    },
    verifyRouteToken(internalCallId: string, sid: string, token: string) {
      verifiedRoutes.push({ internalCallId, sid, token });
      return sid.startsWith('CA') && token === routeToken(internalCallId);
    },
    async accept(callId: string, input: RealtimeAcceptInput) {
      accepted.push({ openAiCallId: callId, input });
      if(acceptFailures.has(callId)) {
        // The actual adapter parses only this controlled synthetic response.
        const diagnosticAdapter=new OpenAiRealtimeSipAdapter({env:{
          OPENAI_API_KEY:'sk-SYNTHETIC-NO-EXTERNAL-PROVIDER-REQUEST',OPENAI_PROJECT_ID:'proj_synthetic_realtime_12345',
          OPENAI_WEBHOOK_SECRET:'whsec_synthetic_callcommand_123456',CALLCOMMAND_SIP_ROUTE_SECRET:'synthetic-route-secret-12345678901234567890',
          CALLCOMMAND_REALTIME_MODEL:'gpt-realtime-2.1-mini',
        },fetch:async()=>new Response(JSON.stringify({error:{type:'invalid_request_error',code:'model_not_found',
          message:'PRIVATE-SYNTHETIC-BODY',param:'PRIVATE-SYNTHETIC-PARAM'}}),{status:400,
          headers:{'content-type':'application/json','x-request-id':providerDiagnosticRequestId}}),
          webhookClientFactory:()=>({webhooks:{unwrap:async()=>({})}})});
        return diagnosticAdapter.accept(callId,input);
      }
      return { ok: true as const, action: 'accept' as const, openAiCallId: callId };
    },
    async reject(callId: string, statusCode: 480 | 486 | 603) {
      rejected.push({ openAiCallId: callId, statusCode });
      return { ok: true as const, action: 'reject' as const, openAiCallId: callId };
    },
    async refer(callId: string) {
      if (transferFailures.has(callId)) throw Object.assign(new Error('Synthetic refer failure'),{code:'CALLCOMMAND_REALTIME_REFER_FAILED'});
      referred.push(callId);
      return { ok: true as const, action: 'refer' as const, openAiCallId: callId };
    },
    async hangup(callId: string) {
      hungUp.push(callId);
      return { ok: true as const, action: 'hangup' as const, openAiCallId: callId };
    },
    connectSideband(input: {
      openAiCallId: string;
      allowedToolNames: readonly string[];
      callbacks: RealtimeSidebandCallbacks;
    }) {
      sidebands.push(input);
      return {
        close() { /* fake sideband has no external socket */ },
        greet() { greeted.push(input.openAiCallId); },
        async waitUntilOpen() {
          if (sidebandOpenFailures.has(input.openAiCallId)) {
            throw Object.assign(new Error('Synthetic socket open failure'), {
              code: 'CALLCOMMAND_REALTIME_SOCKET_OPEN_FAILED',
              statusCode: 503,
            });
          }
        },
      } as never;
    },
  };
  __setCallCommandRealtimeAdapterFactoryForTests(() => fakeAdapter);

  app = Fastify({logger:{level:'warn',stream:{write(line:string){operatorLogs.push(JSON.parse(line) as Row);}}}});
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request: FastifyRequest, body: string | Buffer, done: (error: Error | null, result?: unknown) => void) => {
    (request as typeof request & { rawBody?: Buffer }).rawBody = body as Buffer;
    try {
      done(null, JSON.parse((body as Buffer).toString('utf8')));
    } catch (error) {
      done(error as Error);
    }
  });
  await registerCallCommandRealtimeRoutes(app);
  await app.ready();
});

test('signed incoming call accepts once, replay is idempotent, conflict is fail-closed, and server tools hide destinations', async () => {
  const providerCall = openAiCallId('primary');
  const envelope = signedEnvelope({
    eventId: `evt_${PHONE_SEED}_primary`,
    openAiCallId: providerCall,
    internalCallId: primaryCallId,
  });
  const authorityFixture = await db.execute(sql`
    SELECT c.id,c.provider,c.direction,c.provider_call_sid,channel.id AS channel_id,profile.id AS profile_id
    FROM callcommand_calls c
    JOIN callcommand_channels channel ON channel.tenant_id=c.tenant_id AND channel.id=c.channel_id AND channel.deleted_at IS NULL
    JOIN callcommand_profiles profile ON profile.tenant_id=c.tenant_id AND profile.id=c.profile_id AND profile.deleted_at IS NULL
    JOIN modules module ON module.slug='callcommand-ai' AND module.status='live'
    JOIN tenant_modules tenant_module ON tenant_module.tenant_id=c.tenant_id
      AND tenant_module.module_id=module.id AND tenant_module.status='enabled'
    WHERE c.id=${primaryCallId} AND c.provider='twilio' AND c.direction='inbound'
  `);
  assert.equal(authorityFixture.rows.length, 1, JSON.stringify(authorityFixture.rows));
  const first = await injectSigned(envelope);
  assert.equal(first.statusCode, 200, `${first.body}; unwrapped=${JSON.stringify(unwrappedCalls)}; verified=${JSON.stringify(verifiedRoutes)}`);
  assert.deepEqual(first.json(), { ok: true, duplicate: false, providerActionConfirmed: true });
  assert.equal(accepted.length, 1);
  assert.equal(sidebands.length, 1);

  const replay = await injectSigned(envelope);
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().duplicate, true);
  assert.equal(accepted.length, 1, 'an exact replay must not accept the provider call twice');
  assert.equal(sidebands.length, 1, 'an exact replay must not create a second sideband');
  assert.deepEqual(greeted, [providerCall], 'the initial greeting is durably authorized once, not repeated on replay');

  const conflict = await injectSigned({ ...envelope, nonce: 'different-raw-payload' });
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.equal(conflict.json().code, 'CALLCOMMAND_REALTIME_WEBHOOK_CONFLICT');
  assert.equal(accepted.length, 1);

  const acceptedConfig = accepted[0].input;
  assert.match(acceptedConfig.instructions, /Realtime Route Works/);
  assert.match(acceptedConfig.instructions, /Warranty appointments require the appliance serial number/);
  assert.deepEqual(acceptedConfig.tools.map(tool => tool.name).sort(), ['end_call', 'send_email', 'transfer_call']);
  assert.deepEqual([...sidebands[0].allowedToolNames].sort(), ['end_call', 'send_email', 'transfer_call']);
  const clientVisibleConfiguration = JSON.stringify({ acceptedConfig, allowed: sidebands[0].allowedToolNames });
  assert.doesNotMatch(clientVisibleConfiguration, /private-client@example\.test|terminal-summary@example\.test/);
  assert.doesNotMatch(clientVisibleConfiguration, /\+15559876543/);
  assert.doesNotMatch(clientVisibleConfiguration, /"to"\s*:/);

  await sidebands[0].callbacks.onTranscript?.({
    openAiCallId: providerCall,
    itemId: 'item_caller_1',
    role: 'caller',
    transcript: 'My refrigerator is not cooling.',
  });
  await sidebands[0].callbacks.onTranscript?.({
    openAiCallId: providerCall,
    itemId: 'item_assistant_1',
    role: 'assistant',
    transcript: 'I can help gather the appliance serial number.',
  });
  await sidebands[0].callbacks.onUsage?.({
    openAiCallId: providerCall,
    source: 'response',
    responseId: 'resp_tenant_scoped_1',
    inputTokens: 1_000,
    outputTokens: 500,
    totalTokens: 1_500,
  });
  await sidebands[0].callbacks.onCallbackError?.({
    openAiCallId: providerCall,
    callback: 'onUsage',
    code: 'CALLCOMMAND_REALTIME_CALLBACK_FAILED',
  });
  await sidebands[0].callbacks.onUsage?.({
    openAiCallId: providerCall,
    source: 'response',
    responseId: 'resp_tenant_scoped_1',
    inputTokens: 1_000,
    outputTokens: 500,
    totalTokens: 1_500,
  });

  const persistedCall = (await db.execute(sql`
    SELECT tenant_id,transcript,ai_input_tokens,ai_output_tokens,ai_cost_minor,total_cost_minor,realtime_status
    FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND id=${primaryCallId}
  `)).rows[0] as Row;
  assert.equal(persistedCall.tenant_id, owner.currentTenantId);
  assert.match(String(persistedCall.transcript), /\[Caller\] My refrigerator is not cooling\./);
  assert.match(String(persistedCall.transcript), /\[Assistant\] I can help gather the appliance serial number\./);
  assert.equal(Number(persistedCall.ai_input_tokens), 1_000);
  assert.equal(Number(persistedCall.ai_output_tokens), 500);
  assert.equal(Number(persistedCall.ai_cost_minor), 2);
  assert.equal(Number(persistedCall.total_cost_minor), 2);
  assert.equal(persistedCall.realtime_status, 'connected');
  const callbackFailure = await db.execute(sql`
    SELECT safe_payload FROM callcommand_events
    WHERE tenant_id=${owner.currentTenantId} AND call_id=${primaryCallId}
      AND event_type='provider.openai_realtime.callback_failed'
    ORDER BY created_at DESC,id DESC LIMIT 1
  `);
  assert.deepEqual((callbackFailure.rows[0] as Row).safe_payload, {
    provider: 'openai',callback: 'onUsage',code: 'CALLCOMMAND_REALTIME_CALLBACK_FAILED',
  });

  const facts = await db.execute(sql`
    SELECT tenant_id,source,provider_event_id,call_id FROM callcommand_ingestion_events
    WHERE source IN ('openai_realtime','openai_realtime_transcript','openai_realtime_usage')
      AND call_id=${primaryCallId}
    ORDER BY source,provider_event_id
  `);
  assert.equal(facts.rows.length, 4, 'one incoming, two transcript, and one idempotent usage fact should persist');
  assert.ok(facts.rows.every(row => row.tenant_id === owner.currentTenantId && row.call_id === primaryCallId));
  assert.equal(facts.rows.filter(row => row.source === 'openai_realtime_usage').length, 1);

  assert.equal(closeCallCommandRealtimeSideband(primaryCallId), true);
  const foreignReplicaReplay=await injectSigned(envelope);
  assert.equal(foreignReplicaReplay.json().duplicate,true,'a missing process-local controller cannot steal a live database lease');
  await db.execute(sql`UPDATE callcommand_ingestion_events SET processing_lease_expires_at=NOW()-INTERVAL '1 second' WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${envelope.eventId}`);
  const recovered = await injectSigned(envelope);
  assert.equal(recovered.statusCode, 200, recovered.body);
  assert.deepEqual(recovered.json(), { ok: true, duplicate: false, providerActionConfirmed: true });
  assert.equal(accepted.length, 1, 'a process-recovery replay must reattach without repeating provider acceptance');
  assert.equal(sidebands.length, 2, 'a persisted accepted call must recover one missing sideband');
  assert.deepEqual(greeted, [providerCall], 'recovery must not repeat the durable initial greeting');
  assert.equal(closeCallCommandRealtimeSideband(primaryCallId), true);
});

test('inactive, provider-unready, and missing-lane calls are rejected before provider acceptance', async () => {
  const noLaneProviderCall = openAiCallId('no-lane');
  const noLane = await injectSigned(signedEnvelope({
    eventId: `evt_${PHONE_SEED}_no_lane`,
    openAiCallId: noLaneProviderCall,
    internalCallId: noLaneCallId,
  }));
  assert.equal(noLane.statusCode, 409, noLane.body);
  assert.equal(noLane.json().code, 'CALLCOMMAND_REALTIME_CAPACITY_UNAVAILABLE');
  assert.ok(rejected.some(entry => entry.openAiCallId === noLaneProviderCall && entry.statusCode === 486));

  const inactiveProviderCall = openAiCallId('inactive');
  const inactive = await injectSigned(signedEnvelope({
    eventId: `evt_${PHONE_SEED}_inactive`,
    openAiCallId: inactiveProviderCall,
    internalCallId: inactiveCallId,
  }));
  assert.equal(inactive.statusCode, 409, inactive.body);
  assert.equal(inactive.json().code, 'CALLCOMMAND_REALTIME_CONFIGURATION_INACTIVE');
  assert.ok(rejected.some(entry => entry.openAiCallId === inactiveProviderCall && entry.statusCode === 603));

  const unreadyProviderCall = openAiCallId('unready');
  const unready = await injectSigned(signedEnvelope({
    eventId: `evt_${PHONE_SEED}_unready`,
    openAiCallId: unreadyProviderCall,
    internalCallId: unreadyCallId,
  }));
  assert.equal(unready.statusCode, 409, unready.body);
  assert.equal(unready.json().code, 'CALLCOMMAND_REALTIME_CONFIGURATION_INACTIVE');
  assert.ok(rejected.some(entry => entry.openAiCallId === unreadyProviderCall && entry.statusCode === 603));

  assert.equal(accepted.length, 1, 'rejected calls must never reach the provider accept operation');
  const rejectedEvents = await db.execute(sql`
    SELECT source,status,error_code FROM callcommand_ingestion_events
    WHERE tenant_id=${owner.currentTenantId} AND call_id IN (${noLaneCallId},${inactiveCallId},${unreadyCallId})
  `);
  assert.equal(rejectedEvents.rows.length, 3, 'signed correctly correlated failures retain a bounded diagnostic');
  assert.ok(rejectedEvents.rows.every(row=>row.source==='openai_realtime_rejected' && row.status==='failed'));
  assert.ok(rejectedEvents.rows.some(row=>row.error_code==='CALLCOMMAND_REALTIME_CAPACITY_UNAVAILABLE'));
  const events=await db.execute(sql`SELECT safe_payload FROM callcommand_events WHERE tenant_id=${owner.currentTenantId} AND call_id IN (${noLaneCallId},${inactiveCallId},${unreadyCallId}) AND event_type='provider.openai_realtime.incoming_rejected'`);
  assert.equal(events.rows.length,3);
  assert.ok(events.rows.every(row=>Object.keys(row.safe_payload as Row).sort().join(',')==='code,providerStatus'));
});

test('stale claims recover without duplicate provider actions and sideband-open failure retains capacity for bounded recovery', async () => {
  const recoveredCallId = await createCall({ channelId: activeChannelId, marker: 'stale-processing', withLease: true });
  const recoveredProviderCall = openAiCallId('stale-processing');
  const recoveredEnvelope = signedEnvelope({
    eventId: `evt_${PHONE_SEED}_stale_processing`,
    openAiCallId: recoveredProviderCall,
    internalCallId: recoveredCallId,
  });
  await db.transaction(async tx => {
    await tx.execute(sql`
      UPDATE callcommand_calls SET openai_realtime_call_id=${recoveredProviderCall},realtime_status='connecting'
      WHERE tenant_id=${owner.currentTenantId} AND id=${recoveredCallId}
    `);
    await tx.execute(sql`
      INSERT INTO callcommand_ingestion_events(
        tenant_id,source,provider_event_id,payload_sha256,call_id,status,
        processing_owner,processing_lease_expires_at,attempts
      ) VALUES (
        ${owner.currentTenantId},'openai_realtime',${recoveredEnvelope.eventId},
        ${createHash('sha256').update(JSON.stringify(recoveredEnvelope)).digest('hex')},${recoveredCallId},'processing',
        'crashed-worker',NOW()-INTERVAL '1 minute',1
      )
    `);
  });
  const acceptedBeforeRecovery = accepted.length;
  const recovered = await injectSigned(recoveredEnvelope);
  assert.equal(recovered.statusCode, 200, recovered.body);
  assert.equal(accepted.length, acceptedBeforeRecovery + 1);
  const recoveredEvent = (await db.execute(sql`
    SELECT status,attempts,processing_owner,processing_lease_expires_at
    FROM callcommand_ingestion_events
    WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime'
      AND provider_event_id=${recoveredEnvelope.eventId}
  `)).rows[0] as Row;
  assert.equal(recoveredEvent.status, 'sideband_connected');
  assert.equal(Number(recoveredEvent.attempts), 2);
  assert.match(String(recoveredEvent.processing_owner),/^[0-9a-f-]{36}$/);
  assert.ok(new Date(recoveredEvent.processing_lease_expires_at).getTime()>Date.now());
  assert.equal(closeCallCommandRealtimeSideband(recoveredCallId), true);

  const failingCallId = await createCall({ channelId: activeChannelId, marker: 'socket-failure', withLease: true });
  const failingProviderCall = openAiCallId('socket-failure');
  sidebandOpenFailures.add(failingProviderCall);
  const failed = await injectSigned(signedEnvelope({
    eventId: `evt_${PHONE_SEED}_socket_failure`,
    openAiCallId: failingProviderCall,
    internalCallId: failingCallId,
  }));
  sidebandOpenFailures.delete(failingProviderCall);
  assert.equal(failed.statusCode, 503, failed.body);
  assert.equal(failed.json().providerActionConfirmed, false);
  assert.equal(hungUp.includes(failingProviderCall), false);
  const failedCall = (await db.execute(sql`
    SELECT status,realtime_status,realtime_error_code FROM callcommand_calls
    WHERE tenant_id=${owner.currentTenantId} AND id=${failingCallId}
  `)).rows[0] as Row;
  assert.notEqual(failedCall.status, 'failed');
  assert.equal(failedCall.realtime_status, 'connecting');
  assert.equal(failedCall.realtime_error_code, 'CALLCOMMAND_REALTIME_RECOVERY_OPEN_FAILED');
  const releasedLease = (await db.execute(sql`
    SELECT status FROM callcommand_lane_leases
    WHERE tenant_id=${owner.currentTenantId} AND call_id=${failingCallId}
  `)).rows[0] as Row;
  assert.equal(releasedLease.status, 'active');
});

test('disabled transcript policy exposes no persistence callback', async () => {
  await db.execute(sql`
    UPDATE callcommand_profiles SET transcription_policy='disabled'
    WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}
  `);
  const callId = await createCall({ channelId: activeChannelId, marker: 'transcript-disabled', withLease: true });
  const providerCall = openAiCallId('transcript-disabled');
  const response = await injectSigned(signedEnvelope({
    eventId: `evt_${PHONE_SEED}_transcript_disabled`,openAiCallId:providerCall,internalCallId:callId,
  }));
  assert.equal(response.statusCode,200,response.body);
  assert.equal(sidebands.at(-1)?.callbacks.onTranscript,undefined);
  assert.equal(closeCallCommandRealtimeSideband(callId),true);
  await db.execute(sql`
    UPDATE callcommand_profiles SET transcription_policy='consent_required'
    WHERE tenant_id=${owner.currentTenantId} AND id=${profileId}
  `);
});

test('concurrent repeated summary tools and call end enqueue exactly one durable summary before terminating', async () => {
  const callId=await createCall({channelId:activeChannelId,marker:'summary-end',withLease:true});
  const providerCall=openAiCallId('summary-end');
  const response=await injectSigned(signedEnvelope({eventId:`evt_${PHONE_SEED}_summary_end`,openAiCallId:providerCall,internalCallId:callId}));
  assert.equal(response.statusCode,200,response.body);
  const callbacks=sidebands.at(-1)!.callbacks;
  const summary='SYNTHETIC TEST: appliance support requested; arrange a callback.';
  const invoke=(name:string,id:string)=>callbacks.executeTool({openAiCallId:providerCall,toolCallId:id,name,arguments:{summary,...(name==='end_call'?{reason:'Caller agreed to finish'}:{})}}) as Promise<Row>;
  const results=await Promise.all([invoke('send_email','tool_summary_one'),invoke('send_email','tool_summary_two'),invoke('end_call','tool_finish_one')]);
  assert.ok(results.every(result=>result.ok));
  assert.equal(results[0].externalDelivery,false);
  assert.equal(results[0].receiptConfirmed,false);
  assert.deepEqual(results[0].outcomes,['queued']);
  const queued=await db.execute(sql`SELECT id,status,body,correlation_id,max_attempts FROM shared_outbox_messages WHERE tenant_id=${owner.currentTenantId} AND context_json->>'callId'=${callId}`);
  assert.equal(queued.rows.length,1);
  assert.equal(queued.rows[0].status,'pending');
  assert.match(String(queued.rows[0].body),/SYNTHETIC TEST/);
  assert.match(String(queued.rows[0].body),new RegExp(callId));
  assert.equal(queued.rows[0].correlation_id,`realtime:${callId}`);
  assert.equal(Number(queued.rows[0].max_attempts),5);
  const durable=(await db.execute(sql`SELECT c.status,c.summary,c.ended_at,lease.status AS lease_status FROM callcommand_calls c JOIN callcommand_lane_leases lease ON lease.tenant_id=c.tenant_id AND lease.call_id=c.id WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${callId}`)).rows[0];
  assert.equal(durable.status,'completed');assert.equal(durable.summary,summary);assert.ok(durable.ended_at);assert.equal(durable.lease_status,'released');
  assert.equal(hungUp.filter(id=>id===providerCall).length,1);
  await finalizeCallCommandRealtimeNotifications(callId);
  const afterFinalization=await db.execute(sql`SELECT id FROM shared_outbox_messages WHERE tenant_id=${owner.currentTenantId} AND context_json->>'callId'=${callId}`);
  assert.equal(afterFinalization.rows.length,1,'post-call finalization must share the same summary purpose');
  setOutboundAdapterResolverForTests(async () => ({status:{kind:'email',name:'synthetic-failure',state:'configured'},async send(){throw Object.assign(new Error('Synthetic email timeout'),{code:'EMAIL_PROVIDER_TIMEOUT'});}}));
  try {
    await processOutboxBatch({workerId:'callcommand-failure-test',limit:20});
    const retry=(await db.execute(sql`SELECT status,attempt_count,last_error_code FROM shared_outbox_messages WHERE id=${queued.rows[0].id} AND tenant_id=${owner.currentTenantId}`)).rows[0];
    assert.equal(retry.status,'retry');assert.equal(Number(retry.attempt_count),1);assert.equal(retry.last_error_code,'EMAIL_PROVIDER_TIMEOUT');
    await db.execute(sql`UPDATE shared_outbox_messages SET available_at=NOW() WHERE tenant_id=${owner.currentTenantId} AND id=${queued.rows[0].id}`);
    setOutboundAdapterResolverForTests(async () => ({status:{kind:'email',name:'synthetic-recovery',state:'test'},async send(input){return {providerMessageId:`test:${input.idempotencyKey}`,externalDelivery:false};}}));
    await processOutboxBatch({workerId:'callcommand-recovery-test',limit:20});
    const recorded=(await db.execute(sql`SELECT status,attempt_count FROM shared_outbox_messages WHERE id=${queued.rows[0].id} AND tenant_id=${owner.currentTenantId}`)).rows[0];
    assert.equal(recorded.status,'recorded');assert.equal(Number(recorded.attempt_count),2);
  } finally {setOutboundAdapterResolverForTests(null);}
  // The generic explicit tool retains its existing race/retry contract.
  // Managed post-call email is separate, does not expose a model tool, and
  // waits for authoritative carrier completion.
  const managedCall=await createCall({channelId:activeChannelId,marker:'terminal-line-email'});
  assert.equal(await queueCallCommandTerminalLineEmail({tenantId:owner.currentTenantId,callId:managedCall}),null);
  await db.execute(sql`UPDATE callcommand_calls SET status='completed',provider_outcome='completed',terminal_reconciled_at=NOW(),ended_at=NOW(),summary='PRIVATE-SYNTHETIC-CALLER-DETAIL'
    WHERE tenant_id=${owner.currentTenantId} AND id=${managedCall}`);
  const terminalResults=await Promise.all([queueCallCommandTerminalLineEmail({tenantId:owner.currentTenantId,callId:managedCall}),queueCallCommandTerminalLineEmail({tenantId:owner.currentTenantId,callId:managedCall})]);
  assert.equal(terminalResults.filter(result=>result?.duplicate===false).length,1);assert.equal(terminalResults.filter(result=>result?.duplicate===true).length,1);
  const managedMessages=await db.execute(sql`SELECT id,destination,body,status FROM shared_outbox_messages WHERE tenant_id=${owner.currentTenantId} AND context_json->>'callId'=${managedCall}`);
  assert.equal(managedMessages.rows.length,1);assert.equal(managedMessages.rows[0].destination,'terminal-summary@example.test');assert.equal(managedMessages.rows[0].status,'pending');
  assert.doesNotMatch(String(managedMessages.rows[0].body),/PRIVATE-SYNTHETIC-CALLER-DETAIL/);
  assert.ok(String(managedMessages.rows[0].body).includes('https://callcommand-ai.operatoros.net/calls/'+managedCall));
  setOutboundAdapterResolverForTests(async()=>({status:{kind:'email',name:'synthetic-terminal',state:'test'},async send(input){return {providerMessageId:'test:'+input.idempotencyKey,externalDelivery:false};}}));
  try{
    await processOutboxBatch({workerId:'callcommand-terminal-line-email-test',limit:20});
    const recorded=(await db.execute(sql`SELECT status,attempt_count FROM shared_outbox_messages WHERE tenant_id=${owner.currentTenantId} AND id=${managedMessages.rows[0].id}`)).rows[0];
    assert.equal(recorded.status,'recorded');assert.equal(Number(recorded.attempt_count),1);
  }finally{setOutboundAdapterResolverForTests(null);}
  closeCallCommandRealtimeSideband(callId);
});

test('published flow branch conditions cannot expose a denied notification action', async () => {
  const saved=(await db.execute(sql`SELECT graph_json FROM callcommand_flow_versions WHERE tenant_id=${owner.currentTenantId} AND flow_id=${flowId} AND version=1`)).rows[0].graph_json;
  const graph={start:'check',nodes:[{key:'check',type:'condition',config:{field:'intent',operator:'equals',value:'authorized-branch'},yes:'email',no:'end'},
    {key:'email',type:'action',config:{actionType:'email',destination:'denied-branch@example.test'},next:'end'},
    {key:'end',type:'route',config:{}}]};
  await db.execute(sql`UPDATE callcommand_flow_versions SET graph_json=${JSON.stringify(graph)}::jsonb WHERE tenant_id=${owner.currentTenantId} AND flow_id=${flowId} AND version=1`);
  await db.execute(sql`UPDATE callcommand_automation_rules SET enabled=FALSE WHERE tenant_id=${owner.currentTenantId} AND name='Server-owned email route'`);
  const callId=await createCall({channelId:activeChannelId,marker:'branch-denied',withLease:true});
  try {
    const response=await injectSigned(signedEnvelope({eventId:`evt_${PHONE_SEED}_branch_denied`,openAiCallId:openAiCallId('branch-denied'),internalCallId:callId}));
    assert.equal(response.statusCode,200,response.body);
    assert.ok(!sidebands.at(-1)!.allowedToolNames.includes('send_email'));
  } finally {
    await db.execute(sql`UPDATE callcommand_flow_versions SET graph_json=${JSON.stringify(saved)}::jsonb WHERE tenant_id=${owner.currentTenantId} AND flow_id=${flowId} AND version=1`);
    await db.execute(sql`UPDATE callcommand_automation_rules SET enabled=TRUE WHERE tenant_id=${owner.currentTenantId} AND name='Server-owned email route'`);
    closeCallCommandRealtimeSideband(callId);
  }
});

test('notification rejection does not prevent a polite end and is retained as a failed action', async () => {
  const callId=await createCall({channelId:activeChannelId,marker:'summary-rejected',withLease:true});
  const providerCall=openAiCallId('summary-rejected');
  await db.execute(sql`UPDATE callcommand_automation_rules SET actions_json='[{"actionType":"email","destination":"invalid"}]'::jsonb WHERE tenant_id=${owner.currentTenantId} AND name='Server-owned email route'`);
  try {
    const response=await injectSigned(signedEnvelope({eventId:`evt_${PHONE_SEED}_summary_rejected`,openAiCallId:providerCall,internalCallId:callId}));
    assert.equal(response.statusCode,200,response.body);
    const result=await sidebands.at(-1)!.callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_end_rejected',name:'end_call',arguments:{summary:'Synthetic incomplete intake',reason:'Caller agreed to end'}}) as Row;
    assert.equal(result.ok,true);assert.deepEqual(result.notification.outcomes,['failed']);assert.equal(result.notification.receiptConfirmed,false);
    assert.ok(hungUp.includes(providerCall));
    const failure=await db.execute(sql`SELECT error_code FROM callcommand_action_runs WHERE tenant_id=${owner.currentTenantId} AND call_id=${callId} AND action_type='email'`);
    assert.equal(failure.rows[0].error_code,'CALLCOMMAND_EMAIL_DESTINATION_INVALID');
  } finally {
    await db.execute(sql`UPDATE callcommand_automation_rules SET actions_json=${JSON.stringify([{actionType:'email',destination:'private-client@example.test'}])}::jsonb WHERE tenant_id=${owner.currentTenantId} AND name='Server-owned email route'`);
    closeCallCommandRealtimeSideband(callId);
  }
});

test('rule disable after connection denies notification, and a failed transfer leaves callback/end fallback', async () => {
  const callId=await createCall({channelId:activeChannelId,marker:'transfer-failed',withLease:true});
  const providerCall=openAiCallId('transfer-failed');
  const response=await injectSigned(signedEnvelope({eventId:`evt_${PHONE_SEED}_transfer_failed`,openAiCallId:providerCall,internalCallId:callId}));
  assert.equal(response.statusCode,200,response.body);
  const callbacks=sidebands.at(-1)!.callbacks;
  await db.execute(sql`UPDATE callcommand_automation_rules SET enabled=FALSE WHERE tenant_id=${owner.currentTenantId} AND name='Server-owned email route'`);
  try {
    await assert.rejects(callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_disabled_notification',name:'send_email',arguments:{summary:'Synthetic test'}}));
  } finally { await db.execute(sql`UPDATE callcommand_automation_rules SET enabled=TRUE WHERE tenant_id=${owner.currentTenantId} AND name='Server-owned email route'`); }
  transferFailures.add(providerCall);
  const failure=await callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_transfer_failed',name:'transfer_call',arguments:{target:'target_1',summary:'Synthetic callback request',reason:'Caller asked for a person'}}) as Row;
  assert.equal(failure.ok,false);assert.equal(failure.callerStillActive,true);assert.match(failure.fallback,/callback/);
  const result=await callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_end_after_failure',name:'end_call',arguments:{summary:'Synthetic callback request',reason:'Caller agreed to a callback'}}) as Row;
  assert.equal(result.ok,true);assert.ok(hungUp.includes(providerCall));
  closeCallCommandRealtimeSideband(callId);
});

test('provider-confirmed hangup followed by persistence failure remains outcome-unknown and cannot be resent', async () => {
  const callId=await createCall({channelId:activeChannelId,marker:'hangup-persist-failed',withLease:true});
  const providerCall=openAiCallId('hangup-persist-failed');
  const response=await injectSigned(signedEnvelope({eventId:`evt_${PHONE_SEED}_hangup_persist_failed`,openAiCallId:providerCall,internalCallId:callId}));
  assert.equal(response.statusCode,200,response.body);
  const callbacks=sidebands.at(-1)!.callbacks;
  const originalTransaction=db.transaction;
  let injectedFailure = false;
  db.transaction=(async (...args: Parameters<typeof db.transaction>)=>{
    if (!injectedFailure && hungUp.includes(providerCall)) {
      injectedFailure = true;
      throw new Error('Synthetic post-provider persistence failure');
    }
    return originalTransaction.apply(db, args);
  }) as typeof db.transaction;
  try {
    const result=await callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_hangup_persistence_failed',name:'end_call',arguments:{summary:'Synthetic callback captured',reason:'Caller agreed to finish'}}) as Row;
    assert.equal(injectedFailure,true);
    assert.equal(result.ok,false);assert.equal(result.providerActionConfirmed,true);assert.equal(result.outcomeUnknown,true);
  } finally {db.transaction=originalTransaction;}
  const duplicate=await callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_hangup_persistence_retry',name:'end_call',arguments:{summary:'Synthetic callback captured',reason:'Caller agreed to finish'}}) as Row;
  assert.equal(duplicate.duplicate,true);assert.equal(hungUp.filter(id=>id===providerCall).length,1);
  const saved=(await db.execute(sql`SELECT safe_result FROM callcommand_action_runs WHERE tenant_id=${owner.currentTenantId} AND call_id=${callId} AND action_type='end_call'`)).rows[0];
  assert.deepEqual(saved.safe_result,{providerActionConfirmed:true,outcomeUnknown:true});
  closeCallCommandRealtimeSideband(callId);
});

test('long call renews the same sideband owner beyond the initial thirty-second lease', async () => {
  const callId=await createCall({channelId:activeChannelId,marker:'long-heartbeat',withLease:true});
  const providerCall=openAiCallId('long-heartbeat');
  const eventId=`evt_${PHONE_SEED}_long_heartbeat`;
  const response=await injectSigned(signedEnvelope({eventId,openAiCallId:providerCall,internalCallId:callId}));
  assert.equal(response.statusCode,200,response.body);
  const initial=(await db.execute(sql`SELECT processing_owner,processing_lease_expires_at FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${eventId}`)).rows[0] as Row;
  await new Promise(resolve=>setTimeout(resolve,35_000));
  const renewed=(await db.execute(sql`SELECT processing_owner,processing_lease_expires_at FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${eventId}`)).rows[0] as Row;
  assert.equal(renewed.processing_owner,initial.processing_owner);
  assert.ok(new Date(initial.processing_lease_expires_at).getTime()<Date.now(),'the original owner lease has elapsed');
  assert.ok(new Date(renewed.processing_lease_expires_at).getTime()>Date.now(),'heartbeat retains current ownership');
  const result=await sidebands.at(-1)!.callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_long_call_end',name:'end_call',arguments:{summary:'Synthetic long-call request captured',reason:'Caller agreed to finish'}}) as Row;
  assert.equal(result.ok,true);
  closeCallCommandRealtimeSideband(callId);
});

test('sideband loss preserves capacity and reattaches without duplicate provider acceptance', async () => {
  const callId=await createCall({channelId:activeChannelId,marker:'sideband-loss',withLease:true});
  const providerCall=openAiCallId('sideband-loss');
  const eventId=`evt_${PHONE_SEED}_sideband_loss`;
  const envelope=signedEnvelope({eventId,openAiCallId:providerCall,internalCallId:callId});
  const response=await injectSigned(envelope);
  assert.equal(response.statusCode,200,response.body);
  const acceptedBefore=accepted.length;
  const callbacks=sidebands.at(-1)!.callbacks;
  await callbacks.onClosed?.({openAiCallId:providerCall,code:1006,clean:false});
  await callbacks.onClosed?.({openAiCallId:providerCall,code:1006,clean:false});
  assert.equal(hungUp.filter(id=>id===providerCall).length,0);
  const saved=(await db.execute(sql`SELECT c.realtime_status,c.realtime_error_code,lease.status AS lease_status FROM callcommand_calls c JOIN callcommand_lane_leases lease ON lease.tenant_id=c.tenant_id AND lease.call_id=c.id WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${callId}`)).rows[0];
  assert.equal(saved.realtime_status,'connecting');assert.equal(saved.lease_status,'active');
  assert.equal(saved.realtime_error_code,'CALLCOMMAND_REALTIME_SOCKET_CLOSED');
  const receipt=(await db.execute(sql`SELECT status,processing_lease_expires_at FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${eventId}`)).rows[0];
  assert.equal(receipt.status,'provider_confirmed');
  const remaining=new Date(receipt.processing_lease_expires_at).getTime()-Date.now();
  assert.ok(remaining>0 && remaining<=60_000,'recovery has a bounded future retry lease');
  const messages=await db.execute(sql`SELECT id FROM shared_outbox_messages WHERE tenant_id=${owner.currentTenantId} AND context_json->>'callId'=${callId}`);
  assert.equal(messages.rows.length,0,'local socket loss is not authoritative termination');
  await db.execute(sql`UPDATE callcommand_ingestion_events SET processing_lease_expires_at=NOW()-INTERVAL '1 second' WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${eventId}`);
  const recovered=await injectSigned(envelope);
  assert.equal(recovered.statusCode,200,recovered.body);
  assert.equal(accepted.length,acceptedBefore);
  assert.equal(hungUp.filter(id=>id===providerCall).length,0);
  assert.equal(closeCallCommandRealtimeSideband(callId),true);
});

test('expired owner stops tools and replay reattaches without accepting or letting the former controller hang up', async () => {
  const callId=await createCall({channelId:activeChannelId,marker:'owner-expiry',withLease:true});
  const providerCall=openAiCallId('owner-expiry');
  const eventId=`evt_${PHONE_SEED}_owner_expiry`;
  const envelope=signedEnvelope({eventId,openAiCallId:providerCall,internalCallId:callId});
  const acceptedBefore=accepted.length;
  assert.equal((await injectSigned(envelope)).statusCode,200);
  const previous=sidebands.at(-1)!.callbacks;
  const initialOwner=(await db.execute(sql`SELECT processing_owner FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${eventId}`)).rows[0].processing_owner;
  closeCallCommandRealtimeSideband(callId);
  await db.execute(sql`UPDATE callcommand_ingestion_events SET processing_lease_expires_at=NOW()-INTERVAL '1 second' WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${eventId}`);
  await assert.rejects(previous.executeTool({openAiCallId:providerCall,toolCallId:'tool_expired_owner',name:'send_email',arguments:{summary:'Synthetic stale operation'}}),{code:'CALLCOMMAND_REALTIME_OWNER_EXPIRED'});
  const recovered=await injectSigned(envelope);assert.equal(recovered.statusCode,200,recovered.body);
  assert.equal(recovered.json().duplicate,false);assert.equal(accepted.length,acceptedBefore+1);
  const nextOwner=(await db.execute(sql`SELECT processing_owner FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND source='openai_realtime' AND provider_event_id=${eventId}`)).rows[0].processing_owner;
  assert.notEqual(nextOwner,initialOwner);
  await previous.onClosed?.({openAiCallId:providerCall,code:1006,clean:false});
  assert.equal(hungUp.filter(id=>id===providerCall).length,0,'a stale callback cannot terminate the successor owner');
  const result=await sidebands.at(-1)!.callbacks.executeTool({openAiCallId:providerCall,toolCallId:'tool_recovered_owner_end',name:'end_call',arguments:{summary:'Synthetic recovered call captured',reason:'Caller agreed to finish'}}) as Row;
  assert.equal(result.ok,true);assert.equal(hungUp.filter(id=>id===providerCall).length,1);
  closeCallCommandRealtimeSideband(callId);
});

after(async () => {
  __setCallCommandRealtimeAdapterFactoryForTests(null);
  if (app) await app.close();
  if (owner) await cleanupTenant(owner.currentTenantId);
  if (owner) await db.delete(tenantModules).where(eq(tenantModules.tenantId, owner.currentTenantId));
  if (owner) await cleanupUser(owner.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
});


test('signed correlated OpenAI accept refusal records only safe provider status and never reports connected', async () => {
  const id=await createCall({channelId:activeChannelId,marker:'diagnostic-refusal',withLease:true});
  const provider=openAiCallId('diagnostic-refusal');
  const event=signedEnvelope({internalCallId:id,openAiCallId:provider,eventId:`evt_${PHONE_SEED}_diagnostic_refusal`});
  const beforeSideband=sidebands.length;
  acceptFailures.add(provider);
  try {
    const wrong=await injectSigned({...event,routeToken:'wrong-token'});
    assert.equal(wrong.statusCode,403);
    assert.equal((await db.execute(sql`SELECT id FROM callcommand_ingestion_events WHERE tenant_id=${owner.currentTenantId} AND call_id=${id}`)).rows.length,0);
    const failure=await injectSigned(event);
    assert.equal(failure.statusCode,409,failure.body);
    assert.equal(failure.json().code,'CALLCOMMAND_REALTIME_ACCEPT_FAILED');
    assert.equal(failure.json().providerActionConfirmed,false);
    assert.equal(sidebands.length,beforeSideband);
    const state=(await db.execute(sql`SELECT realtime_status,realtime_error_code,realtime_connected_at FROM callcommand_calls WHERE tenant_id=${owner.currentTenantId} AND id=${id}`)).rows[0];
    assert.equal(state.realtime_status,'failed');
    assert.equal(state.realtime_connected_at,null);
    const audit=(await db.execute(sql`SELECT safe_payload FROM callcommand_events WHERE tenant_id=${owner.currentTenantId} AND call_id=${id} AND event_type='provider.openai_realtime.incoming_rejected'`)).rows;
    assert.equal(audit.length,1);
    assert.deepEqual(audit[0].safe_payload,{code:'CALLCOMMAND_REALTIME_ACCEPT_FAILED',providerStatus:400});
    const operator=operatorLogs.filter(entry=>entry.callId===id && entry.msg==='CallCommand signed Realtime incoming rejected');
    assert.equal(operator.length,1);
    assert.deepEqual({providerRequestId:operator[0].providerRequestId,providerErrorType:operator[0].providerErrorType,
      providerErrorCode:operator[0].providerErrorCode,providerStatus:operator[0].providerStatus},
      {providerRequestId:providerDiagnosticRequestId,providerErrorType:'invalid_request_error',providerErrorCode:'model_not_found',providerStatus:400});
    for(const privateText of [providerDiagnosticRequestId,'model_not_found','PRIVATE-SYNTHETIC-BODY','PRIVATE-SYNTHETIC-PARAM']) {
      assert.doesNotMatch(failure.body,new RegExp(privateText));
      assert.doesNotMatch(JSON.stringify(audit),new RegExp(privateText));
    }
    assert.doesNotMatch(JSON.stringify(operator),/PRIVATE-SYNTHETIC-BODY|PRIVATE-SYNTHETIC-PARAM/);
    const replay=await injectSigned(event);
    assert.equal(replay.statusCode,200);
    assert.equal(replay.json().duplicate,true);
    assert.equal(accepted.filter(item=>item.openAiCallId===provider).length,1);
    assert.equal(sidebands.length,beforeSideband);
  }finally{acceptFailures.delete(provider);}
});
