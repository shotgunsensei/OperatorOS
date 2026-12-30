import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import {z} from 'zod';
import { db } from '../db.js';
import { archiveGeneralCallCommandRoute, archiveGeneralCallCommandCleanup, reviewGeneralCallCommandCleanup, withCallCommandRoutingLock } from '../lib/callcommand-routing-controls.js';
import { requireTenantAdmin, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { inspectCallCommandIngestionAuthority } from '../lib/callcommand-ingestion-authority.js';
import { maskPhone, normalizeE164, parseTwilioCallSid, phoneFingerprint } from '../lib/callcommand.js';
import {
  CALLCOMMAND_ACTION_TYPES,
  CALLCOMMAND_AFTER_HOURS,
  CALLCOMMAND_LIVE_BEHAVIORS,
  CALLCOMMAND_PRODUCT_MODES,
  CallCommandPhase35Error,
  analyzeTranscript,
  buildAfterHoursTwiml,
  buildCallPdf,
  buildIncomingTwiml,
  cleanText,
  createIngestionToken,
  decideReceptionistTurn,
  executeFlowGraph,
  hashValue,
  isWithinBusinessHours,
  legacyConsentPromptBehavior,
  legacyVoicemailSetupState,
  nextIntakeQuestion,
  normalizeIntakeSchema,
  parseIntakeAnswer,
  safeJsonObject,
  transcribeCallAudio,
  validateFlowGraph,
  xml,
} from '../lib/callcommand-phase35.js';
import {
  fetchTwilioRecording,
  fetchTwilioTranscription,
  getTelephonyInfo,
  redirectTwilioCall,
  startTwilioCallRecording,
} from '../lib/telephony.js';
import { verifyCallCommandTwilioSignature } from '../lib/callcommand-tenant-telephony.js';
import { buildOpenAiSipDialTwiml } from '../lib/callcommand-number-provider.js';
import {
  createCallCommandSipRouteToken,
  inspectCallCommandRealtimeReadiness,
} from '../lib/callcommand-realtime.js';
import { closeCallCommandRealtimeSideband } from '../lib/callcommand-realtime-session-registry.js';
import { recoverCallCommandExpiredFailedLane } from '../lib/callcommand-expired-lane-recovery.js';
import {
  acquireCallCommandLane,
  compileCallCommandInstructions,
  reconcileCallCommandTerminalUsage,
  releaseCallCommandLane,
} from '../lib/callcommand-capacity.js';
import { createAttachment } from '../lib/shared-attachments.js';
import { getOutboundProviderAdapter, getSharedProviderStatuses } from '../lib/shared-provider-adapters.js';
import {isManagedLineEmailAction,reviewedLineEmailForCall,sameLineEmailRecipient} from '../lib/callcommand-line-email-policy.js';
import {queueCallCommandTerminalLineEmailSafely,projectCallCommandEmailActions} from '../lib/callcommand-line-email.js';
import { enqueueOutboxMessage } from '../lib/shared-notification-outbox.js';
import { enqueueOutboundWebhook, listOutboundWebhookEndpoints } from '../lib/shared-outbound-webhooks.js';
import { validateCallCommandAutomationActions } from '../lib/callcommand-automation-policy.js';
import { appendActivityEvent, recordUsageEvent, summarizeUsage } from '../lib/shared-usage-activity.js';
import { publishConfiguredCallWorkflows } from '../lib/cross-module-data-fabric.js';
import {firstContactChannelEnabled} from '../lib/callcommand-first-contact.js';
import { evaluateSharedServiceWorkerReadiness } from '../lib/shared-service-worker.js';
import { safeFailureCode } from '../lib/shared-service-safety.js';

import {buildSecurityConfirmationTwiml} from '../lib/callcommand-security-confirmation.js';
import {beginSecurityConfirmation,answerSecurityConfirmation,securityUuid} from '../lib/callcommand-security-confirmation-service.js';
const MODULE_SLUG = 'callcommand-ai';
const base = '/v1/modules/callcommand-ai/product';
const reads = [requireTenantModuleAccess(MODULE_SLUG)];
const writes = [...reads, requireTenantModuleWriteAccess];
const admins = [...writes, requireTenantAdmin];
const CALLCOMMAND_PROFILE_MODES = new Set(['receptionist', 'intake', 'dispatcher']);
const CALLCOMMAND_PROFILE_VOICES = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar']);
const CALLCOMMAND_PROFILE_FALLBACKS = new Set(['voicemail', 'transfer', 'callback', 'end_call']);
type Row = Record<string, any>;
type Executor = Pick<typeof db, 'execute'>;
const securityCall=(r:Row)=>({id:String(r.id),tenant_id:String(r.tenant_id),channel_id:String(r.channel_id),provider_call_sid:String(r.provider_call_sid),phone_fingerprint:String(r.phone_fingerprint),status:String(r.status),direction:String(r.direction)});

const tenant = (request: FastifyRequest) => String((request as any).tenantContext.tenantId);
const actor = (request: FastifyRequest) => String((request as any).user.id);
const params = (request: FastifyRequest) => request.params as Row;

function body(request: FastifyRequest): Row {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) throw new CallCommandPhase35Error('A JSON object is required');
  const value = request.body as Row;
  for (const key of ['tenantId', 'tenant_id', 'userId', 'user_id', 'role', 'entitlement', 'plan']) {
    if (key in value) throw new CallCommandPhase35Error(`${key} is resolved from the trusted OperatorOS session`);
  }
  return value;
}

function id(request: FastifyRequest, key = 'id'): string {
  const value = String(params(request)[key] ?? '');
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)) throw new CallCommandPhase35Error(`${key} is invalid`);
  return value;
}

function optionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const result = String(value);
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(result)) throw new CallCommandPhase35Error(`${field} is invalid`);
  return result;
}

function camel(row: Row): Row {
  return Object.fromEntries(Object.entries(row)
    .filter(([key]) => !['tenant_id', 'phone_e164', 'phone_fingerprint', 'content', 'token_hash'].includes(key))
    .map(([key, value]) => [key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), value]));
}

function workspaceTransferTarget(row: Row, now: number): Row {
  const { challenge_status, challenge_fingerprint, challenge_expires_at, challenge_attempt_count, ...target } = row;
  // Exact saved external destination only. Never return provider references,
  // raw phone, challenge fingerprint or verification codes.
  let status = 'not_started';
  let expiresAt: string | null = null;
  let attemptsRemaining: number | null = null;
  if (target.kind !== 'external' || target.status !== 'active' || !target.phone_e164) status = 'not_applicable';
  else if (target.verified_at) status = 'verified';
  else if (challenge_status) {
    if (challenge_fingerprint !== phoneFingerprint(String(target.phone_e164))) status = 'destination_changed';
    else if (challenge_status === 'pending') {
      const deadline = new Date(challenge_expires_at).getTime();
      const count = Number(challenge_attempt_count);
      if (!Number.isFinite(deadline) || !Number.isInteger(count) || count < 0) status = 'unconfirmed';
      else if (deadline <= now) status = 'expired';
      else if (count >= 5) status = 'failed';
      else { status = 'pending'; expiresAt = new Date(deadline).toISOString(); attemptsRemaining = 5-count; }
    } else if (challenge_status === 'expired') status = 'expired';
    else if (challenge_status === 'failed') status = 'failed';
    else if (challenge_status === 'canceled') status = 'destination_changed';
    else status = 'unconfirmed'; // An approval row alone is not current target verification.
  }
  return { ...camel(target), phoneMasked: target.phone_e164 ? maskPhone(String(target.phone_e164)) : null,
    verification: { status, expiresAt, attemptsRemaining, smsDeliveryConfirmed: false } };
}

function fail(reply: FastifyReply, error: unknown) {
  const value = error as any;
  if (value instanceof CallCommandPhase35Error || (Number(value?.statusCode) >= 400 && Number(value?.statusCode) < 500)) {
    return reply.code(value.statusCode ?? 400).send({ error: value.message, code: value.code ?? 'CALLCOMMAND_REQUEST_FAILED' });
  }
  throw error;
}

async function moduleId(executor: Executor = db): Promise<string> {
  const result = await executor.execute(sql`SELECT id FROM modules WHERE slug=${MODULE_SLUG} LIMIT 1`);
  if (!result.rows[0]) throw Object.assign(new Error('CallCommand module registry is unavailable'), { code: 'CALLCOMMAND_MODULE_UNAVAILABLE' });
  return String((result.rows[0] as Row).id);
}

async function activity(request: FastifyRequest, eventType: string, objectType: string, objectId: string, summary: string, metadata: Row = {}) {
  return appendActivityEvent({ tenantId: tenant(request), moduleId: await moduleId(), actorUserId: actor(request), eventType, objectType, objectId, summary, metadata });
}

function canonicalWebhookUrl(request: FastifyRequest): string {
  const configured = process.env.TWILIO_PUBLIC_BASE_URL || process.env.APP_URL;
  return configured ? new URL(request.url, configured).toString() : `${request.protocol}://${request.headers.host}${request.url}`;
}

function formBody(request: FastifyRequest): Record<string, string> {
  const raw = (request.body ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => typeof value === 'string').map(([key, value]) => [key, String(value)]));
}

async function signedTwilio(request: FastifyRequest, exactCallId?: string, requireManagedCallAuthority=false): Promise<Record<string, string>> {
  const value = formBody(request);
  const signature = request.headers['x-twilio-signature'] as string | undefined;
  const callId = exactCallId ?? (String((request.query as Row | undefined)?.call_id ?? '') || null);
  if (!(await verifyCallCommandTwilioSignature({
    url: canonicalWebhookUrl(request),
    params: value,
    signature,
    callId,
    requireManagedCallAuthority,
  }))) {
    throw new CallCommandPhase35Error('Twilio signature verification failed', 'CALLCOMMAND_SIGNATURE_INVALID', 403);
  }
  return value;
}

function sendTwiml(reply: FastifyReply, content: string) {
  return reply.header('content-type', 'text/xml; charset=utf-8').send(content);
}

async function loadCall(tenantId: string, callId: string, executor: Executor = db): Promise<Row> {
  const result = await executor.execute(sql`SELECT * FROM callcommand_calls WHERE tenant_id=${tenantId} AND id=${callId} LIMIT 1`);
  if (!result.rows[0]) throw new CallCommandPhase35Error('Call was not found', 'CALLCOMMAND_CALL_NOT_FOUND', 404);
  return result.rows[0] as Row;
}

async function loadProviderCall(sid: string, callId?: string | null): Promise<Row | null> {
  const result = await db.execute(sql`SELECT * FROM callcommand_calls WHERE provider='twilio' AND provider_call_sid=${sid} AND (${callId ?? null}::text IS NULL OR id=${callId ?? null}) LIMIT 2`);
  return result.rows.length === 1 ? result.rows[0] as Row : null;
}

async function recordIngestion(input: { tenantId: string; source: string; eventId: string; payloadHash: string; callId?: string | null; status?: string }, executor: Executor = db) {
  const created = await executor.execute(sql`
    INSERT INTO callcommand_ingestion_events(tenant_id,source,provider_event_id,payload_sha256,call_id,status,processed_at)
    VALUES (${input.tenantId},${input.source},${input.eventId.slice(0, 200)},${input.payloadHash},${input.callId ?? null},${input.status ?? 'processed'},NOW())
    ON CONFLICT (tenant_id,source,provider_event_id) DO NOTHING RETURNING *
  `);
  if (created.rows[0]) return { duplicate: false, event: created.rows[0] as Row };
  const existing = await executor.execute(sql`
    SELECT * FROM callcommand_ingestion_events
    WHERE tenant_id=${input.tenantId} AND source=${input.source} AND provider_event_id=${input.eventId.slice(0, 200)}
    LIMIT 1
  `);
  const event = existing.rows[0] as Row | undefined;
  if (!event || String(event.payload_sha256) !== input.payloadHash
    || (input.callId && event.call_id && String(event.call_id) !== input.callId)) {
    throw new CallCommandPhase35Error(
      'Webhook replay payload conflicts with the original signed event',
      'CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT',
      409,
    );
  }
  return { duplicate: true, event };
}

function providerPayloadHash(value: Record<string, string>): string {
  return hashValue(JSON.stringify(Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))));
}

async function compiledCallInstructions(tenantId: string, profileId: string): Promise<string> {
  const [profileResult, knowledgeResult] = await Promise.all([
    db.execute(sql`SELECT * FROM callcommand_profiles WHERE tenant_id=${tenantId} AND id=${profileId} AND deleted_at IS NULL LIMIT 1`),
    db.execute(sql`
      SELECT knowledge_type,title,content,enabled,priority
      FROM callcommand_agent_knowledge
      WHERE tenant_id=${tenantId} AND profile_id=${profileId} AND enabled=TRUE AND deleted_at IS NULL
      ORDER BY priority,id LIMIT 50
    `),
  ]);
  const profile = profileResult.rows[0] as Row | undefined;
  if (!profile) throw new CallCommandPhase35Error('Receptionist profile was not found', 'CALLCOMMAND_PROFILE_NOT_FOUND', 404);
  return compileCallCommandInstructions({
    name: profile.name,
    businessName: profile.business_name,
    departmentName: profile.department_name,
    personality: profile.personality,
    agentPurpose: profile.agent_purpose,
    businessDescription: profile.business_description,
    greeting: profile.greeting,
    script: profile.script,
    primaryLanguage: profile.primary_language,
    additionalLanguages: profile.additional_languages,
    businessHours: profile.business_hours_config,
    holidaySchedule: profile.holiday_schedule,
    fallbackBehavior: profile.fallback_behavior,
    voicemailGreeting: profile.voicemail_greeting,
    afterHoursInstructions: profile.after_hours_instructions,
    dataPermissions: profile.data_permissions,
    recordingPolicy: profile.recording_policy,
    transcriptionPolicy: profile.transcription_policy,
    advancedPrompt: profile.advanced_prompt,
  }, knowledgeResult.rows.map(item => ({
    knowledgeType: (item as Row).knowledge_type,
    title: (item as Row).title,
    content: (item as Row).content,
    enabled: Boolean((item as Row).enabled),
    priority: Number((item as Row).priority),
  })), 3_000);
}

async function buildCapacityOverflowTwiml(tenantId: string, policy: string): Promise<{ policy: string; twiml: string }> {
  // Overflow has no admitted lane, recording authorization, or consent callback.
  // Never emit an orphaned recording. Keep the actual configured policy unchanged.
  if (policy === 'voicemail') return {policy:'voicemail-unavailable',twiml:'<?xml version="1.0" encoding="UTF-8"?><Response><Say>All live assistants are busy. Voicemail is not available right now. Please try again later.</Say><Hangup/></Response>'};
  if (policy === 'forward') {
    const target = await db.execute(sql`
      SELECT t.phone_e164
      FROM callcommand_tenant_runtime_settings s
      JOIN callcommand_transfer_targets t
        ON t.tenant_id=s.tenant_id AND t.id=s.overflow_forward_target_id
      WHERE s.tenant_id=${tenantId} AND s.overflow_policy='forward'
        AND t.kind='external' AND t.status='active' AND t.verified_at IS NOT NULL
        AND t.phone_e164 IS NOT NULL AND t.deleted_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM callcommand_channels ch WHERE ch.tenant_id=t.tenant_id
          AND ch.phone_e164=t.phone_e164 AND ch.deleted_at IS NULL AND ch.status<>'archived' AND ch.lifecycle_state<>'RELEASED')
      LIMIT 1
    `);
    const phone = String((target.rows[0] as Row | undefined)?.phone_e164 ?? '');
    if (phone) {
      return {
        policy,
        twiml: `<?xml version="1.0" encoding="UTF-8"?><Response><Say>All live assistants are busy. Please hold while your call is forwarded.</Say><Dial answerOnBridge="true">${xml(phone)}</Dial><Hangup/></Response>`,
      };
    }
  }
  if (policy === 'queue') {
    const queueName = `callcommand-${createHash('sha256').update(tenantId).digest('hex').slice(0, 16)}`;
    return {
      policy,
      twiml: `<?xml version="1.0" encoding="UTF-8"?><Response><Say>All live assistants are busy. Your call will be placed in the overflow queue.</Say><Enqueue>${queueName}</Enqueue><Say>No assistant became available. Please try again later.</Say><Hangup/></Response>`,
    };
  }
  return {
    policy: 'refuse',
    twiml: '<?xml version="1.0" encoding="UTF-8"?><Response><Say>All live assistants are busy. Please try again later.</Say><Hangup/></Response>',
  };
}

function providerSequence(value: unknown, current: number): number {
  if (value === undefined || value === null || value === '') return current + 1;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new CallCommandPhase35Error('Provider sequence is invalid', 'CALLCOMMAND_PROVIDER_SEQUENCE_INVALID', 400);
  }
  return parsed;
}

function providerEndedAt(value: unknown, minimum: Date): Date {
  const parsed = value ? new Date(String(value)) : new Date();
  return Number.isNaN(parsed.getTime()) || parsed < minimum ? new Date() : parsed;
}

function providerBillableSeconds(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 31_536_000 ? parsed : null;
}

function providerCostMinor(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(Math.abs(parsed) * 100)) : null;
}

export function isRealtimeCallEligible(configuration: Row, now = new Date()): boolean {
  if ((configuration.msp_unverified_call===true && configuration.msp_unverified_intake_verified!==true)
    || configuration.realtime_enabled !== true || !configuration.active_flow_id
    || configuration.profile_status !== 'active'
    || ((configuration.product_mode === 'msp' || configuration.routing_mode === 'msp')
      && ((configuration.msp_realtime_association_verified !== true && configuration.msp_unverified_intake_verified !== true) || configuration.realtime_billing_eligible !== true
        || configuration.lifecycle_state !== 'ACTIVE'))) return false;
  const open = isWithinBusinessHours(configuration.business_hours, now, String(configuration.timezone));
  return open
    ? ['ai_receptionist', 'ai_screen_then_transfer'].includes(String(configuration.live_behavior))
    : String(configuration.after_hours_behavior) === 'ai_intake';
}

function isProviderManagedCommercialLine(configuration: Row): boolean {
  return ['platform_provisioned', 'byon'].includes(String(configuration.acquisition_mode ?? 'manual'));
}

export function realtimeConsentRequired(configuration: Row): boolean {
  const recordingWillRun = configuration.recording_enabled === true && configuration.recording_policy !== 'disabled';
  return (recordingWillRun && (configuration.require_recording_consent === true
      || configuration.recording_policy === 'consent_required'))
    || configuration.transcription_policy === 'consent_required';
}

export function realtimeRecordingEnabled(configuration: Row): boolean {
  return configuration.recording_enabled === true && configuration.recording_policy !== 'disabled';
}

// Legacy recording requires explicit recognized persisted permission; unknown
// policy never authorizes audio. Voicemail also uses the existing recording
// processing callback, so never enable this path when transcription is disabled
// or required consent has not actually been captured for the exact call.
export function legacyRecordingPermitted(configuration: Row): boolean {
  return configuration.recording_enabled===true&&['consent_required','jurisdiction_policy'].includes(String(configuration.recording_policy));
}
export function legacyRecordingConsentRequired(configuration: Row): boolean {
  return legacyRecordingPermitted(configuration)&&(configuration.require_recording_consent!==false||configuration.recording_policy==='consent_required'||configuration.transcription_policy==='consent_required');
}
export function legacyVoicemailPermitted(configuration: Row,call:Row): boolean {
  const readiness=legacyVoicemailSetupState(configuration);
  return readiness==='ready'||readiness==='explicit-consent-required'&&typeof call.consent_id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(call.consent_id);
}

export async function buildRealtimeSipForCall(configuration: Row, call: Row, providerCallSid: string): Promise<string> {
  const realtimeReadiness = inspectCallCommandRealtimeReadiness();
  const configuredOrigin = String(process.env.TWILIO_PUBLIC_BASE_URL || process.env.APP_URL || '').trim();
  let publicOrigin: URL | null = null;
  try { publicOrigin = new URL(configuredOrigin); } catch { publicOrigin = null; }
  if (!realtimeReadiness.ready || !publicOrigin || publicOrigin.protocol !== 'https:'
    || publicOrigin.username || publicOrigin.password || publicOrigin.search || publicOrigin.hash) {
    throw new CallCommandPhase35Error(
      'OpenAI Realtime configuration is unavailable',
      'CALLCOMMAND_REALTIME_NOT_CONFIGURED',
      503,
    );
  }
  const routeToken = createCallCommandSipRouteToken({
    internalCallId:String(call.id),providerCallSid,routeSecret:String(process.env.CALLCOMMAND_SIP_ROUTE_SECRET),
  });
  const statusCallbackUrl = new URL(
    `/v1/modules/callcommand-ai/twilio/voice/status?call_id=${encodeURIComponent(String(call.id))}&sip_leg=1`,
    publicOrigin.origin,
  ).toString();
  return buildOpenAiSipDialTwiml({
    openAiProjectId:String(process.env.OPENAI_PROJECT_ID),callId:String(call.id),routeToken,
    timeoutSeconds:30,statusCallbackUrl,allowedWebhookOrigins:[publicOrigin.origin],
    dialActionUrl:new URL(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${encodeURIComponent(String(call.id))}&sip_result=1`,publicOrigin.origin).toString(),
    ...(configuration.msp_unverified_intake_verified === true ? {timeLimitSeconds:Number(configuration.msp_unverified_time_limit_seconds??300)} : {}),
    referUrl:new URL(`/v1/modules/callcommand-ai/twilio/voice/refer?call_id=${encodeURIComponent(String(call.id))}`,publicOrigin.origin).toString(),
  });
}

export async function markRealtimeSipPending(configuration: Row, call: Row): Promise<void> {
  await db.execute(sql`
    UPDATE callcommand_calls SET realtime_status='pending',realtime_error_code=NULL,updated_at=NOW()
    WHERE tenant_id=${configuration.tenant_id} AND id=${call.id}
  `);
  await db.execute(sql`
    UPDATE callcommand_live_sessions SET state='ringing',sequence=sequence+1,updated_at=NOW()
    WHERE tenant_id=${configuration.tenant_id} AND call_id=${call.id} AND ended_at IS NULL
  `);
}

async function failRealtimeSipSetup(configuration: Row, call: Row, code: string): Promise<void> {
  const safeCode = safeFailureCode(code, 'CALLCOMMAND_REALTIME_SETUP_FAILED').slice(0, 80);
  await db.execute(sql`
    UPDATE callcommand_calls SET status='failed',realtime_status='failed',
      realtime_error_code=${safeCode},error_code=${safeCode},completed_at=NOW(),ended_at=NOW(),updated_at=NOW()
    WHERE tenant_id=${configuration.tenant_id} AND id=${call.id}
  `);
  await db.execute(sql`
    UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),updated_at=NOW()
    WHERE tenant_id=${configuration.tenant_id} AND call_id=${call.id} AND ended_at IS NULL
  `);
  await db.execute(sql`
    UPDATE callcommand_tenant_runtime_settings SET realtime_health_status='unavailable',
      realtime_last_error_code=${safeCode},updated_at=NOW()
    WHERE tenant_id=${configuration.tenant_id}
  `);
  await releaseCallCommandLane({
    tenantId:String(configuration.tenant_id),callId:String(call.id),reason:'realtime_setup_failed',
  });
}

async function insertGeneratedObject(executor: Executor, table: 'ticket' | 'lead' | 'task', input: { tenantId: string; call: Row; actionRunId: string; title?: string; description?: string | null; assignedUserId?: string | null; priority?: string }) {
  if (table === 'ticket') return executor.execute(sql`
    INSERT INTO callcommand_tickets(tenant_id,call_id,title,description,priority,assigned_user_id,action_run_id)
    VALUES (${input.tenantId},${input.call.id},${input.title ?? input.call.summary ?? 'Call follow-up'},${input.description ?? input.call.intent ?? null},${input.priority ?? input.call.priority ?? 'medium'},${input.assignedUserId ?? null},${input.actionRunId})
    ON CONFLICT (tenant_id,action_run_id) WHERE action_run_id IS NOT NULL DO UPDATE SET updated_at=callcommand_tickets.updated_at RETURNING *
  `);
  if (table === 'lead') return executor.execute(sql`
    INSERT INTO callcommand_leads(tenant_id,call_id,name,company,phone_masked,notes,assigned_user_id,action_run_id)
    VALUES (${input.tenantId},${input.call.id},${input.call.customer_name ?? null},${input.call.company_name ?? null},${input.call.phone_masked ?? null},${input.description ?? input.call.summary ?? null},${input.assignedUserId ?? null},${input.actionRunId})
    ON CONFLICT (tenant_id,action_run_id) WHERE action_run_id IS NOT NULL DO UPDATE SET updated_at=callcommand_leads.updated_at RETURNING *
  `);
  return executor.execute(sql`
    INSERT INTO callcommand_tasks(tenant_id,call_id,title,description,priority,assigned_user_id,action_run_id)
    VALUES (${input.tenantId},${input.call.id},${input.title ?? input.call.action_items?.[0]?.title ?? 'Call follow-up'},${input.description ?? input.call.intent ?? null},${input.priority ?? input.call.priority ?? 'medium'},${input.assignedUserId ?? null},${input.actionRunId})
    ON CONFLICT (tenant_id,action_run_id) WHERE action_run_id IS NOT NULL DO UPDATE SET updated_at=callcommand_tasks.updated_at RETURNING *
  `);
}

function normalizeProfileFallback(value: unknown): string {
  const normalized = String(value ?? 'voicemail').trim().toLowerCase().replace(/[ -]+/g, '_');
  if (CALLCOMMAND_PROFILE_FALLBACKS.has(normalized)) return normalized;
  if (normalized.includes('transfer')) return 'transfer';
  if (normalized.includes('callback') || normalized.includes('call_back')) return 'callback';
  if (normalized.includes('end') || normalized.includes('hang')) return 'end_call';
  return 'voicemail';
}

function boundedProfileStrings(value: unknown, field: string, maximum = 20): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maximum) {
    throw new CallCommandPhase35Error(`${field} is invalid`, 'CALLCOMMAND_PROFILE_CONFIGURATION_INVALID');
  }
  return value.map(item => cleanText(item, field, 80)!).filter(Boolean);
}

async function tenantCallCustodian(tenantId: string, preferredUserId?: string | null): Promise<string> {
  const result = await db.execute(sql`
    SELECT tu.user_id
    FROM tenant_users tu
    JOIN users u ON u.id=tu.user_id AND u.status='active'
    WHERE tu.tenant_id=${tenantId}
      AND (${preferredUserId ?? null}::text IS NULL OR tu.user_id=${preferredUserId ?? null})
    ORDER BY CASE WHEN tu.role='owner' THEN 0 WHEN tu.role='admin' THEN 1 ELSE 2 END,tu.joined_at,tu.user_id
    LIMIT 1
  `);
  if (!result.rows[0] && preferredUserId) return tenantCallCustodian(tenantId, null);
  const userId = String((result.rows[0] as Row | undefined)?.user_id ?? '');
  if (!userId) throw new CallCommandPhase35Error('Tenant has no active call custodian','CALLCOMMAND_CALL_CUSTODIAN_MISSING',409);
  return userId;
}

export function callCommandAutomationRuleMatches(conditions: Row, call: Row): boolean {
  return Object.entries(conditions).every(([key, expected]) => {
    const actual = call[key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)] ?? call[key];
    return Array.isArray(expected) ? expected.map(String).includes(String(actual)) : String(actual ?? '') === String(expected ?? '');
  });
}

async function tenantMemberUserId(tenantId: string, value: unknown, field: string): Promise<string | null> {
  const candidate = optionalId(value, field);
  if (!candidate) return null;
  const membership = await db.execute(sql`
    SELECT user_id FROM tenant_users
    WHERE tenant_id=${tenantId} AND user_id=${candidate}
    LIMIT 1
  `);
  if (!membership.rows[0]) {
    // Do not reveal whether the global user exists.  CallCommand assignment
    // authority is the active tenant membership, never a browser-supplied UUID.
    throw new CallCommandPhase35Error('Assignment target was not found', 'CALLCOMMAND_ASSIGNMENT_TARGET_NOT_FOUND', 404);
  }
  return candidate;
}

export async function dispatchCallCommandActions(input: {
  tenantId: string;
  userId: string;
  call: Row;
  actions: Row[];
  ruleId?: string | null;
  correlationId?: string | null;
  idempotencyNamespace?: string | null;
  durableNotifications?: boolean;
  authorizeReservation?: (tx: import('../lib/callcommand-realtime-ownership.js').CallCommandRealtimeTransaction) => Promise<void>;
}) {
  const firstContact=await db.execute(sql`SELECT context.id FROM callcommand_msp_call_contexts context
    WHERE context.tenant_id=${input.tenantId} AND context.call_id=${input.call.id}
      AND (context.assurance_level='A0' OR EXISTS(SELECT 1 FROM callcommand_msp_call_events event WHERE event.tenant_id=context.tenant_id
        AND event.call_context_id=context.id AND event.event_type='unverified.voice.admitted')) LIMIT 1`);
  if(firstContact.rows[0] && (!input.durableNotifications || input.idempotencyNamespace!=='realtime-notification:send_email'
    || input.actions.some(action=>String(action.actionType??action.type)!=='email'))){
    throw new CallCommandPhase35Error('Unverified intake cannot dispatch generic actions','UNVERIFIED_AUTOMATION_NOT_ALLOWED',403);
  }
  const modId = await moduleId();
  const results: Row[] = [];
  for (let index = 0; index < input.actions.length; index += 1) {
    const action = input.actions[index] ?? {};
    if (action.enabled === false) continue;
    const actionType = String(action.actionType ?? action.type ?? '');
    if (!CALLCOMMAND_ACTION_TYPES.includes(actionType as any)) continue;
    const namespace = input.idempotencyNamespace
      ? `runtime:${hashValue(input.idempotencyNamespace).slice(0, 40)}`
      : input.ruleId ?? 'flow';
    const key = `${input.call.id}:${namespace}:${index}:${actionType}`;
    const reserve = (executor: Executor) => executor.execute(sql`
      INSERT INTO callcommand_action_runs(
        tenant_id,call_id,rule_id,action_type,status,idempotency_key,provider,
        safe_result,attempts,reservation_status,reserved_at,lease_expires_at
      ) VALUES (
        ${input.tenantId},${input.call.id},${input.ruleId ?? null},${actionType},
        'running',${key},'operatoros','{}'::jsonb,1,'claimed',NOW(),NOW()+INTERVAL '2 minutes'
      )
      ON CONFLICT (tenant_id,idempotency_key) DO NOTHING
      RETURNING *
    `);
    const reserved = input.authorizeReservation
      ? await db.transaction(async tx => { await input.authorizeReservation!(tx); return reserve(tx); })
      : await reserve(db);
    if (!reserved.rows[0]) {
      const existing = await db.execute(sql`
        UPDATE callcommand_action_runs SET status='failed',reservation_status='failed',
          safe_result='{"providerActionConfirmed":false,"outcomeUnknown":true}'::jsonb,
          error_code='CALLCOMMAND_ACTION_OUTCOME_UNKNOWN',lease_expires_at=NULL,completed_at=NOW(),updated_at=NOW()
        WHERE tenant_id=${input.tenantId} AND idempotency_key=${key}
          AND status='running' AND lease_expires_at IS NOT NULL AND lease_expires_at<=NOW()
        RETURNING *
      `);
      if (!existing.rows[0]) {
        const loaded = await db.execute(sql`
          SELECT * FROM callcommand_action_runs
          WHERE tenant_id=${input.tenantId} AND idempotency_key=${key} LIMIT 1
        `);
        if (loaded.rows[0]) results.push(camel(loaded.rows[0] as Row));
        continue;
      }
      if (existing.rows[0]) results.push(camel(existing.rows[0] as Row));
      continue;
    }
    const actionRunId = String((reserved.rows[0] as Row).id);
    let status = 'completed'; let provider: string | null = 'operatoros'; let reference: string | null = null; let safeResult: Row = {}; let errorCode: string | null = null;
    try {
      const assignedUserId = action.assignedUserId !== undefined
        ? await tenantMemberUserId(input.tenantId, action.assignedUserId, 'assignedUserId')
        : null;
      if (actionType === 'ticket' || actionType === 'lead' || actionType === 'task') {
        const created = await insertGeneratedObject(db, actionType, { tenantId: input.tenantId, call: input.call, actionRunId, title: action.title, description: action.description, assignedUserId, priority: action.priority });
        reference = String((created.rows[0] as Row).id); safeResult = { objectType: actionType, objectId: reference };
      } else if (actionType === 'assignment') {
        const assigned = await tenantMemberUserId(input.tenantId, action.userId, 'userId');
        await db.execute(sql`UPDATE callcommand_calls SET created_by_user_id=${assigned},updated_at=NOW() WHERE tenant_id=${input.tenantId} AND id=${input.call.id}`);
        safeResult = { assignedUserId: assigned };
      } else if (actionType === 'priority') {
        const priority = ['low', 'medium', 'high', 'urgent'].includes(String(action.priority)) ? String(action.priority) : 'medium';
        await db.execute(sql`UPDATE callcommand_calls SET priority=${priority},updated_at=NOW() WHERE tenant_id=${input.tenantId} AND id=${input.call.id}`);
        safeResult = { priority };
      } else if (actionType === 'email') {
        const destination = cleanText(action.destination, 'email destination', 320)!;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination)) {
          throw new CallCommandPhase35Error('Email destination is invalid', 'CALLCOMMAND_EMAIL_DESTINATION_INVALID');
        }
        const subject = String(action.subject ?? 'CallCommand follow-up').slice(0, 200);
        const body = String(action.body ?? input.call.summary ?? '').slice(0, 8_000);
        if (input.durableNotifications) {
          const queued = await enqueueOutboxMessage({tenantId:input.tenantId,moduleId:modId,
            requestedByUserId:input.userId,channel:'email',destination,subject,body,
            idempotencyKey:key,correlationId:input.correlationId,context:{callId:input.call.id},maxAttempts:5});
          provider = 'shared-notification-outbox'; reference = String(queued.message.id);
          status = queued.message.status === 'cancelled' ? 'failed' : 'queued';
          safeResult = {externalDelivery:false,receiptConfirmed:false,outboxMessageId:reference};
        } else {
          const adapter = await getOutboundProviderAdapter('email');
          const result = await adapter.send({destination,subject,body,idempotencyKey:key});
          provider = adapter.status.name; reference = result.providerMessageId; status = result.externalDelivery ? 'delivered' : 'test_recorded'; safeResult = { externalDelivery: result.externalDelivery };
        }
      } else if (actionType === 'webhook' || actionType === 'slack') {
        const endpointId = optionalId(action.endpointId, 'endpointId');
        if (!endpointId) throw new CallCommandPhase35Error(`${actionType} action requires endpointId`);
        const queued = await enqueueOutboundWebhook({ tenantId: input.tenantId, moduleId: modId, endpointId, eventType: actionType === 'slack' ? 'callcommand.slack' : 'callcommand.call.processed', payload: { callId: input.call.id, priority: input.call.priority, intent: input.call.intent, summary: String(input.call.summary ?? '').slice(0, 1_500) }, idempotencyKey: key, correlationId: input.correlationId });
        provider = 'shared-webhook'; reference = String((queued.delivery as Row).id); status = 'queued'; safeResult = { duplicate: queued.duplicate };
      }
    } catch (error) {
      status = 'failed'; errorCode = String((error as any)?.code ?? 'CALLCOMMAND_ACTION_FAILED').slice(0, 80); safeResult = { providerActionConfirmed: false };
    }
    const saved = await db.execute(sql`
      UPDATE callcommand_action_runs SET
        status=${status},provider=${provider},provider_reference=${reference},
        safe_result=${JSON.stringify(safeResult)}::jsonb,error_code=${errorCode},
        reservation_status=${status === 'failed' ? 'failed' : 'completed'},
        lease_expires_at=NULL,completed_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${input.tenantId} AND id=${actionRunId}
      RETURNING *
    `);
    results.push(camel(saved.rows[0] as Row));
  }
  return results;
}

async function processCall(input: { tenantId: string; userId: string; callId: string; transcript: string; mode: 'auto' | 'ai' | 'deterministic'; correlationId?: string | null }) {
  const original = await loadCall(input.tenantId, input.callId);
  // A0 first-contact calls never enter generic analysis/CRM/rules/flow/fabric automation, even after opt-out.
  const firstContact=await db.execute(sql`SELECT context.id FROM callcommand_msp_call_contexts context
    WHERE context.tenant_id=${input.tenantId} AND context.call_id=${input.callId}
      AND (context.assurance_level='A0' OR EXISTS(SELECT 1 FROM callcommand_msp_call_events event WHERE event.tenant_id=context.tenant_id
        AND event.call_context_id=context.id AND event.event_type='unverified.voice.admitted')) LIMIT 1`);
  if(firstContact.rows[0])return {call:camel(original),actions:[],flow:null,fabric:[],
    provenance:{provider:'none',model:null,mode:'unverified_manual_intake_only'}};
  const resolved = await analyzeTranscript(input.transcript, input.mode);
  const analysis = resolved.analysis;
  const updated = await db.transaction(async tx => {
    const result = await tx.execute(sql`
      UPDATE callcommand_calls SET transcript=${input.transcript},summary=${analysis.summary},customer_name=${analysis.customerName},company_name=${analysis.companyName},
        call_type=${analysis.callType},intent=${analysis.intent},priority=${analysis.priority},sentiment=${analysis.sentiment},key_points=${JSON.stringify(analysis.keyPoints)}::jsonb,
        entities=${JSON.stringify(analysis.entities)}::jsonb,suggested_tags=${JSON.stringify(analysis.suggestedTags)}::jsonb,action_items=${JSON.stringify(analysis.actionItems)}::jsonb,
        analysis_provider=${resolved.provider},analysis_model=${resolved.model},analysis_provenance=${JSON.stringify({ mode: resolved.provenance, fallbackReason: (resolved as any).fallbackReason ?? null })}::jsonb,
        analyzed_at=NOW(),status=CASE WHEN direction='inbound' THEN 'completed' ELSE status END,updated_at=NOW(),completed_at=COALESCE(completed_at,NOW())
      WHERE tenant_id=${input.tenantId} AND id=${input.callId} RETURNING *
    `);
    return result.rows[0] as Row;
  });
  // A manually reviewed native handoff already resolved the original
  // routing work. Preserve any later actual analysis and its normal usage
  // evidence, but do not automatically create or send duplicate follow-up.
  const priorReviewed=await db.execute(sql`SELECT id FROM callcommand_action_runs WHERE tenant_id=${input.tenantId} AND call_id=${input.callId}
    AND provider='operatoros' AND status='completed' AND reservation_status='completed' AND idempotency_key=call_id::text||':operator-reviewed-native-intake:v1'
    AND safe_result->>'operatorReviewedNativeIntake'='true' LIMIT 1`);
  if(priorReviewed.rows.length){
    const modId=await moduleId();await recordUsageEvent({tenantId:input.tenantId,moduleId:modId,userId:input.userId,operation:'call_analysis',units:1,unitKind:'call',idempotencyKey:`call-analysis:${input.callId}`,externalReference:input.callId,metadata:{provider:resolved.provider,provenance:resolved.provenance}});
    return {call:camel(updated),actions:[],flow:null,fabric:[],provenance:{provider:resolved.provider,model:resolved.model,mode:resolved.provenance}};
  }
  const rules = await db.execute(sql`SELECT * FROM callcommand_automation_rules WHERE tenant_id=${input.tenantId} AND enabled=TRUE AND deleted_at IS NULL ORDER BY priority,id`);
  const actionResults: Row[] = [];
  const channel=await db.execute(sql`SELECT active_flow_id,product_mode,routing_mode FROM callcommand_channels WHERE tenant_id=${input.tenantId} AND id=${original.channel_id} LIMIT 1`);
  const channelFacts=channel.rows[0] as Row|undefined,generalLine=channelFacts?.product_mode==='general'&&channelFacts.routing_mode!=='msp';
  const lineRecipient=generalLine?reviewedLineEmailForCall(rules.rows as Row[],String(original.channel_id),original.created_at):null;
  const postCallActions = (actions: Row[]) => actions.filter(action=>!sameLineEmailRecipient(action,lineRecipient)
    &&(!original.openai_realtime_call_id||!['email','slack','webhook'].includes(String(action.actionType??action.type))));
  for (const rule of rules.rows as Row[]) if (callCommandAutomationRuleMatches(rule.conditions_json as Row, updated)) actionResults.push(...await dispatchCallCommandActions({ tenantId: input.tenantId, userId: input.userId, call: updated, actions: postCallActions((rule.actions_json as Row[]).filter(action=>!generalLine||!isManagedLineEmailAction(rule,action))), ruleId: String(rule.id), correlationId: input.correlationId }));
  if (!rules.rows.length) {
    const fallbackAction = analysis.callType === 'sales' ? 'lead' : analysis.actionItems.length ? 'task' : 'ticket';
    actionResults.push(...await dispatchCallCommandActions({ tenantId: input.tenantId, userId: input.userId, call: updated, actions: [{ actionType: fallbackAction }], correlationId: input.correlationId }));
  }
  let flowResult: ReturnType<typeof executeFlowGraph> | null = null;

  if ((channel.rows[0] as Row | undefined)?.active_flow_id) {
    const flow = await db.execute(sql`SELECT f.*,v.graph_json FROM callcommand_flows f JOIN callcommand_flow_versions v ON v.tenant_id=f.tenant_id AND v.flow_id=f.id AND v.version=f.active_version WHERE f.tenant_id=${input.tenantId} AND f.id=${String((channel.rows[0] as Row).active_flow_id)} LIMIT 1`);
    if (flow.rows[0]) {
      const row = flow.rows[0] as Row;
      flowResult = executeFlowGraph(row.graph_json, updated);
      for (const trace of flowResult.traces) await db.execute(sql`
        INSERT INTO callcommand_flow_traces(tenant_id,call_id,flow_id,flow_version,sequence,node_key,node_type,outcome,safe_input,safe_output)
        VALUES (${input.tenantId},${input.callId},${row.id},${row.active_version},${trace.sequence},${trace.nodeKey},${trace.nodeType},${trace.outcome},${JSON.stringify(trace.safeInput)}::jsonb,${JSON.stringify(trace.safeOutput)}::jsonb)
        ON CONFLICT (tenant_id,call_id,flow_id,flow_version,sequence) DO NOTHING
      `);
      actionResults.push(...await dispatchCallCommandActions({ tenantId: input.tenantId, userId: input.userId, call: updated, actions: postCallActions(flowResult.actions), correlationId: input.correlationId }));
      await db.execute(sql`UPDATE callcommand_calls SET flow_id=${row.id},flow_version=${row.active_version} WHERE tenant_id=${input.tenantId} AND id=${input.callId}`);
    }
  }
  if (original.openai_realtime_call_id) {
    const {finalizeCallCommandRealtimeNotifications} = await import('./callcommand-realtime-routes.js');
    await finalizeCallCommandRealtimeNotifications(input.callId);
  }
  const modId = await moduleId();
  await recordUsageEvent({ tenantId: input.tenantId, moduleId: modId, userId: input.userId, operation: 'call_analysis', units: 1, unitKind: 'call', idempotencyKey: `call-analysis:${input.callId}`, externalReference: input.callId, metadata: { provider: resolved.provider, provenance: resolved.provenance } });
  // Cross-module routing is outbox-backed and intentionally cannot roll back
  // the analyzed call. Disabled/revoked destinations become observable fabric
  // failures while CallCommand remains authoritative for its call record.
  let fabric: Array<Record<string, unknown>>;
  try {
    fabric = await publishConfiguredCallWorkflows({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      callId: input.callId,
      correlationId: input.correlationId ?? `call-analysis:${input.callId}`,
    });
  } catch (error) {
    fabric = [{ queued: false, errorCode: safeFailureCode(error, 'FABRIC_RULE_QUEUE_FAILED') }];
  }
  return { call: camel(updated), actions: actionResults, flow: flowResult, fabric, provenance: { provider: resolved.provider, model: resolved.model, mode: resolved.provenance } };
}

// General live history is based on the retained exact line, not whether the
// line remains available for setup. Never admit an MSP or simulated call.
const generalHistoryScope=sql`c.provider='twilio' AND c.direction IN ('inbound','outbound') AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL
  AND EXISTS(SELECT 1 FROM callcommand_channels ch WHERE ch.tenant_id=c.tenant_id AND ch.id=c.channel_id AND ch.product_mode='general' AND ch.routing_mode<>'msp')
  AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id)`;
const signedTransferOutcome=sql`(SELECT CASE WHEN e.safe_payload->>'outcome' IN ('completed','busy','no-answer','failed','canceled','outside_schedule')
  THEN e.safe_payload->>'outcome' ELSE NULL END FROM callcommand_events e
  WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id
  AND e.event_type IN ('provider.twilio.transfer_result','provider.twilio.transfer_schedule_closed')
  AND e.safe_payload->>'humanConnectionConfirmed'='false'
  AND ((e.safe_payload->>'outcome'='completed' AND e.safe_payload->>'carrierConnectionConfirmed'='true') OR
    (e.safe_payload->>'outcome' IN ('busy','no-answer','failed','canceled','outside_schedule') AND e.safe_payload->>'carrierConnectionConfirmed'='false'))
  ORDER BY e.created_at DESC,e.id DESC LIMIT 1)`;
export async function registerCallCommandPhase35Routes(app: FastifyInstance) {
  app.get(`${base}/call-history`, {preHandler:reads}, async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const parsed=z.object({line:z.string().uuid().optional(),direction:z.enum(['inbound','outbound']).optional(),
      outcome:z.enum(['failed','completed','unfinished']).optional(),search:z.string().trim().max(100).optional(),after:z.string().uuid().optional(),
      from:z.string().datetime({precision:3}).optional(),before:z.string().datetime({precision:3}).optional(),association:z.string().uuid().optional(),associationRevision:z.coerce.number().int().min(1).max(2147483646).optional(),callerConfirmation:z.enum(['matched-current','guest','association-changed','pending','unconfirmed','not-recorded']).optional()}).strict().safeParse(request.query);
    if(!parsed.success||Boolean(parsed.data.association)!==Boolean(parsed.data.associationRevision)||parsed.data.association&&parsed.data.direction==='outbound'||parsed.data.from&&parsed.data.before&&Date.parse(parsed.data.before)<=Date.parse(parsed.data.from))return reply.code(400).send({error:'Invalid call history filters or time range.'});
    const q=parsed.data,tenantId=tenant(request);
    if(q.association){
      // A directory link is a special current-association read, not a free
      // text caller identity search or authority to retrieve historical PII.
      const authority=request as unknown as {tenantContext:{role:string;viaPlatformRole?:boolean};authTokenFingerprint?:string};
      if(authority.tenantContext.viaPlatformRole||!authority.authTokenFingerprint||!['owner','admin'].includes(authority.tenantContext.role))return reply.code(403).send({error:'An organization administrator must review the current caller association.'});
      const current=await db.execute(sql`SELECT id FROM module_workflow_items WHERE tenant_id=${tenantId} AND id=${q.association}
        AND module_slug='callcommand-security-confirmation-private' AND item_type='security_confirmation_association_v1' AND version=${q.associationRevision}
        AND status='active' AND deleted_at IS NULL LIMIT 1`);
      if(!current.rows.length)return reply.code(404).send({error:'Current caller association unavailable. Review the active caller directory again.'});
    }
    // Restrict the source to actual general-mode provider records before search and pagination.
    // The client receives just list fields; transcript, raw phone, provider SID and credentials are never selected.
    const result=await db.execute(sql`WITH facts AS (
      SELECT c.id,c.channel_id,c.created_at,c.direction,c.status,c.phone_masked,c.subject_name,left(c.summary,300) AS summary,
        c.realtime_status,c.realtime_connected_at,c.terminal_reconciled_at,c.provider_outcome,
        ${signedTransferOutcome} AS transfer_outcome,ch.name AS historical_line_name,(ch.deleted_at IS NOT NULL OR ch.status='archived') AS historical_line_retired,
        CASE WHEN c.direction<>'inbound' OR confirmation.records=0 THEN 'not-recorded'
          WHEN confirmation.records<>1 OR confirmation.bound IS NOT TRUE OR NOT EXISTS(
            SELECT 1 FROM callcommand_ingestion_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.source='twilio' AND e.provider_event_id=c.provider_call_sid||':incoming' AND e.status='processed') THEN 'unconfirmed'
          WHEN confirmation.outcome='guest' THEN 'guest'
          WHEN confirmation.outcome='pending' THEN 'pending'
          WHEN confirmation.outcome='code_matched' THEN CASE WHEN confirmation.current_match IS TRUE THEN 'matched-current' ELSE 'association-changed' END
          ELSE 'unconfirmed' END AS caller_confirmation
      FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS records,bool_and(s.status='recorded' AND s.data->>'channelId'=c.channel_id AND s.data->>'providerSid'=c.provider_call_sid) AS bound,
          max(s.data->>'outcome') AS outcome,bool_and(EXISTS(SELECT 1 FROM module_workflow_items a WHERE a.tenant_id=s.tenant_id
            AND a.module_slug='callcommand-security-confirmation-private' AND a.item_type='security_confirmation_association_v1'
            AND a.id=s.data->>'associationId' AND a.version::text=s.data->>'associationVersion' AND a.status='active' AND a.deleted_at IS NULL
            AND NULLIF(btrim(a.data->>'name'),'') IS NOT NULL AND NULLIF(btrim(a.data->>'company'),'') IS NOT NULL AND (a.data->>'email') ~ '^[^[:space:]<>@,;]+@[^[:space:]<>@,;]+[.][^[:space:]<>@,;]+$')) AS current_match
        FROM module_workflow_items s WHERE s.tenant_id=c.tenant_id AND s.module_slug='callcommand-security-confirmation-private'
          AND s.item_type='security_confirmation_session_v1' AND s.deleted_at IS NULL AND s.data->>'callId'=c.id AND c.direction='inbound'
      ) confirmation ON TRUE
      WHERE c.tenant_id=${tenantId} AND ${generalHistoryScope}
      AND (${q.line??null}::varchar IS NULL OR c.channel_id=${q.line??null})
      AND (${q.direction??null}::text IS NULL OR c.direction=${q.direction??null})
      AND (${q.from??null}::timestamptz IS NULL OR c.created_at >= (${q.from??null}::timestamptz AT TIME ZONE 'UTC'))
      AND (${q.before??null}::timestamptz IS NULL OR c.created_at < (${q.before??null}::timestamptz AT TIME ZONE 'UTC'))
      ${q.association?sql`AND c.direction='inbound' AND EXISTS(
        SELECT 1 FROM module_workflow_items s JOIN module_workflow_items a ON a.tenant_id=s.tenant_id AND a.id=s.data->>'associationId'
          AND a.module_slug='callcommand-security-confirmation-private' AND a.item_type='security_confirmation_association_v1' AND a.status='active' AND a.deleted_at IS NULL
          AND a.version::text=s.data->>'associationVersion'
        WHERE s.tenant_id=c.tenant_id AND s.module_slug='callcommand-security-confirmation-private' AND s.item_type='security_confirmation_session_v1'
          AND s.status='recorded' AND s.deleted_at IS NULL AND s.data->>'callId'=c.id AND s.data->>'channelId'=c.channel_id AND s.data->>'providerSid'=c.provider_call_sid
          AND s.data->>'outcome'='code_matched' AND a.id=${q.association} AND a.version=${q.associationRevision}
          AND EXISTS(SELECT 1 FROM callcommand_ingestion_events e WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.source='twilio' AND e.provider_event_id=c.provider_call_sid||':incoming' AND e.status='processed')
          AND (SELECT count(*) FROM module_workflow_items other WHERE other.tenant_id=s.tenant_id AND other.module_slug='callcommand-security-confirmation-private'
            AND other.item_type='security_confirmation_session_v1' AND other.deleted_at IS NULL AND other.data->>'callId'=c.id)=1
      )`:sql``}
    ), eligible AS (
      SELECT * FROM facts WHERE
      (${q.outcome??null}::text IS NULL OR CASE ${q.outcome??null}::text WHEN 'failed' THEN status IN ('failed','blocked','canceled') OR realtime_status='failed'
          OR (terminal_reconciled_at IS NOT NULL AND provider_outcome IN ('failed','busy','no_answer','canceled','refused'))
          OR transfer_outcome IN ('busy','no-answer','failed','canceled','outside_schedule')
          WHEN 'completed' THEN status='completed' WHEN 'unfinished' THEN status IN ('queued','ringing','in_progress','pending','answered','connected') ELSE FALSE END)
      AND (${q.callerConfirmation??null}::text IS NULL OR caller_confirmation=${q.callerConfirmation??null})
      AND (${q.search??''}='' OR strpos(lower(concat_ws(' ',subject_name,phone_masked,summary,status,realtime_status,transfer_outcome,historical_line_name)),lower(${q.search??''}))>0)
    ), anchor AS (SELECT created_at,id FROM eligible WHERE id=${q.after??null}), page AS (
      SELECT * FROM eligible WHERE (${q.after??null}::varchar IS NULL OR (created_at,id)<(SELECT created_at,id FROM anchor))
      ORDER BY created_at DESC,id DESC LIMIT 51)
    SELECT * FROM page ORDER BY created_at DESC,id DESC`);
    const page=result.rows.slice(0,50).map(row=>camel(row as Row));
    return {calls:page,nextCursor:result.rows.length>50?page.at(-1)?.id??null:null,...(q.association?{associationScope:{id:q.association,revision:q.associationRevision}}:{})};
  });
  app.get(`${base}/workspace`, { preHandler: reads }, async request => {
    const tenantId = tenant(request); const modId = await moduleId();
    // Customer history must filter native provider-backed inbound and outbound records before
    // the bounded list, not hide simulations after they displace real calls.
    const liveHistory=(request.query as {history?:string})?.history==='live';
    const linkedScope=liveHistory?sql`AND (call_id IS NULL OR call_id IN (SELECT c.id FROM callcommand_calls c WHERE c.tenant_id=${tenantId} AND ${generalHistoryScope}))`:sql``;
    const [channels, profiles, targets, flows, rules, calls, tickets, leads, tasks, sessions, actionRuns, activityRows, usage, telephony, providers, endpoints] = await Promise.all([
      db.execute(sql`SELECT ch.*,COALESCE(policy.any_enabled,false) AS caller_confirmation_enabled,
        f.active_version AS routing_flow_version,
        CASE WHEN ch.product_mode<>'general' OR ch.routing_mode='msp' THEN NULL
          WHEN f.id IS NULL THEN 'no-published-flow'
          WHEN preference.records=0 THEN 'unconfigured'
          WHEN preference.records<>1 OR NOT preference.recorded THEN 'review-required'
          WHEN preference.destination NOT IN ('none','techdeck','tradeflowkit','pulsedesk','email','webhook') OR preference.destination IS NULL THEN 'review-required'
          WHEN preference.destination='none' THEN 'manual' ELSE 'saved-preference' END AS ticket_preference_state,
        CASE WHEN ch.product_mode='general' AND ch.routing_mode<>'msp' AND preference.records=1 AND preference.recorded
          AND preference.destination IN ('none','techdeck','tradeflowkit','pulsedesk','email','webhook')
          THEN preference.destination ELSE NULL END AS ticket_preference,
        CASE WHEN ch.product_mode<>'general' OR ch.routing_mode='msp' THEN NULL WHEN policy.records=0 THEN 'not-configured'
          WHEN policy.records<>1 OR NOT policy.recorded OR NOT policy.valid_enabled THEN 'review-required'
          WHEN policy.any_enabled IS FALSE THEN 'disabled'
          WHEN f.id IS NULL OR policy.flow_id IS DISTINCT FROM f.id OR policy.flow_version IS DISTINCT FROM f.active_version::text THEN 'workflow-changed'
          WHEN NOT EXISTS (SELECT 1 FROM module_workflow_items a WHERE a.tenant_id=ch.tenant_id AND a.module_slug='callcommand-security-confirmation-private'
            AND a.item_type='security_confirmation_association_v1' AND a.status='active' AND a.deleted_at IS NULL)
          THEN 'enabled-no-active-codes' ELSE 'enabled' END AS caller_confirmation_state
        FROM callcommand_channels ch
        LEFT JOIN callcommand_flows f ON f.tenant_id=ch.tenant_id AND f.id=ch.active_flow_id AND ch.product_mode='general' AND ch.routing_mode<>'msp'
          AND f.product_mode='general' AND f.status='active' AND f.deleted_at IS NULL AND f.active_version>0
          AND EXISTS(SELECT 1 FROM callcommand_flow_versions fv WHERE fv.tenant_id=f.tenant_id AND fv.flow_id=f.id AND fv.version=f.active_version)
        LEFT JOIN LATERAL (SELECT count(*)::int AS records,bool_and(i.status='recorded') AS recorded,max(i.data->>'destination') AS destination
          FROM module_workflow_items i WHERE i.tenant_id=ch.tenant_id AND i.module_slug='callcommand-ticket-routing-private' AND i.item_type='ticket_route_v1'
          AND i.deleted_at IS NULL AND i.data->>'flowId'=f.id AND i.data->>'flowVersion'=f.active_version::text) preference ON TRUE
        LEFT JOIN LATERAL (SELECT count(*)::int AS records,bool_and(i.status='recorded') AS recorded,
          bool_or(i.data->>'enabled'='true') AS any_enabled,bool_and((jsonb_typeof(i.data->'enabled')='boolean') IS TRUE) AS valid_enabled,max(i.data->>'flowId') AS flow_id,max(i.data->>'flowVersion') AS flow_version
          FROM module_workflow_items i WHERE ch.product_mode='general' AND ch.routing_mode<>'msp' AND i.tenant_id=ch.tenant_id
          AND i.module_slug='callcommand-security-confirmation-private' AND i.item_type='security_confirmation_config_v1'
          AND i.deleted_at IS NULL AND i.data->>'channelId'=ch.id) policy ON TRUE
        WHERE ch.tenant_id=${tenantId} AND ch.deleted_at IS NULL ORDER BY ch.updated_at DESC`),
      db.execute(sql`SELECT * FROM callcommand_profiles WHERE tenant_id=${tenantId} AND deleted_at IS NULL ORDER BY updated_at DESC`),
      db.execute(sql`SELECT t.*,v.status AS challenge_status,v.destination_fingerprint AS challenge_fingerprint,
        v.expires_at AS challenge_expires_at,v.attempt_count AS challenge_attempt_count
        FROM callcommand_transfer_targets t LEFT JOIN LATERAL (
          SELECT status,destination_fingerprint,expires_at,attempt_count FROM callcommand_transfer_verifications
          WHERE tenant_id=t.tenant_id AND transfer_target_id=t.id ORDER BY created_at DESC,id DESC LIMIT 1
        ) v ON TRUE WHERE t.tenant_id=${tenantId} AND t.deleted_at IS NULL ORDER BY t.priority,t.label`),
      db.execute(sql`SELECT * FROM callcommand_flows WHERE tenant_id=${tenantId} AND deleted_at IS NULL ORDER BY updated_at DESC`),
      db.execute(sql`SELECT * FROM callcommand_automation_rules WHERE tenant_id=${tenantId} AND deleted_at IS NULL ORDER BY priority,id`),
      liveHistory?db.execute(sql`SELECT c.*,TRUE AS general_history_verified,${signedTransferOutcome} AS transfer_outcome FROM callcommand_calls c WHERE c.tenant_id=${tenantId} AND ${generalHistoryScope} ORDER BY c.created_at DESC,c.id DESC LIMIT 100`):db.execute(sql`SELECT * FROM callcommand_calls WHERE tenant_id=${tenantId} ORDER BY created_at DESC,id DESC LIMIT 100`),
      db.execute(sql`SELECT * FROM callcommand_tickets WHERE tenant_id=${tenantId} ${linkedScope} ORDER BY updated_at DESC LIMIT 100`),
      db.execute(sql`SELECT * FROM callcommand_leads WHERE tenant_id=${tenantId} ${linkedScope} ORDER BY updated_at DESC LIMIT 100`),
      db.execute(sql`SELECT * FROM callcommand_tasks WHERE tenant_id=${tenantId} ${linkedScope} ORDER BY updated_at DESC LIMIT 100`),
      db.execute(sql`SELECT * FROM callcommand_live_sessions WHERE tenant_id=${tenantId} ${linkedScope} ORDER BY updated_at DESC LIMIT 100`),
      db.execute(sql`SELECT * FROM callcommand_action_runs WHERE tenant_id=${tenantId} ${linkedScope} ORDER BY created_at DESC LIMIT 100`),
      db.execute(sql`SELECT event_type,object_type,object_id,summary,metadata_json,created_at FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${modId} ORDER BY created_at DESC LIMIT 100`),
      summarizeUsage({ tenantId, moduleId: modId, since: new Date(Date.now() - 31 * 86_400_000) }),
      getTelephonyInfo(), getSharedProviderStatuses(), listOutboundWebhookEndpoints({ tenantId, moduleId: modId }),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    const analytics = await db.execute(sql`
      SELECT count(*)::int total_calls,count(*) FILTER (WHERE created_at::date=${today}::date)::int calls_today,
        count(*) FILTER (WHERE status='completed')::int completed_calls,count(*) FILTER (WHERE priority IN ('high','urgent'))::int high_priority_calls,
        COALESCE(avg(duration_seconds),0)::int average_duration_seconds FROM callcommand_calls c WHERE c.tenant_id=${tenantId} ${liveHistory?sql`AND ${generalHistoryScope}`:sql``}
    `);
    return {
      source: { commit: 'd49434e1d641d62cc141591c7208539a7afbf11e', contract: 'phase-35-complete-telephony-v1' },
      channels: channels.rows.map(row => camel(row as Row)), profiles: profiles.rows.map(row => camel(row as Row)), targets: targets.rows.map(row => workspaceTransferTarget(row as Row, Date.now())),
      flows: flows.rows.map(row => camel(row as Row)), rules: rules.rows.map(row => camel(row as Row)), calls: calls.rows.map(row => camel(row as Row)),
      tickets: tickets.rows.map(row => camel(row as Row)), leads: leads.rows.map(row => camel(row as Row)), tasks: tasks.rows.map(row => camel(row as Row)),
      sessions: sessions.rows.map(row => camel(row as Row)), actionRuns: (await projectCallCommandEmailActions({tenantId,moduleId:modId,rows:actionRuns.rows as Row[]})).map(row=>camel(row)), activity: activityRows.rows.map(row => camel(row as Row)),
      analytics: camel(analytics.rows[0] as Row), usage, providers: { telephony, shared: providers, notificationWorker:evaluateSharedServiceWorkerReadiness(), webhookEndpoints: endpoints.map(row => camel(row as Row)) },
      routeContract: ['/dashboard','/calls','/calls/new','/integrations','/automation-rules','/switchboard','/setup/telephony','/channels','/flows','/simulate','/simulate/live-call','/receptionist-profiles','/transfer-targets','/tickets','/leads','/tasks','/billing','/settings'],
    };
  });

  app.post(`${base}/channels`, { preHandler: admins }, async (request, reply) => {
    try {
      const value = body(request); const behavior = String(value.liveBehavior ?? 'ai_receptionist'); const after = String(value.afterHoursBehavior ?? 'voicemail'); const mode = String(value.productMode ?? 'general');
      if (!CALLCOMMAND_LIVE_BEHAVIORS.includes(behavior as any)) throw new CallCommandPhase35Error('liveBehavior is invalid');
      if (!CALLCOMMAND_AFTER_HOURS.includes(after as any)) throw new CallCommandPhase35Error('afterHoursBehavior is invalid');
      if (!CALLCOMMAND_PRODUCT_MODES.includes(mode as any)) throw new CallCommandPhase35Error('productMode is invalid');
      const timezone = cleanText(value.timezone ?? 'UTC', 'timezone', 80)!; try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw new CallCommandPhase35Error('timezone must be an IANA time zone'); }
      const businessHours = safeJsonObject(value.businessHours ?? { always: true }, 'businessHours'); isWithinBusinessHours(businessHours, new Date(), timezone);
      const phone = normalizeE164(value.phone ?? value.phoneE164); const forward = value.forwardPhone ? normalizeE164(value.forwardPhone, 'forwardPhone') : null;
      if ((behavior === 'forward_only' || after === 'forward') && !forward) throw new CallCommandPhase35Error('forwardPhone is required for forwarding behavior');
      const profileId=optionalId(value.profileId,'profileId');
      const created = await withCallCommandRoutingLock(tenant(request), async tx => {
        if (profileId) {
          const profile = await tx.execute(sql`SELECT id FROM callcommand_profiles WHERE tenant_id=${tenant(request)} AND id=${profileId} AND product_mode=${mode} AND status='active' AND deleted_at IS NULL LIMIT 1`);
          if (!profile.rows[0]) throw new CallCommandPhase35Error('The selected receptionist is not available for this channel', 'CALLCOMMAND_CHANNEL_PROFILE_MODE_MISMATCH', 409);
        }
        return tx.execute(sql`
        INSERT INTO callcommand_channels(tenant_id,created_by_user_id,name,phone_e164,timezone,consent_script,recording_enabled,status,business_hours,live_behavior,after_hours_behavior,forward_phone_e164,require_recording_consent,provider_status,profile_id,product_mode)
        VALUES (${tenant(request)},${actor(request)},${cleanText(value.name,'name',120)},${phone},${timezone},${cleanText(value.consentScript ?? 'This call may be recorded and processed for service.','consentScript',1000)},${value.recordingEnabled === true},'active',${JSON.stringify(businessHours)}::jsonb,${behavior},${after},${forward},${value.requireRecordingConsent !== false},'unavailable',${profileId},${mode}) RETURNING *
      `);
      });
      await activity(request, 'callcommand.channel.created', 'channel', String((created.rows[0] as Row).id), 'Created a live call channel');
      return reply.code(201).send({ channel: camel(created.rows[0] as Row) });
    } catch (error) { return fail(reply, error); }
  });

  app.patch(`${base}/channels/:id`, { preHandler: admins }, async (request, reply) => {
    try {
      const value = body(request);
      const updated = await withCallCommandRoutingLock(tenant(request), async tx => {
      const existing = await tx.execute(sql`SELECT * FROM callcommand_channels WHERE tenant_id=${tenant(request)} AND id=${id(request)} AND deleted_at IS NULL FOR UPDATE`);
      if (!existing.rows[0]) throw new CallCommandPhase35Error('Channel was not found', 'CALLCOMMAND_CHANNEL_NOT_FOUND', 404);
      const row = existing.rows[0] as Row;
      if (value.expectedVersion!==undefined && value.expectedVersion!==Number(row.version)) throw new CallCommandPhase35Error('The phone line changed. Refresh and review its current assignment.', 'CALLCOMMAND_LINE_VERSION_CONFLICT', 409);
      if ((row.status==='archived'||row.lifecycle_state==='RELEASED') && (value.profileId!==undefined||value.activeFlowId!==undefined)) throw new CallCommandPhase35Error('This number is archived or released.', 'CALLCOMMAND_LINE_UNAVAILABLE', 409);
      const behavior = String(value.liveBehavior ?? row.live_behavior); const after = String(value.afterHoursBehavior ?? row.after_hours_behavior);
      if (!CALLCOMMAND_LIVE_BEHAVIORS.includes(behavior as any) || !CALLCOMMAND_AFTER_HOURS.includes(after as any)) throw new CallCommandPhase35Error('Channel behavior is invalid');
      const profileId = value.profileId === null
        ? null
        : value.profileId === undefined
          ? row.profile_id
          : optionalId(value.profileId, 'profileId');
      const activeFlowId = value.activeFlowId === null
        ? null
        : value.activeFlowId === undefined
          ? row.active_flow_id
          : optionalId(value.activeFlowId, 'activeFlowId');
      if (value.profileId !== undefined && profileId) {
        const compatibleProfile = await tx.execute(sql`
          SELECT id FROM callcommand_profiles
          WHERE tenant_id=${tenant(request)} AND id=${profileId} AND product_mode=${String(row.product_mode)}
            AND status='active' AND deleted_at IS NULL LIMIT 1
        `);
        if (!compatibleProfile.rows[0]) {
          throw new CallCommandPhase35Error(
            'The selected receptionist is not an active profile in this channel product mode',
            'CALLCOMMAND_CHANNEL_PROFILE_MODE_MISMATCH',
            409,
          );
        }
      }
      if (value.activeFlowId !== undefined && activeFlowId) {
        const compatibleFlow = await tx.execute(sql`
          SELECT id FROM callcommand_flows
          WHERE tenant_id=${tenant(request)} AND id=${activeFlowId} AND product_mode=${String(row.product_mode)}
            AND status='active' AND deleted_at IS NULL LIMIT 1
        `);
        if (!compatibleFlow.rows[0]) {
          throw new CallCommandPhase35Error(
            'The selected workflow is not a published flow in this channel product mode',
            'CALLCOMMAND_CHANNEL_FLOW_MODE_MISMATCH',
            409,
          );
        }
      }
      // Existing processing resolves the number's current workflow. Do not change
      // the route underneath a live (not simulated) unfinished call. The line is
      // held FOR UPDATE so existing referenced call inserts finish first.
      if (row.product_mode==='general' && (profileId!==row.profile_id||activeFlowId!==row.active_flow_id)) {
        const openCall=await tx.execute(sql`SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant(request)} AND channel_id=${id(request)} AND provider='twilio' AND direction IN ('inbound','outbound') AND status IN ('queued','ringing','in_progress') LIMIT 1`);
        if (openCall.rows[0]) throw new CallCommandPhase35Error('This phone line has an unfinished live call. Wait for its carrier outcome to be reconciled, then change the assignment.', 'CALLCOMMAND_LINE_OPEN_CALL', 409);
      }
      return tx.execute(sql`
        UPDATE callcommand_channels SET name=${value.name ? cleanText(value.name,'name',120) : row.name},business_hours=${JSON.stringify(value.businessHours ?? row.business_hours)}::jsonb,
          live_behavior=${behavior},after_hours_behavior=${after},forward_phone_e164=${value.forwardPhone ? normalizeE164(value.forwardPhone,'forwardPhone') : row.forward_phone_e164},
          require_recording_consent=${value.requireRecordingConsent ?? row.require_recording_consent},recording_enabled=${value.recordingEnabled ?? row.recording_enabled},
          profile_id=${profileId},active_flow_id=${activeFlowId},
          status=${['active','paused','archived'].includes(String(value.status)) ? String(value.status) : row.status},version=version+1,updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${id(request)} RETURNING *
      `);
      });
      await activity(request, 'callcommand.channel.updated', 'channel', id(request), 'Updated channel behavior and routing');
      return { channel: camel(updated.rows[0] as Row) };
    } catch (error) { return fail(reply, error); }
  });

  app.post(`${base}/profiles`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request);
      const fields = normalizeIntakeSchema(value.intakeSchema ?? value.intakeFields ?? []);
      const productMode = String(value.productMode ?? 'general');
      const profileMode = String(value.mode ?? 'receptionist');
      const voice = String(value.voice ?? value.voiceId ?? 'alloy');
      const faqs = value.faqs ?? [];
      const holidaySchedule = value.holidaySchedule ?? [];
      const languages = boundedProfileStrings(value.languages ?? value.additionalLanguages, 'languages');
      const businessHours = value.businessHoursConfig !== undefined
        ? safeJsonObject(value.businessHoursConfig, 'businessHoursConfig')
        : value.businessHoursDescription !== undefined
          ? { description: cleanText(value.businessHoursDescription, 'businessHoursDescription', 1000)! }
          : { always: true };
      const permissions = safeJsonObject(value.dataPermissions ?? {}, 'dataPermissions');
      const recordingPolicy = String(value.recordingPolicy ?? 'consent_required');
      const transcriptionPolicy = String(value.transcriptionPolicy ?? 'consent_required');
      const retentionDays = Number(value.retentionDays ?? 30);
      if (!CALLCOMMAND_PRODUCT_MODES.includes(productMode as any)) throw new CallCommandPhase35Error('productMode is invalid');
      if (!CALLCOMMAND_PROFILE_MODES.has(profileMode)) throw new CallCommandPhase35Error('mode is invalid', 'CALLCOMMAND_PROFILE_MODE_INVALID');
      if (!CALLCOMMAND_PROFILE_VOICES.has(voice)) throw new CallCommandPhase35Error('voice is invalid', 'CALLCOMMAND_PROFILE_VOICE_INVALID');
      if (!Array.isArray(faqs) || faqs.length > 100 || !Array.isArray(holidaySchedule) || holidaySchedule.length > 100) {
        throw new CallCommandPhase35Error('FAQ or holiday configuration is invalid', 'CALLCOMMAND_PROFILE_CONFIGURATION_INVALID');
      }
      if (!['disabled', 'consent_required', 'jurisdiction_policy'].includes(recordingPolicy)
        || !['disabled', 'consent_required', 'recording_only'].includes(transcriptionPolicy)) {
        throw new CallCommandPhase35Error('Recording or transcription policy is invalid', 'CALLCOMMAND_PROFILE_POLICY_INVALID');
      }
      if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
        throw new CallCommandPhase35Error('retentionDays must be 1-3650', 'CALLCOMMAND_PROFILE_RETENTION_INVALID');
      }
      const created = await db.execute(sql`
        INSERT INTO callcommand_profiles(
          tenant_id,created_by_user_id,name,mode,greeting,intake_fields,status,script,tone,
          escalation_rules,product_mode,is_default,business_name,department_name,voice_id,
          personality,agent_purpose,business_description,faqs,business_hours_config,
          holiday_schedule,primary_language,additional_languages,fallback_behavior,
          voicemail_greeting,after_hours_instructions,data_permissions,recording_policy,
          transcription_policy,retention_days,advanced_prompt
        ) VALUES (
          ${tenant(request)},${actor(request)},${cleanText(value.name,'name',120)},${profileMode},
          ${cleanText(value.greeting ?? value.greetingScript,'greeting',1000)},${JSON.stringify(fields)}::jsonb,
          'active',${cleanText(value.script,'script',12000,true) ?? ''},${cleanText(value.tone ?? 'professional','tone',32)},
          ${JSON.stringify(Array.isArray(value.escalationRules) ? value.escalationRules.slice(0,20) : [])}::jsonb,
          ${productMode},${value.isDefault === true},${cleanText(value.businessName,'businessName',160,true) ?? ''},
          ${cleanText(value.department ?? value.departmentName,'department',120,true)},${voice},
          ${cleanText(value.personality ?? value.tone ?? 'professional','personality',80)},
          ${cleanText(value.primaryPurpose ?? value.agentPurpose,'primaryPurpose',4000,true) ?? ''},
          ${cleanText(value.businessDescription,'businessDescription',8000,true) ?? ''},${JSON.stringify(faqs)}::jsonb,
          ${JSON.stringify(businessHours)}::jsonb,${JSON.stringify(holidaySchedule)}::jsonb,
          ${cleanText(value.primaryLanguage ?? 'en-US','primaryLanguage',32)},${JSON.stringify(languages)}::jsonb,
          ${normalizeProfileFallback(value.fallbackBehavior)},${cleanText(value.voicemailGreeting,'voicemailGreeting',2000,true) ?? ''},
          ${cleanText(value.afterHoursInstructions,'afterHoursInstructions',4000,true) ?? ''},${JSON.stringify(permissions)}::jsonb,
          ${recordingPolicy},${transcriptionPolicy},${retentionDays},${cleanText(value.advancedPrompt,'advancedPrompt',12000,true) ?? ''}
        ) RETURNING *
      `);
      await activity(request, 'callcommand.profile.created', 'receptionist_profile', String((created.rows[0] as Row).id), 'Created a receptionist profile');
      return reply.code(201).send({ profile: camel(created.rows[0] as Row) });
    } catch (error) { return fail(reply, error); }
  });

  app.post(`${base}/transfer-targets`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const kind = String(value.kind ?? 'external');
      if ('verified' in value || 'verifiedAt' in value || 'verified_at' in value) {
        throw new CallCommandPhase35Error('Transfer verification is server-controlled','CALLCOMMAND_TRANSFER_VERIFICATION_SERVER_OWNED',400);
      }
      if (!['user','queue','external','voicemail'].includes(kind)) throw new CallCommandPhase35Error('Transfer target kind is invalid');
      const targetUserId = kind === 'user' ? await tenantMemberUserId(tenant(request),value.userId,'userId') : null;
      const created = await db.execute(sql`
        INSERT INTO callcommand_transfer_targets(tenant_id,created_by_user_id,label,kind,phone_e164,target_user_id,queue_name,business_hours,priority,verified_at,status)
        VALUES (${tenant(request)},${actor(request)},${cleanText(value.label,'label',120)},${kind},${kind === 'external' ? normalizeE164(value.phone,'phone') : null},${targetUserId},${kind === 'queue' ? cleanText(value.queueName,'queueName',120) : null},${JSON.stringify(value.businessHours ?? { always: true })}::jsonb,${Math.max(1,Math.min(1000,Number(value.priority ?? 100)))},NULL,'active') RETURNING *
      `);
      await activity(request, 'callcommand.transfer_target.created', 'transfer_target', String((created.rows[0] as Row).id), kind === 'external' ? 'Created a transfer target pending server verification' : 'Created a transfer target');
      return reply.code(201).send({ target: camel(created.rows[0] as Row) });
    } catch (error) { return fail(reply, error); }
  });

  app.post(`${base}/flows`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const validated = validateFlowGraph(value.graph);
      const created = await db.transaction(async tx => {
        const flow = await tx.execute(sql`INSERT INTO callcommand_flows(tenant_id,created_by_user_id,name,description,product_mode,status,start_node_key) VALUES (${tenant(request)},${actor(request)},${cleanText(value.name,'name',160)},${cleanText(value.description,'description',2000,true)},${CALLCOMMAND_PRODUCT_MODES.includes(String(value.productMode) as any) ? String(value.productMode) : 'general'},'draft',${validated.graph.start}) RETURNING *`);
        const row = flow.rows[0] as Row;
        await tx.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id) VALUES (${tenant(request)},${row.id},1,${JSON.stringify(validated.graph)}::jsonb,${JSON.stringify({ valid: true, reachable: validated.reachable })}::jsonb,${actor(request)})`);
        return row;
      });
      await activity(request, 'callcommand.flow.created', 'call_flow', String(created.id), 'Created a versioned call flow');
      return reply.code(201).send({ flow: camel(created), validation: { valid: true, reachable: validated.reachable } });
    } catch (error) { return fail(reply, error); }
  });

  app.put(`${base}/flows/:id`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const validated = validateFlowGraph(value.graph); const flowId = id(request);
      const updated = await db.transaction(async tx => {
        const locked = await tx.execute(sql`SELECT * FROM callcommand_flows WHERE tenant_id=${tenant(request)} AND id=${flowId} AND deleted_at IS NULL AND status<>'archived' FOR UPDATE`);
        if (!locked.rows[0]) throw new CallCommandPhase35Error('Flow was not found', 'CALLCOMMAND_FLOW_NOT_FOUND', 404);
        const nextVersion = Number((locked.rows[0] as Row).version) + 1;
        await tx.execute(sql`INSERT INTO callcommand_flow_versions(tenant_id,flow_id,version,graph_json,validation_json,published_by_user_id) VALUES (${tenant(request)},${flowId},${nextVersion},${JSON.stringify(validated.graph)}::jsonb,${JSON.stringify({ valid: true, reachable: validated.reachable })}::jsonb,${actor(request)})`);
        const result = await tx.execute(sql`UPDATE callcommand_flows SET name=COALESCE(${cleanText(value.name,'name',160,true)},name),description=COALESCE(${cleanText(value.description,'description',2000,true)},description),start_node_key=${validated.graph.start},version=${nextVersion},updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${flowId} RETURNING *`);
        return result.rows[0] as Row;
      });
      await activity(request, 'callcommand.flow.versioned', 'call_flow', flowId, `Saved call flow version ${updated.version}`);
      return { flow: camel(updated), validation: { valid: true, reachable: validated.reachable } };
    } catch (error) { return fail(reply, error); }
  });

  app.post(`${base}/flows/:id/publish`, { preHandler: admins }, async (request, reply) => {
    try {
      const flowId = id(request),tenantId=tenant(request);
      const result=await withCallCommandRoutingLock(tenantId,async tx=>{
        // Use the same capacity lock as real inbound admission and creation,
        // then bind the actual draft revision and affected live calls.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenantId},0))`);
        const current=(await tx.execute(sql`SELECT * FROM callcommand_flows WHERE tenant_id=${tenantId} AND id=${flowId} AND deleted_at IS NULL AND status<>'archived' FOR UPDATE`)).rows[0] as Row|undefined;
        if(!current)throw new CallCommandPhase35Error('Flow was not found','CALLCOMMAND_FLOW_NOT_FOUND',404);
        if(current.product_mode==='general'&&(current.status!=='active'||current.active_version!==current.version)){
          const open=await tx.execute(sql`SELECT 1 FROM callcommand_calls c
             LEFT JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
             WHERE c.tenant_id=${tenantId} AND c.provider='twilio'
             AND (c.flow_id=${flowId} OR ch.active_flow_id=${flowId})
             AND (c.status IN ('queued','ringing','in_progress','answered','connected') OR EXISTS(
               SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active'
             )) LIMIT 1`);
          if(open.rows.length)throw new CallCommandPhase35Error('This workflow still has an unfinished phone call or active admission. Wait for its recorded carrier outcome or resolve the existing admission before publishing a new revision.','CALLCOMMAND_ROUTE_OPEN_CALL',409);
        }
        const saved=await tx.execute(sql`UPDATE callcommand_flows SET status='active',active_version=version,updated_at=NOW() WHERE tenant_id=${tenantId} AND id=${flowId} AND deleted_at IS NULL AND status<>'archived' RETURNING *`);
        if(!saved.rows[0])throw new CallCommandPhase35Error('Flow was not found','CALLCOMMAND_FLOW_NOT_FOUND',404);
        return saved.rows[0] as Row;
      });
      await activity(request, 'callcommand.flow.published', 'call_flow', flowId, `Published call flow version ${result.active_version}`);
      return { flow: camel(result) };
    } catch (error) { return fail(reply, error); }
  });

  app.get(`${base}/route-cleanup`, {preHandler:admins},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');try{return {configurations:await reviewGeneralCallCommandCleanup(tenant(request))};}catch(error){return fail(reply,error);}
  });
  app.post(`${base}/route-cleanup`, {preHandler:admins,bodyLimit:8192},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');try{
      const value=body(request),selected=value.selection;
      if(Object.keys(value).sort().join(',')!=='confirmed,selection'||value.confirmed!==true||!Array.isArray(selected)||selected.length<1||selected.length>20||
        selected.some(x=>!x||typeof x!=='object'||Object.keys(x).sort().join(',')!=='digest,id,kind'||!['profile','flow'].includes(x.kind)||!securityUuid(x.id)||typeof x.digest!=='string'||!/^[0-9a-f]{64}$/.test(x.digest))||
        new Set(selected.map(x=>x.kind+':'+x.id)).size!==selected.length)throw new CallCommandPhase35Error('Review the exact selected unused configurations.','CALLCOMMAND_ROUTE_CLEANUP_INVALID',400);
      const archived=await archiveGeneralCallCommandCleanup(tenant(request),selected);
      for(const row of archived)await activity(request,`callcommand.${row.kind}.archived`,row.kind==='profile'?'receptionist_profile':'call_flow',row.id,'Archived reviewed unused general-purpose configuration, preserving history');
      return {archived};
    }catch(error){return fail(reply,error);}
  });
  for (const [path,kind] of [['profiles','profile'],['flows','flow']] as const) {
    app.post(`${base}/${path}/:id/archive`, { preHandler: admins }, async (request, reply) => {
      try {
        const routeId=id(request);
        await archiveGeneralCallCommandRoute(tenant(request),kind,routeId);
        await activity(request,`callcommand.${kind}.archived`,kind==='profile'?'receptionist_profile':'call_flow',routeId,'Archived unused general-purpose configuration, preserving call and ticket history');
        return {id:routeId,archived:true};
      } catch(error) { return fail(reply,error); }
    });
  }
  app.post(`${base}/automation-rules`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const conditions = safeJsonObject(value.conditions ?? {}, 'conditions');
      const actions = await validateCallCommandAutomationActions({ tenantId: tenant(request), actions: value.actions });
      const created = await db.execute(sql`INSERT INTO callcommand_automation_rules(tenant_id,created_by_user_id,name,priority,enabled,conditions_json,actions_json) VALUES (${tenant(request)},${actor(request)},${cleanText(value.name,'name',160)},${Math.max(1,Math.min(1000,Number(value.priority ?? 100)))},${value.enabled !== false},${JSON.stringify(conditions)}::jsonb,${JSON.stringify(actions)}::jsonb) RETURNING *`);
      await activity(request, 'callcommand.rule.created', 'automation_rule', String((created.rows[0] as Row).id), 'Created an automation rule');
      return reply.code(201).send({ rule: camel(created.rows[0] as Row) });
    } catch (error) { return fail(reply, error); }
  });

  app.post(`${base}/calls/:id/process`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const transcript = cleanText(value.transcript,'transcript',40000)!; const mode = ['auto','ai','deterministic'].includes(String(value.mode)) ? value.mode : 'auto';
      return await processCall({ tenantId: tenant(request), userId: actor(request), callId: id(request), transcript, mode, correlationId: request.id });
    } catch (error) { return fail(reply, error); }
  });

  app.get(`${base}/calls/:id`, { preHandler: reads }, async (request, reply) => {
    try {
      const liveHistory=(request.query as {history?:string})?.history==='live';
      const call = liveHistory?(await db.execute(sql`SELECT c.*,TRUE AS general_history_verified,${signedTransferOutcome} AS transfer_outcome,
        ch.name AS historical_line_name,(ch.deleted_at IS NOT NULL OR ch.status='archived') AS historical_line_retired
        FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
        WHERE c.tenant_id=${tenant(request)} AND c.id=${id(request)} AND ${generalHistoryScope} LIMIT 1`)).rows[0] as Row|undefined:await loadCall(tenant(request),id(request));
      if(!call)return reply.code(404).send({error:'Live call not found.',code:'CALLCOMMAND_CALL_NOT_FOUND'});
      const [events,traces,actions,reports] = await Promise.all([
        db.execute(sql`SELECT * FROM callcommand_events WHERE tenant_id=${tenant(request)} AND call_id=${call.id} ORDER BY created_at,id`),
        db.execute(sql`SELECT * FROM callcommand_flow_traces WHERE tenant_id=${tenant(request)} AND call_id=${call.id} ORDER BY sequence`),
        db.execute(sql`SELECT * FROM callcommand_action_runs WHERE tenant_id=${tenant(request)} AND call_id=${call.id} ORDER BY created_at`),
        db.execute(sql`SELECT id,format,content_sha256,size_bytes,created_at FROM callcommand_reports WHERE tenant_id=${tenant(request)} AND call_id=${call.id} ORDER BY created_at DESC`),
      ]);
      const actionRows=actions.rows as Row[];
      const projected=actionRows.some(row=>row.action_type==='email')?await projectCallCommandEmailActions({tenantId:tenant(request),moduleId:await moduleId(),rows:actionRows}):actionRows;
      return { call: camel(call), events: events.rows.map(row=>camel(row as Row)), traces: traces.rows.map(row=>camel(row as Row)), actions: projected.map(row=>camel(row)), reports: reports.rows.map(row=>camel(row as Row)) };
    } catch (error) { return fail(reply,error); }
  });

  app.post(`${base}/calls/:id/report`, { preHandler: reads }, async (request, reply) => {
    try {
      const call = await loadCall(tenant(request), id(request));
      const [traces,actions] = await Promise.all([
        db.execute(sql`SELECT * FROM callcommand_flow_traces WHERE tenant_id=${tenant(request)} AND call_id=${call.id} ORDER BY sequence`),
        db.execute(sql`SELECT * FROM callcommand_action_runs WHERE tenant_id=${tenant(request)} AND call_id=${call.id} ORDER BY created_at`),
      ]);
      const content = buildCallPdf(call, traces.rows as Row[], actions.rows as Row[]); const sha = hashValue(content);
      const saved = await db.execute(sql`INSERT INTO callcommand_reports(tenant_id,call_id,requested_by_user_id,content,content_sha256,size_bytes) VALUES (${tenant(request)},${call.id},${actor(request)},${content},${sha},${content.length}) RETURNING id`);
      await activity(request,'callcommand.report.generated','call_report',String((saved.rows[0] as Row).id),'Generated a validated call intelligence PDF',{ sha256: sha, sizeBytes: content.length });
      return reply.header('content-type','application/pdf').header('content-disposition',`attachment; filename="callcommand-${call.id}.pdf"`).header('x-content-sha256',sha).send(content);
    } catch (error) { return fail(reply,error); }
  });

  app.post(`${base}/upload-intents`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const mime = String(value.mimeType ?? ''); const size = Number(value.sizeBytes);
      if (!['audio/mpeg','audio/wav','audio/mp4','audio/x-m4a'].includes(mime) || !Number.isSafeInteger(size) || size < 1 || size > 52_428_800) throw new CallCommandPhase35Error('Only supported audio files up to 50 MiB may be uploaded');
      const created = await db.execute(sql`INSERT INTO callcommand_upload_intents(tenant_id,user_id,call_id,file_name,mime_type,size_bytes,content_sha256,expires_at) VALUES (${tenant(request)},${actor(request)},${optionalId(value.callId,'callId')},${cleanText(value.fileName,'fileName',240)},${mime},${size},${value.sha256 && /^[0-9a-f]{64}$/i.test(String(value.sha256)) ? String(value.sha256).toLowerCase() : null},NOW()+INTERVAL '15 minutes') RETURNING *`);
      return reply.code(201).send({ intent: camel(created.rows[0] as Row), uploadRoute: `${base}/upload-intents/${String((created.rows[0] as Row).id)}/content` });
    } catch (error) { return fail(reply,error); }
  });

  // Shared attachment storage rejects raw objects above 25 MiB. The JSON/base64
  // envelope needs ~4/3 overhead, so 35 MiB admits the supported maximum while
  // preventing the old 70 MB request-memory amplification path.
  app.post(`${base}/upload-intents/:id/content`, { preHandler: writes, bodyLimit: 35_000_000 }, async (request, reply) => {
    try {
      const value = body(request); const intentId = id(request); const loaded = await db.execute(sql`SELECT * FROM callcommand_upload_intents WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND id=${intentId} AND status='created' AND expires_at>NOW() LIMIT 1`);
      if (!loaded.rows[0]) throw new CallCommandPhase35Error('Upload intent is missing or expired','CALLCOMMAND_UPLOAD_INTENT_INVALID',404);
      const intent = loaded.rows[0] as Row; const content = Buffer.from(cleanText(value.contentBase64,'contentBase64',35_000_000)!,'base64');
      if (content.length !== Number(intent.size_bytes) || (intent.content_sha256 && hashValue(content) !== intent.content_sha256)) throw new CallCommandPhase35Error('Uploaded audio integrity check failed','CALLCOMMAND_UPLOAD_INTEGRITY_FAILED');
      const attachment = await createAttachment({ tenantId: tenant(request), moduleId: await moduleId(), objectType: 'call_recording', objectId: String(intent.call_id ?? intent.id), originalName: String(intent.file_name), declaredMimeType: String(intent.mime_type), content, createdByUserId: actor(request), correlationId: request.id });
      await db.execute(sql`UPDATE callcommand_upload_intents SET status='scanning',attachment_id=${String((attachment as Row).id)},consumed_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${intentId}`);
      if (intent.call_id) await db.execute(sql`UPDATE callcommand_calls SET recording_attachment_id=${String((attachment as Row).id)},recording_status='pending',updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${intent.call_id}`);
      await activity(request,'callcommand.recording.uploaded','call_recording',String((attachment as Row).id),'Uploaded protected call audio for scanning');
      return reply.code(202).send({ attachmentId: String((attachment as Row).id), scanStatus: (attachment as Row).scan_status ?? 'pending' });
    } catch (error) { return fail(reply,error); }
  });

  app.post(`${base}/ingestion-tokens`, { preHandler: admins }, async (request, reply) => {
    try {
      const value = body(request); const source = String(value.source ?? 'generic'); if (!['generic','email','twilio'].includes(source)) throw new CallCommandPhase35Error('source is invalid');
      const token = createIngestionToken(); const created = await db.execute(sql`INSERT INTO callcommand_ingestion_tokens(tenant_id,created_by_user_id,label,token_prefix,token_hash,source,expires_at) VALUES (${tenant(request)},${actor(request)},${cleanText(value.label,'label',120)},${token.prefix},${token.hash},${source},${value.expiresAt ? new Date(String(value.expiresAt)) : null}) RETURNING id,label,token_prefix,source,expires_at,created_at`);
      await activity(request,'callcommand.ingestion_token.created','ingestion_token',String((created.rows[0] as Row).id),'Created a one-time-visible recording ingestion token');
      return reply.code(201).send({ token: token.token, configuration: camel(created.rows[0] as Row), warning: 'Store this token now. OperatorOS will not display it again.' });
    } catch (error) { return fail(reply,error); }
  });

  app.post(`${base}/ingest/:source`, { bodyLimit: 35_000_000 }, async (request, reply) => {
    try {
      const source = String(params(request).source ?? ''); if (!['generic','email','twilio'].includes(source)) throw new CallCommandPhase35Error('source is invalid');
      const bearer = String(request.headers.authorization ?? '').replace(/^Bearer\s+/i,''); if (!bearer.startsWith('cci_')) throw new CallCommandPhase35Error('Ingestion token is required','CALLCOMMAND_INGESTION_UNAUTHORIZED',401);
      const tokenHash = hashValue(bearer); const tokenRow = await db.execute(sql`SELECT * FROM callcommand_ingestion_tokens WHERE token_hash=${tokenHash} AND source=${source} AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>NOW()) LIMIT 1`);
      if (!tokenRow.rows[0]) throw new CallCommandPhase35Error('Ingestion token is invalid or expired','CALLCOMMAND_INGESTION_UNAUTHORIZED',401);
      const configuration = tokenRow.rows[0] as Row;
      const admission = await inspectCallCommandIngestionAuthority(String(configuration.tenant_id), {
        loadTenantStatus: async tenantId => {
          const current = await db.execute(sql`SELECT status FROM tenants WHERE id=${tenantId} LIMIT 1`);
          return (current.rows[0] as Row | undefined)?.status ?? null;
        },
        tenantHasModuleEntitlement,
      });
      if (!admission.allowed) throw new CallCommandPhase35Error(admission.message, admission.code, admission.statusCode);
      const value = body(request); const eventId = cleanText(value.eventId ?? request.headers['x-idempotency-key'],'eventId',200)!;
      const payloadHash = hashValue(JSON.stringify(value)); const replay = await recordIngestion({ tenantId: String(configuration.tenant_id), source, eventId, payloadHash });
      if (replay.duplicate) return reply.code(200).send({ duplicate: true });
      const phone = value.callerPhone ? normalizeE164(value.callerPhone,'callerPhone') : '+10000000000';
      const channel = await db.execute(sql`SELECT c.*,p.id profile_resolved FROM callcommand_channels c LEFT JOIN callcommand_profiles p ON p.tenant_id=c.tenant_id AND p.id=c.profile_id WHERE c.tenant_id=${String(configuration.tenant_id)} AND c.status='active' AND c.deleted_at IS NULL ORDER BY c.created_at LIMIT 1`);
      if (!channel.rows[0] || !(channel.rows[0] as Row).profile_resolved) throw new CallCommandPhase35Error('Tenant has no active ingestion channel and receptionist profile','CALLCOMMAND_INGESTION_CHANNEL_UNAVAILABLE',409);
      const c = channel.rows[0] as Row; const call = await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,subject_name,direction,purpose,provider,status,idempotency_key,transcript) VALUES (${configuration.tenant_id},${c.id},${c.profile_resolved},${phoneFingerprint(phone)},${maskPhone(phone)},${phone},${cleanText(value.customerName,'customerName',160,true)},'inbound','support',${source},'in_progress',${`ingest:${source}:${eventId}`},${cleanText(value.transcript,'transcript',40000,true)}) RETURNING *`);
      const callId = String((call.rows[0] as Row).id); await db.execute(sql`UPDATE callcommand_ingestion_events SET call_id=${callId},processed_at=NOW() WHERE tenant_id=${configuration.tenant_id} AND source=${source} AND provider_event_id=${eventId}`);
      await db.execute(sql`UPDATE callcommand_ingestion_tokens SET last_used_at=NOW() WHERE id=${configuration.id}`);
      let result: unknown = { call: camel(call.rows[0] as Row), processing: 'awaiting_transcript_or_audio' };
      let transcript = value.transcript ? cleanText(value.transcript,'transcript',40000) : null;
      if (!transcript && value.contentBase64) {
        const mime = String(value.mimeType ?? 'audio/mpeg');
        if (!['audio/mpeg','audio/wav','audio/mp4','audio/x-m4a'].includes(mime)) throw new CallCommandPhase35Error('Ingested audio MIME type is unsupported');
        const content = Buffer.from(cleanText(value.contentBase64,'contentBase64',35_000_000)!,'base64');
        if (!content.length || content.length > 52_428_800) throw new CallCommandPhase35Error('Ingested audio is outside the supported size limit');
        const attachment = await createAttachment({ tenantId:String(configuration.tenant_id),moduleId:await moduleId(),objectType:'call_recording',objectId:callId,originalName:cleanText(value.fileName,'fileName',240,true) ?? `${source}-${eventId}.mp3`,declaredMimeType:mime,content,createdByUserId:String(configuration.created_by_user_id),correlationId:request.id });
        const transcribed = await transcribeCallAudio(content,String((attachment as Row).original_name ?? `${source}-${eventId}.mp3`));
        transcript = transcribed.transcript;
        await db.execute(sql`UPDATE callcommand_calls SET recording_attachment_id=${String((attachment as Row).id)},recording_status='pending',updated_at=NOW() WHERE tenant_id=${configuration.tenant_id} AND id=${callId}`);
      }
      if (transcript) result = await processCall({ tenantId: String(configuration.tenant_id), userId: String(configuration.created_by_user_id), callId, transcript, mode: 'auto', correlationId: request.id });
      return reply.code(202).send({ duplicate: false, ...result as Row });
    } catch (error) { return fail(reply,error); }
  });

  for (const entity of ['tickets','leads','tasks'] as const) {
    app.patch(`${base}/${entity}/:id`, { preHandler: writes }, async (request, reply) => {
      try {
        const value = body(request);
        const status = cleanText(value.status,'status',24,true); const allowed = entity === 'leads' ? ['new','contacted','qualified','won','lost','archived'] : ['open','in_progress','completed','canceled'];
        if (status && !allowed.includes(status)) throw new CallCommandPhase35Error('status is invalid');
        // Investigations have an exact assigned-operator progression path. Generic
        // task advancement must not silently dispose of an unsuccessful call.
        if(entity==='tasks'){
          const investigation=await db.execute(sql`SELECT task.id FROM callcommand_tasks task JOIN callcommand_action_runs run
            ON run.tenant_id=task.tenant_id AND run.call_id=task.call_id AND run.id=task.action_run_id
            WHERE task.tenant_id=${tenant(request)} AND task.id=${id(request)} AND (run.idempotency_key=task.call_id||':manual-native-failure-followup:v1' OR (run.safe_result->>'callerRequestedFollowup'='true' AND run.idempotency_key LIKE task.call_id||':%:caller-requested-transfer-fallback:v1'))
            AND run.provider='operatoros' AND run.action_type='task' LIMIT 1`);
          if(investigation.rows[0])throw new CallCommandPhase35Error('Use the original recorded call to review and record this exact work status.','CALLCOMMAND_INVESTIGATION_REVIEW_REQUIRED',409);
        }
        const assignmentProvided = Object.prototype.hasOwnProperty.call(value, 'assignedUserId');
        const assigned = !assignmentProvided || value.assignedUserId === null || value.assignedUserId === ''
          ? null
          : await tenantMemberUserId(tenant(request), value.assignedUserId, 'assignedUserId');
        const result = entity === 'tickets'
          ? await db.execute(sql`UPDATE callcommand_tickets SET status=COALESCE(${status},status),assigned_user_id=CASE WHEN ${assignmentProvided} THEN ${assigned} ELSE assigned_user_id END,updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${id(request)} RETURNING *`)
          : entity === 'leads'
            ? await db.execute(sql`UPDATE callcommand_leads SET status=COALESCE(${status},status),assigned_user_id=CASE WHEN ${assignmentProvided} THEN ${assigned} ELSE assigned_user_id END,updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${id(request)} RETURNING *`)
            : await db.execute(sql`UPDATE callcommand_tasks SET status=COALESCE(${status},status),assigned_user_id=CASE WHEN ${assignmentProvided} THEN ${assigned} ELSE assigned_user_id END,updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${id(request)} RETURNING *`);
        if (!result.rows[0]) throw new CallCommandPhase35Error(`${entity.slice(0,-1)} was not found`,'CALLCOMMAND_OBJECT_NOT_FOUND',404);
        await activity(request,`callcommand.${entity.slice(0,-1)}.updated`,entity.slice(0,-1),id(request),`Updated generated ${entity.slice(0,-1)}`);
        return { [entity.slice(0,-1)]: camel(result.rows[0] as Row) };
      } catch (error) { return fail(reply,error); }
    });
  }

  app.patch(`${base}/switchboard/sessions/:id`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const result = await db.execute(sql`UPDATE callcommand_live_sessions SET operator_note=COALESCE(${cleanText(value.note,'note',2000,true)},operator_note),urgent=COALESCE(${typeof value.urgent === 'boolean' ? value.urgent : null},urgent),sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${id(request)} AND ended_at IS NULL RETURNING *`);
      if (!result.rows[0]) throw new CallCommandPhase35Error('Live session was not found','CALLCOMMAND_SESSION_NOT_FOUND',404);
      await activity(request,'callcommand.switchboard.updated','live_session',id(request),'Updated live switchboard state');
      return { session: camel(result.rows[0] as Row) };
    } catch (error) { return fail(reply,error); }
  });

  app.post(`${base}/simulate`, { preHandler: writes }, async (request, reply) => {
    try {
      const value=body(request); const channelId=optionalId(value.channelId,'channelId'); const profileId=optionalId(value.profileId,'profileId');
      if(!channelId||!profileId) throw new CallCommandPhase35Error('channelId and profileId are required');
      const configured=await db.execute(sql`SELECT c.*,p.id profile_resolved FROM callcommand_channels c JOIN callcommand_profiles p ON p.tenant_id=c.tenant_id AND p.id=${profileId} WHERE c.tenant_id=${tenant(request)} AND c.id=${channelId} AND c.deleted_at IS NULL LIMIT 1`);
      if(!configured.rows[0]) throw new CallCommandPhase35Error('Channel or profile was not found','CALLCOMMAND_CONFIGURATION_NOT_FOUND',404);
      const phone=normalizeE164(value.callerPhone ?? '+15555550100','callerPhone'); const simulationKey=cleanText(value.idempotencyKey,'idempotencyKey',160)!;
      const created=await db.execute(sql`INSERT INTO callcommand_calls(tenant_id,created_by_user_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,subject_name,direction,purpose,provider,status,idempotency_key,recording_status) VALUES (${tenant(request)},${actor(request)},${channelId},${profileId},${phoneFingerprint(phone)},${maskPhone(phone)},${phone},${cleanText(value.callerName,'callerName',160,true)},'inbound','support','simulator','in_progress',${simulationKey},'disabled') ON CONFLICT (tenant_id,idempotency_key) DO UPDATE SET updated_at=NOW() RETURNING *`);
      const call=created.rows[0] as Row; const session=await db.execute(sql`INSERT INTO callcommand_live_sessions(tenant_id,call_id,channel_id,state,caller_phone_masked) VALUES (${tenant(request)},${call.id},${channelId},'intake',${maskPhone(phone)}) ON CONFLICT DO NOTHING RETURNING *`);
      let processed: unknown=null; if(value.transcript) processed=await processCall({tenantId:tenant(request),userId:actor(request),callId:String(call.id),transcript:cleanText(value.transcript,'transcript',40000)!,mode:'deterministic',correlationId:request.id});
      await activity(request,'callcommand.simulation.created','call',String(call.id),'Created an explicitly labeled deterministic live-call simulation');
      return reply.code(201).send({call:camel(call),session:session.rows[0]?camel(session.rows[0] as Row):null,processed,simulation:true,providerActionConfirmed:false});
    } catch(error){return fail(reply,error);}
  });

  app.post(`${base}/switchboard/sessions/:id/end`, { preHandler: writes }, async (request, reply) => {
    try {
      const sessionId = id(request);
      const result = await db.execute(sql`UPDATE callcommand_live_sessions SET state='completed',ended_at=NOW(),updated_at=NOW(),sequence=sequence+1 WHERE tenant_id=${tenant(request)} AND id=${sessionId} AND ended_at IS NULL RETURNING *`);
      const existing = result.rows[0] ? result : await db.execute(sql`SELECT * FROM callcommand_live_sessions WHERE tenant_id=${tenant(request)} AND id=${sessionId} LIMIT 1`);
      if (!existing.rows[0]) throw new CallCommandPhase35Error('Live session was not found','CALLCOMMAND_SESSION_NOT_FOUND',404);
      const session = existing.rows[0] as Row;
      await releaseCallCommandLane({ tenantId: tenant(request), callId: String(session.call_id), reason: 'operator_session_end' });
      if (result.rows[0]) await activity(request,'callcommand.switchboard.ended','live_session',sessionId,'Ended a live switchboard session');
      return { session: camel(session), duplicate: !result.rows[0] };
    } catch (error) { return fail(reply,error); }
  });

  app.post(`${base}/switchboard/sessions/:id/transfer`, { preHandler: writes }, async (request, reply) => {
    try {
      const value = body(request); const sessionId = id(request); const targetId = optionalId(value.targetId,'targetId'); if (!targetId) throw new CallCommandPhase35Error('targetId is required');
      const loaded = await db.execute(sql`SELECT s.*,t.kind,t.phone_e164,t.verified_at,t.status target_status FROM callcommand_live_sessions s JOIN callcommand_transfer_targets t ON t.tenant_id=s.tenant_id AND t.id=${targetId} WHERE s.tenant_id=${tenant(request)} AND s.id=${sessionId} AND s.ended_at IS NULL LIMIT 1`);
      if (!loaded.rows[0]) throw new CallCommandPhase35Error('Live session or transfer target was not found','CALLCOMMAND_TRANSFER_TARGET_NOT_FOUND',404);
      const row = loaded.rows[0] as Row;
      if (row.kind !== 'external' || !row.phone_e164 || !row.verified_at || row.target_status !== 'active') throw new CallCommandPhase35Error('Only verified active external targets can receive a provider transfer','CALLCOMMAND_TRANSFER_TARGET_UNAVAILABLE',409);
      const statusUrl = process.env.TWILIO_PUBLIC_BASE_URL || process.env.APP_URL ? new URL(`/v1/modules/callcommand-ai/twilio/voice/status?call_id=${row.call_id}`, process.env.TWILIO_PUBLIC_BASE_URL || process.env.APP_URL).toString() : null;
      const result = await redirectTwilioCall({ callSid: String(row.provider_call_sid ?? ''), targetPhoneE164: String(row.phone_e164), announce: 'Please hold while I connect your call.', statusCallbackUrl: statusUrl });
      await db.execute(sql`INSERT INTO callcommand_transfer_logs(tenant_id,call_id,session_id,target_id,requested_by_user_id,status,reason,provider_status,completed_at) VALUES (${tenant(request)},${row.call_id},${sessionId},${targetId},${actor(request)},${result.status},${result.reason},${result.providerStatus ?? null},NOW())`);
      await db.execute(sql`UPDATE callcommand_live_sessions SET state=${result.ok ? 'transferring' : 'failed'},sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${tenant(request)} AND id=${sessionId}`);
      await activity(request,'callcommand.transfer.requested','live_session',sessionId,result.ok ? 'Twilio accepted a live call redirect' : 'Live transfer failed without reporting provider success',{ outcome: result.status });
      return reply.code(result.ok ? 200 : result.status === 'provider_unavailable' ? 503 : 502).send({ transfer: result, providerActionConfirmed: result.ok });
    } catch (error) { return fail(reply,error); }
  });

  async function loadSecurityVoiceChannel(to:string) {
    return db.execute(sql`
        SELECT c.*,p.greeting,p.intake_fields,p.id resolved_profile_id,
          p.status AS profile_status,p.recording_policy,p.transcription_policy,
          settings.realtime_enabled,
          (
            a.id IS NOT NULL AND a.status='active' AND a.health_status='healthy'
            AND secret.id IS NOT NULL AND secret.revoked_at IS NULL
            AND c.provider_number_sid IS NOT NULL AND c.provider_number_status='active'
            AND c.provider_verified_at IS NOT NULL
            AND c.health_status='healthy' AND c.health_checked_at IS NOT NULL
            AND c.lifecycle_state='ACTIVE'
            AND (
              c.billing_status IN ('included','active')
              OR (c.billing_status='grace_period' AND c.billing_grace_expires_at>NOW())
            )
          ) AS commercial_realtime_ready
        FROM callcommand_channels c
        JOIN callcommand_profiles p
          ON p.tenant_id=c.tenant_id AND p.id=c.profile_id AND p.status='active' AND p.deleted_at IS NULL
        LEFT JOIN callcommand_telephony_accounts a
          ON a.tenant_id=c.tenant_id AND a.id=c.telephony_account_id AND a.archived_at IS NULL
        LEFT JOIN shared_secret_references secret
          ON secret.tenant_id=a.tenant_id AND secret.id=a.secret_reference_id
        JOIN modules module ON module.slug=${MODULE_SLUG} AND module.status='live'
        JOIN tenant_modules tenant_module
          ON tenant_module.tenant_id=c.tenant_id AND tenant_module.module_id=module.id
          AND tenant_module.status='enabled'
        LEFT JOIN callcommand_tenant_runtime_settings settings ON settings.tenant_id=c.tenant_id
        WHERE c.phone_e164=${to} AND c.status='active' AND c.deleted_at IS NULL
          AND c.product_mode<>'msp' AND c.routing_mode<>'msp'
        LIMIT 1
      `);
  }

  // Legacy direct forwarding must use an exact current verified human
  // destination, not an arbitrary raw saved number or a recursive business line.
  async function verifiedLegacyDirectForward(channel:Row,open:boolean,now:Date):Promise<string|null>{
    if(typeof channel.forward_phone_e164!=='string'||!/^\+[1-9]\d{7,14}$/.test(channel.forward_phone_e164))return null;
    const targets=await db.execute(sql`SELECT t.phone_e164,t.business_hours,c.timezone,c.business_hours AS line_hours
      FROM callcommand_channels c JOIN callcommand_transfer_targets t ON t.tenant_id=c.tenant_id AND t.phone_e164=c.forward_phone_e164
      WHERE c.tenant_id=${channel.tenant_id} AND c.id=${channel.id} AND c.version=${channel.version}
      AND c.product_mode='general' AND c.routing_mode<>'msp' AND c.status='active' AND c.deleted_at IS NULL
      AND c.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') AND c.forward_phone_e164=${channel.forward_phone_e164}
      AND ${open?sql`c.live_behavior='forward_only'`:sql`c.after_hours_behavior='forward'`}
      AND t.kind='external' AND t.status='active' AND t.verified_at IS NOT NULL AND t.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM callcommand_channels other WHERE other.tenant_id=c.tenant_id AND other.phone_e164=t.phone_e164
        AND other.deleted_at IS NULL AND other.status<>'archived' AND other.lifecycle_state<>'RELEASED')
      LIMIT 2`);
    if(targets.rows.length!==1)return null;const target=targets.rows[0];
    if(isWithinBusinessHours(target.line_hours,now,String(target.timezone))!==open||!isWithinBusinessHours(target.business_hours,now,String(target.timezone)))return null;
    return typeof target.phone_e164==='string'?target.phone_e164:null;
  }

  async function continueGeneralInbound(reply:FastifyReply,channel:Row,call:Row,sid:string,duplicate:boolean) {
      const realtimeEligible=channel.commercial_realtime_ready===true && isRealtimeCallEligible(channel);
      const requiresConsent=realtimeEligible?realtimeConsentRequired(channel):legacyRecordingConsentRequired(channel);
      const recordingEnabledForCall=realtimeEligible?realtimeRecordingEnabled(channel):legacyRecordingPermitted(channel);
      const consent = `/v1/modules/callcommand-ai/twilio/voice/consent?call_id=${encodeURIComponent(String(call.id))}`; const gather = `/v1/modules/callcommand-ai/twilio/voice/gather?call_id=${encodeURIComponent(String(call.id))}`; const recording = `/v1/modules/callcommand-ai/twilio/voice/recording?call_id=${encodeURIComponent(String(call.id))}`;
      if (realtimeEligible) {
        if (requiresConsent && !call.consent_id) {
          return sendTwiml(reply,buildIncomingTwiml({
            greeting:String(channel.greeting),consentRequired:true,consentAction:consent,gatherAction:gather,
            behavior:String(channel.live_behavior),recordingCallback:recording,
          }));
        }
        if (!duplicate && recordingEnabledForCall) {
          const started = await startTwilioCallRecording({ callSid:sid,recordingStatusCallbackUrl:recording });
          await db.execute(sql`
            UPDATE callcommand_calls SET recording_status=${started.ok ? 'pending' : 'failed'},
              recording_sid=${started.recordingSid ?? null},error_code=${started.ok ? null : 'RECORDING_PROVIDER_UNAVAILABLE'},updated_at=NOW()
            WHERE tenant_id=${channel.tenant_id} AND id=${call.id}
          `);
          if (!started.ok) {
            await failRealtimeSipSetup(channel,call,'CALLCOMMAND_REALTIME_RECORDING_UNAVAILABLE');
            return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This call cannot continue safely right now. Please try again later.</Say><Hangup/></Response>');
          }
        }
        try {
          const sipTwiml = await buildRealtimeSipForCall(channel,call,sid);
          await markRealtimeSipPending(channel,call);
          return sendTwiml(reply,sipTwiml);
        } catch (error) {
          await failRealtimeSipSetup(channel,call,safeFailureCode(error,'CALLCOMMAND_REALTIME_NOT_CONFIGURED'));
          return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is temporarily unavailable.</Say><Hangup/></Response>');
        }
      }
      if(duplicate&&(await db.execute(sql`SELECT 1 FROM callcommand_events WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND event_type='callcommand.direct_forward_unavailable' LIMIT 1`)).rows.length)
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>The human forwarding destination is currently unavailable. Please try again later.</Say><Hangup/></Response>');
      const routingNow=new Date(),open = isWithinBusinessHours(channel.business_hours,routingNow,String(channel.timezone));
      const direct=open?channel.live_behavior==='forward_only':channel.after_hours_behavior==='forward';
      const verifiedForward=direct?await verifiedLegacyDirectForward(channel,open,routingNow):null;
      if(direct&&!verifiedForward){
        // No permitted dialing or recording has been initiated. Preserve the
        // signed original call for operator review without inventing a transfer.
        if(!duplicate){
          await db.transaction(async tx=>{
            await tx.execute(sql`UPDATE callcommand_calls SET recording_status='disabled',status='blocked',error_code='CALLCOMMAND_DIRECT_FORWARD_UNAVAILABLE',
              completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND id=${call.id} AND recording_sid IS NULL`);
            await tx.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),sequence=sequence+1,updated_at=NOW()
              WHERE tenant_id=${channel.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
            await tx.execute(sql`INSERT INTO callcommand_events(tenant_id,call_id,event_type,safe_payload)
              VALUES(${channel.tenant_id},${call.id},'callcommand.direct_forward_unavailable','{"localConfigurationBlocked":true,"providerDialConfirmed":false}'::jsonb)`);
          });
          await releaseCallCommandLane({tenantId:String(channel.tenant_id),callId:String(call.id),reason:'direct_forward_unavailable'});
        }
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>The human forwarding destination is currently unavailable. Please try again later.</Say><Hangup/></Response>');
      }
      const voicemail=open?channel.live_behavior==='voicemail_only':channel.after_hours_behavior==='voicemail';
      if(voicemail){
        // Required-consent voicemail has no dedicated proven opt-in path here.
        // Preserve explicit allowed voicemail, otherwise end without recording.
        if(!legacyVoicemailPermitted(channel,call)||duplicate){
          if(!duplicate){
            await db.execute(sql`UPDATE callcommand_calls SET recording_status='disabled',status='blocked',error_code='CALLCOMMAND_VOICEMAIL_RECORDING_NOT_ALLOWED',completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND id=${call.id}`);
            await db.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
            await releaseCallCommandLane({tenantId:String(channel.tenant_id),callId:String(call.id),reason:'voicemail_not_authorized'});
          }
          return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Voicemail is not available. Please try again later.</Say><Hangup/></Response>');
        }
        // Exact signed inbound call authorization; binds the recording callback
        // to this call without inventing a provider recording identifier.
        const authorization=await recordIngestion({tenantId:String(channel.tenant_id),source:'twilio',eventId:`${sid}:voicemail-authorized`,payloadHash:hashValue(JSON.stringify([call.id,channel.id,channel.profile_id,channel.recording_policy,channel.transcription_policy,call.consent_id??null])),callId:String(call.id)});
        if(authorization.duplicate)return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Voicemail is not available. Please try again later.</Say><Hangup/></Response>');
        await db.execute(sql`UPDATE callcommand_live_sessions SET state='voicemail',sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
        return sendTwiml(reply,open
          ?buildIncomingTwiml({greeting:String(channel.greeting),consentRequired:false,consentAction:consent,gatherAction:gather,behavior:'voicemail_only',recordingCallback:recording,voicemailAllowed:true})
          :buildAfterHoursTwiml({behavior:'voicemail',greeting:`${channel.greeting} We are currently closed.`,gatherAction:gather,recordingCallback:recording,voicemailAllowed:true}));
      }
      const consentBehavior=legacyConsentPromptBehavior(open,String(channel.live_behavior),String(channel.after_hours_behavior),requiresConsent);
      if(!open&&requiresConsent&&consentBehavior===null&&!duplicate){
        // Direct closed-hours forwarding/hangup must not become a receptionist
        // or open an unconsented recording. No recording was started.
        await db.execute(sql`UPDATE callcommand_calls SET recording_status='disabled',updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND id=${call.id} AND recording_sid IS NULL`);
        await db.execute(sql`UPDATE callcommand_live_sessions SET state=${channel.after_hours_behavior==='forward'?'transferring':'ringing'},sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
      }
      let recordingUnavailable = false;
      if (!duplicate && recordingEnabledForCall && !requiresConsent) {
        const started = await startTwilioCallRecording({ callSid: sid, recordingStatusCallbackUrl: recording });
        await db.execute(sql`UPDATE callcommand_calls SET recording_status=${started.ok ? 'pending' : 'failed'},recording_sid=${started.recordingSid ?? null},error_code=${started.ok ? null : 'RECORDING_PROVIDER_UNAVAILABLE'},updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND id=${call.id}`);
        recordingUnavailable = !started.ok;
        if (!started.ok) await releaseCallCommandLane({ tenantId:String(channel.tenant_id), callId:String(call.id), reason:'recording_start_failed' });
      }
      if (recordingUnavailable) {
        await db.execute(sql`UPDATE callcommand_calls SET status='failed',completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND id=${call.id}`);
        await db.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${channel.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This call cannot continue safely right now. Please try again later.</Say><Hangup/></Response>');
      }
      const twiml = open||consentBehavior!==null
        ? buildIncomingTwiml({ greeting:`${channel.greeting}${!open?' We are currently closed.':''}${recordingUnavailable ? ' Recording is currently unavailable; this call will continue without recording.' : ''}`,consentRequired:consentBehavior!==null,consentAction:consent,gatherAction:gather,behavior:consentBehavior??String(channel.live_behavior),forwardPhone:verifiedForward,recordingCallback:recording })
        : buildAfterHoursTwiml({ behavior:String(channel.after_hours_behavior),greeting:`${channel.greeting} We are currently closed.`,forwardPhone:verifiedForward,gatherAction:gather,recordingCallback:recording });
      return sendTwiml(reply,twiml);
  }

  app.post('/v1/modules/callcommand-ai/twilio/voice/security-confirmation',async(request,reply)=>{
    const unavailable='<?xml version="1.0" encoding="UTF-8"?><Response><Say>This request is unavailable.</Say><Hangup/></Response>';
    try{
      const query=request.query as Row;const callId=String(query?.call_id??'');const attempt=Number(query?.attempt);
      if(!securityUuid(callId)||![1,2].includes(attempt))return sendTwiml(reply,unavailable);
      const value=await signedTwilio(request,callId);const sid=parseTwilioCallSid(value.CallSid);
      const call=await loadProviderCall(sid,callId);if(!call||call.direction!=='inbound'||call.status!=='in_progress')return sendTwiml(reply,unavailable);
      const from=normalizeE164(value.From,'From'),to=normalizeE164(value.To,'To');if(phoneFingerprint(from)!==call.phone_fingerprint)return sendTwiml(reply,unavailable);
      const loaded=await loadSecurityVoiceChannel(to);const channel=loaded.rows[0] as Row|undefined;
      if(!channel||channel.tenant_id!==call.tenant_id||channel.id!==call.channel_id||channel.resolved_profile_id!==call.profile_id||isProviderManagedCommercialLine(channel)&&channel.commercial_realtime_ready!==true)return sendTwiml(reply,unavailable);
      const lease=await db.execute(sql`SELECT id FROM callcommand_lane_leases WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND provider_call_sid=${sid} AND status='active' AND expires_at>NOW() LIMIT 1`);
      if(!lease.rows[0])return sendTwiml(reply,unavailable);
      const result=await answerSecurityConfirmation(securityCall(call),attempt,value.Digits);if(!result)return sendTwiml(reply,unavailable);
      if(result.state.outcome==='pending')return sendTwiml(reply,buildSecurityConfirmationTwiml(callId,result.state.attempt));
      const realtimeEligible=channel.commercial_realtime_ready===true&&isRealtimeCallEligible(channel);
      const needsConsent=realtimeEligible?realtimeConsentRequired(channel):legacyRecordingConsentRequired(channel);
      const needsRecording=realtimeEligible?realtimeRecordingEnabled(channel):legacyRecordingPermitted(channel);
      if(!result.firstTerminal&&needsRecording&&!needsConsent&&!call.recording_sid)return sendTwiml(reply,unavailable);
      // The result contains only an opaque binding; raw keypad input is never forwarded or persisted.
      return continueGeneralInbound(reply,channel,call,sid,!result.firstTerminal);
    }catch(error){return (error as Row)?.statusCode===403?reply.code(403).send({error:'Invalid signature',code:'CALLCOMMAND_SIGNATURE_INVALID'}):sendTwiml(reply,unavailable);}
  });
  // An inbound caller can explicitly request internal human follow-up before
  // a confirmed AI conversation, but only when the exact saved general
  // receptionist already uses callback fallback. Capacity refusal also
  // requires the organization's no-forward/no-recording refusal policy.
  type PreConversationCallback='capacity'|'sip-failure';
  const preConversationCallbackFacts=(kind:PreConversationCallback)=>kind==='capacity'?{
    event:'provider.twilio.capacity_callback_offered',source:'twilio_capacity_callback_choice',requestSource:'capacity-busy',
    greeting:'All live assistants are busy.',description:'assistant admission was refused'
  }:{
    event:'provider.twilio.preconversation_callback_offered',source:'twilio_sip_callback_choice',requestSource:'sip-failure',
    greeting:'The automated assistant could not connect.',description:'the automated assistant connection was not confirmed'
  };
  const busyCallbackCodes=['CAPACITY_CAPACITY_EXHAUSTED','CAPACITY_CALLCOMMAND_RECONCILIATION_REQUIRED','CAPACITY_NO_ACTIVE_CAPACITY'];
  async function preConversationCallbackPolicy(tx:Parameters<Parameters<typeof db.transaction>[0]>[0],call:Row,kind:PreConversationCallback){
    const r=(await tx.execute(sql`SELECT p.id AS profile_id,p.version AS profile_version,ch.id AS line_id,ch.version AS line_version
      FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
      JOIN callcommand_profiles p ON p.tenant_id=ch.tenant_id AND p.id=ch.profile_id AND p.id=c.profile_id
      JOIN modules m ON m.slug='callcommand-ai' AND m.status='live'
      JOIN tenant_modules access ON access.tenant_id=c.tenant_id AND access.module_id=m.id AND access.status='enabled'
      WHERE c.tenant_id=${call.tenant_id} AND c.id=${call.id} AND c.provider='twilio' AND c.direction='inbound' AND c.provider_call_sid=${call.provider_call_sid}
      AND ${kind==='capacity'?sql`c.status='blocked' AND c.error_code IN (${sql.join(busyCallbackCodes.map(code=>sql`${code}`),sql`,`)})`:
        sql`c.realtime_status='failed' AND c.realtime_connected_at IS NULL AND EXISTS(SELECT 1 FROM callcommand_events e
          WHERE e.tenant_id=c.tenant_id AND e.call_id=c.id AND e.event_type='provider.twilio.sip_result'
          AND e.safe_payload->>'aiConnectionConfirmed'='false' AND e.safe_payload->>'outcome' IN ('failed','busy','no-answer','completed'))`}
      AND ch.status='active' AND ch.deleted_at IS NULL AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND ch.lifecycle_state<>'RELEASED'
      AND p.status='active' AND p.deleted_at IS NULL AND p.product_mode='general' AND p.fallback_behavior='callback'
      AND NOT EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active')
      AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts x WHERE x.tenant_id=c.tenant_id AND x.call_id=c.id)
      LIMIT 1 FOR SHARE OF p,ch,access`)).rows[0];
    if(!r)return null;
    if(kind==='capacity'){const settings=(await tx.execute(sql`SELECT overflow_policy FROM callcommand_tenant_runtime_settings WHERE tenant_id=${call.tenant_id} FOR SHARE`)).rows[0];
      if(String(settings?.overflow_policy??'refuse')!=='refuse')return null;}
    return {profileId:String(r.profile_id),profileVersion:Number(r.profile_version),lineId:String(r.line_id),lineVersion:Number(r.line_version)};
  }
  async function preConversationCallbackOffer(call:Row,create:boolean,kind:PreConversationCallback='capacity'){
    const facts=preConversationCallbackFacts(kind);
    return db.transaction(async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-activation:'+call.tenant_id},0))`);
      const locked=await tx.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${call.tenant_id} AND id=${call.id} FOR UPDATE`);
      if(!locked.rows.length)return null;
      const policy=await preConversationCallbackPolicy(tx,call,kind);if(!policy)return null;
      const offers=(await tx.execute(sql`SELECT safe_payload,created_at FROM callcommand_events WHERE tenant_id=${call.tenant_id} AND call_id=${call.id}
        AND event_type=${facts.event} LIMIT 2`)).rows;
      if(offers.length>1)return null;
      if(offers.length===1){
        const prior=offers[0],basis=prior.safe_payload as Row;
        if(Object.keys(policy).some(k=>basis[k]!==policy[k as keyof typeof policy])||Date.now()-new Date(String(prior.created_at)).getTime()>5*60_000)return null;
      }else{
        if(!create)return null;
        await tx.execute(sql`INSERT INTO callcommand_events(tenant_id,call_id,event_type,safe_payload)
          VALUES (${call.tenant_id},${call.id}, ${facts.event},${JSON.stringify(policy)}::jsonb)`);
      }
      const path='/v1/modules/callcommand-ai/twilio/voice/transfer-callback-choice?call_id='+encodeURIComponent(String(call.id))+'&kind='+kind;
      return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="dtmf" numDigits="1" timeout="8" action="${xml(path)}" method="POST"><Say>${facts.greeting} Press 1 to record a request for human follow-up, or press 2 to end this call. No response time is promised.</Say></Gather><Hangup/></Response>`;
    });
  }
  async function recordPreConversationCallerChoice(call:Row,value:Record<string,string>,kind:PreConversationCallback){
    const facts=preConversationCallbackFacts(kind);
    return db.transaction(async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-activation:'+call.tenant_id},0))`);
      const locked=await tx.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${call.tenant_id} AND id=${call.id} FOR UPDATE`);
      if(!locked.rows.length)return false;
      const choice=String(value.Digits??'');if(!['1','2'].includes(choice))return false;
      const offers=(await tx.execute(sql`SELECT safe_payload,created_at FROM callcommand_events WHERE tenant_id=${call.tenant_id} AND call_id=${call.id}
        AND event_type=${facts.event} LIMIT 2`)).rows;
      if(offers.length!==1)return false;
      const eventKey=String(call.provider_call_sid)+':'+kind+'-callback-choice',key=String(call.id)+':'+kind+':caller-requested-transfer-fallback:v1';
      const prior=(await tx.execute(sql`SELECT run.id FROM callcommand_action_runs run JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
        WHERE run.tenant_id=${call.tenant_id} AND run.call_id=${call.id} AND run.idempotency_key=${key} AND run.provider='operatoros'
        AND run.status='completed' AND run.reservation_status='completed' AND run.safe_result->>'callerRequestSource'=${facts.requestSource} LIMIT 2`)).rows;
      if(prior.length>1)throw new CallCommandPhase35Error('Caller request is ambiguous','CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT',409);
      if(prior.length===1&&choice==='1'){
        const signed=await recordIngestion({tenantId:String(call.tenant_id),source:facts.source,eventId:eventKey,payloadHash:providerPayloadHash(value),callId:String(call.id)},tx);
        if(signed.duplicate)return true;throw new CallCommandPhase35Error('Prior caller request receipt missing','CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT',409);
      }
      const at=new Date(String(offers[0].created_at)).getTime();if(!Number.isFinite(at)||Date.now()-at>5*60_000||at>Date.now()+5_000)return false;
      const alternate=await tx.execute(sql`SELECT 1 FROM callcommand_action_runs WHERE tenant_id=${call.tenant_id} AND call_id=${call.id}
        AND provider='operatoros' AND action_type='task' AND safe_result->>'callerRequestedFollowup'='true' AND idempotency_key<>${key} LIMIT 1`);
      if(alternate.rows.length)return false;

      const policy=await preConversationCallbackPolicy(tx,call,kind),basis=offers[0].safe_payload as Row;
      if(!policy||Object.keys(policy).some(k=>basis[k]!==policy[k as keyof typeof policy]))return false;
      const signed=await recordIngestion({tenantId:String(call.tenant_id),source:facts.source,eventId:eventKey,payloadHash:providerPayloadHash(value),callId:String(call.id)},tx);
      if(choice!=='1'||signed.duplicate)return false;
      const fact={objectType:'task',callerRequestedFollowup:true,callerRequestSource:facts.requestSource,externalDelivery:false};
      const run=(await tx.execute(sql`INSERT INTO callcommand_action_runs(tenant_id,call_id,action_type,status,idempotency_key,provider,safe_result,reservation_status,completed_at)
        VALUES (${call.tenant_id},${call.id},'task','completed',${key},'operatoros',${JSON.stringify(fact)}::jsonb,'completed',NOW()) RETURNING id`)).rows[0];
      const task=(await insertGeneratedObject(tx,'task',{tenantId:String(call.tenant_id),call,actionRunId:String(run.id),title:'Caller requested human follow-up',
        description:'Review this explicit caller request after '+facts.description+'. No AI conversation, outbound contact or response time is confirmed.',priority:'high'})).rows[0];
      if(!task)throw Error('Native pre-conversation caller follow-up unavailable.');
      await tx.execute(sql`UPDATE callcommand_action_runs SET provider_reference=${task.id},safe_result=${JSON.stringify({...fact,objectId:String(task.id)})}::jsonb
        WHERE tenant_id=${call.tenant_id} AND id=${run.id}`);
      return true;
    });
  }
  app.post('/v1/modules/callcommand-ai/twilio/voice/incoming', async (request, reply) => {
    try {
      const value = await signedTwilio(request); const sid = parseTwilioCallSid(value.CallSid); const to = normalizeE164(value.To,'To'); const from = normalizeE164(value.From,'From');
      const configured = await loadSecurityVoiceChannel(to);
      if (!configured.rows[0]) return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is unavailable.</Say><Hangup/></Response>');
      const channel = configured.rows[0] as Row;
      if (isProviderManagedCommercialLine(channel) && channel.commercial_realtime_ready !== true) {
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is unavailable.</Say><Hangup/></Response>');
      }
      const fingerprint = phoneFingerprint(from); const key = `twilio:${sid}`;
      const realtimeEligible = channel.commercial_realtime_ready === true && isRealtimeCallEligible(channel);
      const requiresConsent = realtimeEligible
        ? realtimeConsentRequired(channel)
        : legacyRecordingConsentRequired(channel);
      const recordingEnabledForCall = realtimeEligible
        ? realtimeRecordingEnabled(channel)
        : legacyRecordingPermitted(channel);
      const created = await db.transaction(async tx => {
        // Linearize creation of the persisted real inbound call with general
        // workflow publication before that call is admitted to live intake.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+String(channel.tenant_id)},0))`);
        const inserted = await tx.execute(sql`
          INSERT INTO callcommand_calls(
            tenant_id,channel_id,profile_id,phone_fingerprint,phone_masked,phone_e164,direction,purpose,
            provider,provider_call_sid,status,idempotency_key,recording_status
          ) VALUES (
            ${channel.tenant_id},${channel.id},${channel.resolved_profile_id},${fingerprint},${maskPhone(from)},${from},
            'inbound','support','twilio',${sid},'in_progress',${key},${recordingEnabledForCall ? 'pending' : 'disabled'}
          ) ON CONFLICT DO NOTHING RETURNING *
        `);
        const loaded = inserted.rows[0] ? inserted : await tx.execute(sql`
          SELECT * FROM callcommand_calls
          WHERE tenant_id=${channel.tenant_id} AND provider='twilio' AND provider_call_sid=${sid} AND idempotency_key=${key}
          FOR UPDATE
        `);
        const call = loaded.rows[0] as Row | undefined;
        if (!call || String(call.channel_id) !== String(channel.id)) {
          throw new CallCommandPhase35Error('Provider call conflicts with an existing tenant call', 'CALLCOMMAND_PROVIDER_CALL_CONFLICT', 409);
        }
        const replay = await recordIngestion({
          tenantId: String(channel.tenant_id), source:'twilio', eventId:`${sid}:incoming`,
          payloadHash:providerPayloadHash(value), callId:String(call.id),
        }, tx);
        const existingSession = await tx.execute(sql`
          SELECT * FROM callcommand_live_sessions WHERE tenant_id=${channel.tenant_id} AND call_id=${call.id}
          ORDER BY started_at,id LIMIT 1
        `);
        if (!existingSession.rows[0]) await tx.execute(sql`
          INSERT INTO callcommand_live_sessions(tenant_id,call_id,channel_id,provider_call_sid,state,caller_phone_masked)
          VALUES (${channel.tenant_id},${call.id},${channel.id},${sid},${requiresConsent ? 'consent' : 'intake'},${maskPhone(from)})
        `);
        return { call, duplicate: replay.duplicate };
      });
      const call = created.call;
      if(created.duplicate&&(call.error_code==='CALLCOMMAND_DIRECT_FORWARD_UNAVAILABLE'||(await db.execute(sql`SELECT 1 FROM callcommand_events WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND event_type='callcommand.direct_forward_unavailable' LIMIT 1`)).rows.length))
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>The human forwarding destination is currently unavailable. Please try again later.</Say><Hangup/></Response>');
      if(created.duplicate&&call.status==='blocked'&&call.error_code==='CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED')
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line requires a configuration review. Please try again later.</Say><Hangup/></Response>');
      if (created.duplicate && call.status === 'blocked' && String(call.error_code ?? '').startsWith('CAPACITY_')) {
        const settings = await db.execute(sql`SELECT overflow_policy FROM callcommand_tenant_runtime_settings WHERE tenant_id=${channel.tenant_id}`);
        const overflow = await buildCapacityOverflowTwiml(String(channel.tenant_id), String((settings.rows[0] as Row | undefined)?.overflow_policy ?? 'refuse'));
        const offer=overflow.policy==='refuse'?await preConversationCallbackOffer(call,false).catch(()=>null):null;
        return sendTwiml(reply, offer??overflow.twiml);
      }
      const laneInput={tenantId:String(channel.tenant_id),callId:String(call.id),idempotencyKey:`lane:${sid}`,providerCallSid:sid};
      let admission=await acquireCallCommandLane(laneInput);
      if (!admission.admitted && !created.duplicate && admission.code==='CALLCOMMAND_RECONCILIATION_REQUIRED'
        && await recoverCallCommandExpiredFailedLane(String(channel.tenant_id))) {
        admission=await acquireCallCommandLane(laneInput);
      }
      if (!admission.admitted) {
        const overflow = await buildCapacityOverflowTwiml(String(channel.tenant_id), String(admission.overflowPolicy ?? 'refuse'));
        const sessionState = overflow.policy === 'voicemail' ? 'voicemail' : overflow.policy === 'forward' ? 'transferring' : overflow.policy === 'queue' ? 'holding' : 'failed';
        await db.execute(sql`
          UPDATE callcommand_calls SET status='blocked',error_code=${`CAPACITY_${admission.code ?? 'REFUSED'}`},recording_status=CASE WHEN ${overflow.policy==='voicemail-unavailable'} THEN 'disabled' ELSE recording_status END,updated_at=NOW()
          WHERE tenant_id=${channel.tenant_id} AND id=${call.id}
        `);
        await db.execute(sql`
          UPDATE callcommand_live_sessions SET state=${sessionState},updated_at=NOW(),ended_at=${overflow.policy === 'refuse'||overflow.policy==='voicemail-unavailable' ? new Date() : null}
          WHERE tenant_id=${channel.tenant_id} AND call_id=${call.id} AND ended_at IS NULL
        `);
        const offer=overflow.policy==='refuse'?await preConversationCallbackOffer(call,!created.duplicate).catch(()=>null):null;
        return sendTwiml(reply, offer??overflow.twiml);
      }
      const security = await beginSecurityConfirmation(securityCall(call));
      if(security&&'requiresConfigurationReview' in security)
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line requires a configuration review. Please try again later.</Say><Hangup/></Response>');
      if(security?.outcome==='pending')return sendTwiml(reply,buildSecurityConfirmationTwiml(String(call.id),security.attempt));
      return continueGeneralInbound(reply,channel,call,sid,created.duplicate);
    } catch (error) {
      if ((error as any)?.statusCode === 403) return reply.code(403).send({ error:'Invalid signature',code:'CALLCOMMAND_SIGNATURE_INVALID' });
      if ((error as any)?.code === 'CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT') return reply.code(409).send({ error:'Webhook replay conflicts with the original event',code:'CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT' });
      return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is temporarily unavailable.</Say><Hangup/></Response>');
    }
  });

  app.post('/v1/modules/callcommand-ai/twilio/voice/consent', async (request, reply) => {
    try {
      const value = await signedTwilio(request); const sid = parseTwilioCallSid(value.CallSid); const call = await loadProviderCall(sid,String((request.query as Row)?.call_id ?? '')); if (!call) throw new CallCommandPhase35Error('Call not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      const configured = await db.execute(sql`
        SELECT c.*,p.status AS profile_status,p.recording_policy,p.transcription_policy,
          settings.realtime_enabled,
          (
            a.id IS NOT NULL AND a.status='active' AND a.health_status='healthy'
            AND secret.id IS NOT NULL AND secret.revoked_at IS NULL
            AND c.provider_number_sid IS NOT NULL AND c.provider_number_status='active'
            AND c.provider_verified_at IS NOT NULL
            AND c.health_status='healthy' AND c.health_checked_at IS NOT NULL
            AND c.lifecycle_state='ACTIVE'
            AND (
              c.billing_status IN ('included','active')
              OR (c.billing_status='grace_period' AND c.billing_grace_expires_at>NOW())
            )
          ) AS commercial_realtime_ready
        FROM callcommand_channels c
        JOIN callcommand_profiles p
          ON p.tenant_id=c.tenant_id AND p.id=c.profile_id AND p.deleted_at IS NULL
        LEFT JOIN callcommand_telephony_accounts a
          ON a.tenant_id=c.tenant_id AND a.id=c.telephony_account_id AND a.archived_at IS NULL
        LEFT JOIN shared_secret_references secret
          ON secret.tenant_id=a.tenant_id AND secret.id=a.secret_reference_id
        LEFT JOIN callcommand_tenant_runtime_settings settings ON settings.tenant_id=c.tenant_id
        WHERE c.tenant_id=${call.tenant_id} AND c.id=${call.channel_id}
        LIMIT 1
      `);
      const channel = configured.rows[0] as Row | undefined;
      if (!channel) throw new CallCommandPhase35Error('Call configuration is unavailable','CALLCOMMAND_CONFIGURATION_UNAVAILABLE',409);
      if (isProviderManagedCommercialLine(channel) && channel.commercial_realtime_ready !== true) {
        await db.transaction(async tx => {
          await tx.execute(sql`
            UPDATE callcommand_calls SET status='failed',realtime_status='failed',
              error_code='CALLCOMMAND_COMMERCIAL_LINE_NOT_READY',realtime_error_code='CALLCOMMAND_COMMERCIAL_LINE_NOT_READY',
              completed_at=COALESCE(completed_at,NOW()),ended_at=COALESCE(ended_at,NOW()),updated_at=NOW()
            WHERE tenant_id=${call.tenant_id} AND id=${call.id}
          `);
          await tx.execute(sql`
            UPDATE callcommand_live_sessions SET state='failed',ended_at=COALESCE(ended_at,NOW()),
              sequence=sequence+1,updated_at=NOW()
            WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL
          `);
        });
        await releaseCallCommandLane({
          tenantId:String(call.tenant_id),callId:String(call.id),reason:'commercial_line_not_ready',
        });
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is unavailable.</Say><Hangup/></Response>');
      }
      const activeLease = await db.execute(sql`SELECT id FROM callcommand_lane_leases WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND status='active' AND expires_at>NOW() LIMIT 1`);
      if (!activeLease.rows[0]) throw new CallCommandPhase35Error('Call capacity is no longer active','CALLCOMMAND_LANE_NOT_ACTIVE',409);
      if(channel.product_mode!=='msp'&&channel.routing_mode!=='msp'&&value.Digits==='1'&&
        !isWithinBusinessHours(channel.business_hours,new Date(),String(channel.timezone))&&channel.after_hours_behavior!=='ai_intake'){
        // A consent response cannot authorize a different route after schedule
        // transition. End safely rather than recording or redialing unexpectedly.
        await db.execute(sql`UPDATE callcommand_calls SET recording_status='disabled',status='blocked',error_code='CALLCOMMAND_CLOSED_HOURS_ROUTE_CHANGED',completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND recording_sid IS NULL`);
        await db.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
        await releaseCallCommandLane({tenantId:String(call.tenant_id),callId:String(call.id),reason:'closed_hours_route_changed'});
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Business hours have changed. Please call again to use the current routing options.</Say><Hangup/></Response>');
      }
      const eventId = `${sid}:consent:${value.Digits || (String((request.query as Row)?.timeout)==='1' ? 'timeout' : 'none')}`; const replay = await recordIngestion({ tenantId:String(call.tenant_id),source:'twilio',eventId,payloadHash:providerPayloadHash(value),callId:String(call.id) });
      const gather = `/v1/modules/callcommand-ai/twilio/voice/gather?call_id=${encodeURIComponent(String(call.id))}`; const recording = `/v1/modules/callcommand-ai/twilio/voice/recording?call_id=${encodeURIComponent(String(call.id))}`;
      if (value.Digits === '1') {
        if (!replay.duplicate) {
          await db.transaction(async tx => {
            const consent = await tx.execute(sql`
              INSERT INTO callcommand_consents(
                tenant_id,phone_fingerprint,phone_masked,phone_e164,purpose,source,evidence
              ) VALUES (
                ${call.tenant_id},${call.phone_fingerprint},${call.phone_masked},${call.phone_e164},
                'support','twilio_dtmf_intake',${`Caller pressed 1 during signed Twilio call ${sid} to consent to automated intake and enabled recording.`}
              ) RETURNING id
            `);
            await tx.execute(sql`
              UPDATE callcommand_calls SET consent_id=${(consent.rows[0] as Row).id},updated_at=NOW()
              WHERE tenant_id=${call.tenant_id} AND id=${call.id}
            `);
          });
        }
        if (channel.product_mode === 'msp') {
          const {prepareAssociatedMspRealtimeIntake,prepareUnverifiedMspRealtimeIntake}=await import('./callcommand-realtime-routes.js');
          const resumeInput={tenantId:String(call.tenant_id),callId:String(call.id),providerCallSid:sid};
          const resumed = await prepareAssociatedMspRealtimeIntake(resumeInput) ?? await prepareUnverifiedMspRealtimeIntake(resumeInput);
          if (resumed) return sendTwiml(reply,resumed);
          await releaseCallCommandLane({tenantId:String(call.tenant_id),callId:String(call.id),reason:'msp_realtime_unavailable_after_consent'});
          await db.execute(sql`UPDATE callcommand_calls SET status='failed',realtime_status='failed',error_code='MSP_REALTIME_UNAVAILABLE',completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${call.id}`);
          return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Automated intake is unavailable. Please contact your support provider directly.</Say><Hangup/></Response>');
        }
        // The MSP branch above exits independently. Preserve the existing
        // authorized Realtime policy; strict legacy permission applies only to
        // the legacy route.
        const recordingEnabled = channel.commercial_realtime_ready===true&&isRealtimeCallEligible(channel)
          ? realtimeRecordingEnabled(channel) : legacyRecordingPermitted(channel);
        let recordingReady = !recordingEnabled || ['pending','ready'].includes(String(call.recording_status));
        if (!replay.duplicate && recordingEnabled) {
          const started = await startTwilioCallRecording({ callSid:sid,recordingStatusCallbackUrl:recording });
          recordingReady = started.ok;
          await db.execute(sql`
            UPDATE callcommand_calls SET recording_status=${started.ok ? 'pending' : 'failed'},
              recording_sid=${started.recordingSid ?? null},error_code=${started.ok ? null : 'RECORDING_PROVIDER_UNAVAILABLE'},updated_at=NOW()
            WHERE tenant_id=${call.tenant_id} AND id=${call.id}
          `);
        } else if (!recordingEnabled) {
          await db.execute(sql`
            UPDATE callcommand_calls SET recording_status='disabled',error_code=NULL,updated_at=NOW()
            WHERE tenant_id=${call.tenant_id} AND id=${call.id}
          `);
        }
        await db.execute(sql`
          UPDATE callcommand_ingestion_events SET status=${recordingReady ? 'provider_confirmed' : 'failed'},processed_at=NOW()
          WHERE tenant_id=${call.tenant_id} AND source='twilio' AND provider_event_id=${eventId}
        `);
        await db.execute(sql`
          UPDATE callcommand_live_sessions SET state=${recordingReady ? 'intake' : 'failed'},
            ended_at=${recordingReady ? null : new Date()},sequence=sequence+1,updated_at=NOW()
          WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL
        `);
        if (!recordingReady) {
          await db.execute(sql`
            UPDATE callcommand_calls SET status='failed',completed_at=NOW(),ended_at=NOW(),updated_at=NOW()
            WHERE tenant_id=${call.tenant_id} AND id=${call.id}
          `);
          await releaseCallCommandLane({ tenantId:String(call.tenant_id),callId:String(call.id),reason:'consent_recording_failed' });
          return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Recording could not be started, so this call will end safely. Please try again later.</Say><Hangup/></Response>');
        }
        if (channel.commercial_realtime_ready === true && isRealtimeCallEligible(channel)) {
          try {
            const sipTwiml = await buildRealtimeSipForCall(channel,call,sid);
            await markRealtimeSipPending(channel,call);
            return sendTwiml(reply,sipTwiml);
          } catch (error) {
            await failRealtimeSipSetup(channel,call,safeFailureCode(error,'CALLCOMMAND_REALTIME_NOT_CONFIGURED'));
            return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is temporarily unavailable.</Say><Hangup/></Response>');
          }
        }
        return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" speechTimeout="auto" timeout="6" action="${xml(gather)}" method="POST"><Say>Thank you. How may I help you today?</Say></Gather><Hangup/></Response>`);
      }
      if (value.Digits === '2') {
        await db.execute(sql`UPDATE callcommand_calls SET recording_status='disabled',status='canceled',error_code='CONSENT_DECLINED',completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${call.id}`);
        await db.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
        await releaseCallCommandLane({ tenantId:String(call.tenant_id), callId:String(call.id), reason:'consent_declined' });
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Consent was declined. This call will end now.</Say><Hangup/></Response>');
      }
      await db.execute(sql`UPDATE callcommand_calls SET status='blocked',error_code='CONSENT_NO_RESPONSE',completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${call.id}`);
      await db.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
      await releaseCallCommandLane({ tenantId:String(call.tenant_id), callId:String(call.id), reason:'consent_no_response' });
      return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Consent was not received. This call will end now.</Say><Hangup/></Response>');
    } catch (error) { return (error as any)?.statusCode === 403 ? reply.code(403).send({error:'Invalid signature',code:'CALLCOMMAND_SIGNATURE_INVALID'}) : sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This request is unavailable.</Say><Hangup/></Response>'); }
  });

  app.post('/v1/modules/callcommand-ai/twilio/voice/gather', async (request, reply) => {
    let callForFailure: Row | null = null;
    try {
      const value = await signedTwilio(request); const sid = parseTwilioCallSid(value.CallSid); const call = await loadProviderCall(sid,String((request.query as Row)?.call_id ?? '')); if (!call) throw new CallCommandPhase35Error('Call not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      callForFailure = call;
      const loaded = await db.execute(sql`
        SELECT s.*,p.intake_fields,p.product_mode
        FROM callcommand_live_sessions s
        JOIN callcommand_profiles p ON p.tenant_id=s.tenant_id AND p.id=${call.profile_id}
        JOIN callcommand_lane_leases l ON l.tenant_id=s.tenant_id AND l.call_id=s.call_id AND l.status='active' AND l.expires_at>NOW()
        WHERE s.tenant_id=${call.tenant_id} AND s.call_id=${call.id} AND s.ended_at IS NULL LIMIT 1
      `);
      if (!loaded.rows[0]) throw new CallCommandPhase35Error('Live session not found','CALLCOMMAND_SESSION_NOT_FOUND',404);
      const session = loaded.rows[0] as Row; const speech = cleanText(value.SpeechResult,'SpeechResult',500,true); if (!speech) {
        await db.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${session.id}`);
        await db.execute(sql`UPDATE callcommand_calls SET status='failed',error_code='GATHER_NO_RESPONSE',completed_at=NOW(),ended_at=NOW(),updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${call.id}`);
        await releaseCallCommandLane({ tenantId:String(call.tenant_id), callId:String(call.id), reason:'gather_no_response' });
        callForFailure = null;
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>We did not receive a response. Goodbye.</Say><Hangup/></Response>');
      }
      const schema = normalizeIntakeSchema(session.intake_fields ?? []); const collected = { ...(session.collected_data ?? {}) }; const current = collected._lastQuestionKey ? schema.find(field=>field.key===collected._lastQuestionKey) : nextIntakeQuestion(schema,collected);
      const transcript = `${session.transcript_tail || ''}\nCaller: ${speech}`.trim().slice(-12000);
      delete collected._lastQuestionKey;
      const instructions = await compiledCallInstructions(String(call.tenant_id), String(call.profile_id));
      const decisionContext = `${transcript.slice(-900)}\n\nSERVER-COMPILED BUSINESS INSTRUCTIONS:\n${instructions}`;
      const decision=await decideReceptionistTurn({productMode:String(session.product_mode ?? 'general'),schema,collected,currentField:current ?? null,speech,transcript:decisionContext});
      Object.assign(collected,decision.collected); const next=decision.next;
      if (next) {
        collected._lastQuestionKey=next.key; await db.execute(sql`UPDATE callcommand_live_sessions SET collected_data=${JSON.stringify(collected)}::jsonb,transcript_tail=${transcript},state='intake',sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${session.id}`);
        callForFailure = null;
        const action = `/v1/modules/callcommand-ai/twilio/voice/gather?call_id=${encodeURIComponent(String(call.id))}`; return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" speechTimeout="auto" timeout="6" action="${xml(action)}" method="POST"><Say>${xml(decision.publicResponse)}</Say></Gather><Hangup/></Response>`);
      }
      await db.execute(sql`UPDATE callcommand_live_sessions SET collected_data=${JSON.stringify(collected)}::jsonb,transcript_tail=${transcript},state='completed',ended_at=NOW(),sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${session.id}`);
      await processCall({ tenantId:String(call.tenant_id),userId:await tenantCallCustodian(String(call.tenant_id),call.created_by_user_id ? String(call.created_by_user_id) : null),callId:String(call.id),transcript,mode:'auto',correlationId:request.id });
      await releaseCallCommandLane({ tenantId:String(call.tenant_id), callId:String(call.id), reason:'gather_completed' });
      callForFailure = null;
      return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>Thank you. Your request has been recorded and routed. Goodbye.</Say><Hangup/></Response>');
    } catch (error) {
      if (callForFailure) {
        await db.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=COALESCE(ended_at,NOW()),updated_at=NOW() WHERE tenant_id=${callForFailure.tenant_id} AND call_id=${callForFailure.id} AND ended_at IS NULL`);
        await releaseCallCommandLane({ tenantId:String(callForFailure.tenant_id), callId:String(callForFailure.id), reason:'gather_failed' });
      }
      request.log.error({ err:error, code:(error as any)?.code, callId:callForFailure?.id ?? null }, 'CallCommand live gather failed');
      return (error as any)?.statusCode === 403 ? reply.code(403).send({error:'Invalid signature',code:'CALLCOMMAND_SIGNATURE_INVALID'}) : sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This request is temporarily unavailable.</Say><Hangup/></Response>');
    }
  });

  app.post('/v1/modules/callcommand-ai/twilio/voice/recording', async (request, reply) => {
    let callForFailure: Row | null = null;
    let recordingEventId: string | null = null;
    const processingOwner = randomUUID();
    try {
      const value = await signedTwilio(request); const sid = parseTwilioCallSid(value.CallSid); const call = await loadProviderCall(sid,String((request.query as Row)?.call_id ?? '')); if (!call) throw new CallCommandPhase35Error('Call not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      if (['disabled','deleted'].includes(String(call.recording_status))) throw new CallCommandPhase35Error('Recording was not consented','CALLCOMMAND_RECORDING_NOT_CONSENTED',409);
      const recordingSid = String(value.RecordingSid ?? ''); if (!/^RE[A-Za-z0-9]{20,62}$/.test(recordingSid)) throw new CallCommandPhase35Error('Recording identifier is invalid');
      recordingEventId = `${sid}:recording:${recordingSid}`;
      const claim = await db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`callcommand-recording:${call.id}`},0))`);
        const saved=(await tx.execute(sql`SELECT c.recording_sid,c.recording_status,c.consent_id,c.profile_id,c.channel_id,ch.recording_enabled,ch.require_recording_consent,p.recording_policy,p.transcription_policy,ch.product_mode,ch.routing_mode
          FROM callcommand_calls c JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
          JOIN callcommand_profiles p ON p.tenant_id=c.tenant_id AND p.id=c.profile_id AND p.deleted_at IS NULL
          WHERE c.tenant_id=${call.tenant_id} AND c.id=${call.id} AND ch.profile_id=c.profile_id AND ch.deleted_at IS NULL LIMIT 1 FOR UPDATE OF c`)).rows[0] as Row|undefined;
        if(!saved||['disabled','deleted'].includes(String(saved.recording_status))||!legacyRecordingPermitted(saved)||legacyRecordingConsentRequired(saved)&&!saved.consent_id||saved.transcription_policy==='disabled')
          throw new CallCommandPhase35Error('Recording was not authorized','CALLCOMMAND_RECORDING_NOT_CONSENTED',409);
        if(saved.recording_sid!==recordingSid){
          const issued=!saved.recording_sid&&(await tx.execute(sql`SELECT 1 FROM callcommand_ingestion_events WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND source='twilio' AND provider_event_id=${`${sid}:voicemail-authorized`} AND status='processed' LIMIT 1`)).rows[0];
          if(!issued||!legacyVoicemailPermitted(saved,saved))throw new CallCommandPhase35Error('Recording was not authorized','CALLCOMMAND_RECORDING_NOT_CONSENTED',409);
          await tx.execute(sql`UPDATE callcommand_calls SET recording_sid=${recordingSid},updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND recording_sid IS NULL`);
        }
        const receipt = await recordIngestion({tenantId:String(call.tenant_id),source:'twilio',eventId:recordingEventId!,payloadHash:providerPayloadHash(value),callId:String(call.id),status:'processing'},tx);
        if (receipt.duplicate && receipt.event.status === 'processed') return false;
        if (receipt.duplicate && receipt.event.status === 'processing' && receipt.event.processing_lease_expires_at
          && new Date(receipt.event.processing_lease_expires_at).getTime()>Date.now()) {
          throw new CallCommandPhase35Error('Recording processing is already active','CALLCOMMAND_RECORDING_PROCESSING',409);
        }
        await tx.execute(sql`UPDATE callcommand_ingestion_events SET status='processing',processing_owner=${processingOwner},processing_lease_expires_at=NOW()+INTERVAL '2 minutes',error_code=NULL WHERE id=${receipt.event.id}`);
        return true;
      });
      if (!claim) {callForFailure=null;return {ok:true,duplicate:true};}
      callForFailure=call;
      // Post-call recording processing is authorized by the signed provider
      // callback and consent. An ended call no longer holds voice capacity.
      const content = await fetchTwilioRecording(recordingSid); if (!content) throw Object.assign(new Error('Twilio recording download was unavailable'),{code:'CALLCOMMAND_RECORDING_PROVIDER_UNAVAILABLE'});
      const creator = await tenantCallCustodian(String(call.tenant_id),call.created_by_user_id ? String(call.created_by_user_id) : null);
      const attachment = await createAttachment({ tenantId:String(call.tenant_id),moduleId:await moduleId(),objectType:'call_recording',objectId:String(call.id),originalName:`twilio-${recordingSid}.mp3`,declaredMimeType:'audio/mpeg',content,createdByUserId:creator,correlationId:request.id });
      let transcript = await fetchTwilioTranscription(recordingSid); let transcriptionProvider = 'twilio';
      if (!transcript) { const result = await transcribeCallAudio(content,`twilio-${recordingSid}.mp3`); transcript=result.transcript; transcriptionProvider=result.provider; }
      await db.execute(sql`UPDATE callcommand_calls SET recording_sid=${recordingSid},recording_attachment_id=${String((attachment as Row).id)},recording_status='pending',transcript=${transcript},updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND id=${call.id}`);
      await processCall({ tenantId:String(call.tenant_id),userId:creator,callId:String(call.id),transcript,mode:'auto',correlationId:request.id });
      await db.execute(sql`UPDATE callcommand_ingestion_events SET status='processed',processed_at=NOW(),processing_owner=NULL,processing_lease_expires_at=NULL WHERE tenant_id=${call.tenant_id} AND source='twilio' AND provider_event_id=${recordingEventId} AND processing_owner=${processingOwner}`);
      await releaseCallCommandLane({ tenantId:String(call.tenant_id), callId:String(call.id), reason:'recording_processed' });
      callForFailure = null;
      return reply.code(202).send({ ok:true,duplicate:false,recording:{ attachmentId:String((attachment as Row).id),scanStatus:(attachment as Row).scan_status ?? 'pending' },transcription:{ provider:transcriptionProvider,status:'completed' } });
    } catch (error) {
      if (callForFailure && recordingEventId) await db.execute(sql`UPDATE callcommand_ingestion_events SET status='failed',error_code=${safeFailureCode(error,'CALLCOMMAND_RECORDING_FAILED')},processing_owner=NULL,processing_lease_expires_at=NULL WHERE tenant_id=${callForFailure.tenant_id} AND source='twilio' AND provider_event_id=${recordingEventId} AND processing_owner=${processingOwner}`);
      if (callForFailure) await releaseCallCommandLane({ tenantId:String(callForFailure.tenant_id), callId:String(callForFailure.id), reason:'recording_failed' });
      if ((error as any)?.statusCode === 403) return reply.code(403).send({error:'Invalid signature',code:'CALLCOMMAND_SIGNATURE_INVALID'}); const code=String((error as any)?.code ?? 'CALLCOMMAND_RECORDING_FAILED'); return reply.code(code.includes('UNAVAILABLE') ? 503 : 400).send({error:(error as Error).message,code,providerActionConfirmed:false});
    }
  });

  app.post('/v1/modules/callcommand-ai/twilio/voice/refer', async (request, reply) => {
    try {
      const value = await signedTwilio(request);
      const sid = parseTwilioCallSid(value.ParentCallSid || value.CallSid);
      const call = await loadProviderCall(sid, String((request.query as Row)?.call_id ?? ''));
      if (!call || !call.openai_realtime_call_id || !['in_progress','answered','connected'].includes(String(call.status))) {
        throw new CallCommandPhase35Error('Active call was not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      }
      // The carrier's Refer-To is never destination authority. Match it to the
      // already-reserved server transfer and revalidate its tenant target.
      const targetPhone = /^tel:\+[1-9][0-9]{7,14}$/.test(value.ReferTransferTarget ?? '')
        ? value.ReferTransferTarget.slice(4) : null;
      const pending = await db.execute(sql`
        SELECT log.id,target.phone_e164,target.business_hours AS target_business_hours,channel.business_hours AS channel_business_hours,channel.timezone,channel.product_mode,channel.routing_mode FROM callcommand_transfer_logs log
        JOIN callcommand_transfer_targets target ON target.tenant_id=log.tenant_id AND target.id=log.target_id
          AND target.kind='external' AND target.status='active' AND target.verified_at IS NOT NULL AND target.deleted_at IS NULL
        JOIN callcommand_channels channel ON channel.tenant_id=log.tenant_id AND channel.id=${call.channel_id}
          AND channel.status='active' AND channel.deleted_at IS NULL
        JOIN modules module ON module.slug='callcommand-ai' AND module.status='live'
        JOIN tenant_modules access ON access.tenant_id=log.tenant_id AND access.module_id=module.id AND access.status='enabled'
        WHERE log.tenant_id=${call.tenant_id} AND log.call_id=${call.id} AND log.provider='openai'
          AND log.status IN ('requested','provider_accepted','dialing') AND target.phone_e164=${targetPhone}
        ORDER BY log.created_at DESC,log.id DESC LIMIT 1
      `);
      const transfer = pending.rows[0] as Row | undefined;
      if (!transfer) throw new CallCommandPhase35Error('Transfer is not authorized','TARGET_NOT_SERVER_VERIFIED',403);
      const closedGeneral=transfer.product_mode==='general'&&transfer.routing_mode!=='msp'&&!isWithinBusinessHours(transfer.target_business_hours,new Date(),String(transfer.timezone));
      const closedNow=await db.transaction(async tx => {
        const receipt = await recordIngestion({tenantId:String(call.tenant_id),source:'twilio_refer',
          eventId:`${sid}:refer:${transfer.id}`,payloadHash:providerPayloadHash(value),callId:String(call.id)},tx);
        if (!receipt.duplicate) await tx.execute(sql`
          UPDATE callcommand_transfer_logs SET status=${closedGeneral?'failed':'dialing'},completed_at=CASE WHEN ${closedGeneral} THEN NOW() ELSE completed_at END WHERE tenant_id=${call.tenant_id} AND id=${transfer.id}
        `);
        if(closedGeneral&&!receipt.duplicate){
          await tx.execute(sql`INSERT INTO callcommand_events(tenant_id,call_id,event_type,safe_payload)
            VALUES (${call.tenant_id},${call.id},'provider.twilio.transfer_schedule_closed',${JSON.stringify({carrierConnectionConfirmed:false,humanConnectionConfirmed:false,outcome:'outside_schedule'})}::jsonb)`);
          await tx.execute(sql`UPDATE callcommand_calls SET status='completed',disposition='follow_up_required',realtime_status='completed',
            completed_at=COALESCE(completed_at,NOW()),ended_at=COALESCE(ended_at,NOW()),updated_at=NOW()
            WHERE tenant_id=${call.tenant_id} AND id=${call.id}`);
          await tx.execute(sql`UPDATE callcommand_live_sessions SET state='completed',ended_at=COALESCE(ended_at,NOW()),sequence=sequence+1,updated_at=NOW()
            WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
        }
        return closedGeneral&&!receipt.duplicate;
      });
      if(closedNow){
        closeCallCommandRealtimeSideband(String(call.id));
        await releaseCallCommandLane({tenantId:String(call.tenant_id),callId:String(call.id),reason:'realtime_transfer_finished'});
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>The requested team is outside its scheduled hours. Please call during business hours.</Say><Hangup/></Response>');
      }
      const firstContact=await db.execute(sql`SELECT GREATEST(0,FLOOR(EXTRACT(EPOCH FROM event.created_at+INTERVAL '5 minutes'-NOW())))::integer AS remaining_seconds
        FROM callcommand_msp_call_contexts context JOIN callcommand_msp_call_events event
          ON event.tenant_id=context.tenant_id AND event.call_context_id=context.id AND event.event_type='unverified.voice.admitted'
        WHERE context.tenant_id=${call.tenant_id} AND context.call_id=${call.id} LIMIT 1`);
      const remaining=(firstContact.rows[0] as Row|undefined)?.remaining_seconds;
      if(remaining!==undefined && (!firstContactChannelEnabled(call.channel_id) || Number(remaining)<1 || !isWithinBusinessHours(transfer.target_business_hours,new Date(),String(transfer.timezone)) || !isWithinBusinessHours(transfer.channel_business_hours,new Date(),String(transfer.timezone)))){
        return sendTwiml(reply,'<?xml version="1.0" encoding="UTF-8"?><Response><Say>This intake session has ended. Please contact support directly.</Say><Hangup/></Response>');
      }
      const timeLimit=remaining===undefined ? '' : ` timeLimit="${Math.min(300,Number(remaining))}"`;
      const resultPath = `/v1/modules/callcommand-ai/twilio/voice/transfer-result?call_id=${encodeURIComponent(String(call.id))}&transfer_id=${encodeURIComponent(String(transfer.id))}`;
      // Bounded carrier dialing; a failed/no-answer leg always reaches the
      // signed result callback, speaks a fallback, and hangs up cleanly.
      return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true" timeout="20"${timeLimit} action="${xml(resultPath)}" method="POST"><Number>${xml(String(transfer.phone_e164))}</Number></Dial></Response>`);
    } catch (error) {
      if ((error as any)?.code === 'CALLCOMMAND_SIGNATURE_INVALID') return reply.code(403).send({code:'CALLCOMMAND_SIGNATURE_INVALID'});
      return reply.code(Number((error as any)?.statusCode) || 503).send({code:safeFailureCode(error,'CALLCOMMAND_TRANSFER_FAILED')});
    }
  });

  app.post('/v1/modules/callcommand-ai/twilio/voice/transfer-result', async (request, reply) => {
    try {
      const value = await signedTwilio(request);
      const sid = parseTwilioCallSid(value.CallSid);
      const call = await loadProviderCall(sid,String((request.query as Row)?.call_id ?? ''));
      if (!call) throw new CallCommandPhase35Error('Call was not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      const transferId = String((request.query as Row)?.transfer_id ?? '');
      const transfer = (await db.execute(sql`
        SELECT id,status FROM callcommand_transfer_logs WHERE tenant_id=${call.tenant_id} AND call_id=${call.id}
          AND id=${transferId} AND provider='openai' AND status IN ('dialing','completed','failed') LIMIT 1
      `)).rows[0] as Row | undefined;
      if (!transfer) throw new CallCommandPhase35Error('Transfer was not found','CALLCOMMAND_TRANSFER_NOT_FOUND',404);
      const outcome = String(value.DialCallStatus ?? '');
      if (!['completed','busy','no-answer','failed','canceled'].includes(outcome)) {
        throw new CallCommandPhase35Error('Transfer outcome is invalid','CALLCOMMAND_TRANSFER_OUTCOME_INVALID');
      }
      const connected = outcome === 'completed';
      await db.transaction(async tx => {
        const receipt = await recordIngestion({tenantId:String(call.tenant_id),source:'twilio_transfer_result',
          eventId:`${sid}:transfer:${transferId}`,payloadHash:providerPayloadHash(value),callId:String(call.id)},tx);
        if (receipt.duplicate) return;
        await tx.execute(sql`
          UPDATE callcommand_transfer_logs SET status=${connected ? 'completed' : 'failed'},completed_at=NOW()
          WHERE tenant_id=${call.tenant_id} AND id=${transferId}
        `);
        await tx.execute(sql`
          INSERT INTO callcommand_events(tenant_id,call_id,event_type,safe_payload)
          VALUES (${call.tenant_id},${call.id},'provider.twilio.transfer_result',
            ${JSON.stringify({carrierConnectionConfirmed:connected,humanConnectionConfirmed:false,outcome})}::jsonb)
        `);
        // A configured callback fallback offers an explicit caller choice;
        // a failed transfer alone never authorizes outreach or creates a task.
        if(!connected&&outcome!=='canceled'){
          const policy=(await tx.execute(sql`SELECT p.id,p.version FROM callcommand_profiles p
            JOIN callcommand_channels ch ON ch.tenant_id=p.tenant_id AND ch.profile_id=p.id
            JOIN modules m ON m.slug='callcommand-ai' AND m.status='live'
            JOIN tenant_modules access ON access.tenant_id=ch.tenant_id AND access.module_id=m.id AND access.status='enabled'
            WHERE p.tenant_id=${call.tenant_id} AND p.id=${call.profile_id} AND ch.id=${call.channel_id}
            AND p.status='active' AND p.deleted_at IS NULL AND p.product_mode='general' AND p.fallback_behavior='callback'
            AND ch.status='active' AND ch.deleted_at IS NULL AND ch.product_mode='general' AND ch.routing_mode<>'msp'
            AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts x WHERE x.tenant_id=ch.tenant_id AND x.call_id=${call.id})
            LIMIT 1 FOR SHARE OF p,ch`)).rows[0];
          if(policy)await tx.execute(sql`INSERT INTO callcommand_events(tenant_id,call_id,event_type,safe_payload)
            VALUES (${call.tenant_id},${call.id},'provider.twilio.transfer_callback_offered',${JSON.stringify({transferId,profileId:policy.id,profileVersion:policy.version})}::jsonb)`);
        }
        await tx.execute(sql`
          UPDATE callcommand_calls SET status='completed',disposition=${connected ? 'transferred' : 'follow_up_required'},realtime_status='completed',
            completed_at=COALESCE(completed_at,NOW()),ended_at=COALESCE(ended_at,NOW()),updated_at=NOW()
          WHERE tenant_id=${call.tenant_id} AND id=${call.id}
        `);
        await tx.execute(sql`
          UPDATE callcommand_live_sessions SET state='completed',ended_at=COALESCE(ended_at,NOW()),sequence=sequence+1,updated_at=NOW()
          WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL
        `);
      });
      closeCallCommandRealtimeSideband(String(call.id));
      await releaseCallCommandLane({tenantId:String(call.tenant_id),callId:String(call.id),reason:'realtime_transfer_finished'});
      const offer=!connected&&(await db.execute(sql`SELECT 1 FROM callcommand_events WHERE tenant_id=${call.tenant_id} AND call_id=${call.id}
        AND event_type='provider.twilio.transfer_callback_offered' AND safe_payload->>'transferId'=${transferId}
        AND created_at>NOW()-INTERVAL '5 minutes' LIMIT 1`)).rows[0];
      if(offer){
        const path=`/v1/modules/callcommand-ai/twilio/voice/transfer-callback-choice?call_id=${encodeURIComponent(String(call.id))}&transfer_id=${encodeURIComponent(transferId)}`;
        return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="dtmf" numDigits="1" timeout="8" action="${xml(path)}" method="POST"><Say>The person you requested is unavailable. Press 1 to record a request for human follow-up, or press 2 to end this call. A response time cannot be promised.</Say></Gather><Hangup/></Response>`);
      }
      return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response>${connected ? '' : '<Say>The person you requested is unavailable. The unsuccessful transfer was recorded. Goodbye.</Say>'}<Hangup/></Response>`);
    } catch (error) {
      if ((error as any)?.code === 'CALLCOMMAND_SIGNATURE_INVALID') return reply.code(403).send({code:'CALLCOMMAND_SIGNATURE_INVALID'});
      return reply.code(Number((error as any)?.statusCode) || 503).send({code:safeFailureCode(error,'CALLCOMMAND_TRANSFER_FAILED')});
    }
  });


  app.post('/v1/modules/callcommand-ai/twilio/voice/transfer-callback-choice',async(request,reply)=>{
    try{
      const value=await signedTwilio(request),query=(request.query??{}) as Row,callId=String(query.call_id??''),transferId=String(query.transfer_id??'');
      if(query.kind==='capacity'||query.kind==='sip-failure'){
        if(Object.keys(query).length!==2||!/^[a-f0-9-]{36}$/i.test(callId)||transferId)throw new CallCommandPhase35Error('Exact busy call reference required','CALLCOMMAND_CALL_NOT_FOUND',404);
        const call=await loadProviderCall(parseTwilioCallSid(value.CallSid),callId);
        if(!call||call.direction!=='inbound')throw new CallCommandPhase35Error('Call was not found','CALLCOMMAND_CALL_NOT_FOUND',404);
        const recorded=await recordPreConversationCallerChoice(call,value,query.kind);
        return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response><Say>${recorded?'Your request for human follow-up has been recorded. No response time is promised.':'No follow-up request was recorded.'} Goodbye.</Say><Hangup/></Response>`);
      }

      if(!/^[a-f0-9-]{36}$/i.test(callId)||!/^[a-f0-9-]{36}$/i.test(transferId))
        throw new CallCommandPhase35Error('Exact transfer reference required','CALLCOMMAND_TRANSFER_NOT_FOUND',404);
      const call=await loadProviderCall(parseTwilioCallSid(value.CallSid),callId);
      if(!call||call.direction!=='inbound')throw new CallCommandPhase35Error('Call was not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      const recorded=await db.transaction(async tx=>{
        const current=(await tx.execute(sql`SELECT id FROM callcommand_calls WHERE tenant_id=${call.tenant_id} AND id=${call.id} FOR UPDATE`)).rows[0];
        if(!current)return false;
        const offer=(await tx.execute(sql`SELECT e.safe_payload,e.created_at FROM callcommand_events e JOIN callcommand_transfer_logs t
          ON t.tenant_id=e.tenant_id AND t.call_id=e.call_id AND t.id=${transferId} AND t.provider='openai' AND t.status='failed' AND t.completed_at IS NOT NULL
          WHERE e.tenant_id=${call.tenant_id} AND e.call_id=${call.id} AND e.event_type='provider.twilio.transfer_callback_offered'
          AND e.safe_payload->>'transferId'=${transferId} LIMIT 2`)).rows;
        if(offer.length!==1)return false;
        const choice=String(value.Digits??'');
        if(!['1','2'].includes(choice))return false;
        const eventKey=`${String(call.provider_call_sid)}:callback-choice:${transferId}`;
        const key=`${String(call.id)}:${transferId}:caller-requested-transfer-fallback:v1`;
        const prior=(await tx.execute(sql`SELECT run.id,task.id AS task_id FROM callcommand_action_runs run
          JOIN callcommand_tasks task ON task.tenant_id=run.tenant_id AND task.call_id=run.call_id AND task.action_run_id=run.id
          WHERE run.tenant_id=${call.tenant_id} AND run.call_id=${call.id} AND run.idempotency_key=${key} AND run.provider='operatoros' AND run.status='completed'
          LIMIT 2`)).rows;
        if(prior.length>1)throw new CallCommandPhase35Error('Callback request is ambiguous','CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT',409);
        if(prior.length===1&&choice==='1'){
          const signed=await recordIngestion({tenantId:String(call.tenant_id),source:'twilio_transfer_callback_choice',eventId:eventKey,payloadHash:providerPayloadHash(value),callId:String(call.id)},tx);
          // A previously saved exact command is read back, not repeated.
          if(signed.duplicate)return true;
          throw new CallCommandPhase35Error('Prior callback request receipt is missing','CALLCOMMAND_INGESTION_PAYLOAD_CONFLICT',409);
        }
        const offeredAt=new Date(String(offer[0].created_at)).getTime();
        if(!Number.isFinite(offeredAt)||Date.now()-offeredAt>5*60_000||offeredAt>Date.now()+5_000)return false;
        const basis=offer[0].safe_payload as Row;
        const profile=(await tx.execute(sql`SELECT 1 FROM callcommand_profiles p JOIN callcommand_channels ch ON ch.tenant_id=p.tenant_id AND ch.profile_id=p.id
          JOIN modules m ON m.slug='callcommand-ai' AND m.status='live' JOIN tenant_modules access ON access.tenant_id=ch.tenant_id AND access.module_id=m.id AND access.status='enabled'
          WHERE p.tenant_id=${call.tenant_id} AND p.id=${basis.profileId} AND p.version=${basis.profileVersion}
          AND p.status='active' AND p.deleted_at IS NULL AND p.fallback_behavior='callback' AND p.product_mode='general'
          AND ch.id=${call.channel_id} AND ch.status='active' AND ch.deleted_at IS NULL AND ch.product_mode='general' AND ch.routing_mode<>'msp'
          AND NOT EXISTS(SELECT 1 FROM callcommand_msp_call_contexts x WHERE x.tenant_id=ch.tenant_id AND x.call_id=${call.id}) LIMIT 1 FOR SHARE OF p,ch`)).rows[0];
        if(!profile)return false;
        const signed=await recordIngestion({tenantId:String(call.tenant_id),source:'twilio_transfer_callback_choice',eventId:eventKey,payloadHash:providerPayloadHash(value),callId:String(call.id)},tx);
        if(choice!=='1'||signed.duplicate)return false;
        const run=(await tx.execute(sql`INSERT INTO callcommand_action_runs(tenant_id,call_id,action_type,status,idempotency_key,provider,safe_result,reservation_status,completed_at)
          VALUES (${call.tenant_id},${call.id},'task','completed',${key},'operatoros',${JSON.stringify({objectType:'task',callerRequestedFollowup:true,externalDelivery:false})}::jsonb,'completed',NOW()) RETURNING id`)).rows[0];
        const task=(await insertGeneratedObject(tx,'task',{tenantId:String(call.tenant_id),call,actionRunId:String(run.id),title:'Caller requested human follow-up',
          description:"Review this recorded unsuccessful inbound transfer and the caller's explicit follow-up request. No outbound contact or response time is confirmed.",priority:'high'})).rows[0];
        if(!task)throw new Error('Native callback review task unavailable.');
        await tx.execute(sql`UPDATE callcommand_action_runs SET provider_reference=${task.id},safe_result=${JSON.stringify({objectType:'task',objectId:String(task.id),callerRequestedFollowup:true,externalDelivery:false})}::jsonb
          WHERE tenant_id=${call.tenant_id} AND id=${run.id}`);
        return true;
      });
      return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response><Say>${recorded?'Your request for human follow-up has been recorded. No response time is promised.':'No follow-up request was recorded.'} Goodbye.</Say><Hangup/></Response>`);
    }catch(error){if((error as any)?.code==='CALLCOMMAND_SIGNATURE_INVALID')return reply.code(403).send({code:'CALLCOMMAND_SIGNATURE_INVALID'});
      return reply.code(Number((error as any)?.statusCode)||503).send({code:safeFailureCode(error,'CALLCOMMAND_TRANSFER_FAILED')});}
  });

  app.post('/v1/modules/callcommand-ai/twilio/voice/status', async (request, reply) => {
    try {
      const query = (request.query ?? {}) as Row;
      const raw = formBody(request);
      // Number provisioning configures the parent status URI without call_id.
      // Resolve the unique stored carrier SID first, then verify the signature
      // against that exact call's tenant credential, not the supplied To field.
      const parentWithoutQuery = !query.call_id && !query.sip_result && !query.sip_leg && !raw.ParentCallSid;
      const storedParent = parentWithoutQuery && /^CA[A-Za-z0-9]{20,62}$/.test(raw.CallSid ?? '')
        ? await loadProviderCall(raw.CallSid) : null;
      const value = await signedTwilio(request,storedParent ? String(storedParent.id) : undefined,true);
      if (parentWithoutQuery && !storedParent) throw new CallCommandPhase35Error('Call not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      const sipResult = query.sip_result === '1';
      // SIP child CallSid is not the original inbound CallSid. Keep its
      // independent sequence, duration and price out of parent reconciliation.
      const sipLeg = query.sip_leg === '1' || (!sipResult && Boolean(value.ParentCallSid));
      if (sipResult || sipLeg) {
        if (!query.call_id || (sipResult && sipLeg)) throw new CallCommandPhase35Error('SIP call scope is invalid','CALLCOMMAND_SIP_SCOPE_INVALID',400);
        const parentSid = parseTwilioCallSid(sipResult ? value.CallSid : value.ParentCallSid);
        const childSid = sipResult && !value.DialCallSid ? null : parseTwilioCallSid(sipResult ? value.DialCallSid : value.CallSid);
        if (childSid === parentSid) throw new CallCommandPhase35Error('SIP child cannot be its parent','CALLCOMMAND_SIP_SCOPE_INVALID',400);
        const call = await loadProviderCall(parentSid,String(query.call_id));
        if (!call || call.direction !== 'inbound' || call.realtime_status === 'disabled') throw new CallCommandPhase35Error('SIP call not found','CALLCOMMAND_CALL_NOT_FOUND',404);
        const outcome = String(sipResult ? value.DialCallStatus : value.CallStatus);
        const failed = ['failed','busy','no-answer','canceled'].includes(outcome);
        if (!(failed || outcome === 'completed' || (!sipResult && ['queued','initiated','ringing','in-progress','answered'].includes(outcome)))) {
          throw new CallCommandPhase35Error('SIP outcome is invalid','CALLCOMMAND_SIP_OUTCOME_INVALID',400);
        }
        const responseCode = /^[1-6][0-9]{2}$/.test(String(value.SipResponseCode ?? value.DialSipResponseCode ?? ''))
          ? String(value.SipResponseCode ?? value.DialSipResponseCode) : null;
        const carrierErrorCode = /^[0-9]{3,6}$/.test(String(value.ErrorCode ?? '')) ? String(value.ErrorCode) : null;
        const hash = providerPayloadHash(value);
        const sequence = /^[0-9]{1,12}$/.test(value.SequenceNumber ?? '') ? value.SequenceNumber : hash.slice(0,16);
        const eventId = sipResult ? `${parentSid}:sip-result` : `${childSid}:sip-leg:${sequence}`;
        const recorded = await db.transaction(async tx => {
          const current = (await tx.execute(sql`SELECT * FROM callcommand_calls WHERE tenant_id=${call.tenant_id} AND id=${call.id} FOR UPDATE`)).rows[0] as Row;
          const receipt = await recordIngestion({tenantId:String(call.tenant_id),source:sipResult?'twilio_sip_result':'twilio_sip_leg',eventId,payloadHash:hash,callId:String(call.id)},tx);
          const aiConnected = Boolean(current.realtime_connected_at);
          const failedBeforeConnection = !aiConnected && (failed || (sipResult && outcome === 'completed'));
          if (!receipt.duplicate) {
            await tx.execute(sql`
              INSERT INTO callcommand_events(tenant_id,call_id,event_type,safe_payload)
              VALUES (${call.tenant_id},${call.id},${sipResult?'provider.twilio.sip_result':'provider.twilio.sip_leg'},
                ${JSON.stringify({outcome,sipResponseCode:responseCode,carrierErrorCode,aiConnectionConfirmed:aiConnected})}::jsonb)
            `);
            if (failedBeforeConnection) {
              const code = failed ? `CALLCOMMAND_SIP_${outcome.replace('-','_').toUpperCase()}` : 'CALLCOMMAND_SIP_AI_UNCONFIRMED';
              await tx.execute(sql`
                UPDATE callcommand_calls SET realtime_status='failed',
                  realtime_error_code=COALESCE(realtime_error_code,${code}),
                  error_code=COALESCE(error_code,${code}),realtime_last_event_at=NOW(),
                  status='failed',
                  updated_at=NOW()
                WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND realtime_connected_at IS NULL
              `);
            }
            if (failedBeforeConnection) {
              await tx.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=COALESCE(ended_at,NOW()),sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
            }
          }
          return {duplicate:receipt.duplicate,failedBeforeConnection};
        });
        if (recorded.failedBeforeConnection) await releaseCallCommandLane({tenantId:String(call.tenant_id),callId:String(call.id),reason:'realtime_sip_dial_ended'});
        if (!sipResult) return {ok:true,duplicate:recorded.duplicate};
        if(recorded.failedBeforeConnection&&outcome!=='canceled'){
          const offer=await preConversationCallbackOffer(call,!recorded.duplicate,'sip-failure').catch(()=>null);
          if(offer)return sendTwiml(reply,offer);
        }
        return sendTwiml(reply,`<?xml version="1.0" encoding="UTF-8"?><Response>${failed || recorded.failedBeforeConnection ? '<Say>The automated assistant could not connect. Please try again later.</Say>' : ''}<Hangup/></Response>`);
      }
      const sid=parseTwilioCallSid(value.CallSid); const call=storedParent ?? await loadProviderCall(sid,String(query.call_id ?? '')); if(!call) throw new CallCommandPhase35Error('Call not found','CALLCOMMAND_CALL_NOT_FOUND',404);
      const rawStatus=String(value.CallStatus ?? '');
      const terminal=['completed','failed','busy','no-answer','canceled'].includes(rawStatus);
      const state=terminal ? (rawStatus==='completed'&&!(call.status==='blocked'&&String(call.error_code??'').startsWith('CAPACITY_'))&&call.error_code!=='CALLCOMMAND_REALTIME_FAILED_BEFORE_CONNECTION'?'completed':'failed') : rawStatus==='in-progress'?'connected':'ringing';
      const sequence=providerSequence(value.SequenceNumber,Number(call.provider_sequence ?? 0));
      const eventId=`${sid}:status:${value.SequenceNumber || providerPayloadHash(value).slice(0,16)}`;
      const replay=await recordIngestion({tenantId:String(call.tenant_id),source:'twilio',eventId,payloadHash:providerPayloadHash(value),callId:String(call.id)});
      if(replay.duplicate){
        if(terminal)await queueCallCommandTerminalLineEmailSafely({tenantId:String(call.tenant_id),callId:String(call.id)});
        if(terminal && call.openai_realtime_call_id){
          const {finalizeCallCommandRealtimeNotifications}=await import('./callcommand-realtime-routes.js');
          await finalizeCallCommandRealtimeNotifications(String(call.id));
        }
        return {ok:true,duplicate:true};
      }
      if(sequence<Number(call.provider_sequence ?? 0))throw new CallCommandPhase35Error('Provider event sequence is stale','CALLCOMMAND_PROVIDER_EVENT_STALE',409);
      if(terminal){
        closeCallCommandRealtimeSideband(String(call.id));
        const startedAt=new Date(call.started_at ?? call.created_at);
        const endedAt=providerEndedAt(value.Timestamp,startedAt);
        const billableSeconds=providerBillableSeconds(value.CallDuration);
        const storedAnswered=call.answered_at ? new Date(call.answered_at) : null;
        const inferredAnswered=billableSeconds == null ? startedAt : new Date(Math.max(startedAt.getTime(),endedAt.getTime()-billableSeconds*1_000));
        const outcome=rawStatus==='no-answer'?'no_answer':rawStatus as 'completed'|'failed'|'busy'|'canceled';
        const realtimeUsage = call.realtime_usage_json && typeof call.realtime_usage_json === 'object'
          ? call.realtime_usage_json as Row : {};
        const realtimeModel = String(realtimeUsage.model ?? 'gpt-realtime-2.1-mini');
        const realtimeRates = realtimeModel === 'gpt-realtime-2.1'
          ? { input: 3_200, output: 6_400 }
          : { input: 1_000, output: 2_000 };
        const reconciled=await reconcileCallCommandTerminalUsage({
          tenantId:String(call.tenant_id),callId:String(call.id),terminalEventId:eventId,providerSequence:sequence,
          providerOutcome:outcome,currency:String(value.PriceUnit ?? 'USD').toUpperCase(),
          usage:{
            startedAt,answeredAt:storedAnswered ?? inferredAnswered,endedAt,
            providerBillableSeconds:billableSeconds,providerCostMinor:providerCostMinor(value.Price),
            aiInputTokens:Number(call.ai_input_tokens ?? 0),aiOutputTokens:Number(call.ai_output_tokens ?? 0),
            aiInputMinorPerMillion:realtimeRates.input,aiOutputMinorPerMillion:realtimeRates.output,
          },
        });
        await db.execute(sql`UPDATE callcommand_calls SET status='failed' WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND realtime_status='failed' AND realtime_connected_at IS NULL AND EXISTS (SELECT 1 FROM callcommand_events e WHERE e.tenant_id=callcommand_calls.tenant_id AND e.call_id=callcommand_calls.id AND e.event_type IN ('provider.twilio.sip_result','provider.twilio.sip_leg') AND (e.safe_payload->>'outcome' IN ('failed','busy','no-answer','canceled') OR e.event_type='provider.twilio.sip_result'))`);
        await db.execute(sql`UPDATE callcommand_live_sessions SET state=CASE WHEN EXISTS (SELECT 1 FROM callcommand_calls c WHERE c.tenant_id=${call.tenant_id} AND c.id=${call.id} AND c.realtime_status='failed' AND c.realtime_connected_at IS NULL AND c.status='failed') THEN 'failed' ELSE ${state} END,sequence=sequence+1,updated_at=${endedAt},ended_at=COALESCE(ended_at,${endedAt}) WHERE tenant_id=${call.tenant_id} AND call_id=${call.id}`);
        if (call.openai_realtime_call_id) {
          const {finalizeCallCommandRealtimeNotifications} = await import('./callcommand-realtime-routes.js');
          await finalizeCallCommandRealtimeNotifications(String(call.id));
        }
        await queueCallCommandTerminalLineEmailSafely({tenantId:String(call.tenant_id),callId:String(call.id)});
        return {ok:true,duplicate:reconciled.duplicate,reconciled:true};
      }
      const updated=await db.execute(sql`
        UPDATE callcommand_calls SET
          provider_sequence=${sequence},status=${rawStatus==='in-progress'?'in_progress':'ringing'},
          answered_at=CASE WHEN ${rawStatus}='in-progress' THEN COALESCE(answered_at,NOW()) ELSE answered_at END,
          updated_at=NOW()
        WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND provider_sequence<=${sequence}
          AND terminal_reconciled_at IS NULL AND NOT (status='failed' AND realtime_status='failed' AND realtime_connected_at IS NULL)
        RETURNING id
      `);
      if(!updated.rows[0])throw new CallCommandPhase35Error('Provider event sequence is stale','CALLCOMMAND_PROVIDER_EVENT_STALE',409);
      await db.execute(sql`UPDATE callcommand_live_sessions SET state=${state},sequence=sequence+1,updated_at=NOW() WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL`);
      return {ok:true,duplicate:false,reconciled:false};
    } catch(error){ return (error as any)?.statusCode===403?reply.code(403).send({error:'Invalid signature',code:'CALLCOMMAND_SIGNATURE_INVALID'}):reply.code(Number((error as any)?.statusCode) || 400).send({error:(error as Error).message,code:(error as any)?.code??'CALLCOMMAND_STATUS_FAILED'}); }
  });
}
