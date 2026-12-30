import {reviewedOutCallProfileRevision} from '../lib/outcall.js';
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import {z} from 'zod';
import { db } from '../db.js';
import {
  requireTenantModuleAccess,
  requireTenantModuleWriteAccess,
} from '../lib/tenant-auth.js';
import {
  OutCallValidationError,
  fingerprint,
  parseOutCallReauthentication,
  parsePhoneVerification,
  parsePhoneVerificationStart,
  parseProfile,
  parseSchedule,
  parseScheduleIdentity,
  parseTrigger,
  protect,
  unprotect,
} from '../lib/outcall.js';
import {outCallOwnedIdentity,outCallOwnedReceipt,outCallRequestLookupKey} from '../lib/outcall-owned-receipt.js';
import {parseOutCallReviewedPhone,outCallReviewedPhoneMatches} from '../lib/outcall-reviewed-phone.js';
import {
  OutCallProviderError,
  confirmOutCallPhoneVerification,
  isOutCallInboundNumber,
  normalizeOutCallProviderPhone,
  outCallReadyState,
  assertOutCallDestinationAllowed,
  placeOutCallVoice,
  startOutCallPhoneVerification,
  verifyOutCallTwilioSignature,
} from '../lib/outcall-provider.js';
import { enqueueSharedJob, registerSharedJobHandler } from '../lib/shared-background-jobs.js';
import { appendActivityEvent, recordUsageEvent, summarizeUsage } from '../lib/shared-usage-activity.js';
import { receiveVerifiedWebhook, registerSharedWebhookHandler } from '../lib/shared-webhooks.js';
import { verifyPassword } from '../lib/auth.js';
import { writeAudit } from '../lib/audit.js';
import { resolveTenantModuleAccess } from '../lib/tenant-entitlements.js';
import { isOperatorOsSmsRevoked, recordOperatorOsMessagingKeyword } from '../lib/operatoros-messaging-compliance.js';
import { OutCallResourceError, finishOutCallCallResource, outCallCallReservation, reserveOutCallResource, beginOutCallSubmission, finishOutCallResource, clearOutCallResourceOwner } from '../lib/outcall-resources.js';

const readGuards = [requireTenantModuleAccess('outcall')];
const writeGuards = [...readGuards, requireTenantModuleWriteAccess];
const OUTCALL_JOB = 'outcall.place_verified_call.v1';
const OUTCALL_STATUS_WEBHOOK = 'outcall.twilio.voice.status.v1';
const OUTCALL_GATHER_WEBHOOK = 'outcall.twilio.voice.gather.v1';
const OUTCALL_SMS_WEBHOOK = 'outcall.twilio.sms.v1';
type Row = Record<string, any>;

function context(request: FastifyRequest) {
  return {
    tenantId: String((request as any).tenantContext.tenantId),
    userId: String((request as any).user.id),
  };
}

function camel(row: Row): Row {
  const result: Row = {};
  for (const [key, value] of Object.entries(row)) {
    result[key.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  delete result.tenantId;
  delete result.userId;
  delete result.phoneCiphertext;
  delete result.phoneFingerprint;
  delete result.phraseCiphertext;
  delete result.phraseDigest;
  delete result.destinationFingerprint;
  return result;
}

function validation(reply: FastifyReply, error: unknown): boolean {
  if (!(error instanceof OutCallValidationError)) return false;
  reply.code(error.statusCode).send({
    error: error.message,
    code: error.code,
    ...(error.field ? { field: error.field } : {}),
  });
  return true;
}

async function outcallModuleId(): Promise<string> {
  const result = await db.execute(sql`SELECT id FROM modules WHERE slug='outcall' LIMIT 1`);
  if (!result.rows[0]) throw Object.assign(new Error('OutCall is not registered'), { code: 'OUTCALL_MODULE_NOT_REGISTERED' });
  return String(result.rows[0].id);
}

async function activity(request: FastifyRequest, objectType: string, objectId: string, eventType: string, summary: string) {
  const { tenantId, userId } = context(request);
  await appendActivityEvent({
    tenantId,
    moduleId: await outcallModuleId(),
    actorUserId: userId,
    objectType,
    objectId,
    eventType,
    summary,
    correlationId: request.id,
  });
}

function providerFailure(reply: FastifyReply, error: unknown): boolean {
  if(error instanceof OutCallResourceError) {
    reply.code(error.statusCode).send({error:error.message,code:error.code});return true;
  }
  if (!(error instanceof OutCallProviderError)) return false;
  reply.code(error.code === 'OUTCALL_COUNTRY_NOT_ALLOWED' ? 400 : 503).send({
    error: error.message,
    code: error.code,
  });
  return true;
}

function webhookBody(request: FastifyRequest): Record<string, string> {
  const value = request.body;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'string') result[key] = item;
  }
  return result;
}

function webhookBytes(request: FastifyRequest, body: Record<string, string>): Buffer {
  return (request as any).rawBody as Buffer | undefined ?? Buffer.from(JSON.stringify(body));
}

function twiml(reply: FastifyReply, body: string) {
  return reply
    .header('content-type', 'text/xml; charset=utf-8')
    .send(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`);
}

function mapProviderStatus(value: string): 'processing' | 'completed' | 'failed' | null {
  if (value === 'completed') return 'completed';
  if (['busy', 'no-answer', 'canceled', 'failed'].includes(value)) return 'failed';
  return ['queued', 'initiated', 'ringing', 'in-progress'].includes(value) ? 'processing' : null;
}

async function canPlaceOutCall(userId: string, tenantId: string): Promise<boolean> {
  const access = await resolveTenantModuleAccess(userId, tenantId, 'outcall');
  return access.hasAccess && ['user', 'manager'].includes(access.accessLevel);
}

async function outCallSmsReply(request:FastifyRequest,reply:FastifyReply,message:string) {
  const provider=await outCallReadyState();
  if(provider.name==='test')return twiml(reply,message);
  if(!provider.ready)return twiml(reply,'');
  try {
    const body=webhookBody(request);const phone=normalizeOutCallProviderPhone(body.From);
    assertOutCallDestinationAllowed(phone);
    const owner=await db.execute(sql`SELECT s.tenant_id,s.user_id FROM outcall_phone_owners o
      JOIN users u ON u.id=o.user_id AND u.status='active'
      JOIN outcall_settings s ON s.user_id=u.id AND s.tenant_id=u.current_tenant_id AND s.phone_fingerprint=o.phone_fingerprint
      WHERE o.phone_fingerprint=${fingerprint(`phone:${phone}`)} AND s.phone_verified_at IS NOT NULL LIMIT 1`);
    if(!owner.rows[0] || !/^SM[a-zA-Z0-9]{8,}$/.test(body.MessageSid ?? ''))return twiml(reply,'');
    const tenantId=String(owner.rows[0].tenant_id);const userId=String(owner.rows[0].user_id);
    const id=await db.transaction(tx=>reserveOutCallResource({tenantId,userId,operation:'sms_reply',idempotencyKey:body.MessageSid},tx));
    await beginOutCallSubmission(id,tenantId,userId,'sms_reply');
    // Conservatively debit the ceiling before returning potentially chargeable
    // TwiML. A webhook replay cannot emit a second app-generated SMS reply.
    await db.transaction(tx=>finishOutCallResource(id,'spent',tx));
    return twiml(reply,message);
  } catch { return twiml(reply,''); }
}

async function consumeRateLimit(input: {
  tenantId: string;
  userId: string;
  scope: string;
  max: number;
  windowMs: number;
}): Promise<boolean> {
  const windowStartedAt = new Date(Math.floor(Date.now() / input.windowMs) * input.windowMs);
  const expiresAt = new Date(windowStartedAt.getTime() + input.windowMs * 2);
  const digest = fingerprint(`rate:${input.scope}`);
  const result = await db.execute(sql`
    INSERT INTO outcall_rate_limits (
      tenant_id,user_id,scope_digest,window_started_at,request_count,expires_at
    ) VALUES (${input.tenantId},${input.userId},${digest},${windowStartedAt},1,${expiresAt})
    ON CONFLICT (tenant_id,user_id,scope_digest,window_started_at) DO UPDATE SET
      request_count=outcall_rate_limits.request_count+1,updated_at=NOW()
    WHERE outcall_rate_limits.request_count < ${input.max}
    RETURNING request_count
  `);
  return Boolean(result.rows[0]);
}

async function outCallSafetyAccepted(tenantId:string,userId:string):Promise<boolean>{
  const accepted=await db.execute(sql`
    SELECT 1 FROM outcall_settings WHERE tenant_id=${tenantId} AND user_id=${userId}
      AND disclaimer_accepted_at IS NOT NULL LIMIT 1
  `);
  return accepted.rows.length===1;
}
function safetyRequired(reply:FastifyReply){
  return reply.code(409).send({error:'Accept the safety disclaimer first',code:'OUTCALL_DISCLAIMER_REQUIRED'});
}
async function persistVerifiedPhone(input: {
  tenantId: string;
  userId: string;
  phone: string;
  masked: string;
}): Promise<'verified'|'conflict'|'disclaimer'> {
  const encrypted = protect(input.phone);
  const phoneFingerprint = fingerprint(`phone:${input.phone}`);
  return db.transaction(async (tx) => {
    // Lock the central user row to serialize phone changes across tenants.
    // The current settings row must still carry safety acceptance; never
    // recreate it if the user removed private data during verification.
    await tx.execute(sql`SELECT id FROM users WHERE id=${input.userId} FOR UPDATE`);
    const previous = await tx.execute(sql`
      SELECT phone_fingerprint,disclaimer_accepted_at FROM outcall_settings
      WHERE tenant_id=${input.tenantId} AND user_id=${input.userId}
      FOR UPDATE
    `);
    if(!previous.rows[0]?.disclaimer_accepted_at)return 'disclaimer';
    const previousFingerprint = previous.rows[0]?.phone_fingerprint
      ? String(previous.rows[0].phone_fingerprint)
      : null;
    const inserted = await tx.execute(sql`
      INSERT INTO outcall_phone_owners (
        phone_fingerprint,user_id,phone_ciphertext,phone_masked
      ) VALUES (${phoneFingerprint},${input.userId},${encrypted},${input.masked})
      ON CONFLICT (phone_fingerprint) DO NOTHING
      RETURNING user_id
    `);
    let ownerId = inserted.rows[0]?.user_id ? String(inserted.rows[0].user_id) : null;
    if (!ownerId) {
      const existing = await tx.execute(sql`
        SELECT user_id FROM outcall_phone_owners
        WHERE phone_fingerprint=${phoneFingerprint} LIMIT 1
      `);
      ownerId = existing.rows[0]?.user_id ? String(existing.rows[0].user_id) : null;
    }
    if (ownerId !== input.userId) return 'conflict';
    await tx.execute(sql`
      UPDATE outcall_settings SET phone_ciphertext=${encrypted},phone_fingerprint=${phoneFingerprint},phone_masked=${input.masked},
        phone_verified_at=NOW(),onboarding_step=GREATEST(outcall_settings.onboarding_step,3),updated_at=NOW()
      WHERE tenant_id=${input.tenantId} AND user_id=${input.userId}
    `);
    if (previousFingerprint && previousFingerprint !== phoneFingerprint) {
      await tx.execute(sql`
        DELETE FROM outcall_phone_owners p
        WHERE p.phone_fingerprint=${previousFingerprint} AND p.user_id=${input.userId}
          AND NOT EXISTS (
            SELECT 1 FROM outcall_settings s
            WHERE s.phone_fingerprint=p.phone_fingerprint
          )
      `);
    }
    return 'verified';
  });
}

async function requireRecentPassword(request: FastifyRequest, password: string): Promise<boolean> {
  const hash = String((request as any).user?.passwordHash ?? '');
  return Boolean(hash) && await verifyPassword(password, hash);
}

registerSharedJobHandler(OUTCALL_JOB, async (job) => {
  const requestId = String(job.payload.requestId ?? '');
  if (!requestId) throw Object.assign(new Error('OutCall job request is invalid'), { code: 'OUTCALL_JOB_INVALID' });

  const claimed = await db.execute(sql`
    UPDATE outcall_call_requests
    SET status='processing',started_at=NOW(),updated_at=NOW()
    WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='scheduled'
    RETURNING *
  `);
  const request = claimed.rows[0] as Row | undefined;
  if (!request) {
    // An expired job lease can follow process death on either side of the
    // carrier request. Preserve the ambiguous outcome and never submit twice.
    await db.execute(sql`
      UPDATE outcall_call_requests SET failure_code='OUTCALL_PROVIDER_OUTCOME_UNKNOWN',updated_at=NOW()
      WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
        AND provider='twilio' AND provider_call_sid IS NULL
    `);
    return;
  }

  // A queued job carries identity, never enduring authorization. Recheck the
  // canonical decision after claiming and before either provider can execute.
  if (job.requestedByUserId !== String(request.user_id)
    || !await canPlaceOutCall(String(request.user_id), job.tenantId)) {
    await db.execute(sql`
      UPDATE outcall_call_requests
      SET status='failed',failure_code='OUTCALL_ACCESS_REVOKED',completed_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
    `);
    await db.transaction(tx=>finishOutCallCallResource(requestId,'released',tx));
    throw Object.assign(new Error('OutCall calling access is no longer available'), { code: 'OUTCALL_ACCESS_REVOKED' });
  }

  const eligibility = await db.execute(sql`
    SELECT s.phone_ciphertext,s.phone_fingerprint
    FROM outcall_settings s
    JOIN outcall_profiles p ON p.tenant_id=s.tenant_id AND p.user_id=s.user_id
    JOIN outcall_phone_owners o ON o.user_id=s.user_id AND o.phone_fingerprint=s.phone_fingerprint
    WHERE s.tenant_id=${job.tenantId} AND s.user_id=${String(request.user_id)}
      AND s.phone_verified_at IS NOT NULL AND s.disclaimer_accepted_at IS NOT NULL
      AND p.id=${String(request.profile_id)} AND p.active=TRUE AND p.deleted_at IS NULL
    LIMIT 1
  `);
  const settings = eligibility.rows[0] as Row | undefined;
  const destination = settings ? unprotect(String(settings.phone_ciphertext)) : null;
  if (!settings || !destination
    || fingerprint(`phone:${destination}`) !== String(settings.phone_fingerprint)
    || fingerprint(`phone:${destination}`) !== String(request.destination_fingerprint)
    || (request.source === 'sms' && await isOperatorOsSmsRevoked(destination))) {
    await db.execute(sql`
      UPDATE outcall_call_requests
      SET status='failed',failure_code='OUTCALL_CALL_CONFIGURATION_INVALID',completed_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
    `);
    await db.transaction(tx=>finishOutCallCallResource(requestId,'released',tx));
    throw Object.assign(new Error('OutCall verified destination or consent is unavailable'), { code: 'OUTCALL_CALL_CONFIGURATION_INVALID' });
  }

  const provider = await outCallReadyState();
  if (!provider.ready) {
    await db.execute(sql`
      UPDATE outcall_call_requests
      SET status='failed',failure_code='OUTCALL_PROVIDER_NOT_READY',completed_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
    `);
    await db.transaction(tx=>finishOutCallCallResource(requestId,'released',tx));
    throw Object.assign(new Error('OutCall provider is not ready'), { code: 'OUTCALL_PROVIDER_NOT_READY' });
  }

  if (provider.name === 'test') {
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE outcall_call_requests
        SET status='completed',provider='test',completed_at=NOW(),updated_at=NOW()
        WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
      `);
      await tx.execute(sql`
        INSERT INTO outcall_events (tenant_id,call_request_id,event_type,safe_payload)
        VALUES (${job.tenantId},${requestId},'test.completed',${JSON.stringify({ recording: false })}::jsonb)
      `);
      await recordUsageEvent({
        tenantId: job.tenantId,
        moduleId: job.moduleId,
        userId: String(request.user_id),
        operation: 'outcall.test_call',
        units: 1,
        unitKind: 'call',
        idempotencyKey: `call:${requestId}`,
        externalReference: requestId,
        metadata: { provider: 'test', recording: false },
      }, tx as any);
    });
    return;
  }

  const details = await db.execute(sql`
    SELECT s.phone_ciphertext,s.phone_fingerprint,p.message,p.voice,p.language
    FROM outcall_call_requests c
    JOIN outcall_settings s ON s.tenant_id=c.tenant_id AND s.user_id=c.user_id
    JOIN outcall_profiles p ON p.tenant_id=c.tenant_id AND p.user_id=c.user_id AND p.id=c.profile_id
    WHERE c.tenant_id=${job.tenantId} AND c.id=${requestId}
      AND c.status='processing' AND p.active=TRUE AND p.deleted_at IS NULL
    LIMIT 1
  `);
  const detail = details.rows[0] as Row | undefined;
  if (!detail) {
    await db.execute(sql`
      UPDATE outcall_call_requests SET status='failed',failure_code='OUTCALL_CALL_CONFIGURATION_INVALID',
        completed_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
    `);
    await db.transaction(tx=>finishOutCallCallResource(requestId,'released',tx));
    throw Object.assign(new Error('OutCall request configuration is unavailable'), { code: 'OUTCALL_CALL_CONFIGURATION_INVALID' });
  }
  if (fingerprint(`phone:${unprotect(String(detail.phone_ciphertext))}`) !== String(request.destination_fingerprint)) {
    await db.execute(sql`
      UPDATE outcall_call_requests SET status='failed',failure_code='OUTCALL_DESTINATION_INTEGRITY_FAILED',
        completed_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
    `);
    await db.transaction(tx=>finishOutCallCallResource(requestId,'released',tx));
    throw Object.assign(new Error('OutCall destination integrity check failed'), { code: 'OUTCALL_DESTINATION_INTEGRITY_FAILED' });
  }
  let providerAccepted = false;
  try {
    const placed = await placeOutCallVoice({
      requestId,
      destination,
      message: String(detail.message),
      voice: String(detail.voice),
      language: String(detail.language),
      reservationId:await outCallCallReservation(requestId,job.tenantId,String(request.user_id)),
      tenantId:job.tenantId,userId:String(request.user_id),
    });
    providerAccepted = true;
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE outcall_call_requests
        SET provider='twilio',provider_call_sid=${placed.sid},updated_at=NOW()
        WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
      `);
      await tx.execute(sql`
        INSERT INTO outcall_events (tenant_id,call_request_id,event_type,safe_payload,provider_event_id)
        VALUES (${job.tenantId},${requestId},'provider.accepted',
          ${JSON.stringify({ provider: 'twilio', recording: false })}::jsonb,${`${placed.sid}:accepted`})
        ON CONFLICT DO NOTHING
      `);
      await recordUsageEvent({
        tenantId: job.tenantId,
        moduleId: job.moduleId,
        userId: String(request.user_id),
        operation: 'outcall.live_call',
        units: 1,
        unitKind: 'call',
        idempotencyKey: `call:${requestId}`,
        externalReference: requestId,
        metadata: { provider: 'twilio', recording: false },
      }, tx as any);
    });
  } catch (error) {
    const code = providerAccepted ? 'OUTCALL_PROVIDER_OUTCOME_UNKNOWN'
      : error instanceof OutCallProviderError ? error.code : 'OUTCALL_PROVIDER_FAILED';
    const unknown = code === 'OUTCALL_PROVIDER_OUTCOME_UNKNOWN';
    await db.execute(sql`
      UPDATE outcall_call_requests
      SET status=${unknown ? 'processing' : 'failed'},failure_code=${code},
        completed_at=CASE WHEN ${unknown} THEN NULL ELSE NOW() END,updated_at=NOW()
      WHERE tenant_id=${job.tenantId} AND id=${requestId} AND status='processing'
    `);
    await db.transaction(tx=>finishOutCallCallResource(requestId,unknown?'unknown':'released',tx));
    throw error;
  }
});

registerSharedWebhookHandler(OUTCALL_STATUS_WEBHOOK, async (event) => {
  const callId = String(event.payload.callId ?? '');
  const status = String(event.payload.status ?? 'processing');
  const sid = String(event.payload.sid ?? '');
  if (!callId || !sid || !['processing', 'completed', 'failed'].includes(status)) {
    throw Object.assign(new Error('OutCall status event is invalid'), { code: 'OUTCALL_WEBHOOK_INVALID' });
  }
  await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      UPDATE outcall_call_requests SET
        provider='twilio',provider_call_sid=COALESCE(provider_call_sid,${sid}),
        status=CASE WHEN status IN ('completed','failed') THEN status ELSE ${status} END,
        completed_at=CASE WHEN ${status} IN ('completed','failed') THEN COALESCE(completed_at,NOW()) ELSE completed_at END,
        failure_code=CASE WHEN status='processing' AND ${status}='completed' THEN NULL
          WHEN status='processing' AND ${status}='failed' THEN COALESCE(NULLIF(${String(event.payload.failureCode ?? '')},''),'OUTCALL_PROVIDER_FAILED') ELSE failure_code END,
        updated_at=NOW()
      WHERE tenant_id=${event.tenantId} AND id=${callId}
        AND status IN ('processing','completed','failed')
        AND (provider_call_sid IS NULL OR provider_call_sid=${sid})
      RETURNING id,user_id
    `);
    if (!result.rows[0]) throw Object.assign(new Error('OutCall call was not found'), { code: 'OUTCALL_CALL_NOT_FOUND' });
    await finishOutCallCallResource(callId,status==='processing'?'active':'spent',tx);
    // A signed carrier status can recover acceptance evidence lost between
    // submission and local persistence. Share the placement usage identity.
    await recordUsageEvent({
      tenantId: event.tenantId,
      moduleId: event.moduleId,
      userId: String(result.rows[0].user_id),
      operation: 'outcall.live_call', units: 1, unitKind: 'call',
      idempotencyKey: `call:${callId}`, externalReference: callId,
      metadata: { provider: 'twilio', recording: false },
    }, tx as any);
    await tx.execute(sql`
      INSERT INTO outcall_events (tenant_id,call_request_id,event_type,safe_payload,provider_event_id)
      VALUES (${event.tenantId},${callId},${`provider.status.${status}`},
        ${JSON.stringify({ provider: 'twilio', status })}::jsonb,${event.providerEventId})
      ON CONFLICT DO NOTHING
    `);
  });
});

registerSharedWebhookHandler(OUTCALL_GATHER_WEBHOOK, async (event) => {
  const callId = String(event.payload.callId ?? '');
  const confirmed = event.payload.confirmed === true;
  if (!callId) throw Object.assign(new Error('OutCall gather event is invalid'), { code: 'OUTCALL_WEBHOOK_INVALID' });
  await db.execute(sql`
    INSERT INTO outcall_events (tenant_id,call_request_id,event_type,safe_payload,provider_event_id)
    SELECT ${event.tenantId},id,'provider.dtmf',${JSON.stringify({ confirmed })}::jsonb,${event.providerEventId}
    FROM outcall_call_requests
    WHERE tenant_id=${event.tenantId} AND id=${callId} AND provider='twilio'
    ON CONFLICT DO NOTHING
  `);
});

registerSharedWebhookHandler(OUTCALL_SMS_WEBHOOK, async (event) => {
  const userId = String(event.payload.userId ?? '');
  const triggerId = String(event.payload.triggerId ?? '');
  const messageSid = String(event.payload.messageSid ?? '');
  if (!userId || !triggerId || !messageSid) {
    throw Object.assign(new Error('OutCall SMS event is invalid'), { code: 'OUTCALL_WEBHOOK_INVALID' });
  }
  if (!await canPlaceOutCall(userId, event.tenantId)) {
    throw Object.assign(new Error('OutCall calling access is no longer available'), { code: 'OUTCALL_ACCESS_REVOKED' });
  }
  const trigger = await db.execute(sql`
    SELECT t.profile_id,t.delay_seconds,s.phone_fingerprint,s.phone_masked,s.phone_ciphertext
    FROM outcall_triggers t
    JOIN outcall_settings s ON s.tenant_id=t.tenant_id AND s.user_id=t.user_id
    JOIN outcall_profiles p ON p.tenant_id=t.tenant_id AND p.user_id=t.user_id AND p.id=t.profile_id
    WHERE t.tenant_id=${event.tenantId} AND t.user_id=${userId} AND t.id=${triggerId}
      AND t.enabled=TRUE AND t.deleted_at IS NULL AND p.active=TRUE AND p.deleted_at IS NULL
      AND s.phone_verified_at IS NOT NULL AND s.disclaimer_accepted_at IS NOT NULL
    LIMIT 1
  `);
  const row = trigger.rows[0] as Row | undefined;
  if (!row) throw Object.assign(new Error('OutCall trigger is unavailable'), { code: 'OUTCALL_TRIGGER_NOT_FOUND' });
  if (await isOperatorOsSmsRevoked(unprotect(String(row.phone_ciphertext)))) {
    throw Object.assign(new Error('OutCall SMS consent has been revoked'), { code: 'OUTCALL_SMS_REVOKED' });
  }
  const runAt = new Date(Date.now() + Number(row.delay_seconds) * 1000);
  const provider=await outCallReadyState();
  if(provider.name!=='test') assertOutCallDestinationAllowed(unprotect(String(row.phone_ciphertext)));
  await db.transaction(async (tx) => {
    // Serialize a newly accepted callback with profile edits. The earlier
    // trigger read is not authority to use a profile that has since been removed.
    const profile=await tx.execute(sql`SELECT id FROM outcall_profiles
      WHERE tenant_id=${event.tenantId} AND user_id=${userId} AND id=${String(row.profile_id)} AND active=TRUE AND deleted_at IS NULL FOR SHARE`);
    if(!profile.rows[0])throw Object.assign(new Error('OutCall profile is unavailable'),{code:'OUTCALL_PROFILE_NOT_FOUND'});
    const created = await tx.execute(sql`
      INSERT INTO outcall_call_requests (
        tenant_id,user_id,profile_id,destination_fingerprint,destination_masked,
        source,status,provider,idempotency_key,scheduled_at
      ) VALUES (${event.tenantId},${userId},${String(row.profile_id)},${String(row.phone_fingerprint)},
        ${String(row.phone_masked)},'sms','scheduled','twilio',${`twilio:sms:${messageSid}`},${runAt})
      ON CONFLICT (tenant_id,user_id,idempotency_key) DO NOTHING
      RETURNING id
    `);
    const requestId = created.rows[0]?.id ? String(created.rows[0].id) : null;
    if (requestId) {
      if(provider.name!=='test') await reserveOutCallResource({tenantId:event.tenantId,userId,operation:'voice',idempotencyKey:requestId,callId:requestId,dueAt:runAt},tx);
      await enqueueSharedJob({
        tenantId: event.tenantId,
        moduleId: event.moduleId,
        requestedByUserId: userId,
        handlerKey: OUTCALL_JOB,
        payload: { requestId },
        idempotencyKey: `call:${requestId}`,
        correlationId: event.correlationId,
        runAt,
        maxAttempts: 1,
      }, tx as any);
      await tx.execute(sql`
        UPDATE outcall_triggers SET last_used_at=NOW(),updated_at=NOW()
        WHERE tenant_id=${event.tenantId} AND user_id=${userId} AND id=${triggerId}
      `);
    }
  });
});

export async function registerOutCallRoutes(app: FastifyInstance) {
  app.get('/v1/modules/outcall/health', async () => ({
    status: 'ok',
    module: 'outcall',
    provider: (await outCallReadyState()).ready ? 'configured' : 'disabled',
  }));

  app.get('/v1/modules/outcall/workspace', { preHandler: readGuards }, async (request) => {
    const { tenantId, userId } = context(request);
    const moduleId = await outcallModuleId();
    const [settings, profiles, triggers, calls, usage] = await Promise.all([
      db.execute(sql`
        SELECT tenant_id,user_id,phone_masked,
          to_char((phone_verified_at AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS phone_verified_at,timezone,privacy_mode,
          disclaimer_accepted_at,onboarding_step,created_at,updated_at
        FROM outcall_settings WHERE tenant_id=${tenantId} AND user_id=${userId} LIMIT 1
      `),
      db.execute(sql`
        SELECT * FROM outcall_profiles
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND deleted_at IS NULL
        ORDER BY updated_at DESC LIMIT 100
      `),
      db.execute(sql`
        SELECT id,tenant_id,user_id,profile_id,neutral_reply,delay_seconds,enabled,last_used_at,created_at,updated_at
        FROM outcall_triggers
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND deleted_at IS NULL
        ORDER BY updated_at DESC LIMIT 100
      `),
      db.execute(sql`
        SELECT id,tenant_id,user_id,profile_id,destination_masked,source,status,provider,
          scheduled_at,started_at,completed_at,canceled_at,failure_code,created_at,updated_at
        FROM outcall_call_requests
        WHERE tenant_id=${tenantId} AND user_id=${userId}
        ORDER BY created_at DESC,id DESC LIMIT 101
      `),
      summarizeUsage({ tenantId, moduleId, userId }),
    ]);
    const provider = await outCallReadyState();
    return {
      settings: settings.rows[0] && outCallOwnedIdentity(settings.rows[0] as Row,{tenantId,userId})
        ? {...camel(settings.rows[0] as Row),...outCallOwnedIdentity(settings.rows[0] as Row,{tenantId,userId})} : null,
      profiles: profiles.rows.map(row => camel(row as Row)),
      triggers: triggers.rows.map(row => camel(row as Row)),
      calls: calls.rows.slice(0, 100).map(row => camel(row as Row)),
      callsHasMore: calls.rows.length > 100,
      usage: usage.map(row => camel(row as Row)),
      provider,
      safety: {
        emergencyReplacement: false,
        recording: false,
        arbitraryDestinations: false,
        trustedContactsEnabled: false,
        checkInsEnabled: false,
        duressEnabled: false,
        locationEnabled: false,
      },
    };
  });

  app.get('/v1/modules/outcall/calls', { preHandler: readGuards }, async (request, reply) => {
    const { tenantId, userId } = context(request);
    const before = (request.query as { before?: unknown }).before;
    if (typeof before !== 'string' || !/^[a-zA-Z0-9-]{1,36}$/.test(before)) {
      return reply.code(400).send({ error: 'A call cursor is required', code: 'OUTCALL_CURSOR_INVALID' });
    }
    const cursor = await db.execute(sql`
      SELECT created_at,id FROM outcall_call_requests
      WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${before} LIMIT 1
    `);
    if (!cursor.rows[0]) return reply.code(404).send({ error: 'Call not found', code: 'OUTCALL_CALL_NOT_FOUND' });
    const rows = await db.execute(sql`
      SELECT id,profile_id,destination_masked,source,status,provider,scheduled_at,
        started_at,completed_at,canceled_at,failure_code,created_at,updated_at
      FROM outcall_call_requests
      WHERE tenant_id=${tenantId} AND user_id=${userId}
        AND (created_at,id) < (${cursor.rows[0].created_at as Date},${before})
      ORDER BY created_at DESC,id DESC LIMIT 101
    `);
    return { calls: rows.rows.slice(0, 100).map(row => camel(row as Row)), hasMore: rows.rows.length > 100 };
  });

  // A read-only lookup recovers an already accepted web request even when
  // the verified phone or provider readiness changed after the request.
  app.get('/v1/modules/outcall/calls/by-request-key', { preHandler: readGuards }, async (request, reply) => {
    const {tenantId,userId}=context(request);
    const key=outCallRequestLookupKey((request.query as {key?:unknown}).key);
    reply.header('Cache-Control','no-store');
    if(!key)return reply.code(400).send({error:'A valid original request key is required',code:'OUTCALL_REQUEST_KEY_INVALID'});
    const result=await db.execute(sql`
      SELECT id,tenant_id,user_id,profile_id,destination_masked,source,status,provider,idempotency_key,
        scheduled_at,started_at,completed_at,canceled_at,failure_code,created_at,updated_at
      FROM outcall_call_requests
      WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${key} AND source='web' LIMIT 1
    `);
    const call=result.rows[0]?outCallOwnedReceipt(result.rows[0] as Row,{tenantId,userId}):null;
    if(!call)return reply.code(404).send({error:'Original callback not found',code:'OUTCALL_CALL_NOT_FOUND'});
    return {call,replayed:true};
  });

  // Outstanding work is not limited to the most recent 100 history records.
  // The exact owner can find old schedules and uncertain deliveries without a provider call.
  app.get('/v1/modules/outcall/calls/work-queue',{preHandler:readGuards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {tenantId,userId}=context(request);
    if(Object.keys(request.query as object).length)return reply.code(400).send({code:'OUTCALL_QUEUE_INVALID',error:'The queue uses your current signed owner scope.'});
    const result=await db.execute(sql`
      SELECT c.id,c.status,c.scheduled_at,c.started_at,c.updated_at,c.failure_code,p.name AS current_profile_name
      FROM outcall_call_requests c LEFT JOIN outcall_profiles p
        ON p.id=c.profile_id AND p.tenant_id=c.tenant_id AND p.user_id=c.user_id AND p.deleted_at IS NULL
      WHERE c.tenant_id=${tenantId} AND c.user_id=${userId}
        AND (c.status IN ('scheduled','processing') OR c.failure_code='OUTCALL_PROVIDER_OUTCOME_UNKNOWN')
      ORDER BY CASE WHEN c.failure_code='OUTCALL_PROVIDER_OUTCOME_UNKNOWN' THEN 0 WHEN c.status='processing' THEN 1 ELSE 2 END,
        c.scheduled_at,c.id LIMIT 101
    `);
    const checkedAt=new Date().toISOString();
    const rows=result.rows.slice(0,100).map(raw=>{
      const r=camel(raw as Row);
      const category=r.failureCode==='OUTCALL_PROVIDER_OUTCOME_UNKNOWN'?'unconfirmed':r.status==='processing'?'processing':
        Date.parse(String(r.scheduledAt))<=Date.parse(checkedAt)?'due':'upcoming';
      return {id:r.id,status:r.status,category,scheduledAt:r.scheduledAt,startedAt:r.startedAt??null,updatedAt:r.updatedAt,
        currentProfileName:r.currentProfileName??null};
    });
    return {tenantId,userId,checkedAt,rows,hasMore:result.rows.length>100,providerContacted:false};
  });

  // Owner-only current delivery evidence. This is a read of retained platform state, never a provider probe.
  app.get('/v1/modules/outcall/calls/:id/outcome', {preHandler:readGuards}, async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {tenantId,userId}=context(request),id=String((request.params as {id:string}).id);
    if(!/^[a-zA-Z0-9-]{1,36}$/.test(id)||Object.keys(request.query as object).length)
      return reply.code(400).send({code:'OUTCALL_OUTCOME_INVALID',error:'Choose an exact saved call request.'});
    const result=await db.execute(sql`
      SELECT id,status,provider,scheduled_at,started_at,completed_at,canceled_at,updated_at,failure_code
      FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} LIMIT 1
    `);
    if(!result.rows[0])return reply.code(404).send({code:'OUTCALL_CALL_NOT_FOUND',error:'Call not found'});
    const r=camel(result.rows[0] as Row);
    const category=r.failureCode==='OUTCALL_PROVIDER_OUTCOME_UNKNOWN'?'unconfirmed':
      r.status==='scheduled'?'scheduled':r.status==='processing'?'processing':r.status==='canceled'&&r.canceledAt?'canceled':
      r.status==='completed'&&r.completedAt&&r.provider==='test'?'test_completed':r.status==='completed'&&r.completedAt&&r.provider==='twilio'?'service_completed':
      r.status==='failed'&&['OUTCALL_ACCESS_REVOKED','OUTCALL_CALL_CONFIGURATION_INVALID','OUTCALL_PROVIDER_NOT_READY','OUTCALL_DESTINATION_INTEGRITY_FAILED'].includes(r.failureCode)?'setup_failed':
      r.status==='failed'?'failed':'unconfirmed';
    // Include the exact owner for asynchronous UI scope validation. No destination, SID, key, profile or raw error code.
    return {tenantId,userId,call:{id:r.id,status:r.status,category,scheduledAt:r.scheduledAt,startedAt:r.startedAt??null,
      completedAt:r.completedAt??null,canceledAt:r.canceledAt??null,updatedAt:r.updatedAt},checkedAt:new Date().toISOString(),providerContacted:false};
  });

  // Optional personal delivery observation, separate from retained carrier
  // status, queue resolution, credits and provider events. No device action.
  const observationType='owner_delivery_observation';
  const choices=z.enum(['received_personally','not_received','unsure']);
  const observedCategory=z.enum(['service_completed','unconfirmed','failed']);
  const stamp=z.string().max(45).refine(v=>Number.isFinite(Date.parse(v))&&(/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?$/.test(v)||z.string().datetime({offset:true}).safeParse(v).success));
  const observed=z.object({choice:choices,observedCategory,observedUpdatedAt:stamp,confirmed:z.literal(true)}).strict();
  const observationRow=observed.omit({confirmed:true}).strict();
  function exactTimestamp(v:unknown){const wire=v instanceof Date?v.toISOString():v;return stamp.safeParse(wire).success?String(wire):null;}
  function observedAt(v:unknown){const d=v instanceof Date?v:typeof v==='string'?new Date(v):null;return d&&Number.isFinite(d.getTime())?d.toISOString():null;}
  async function observation(request:FastifyRequest,reply:FastifyReply,write:boolean){
    reply.header('Cache-Control','private, no-store');
    const {tenantId,userId}=context(request),id=String((request.params as {id:string}).id);
    const input=write?observed.safeParse(request.body):null;
    if(!/^[a-zA-Z0-9-]{1,36}$/.test(id)||Object.keys(request.query as object).length||input&&!input.success)
      return reply.code(400).send({code:'OUTCALL_OBSERVATION_INVALID',error:'Review the exact callback and confirm a personal observation.'});
    const result=await db.transaction(async tx=>{
      const selected=await tx.execute(sql`SELECT id,status,provider,source,started_at,completed_at,updated_at,failure_code FROM outcall_call_requests
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} FOR UPDATE`);
      if(selected.rows.length!==1)return {state:'missing' as const};
      const row=selected.rows[0] as Row,updatedAt=exactTimestamp(row.updated_at);
      const category=row.failure_code==='OUTCALL_PROVIDER_OUTCOME_UNKNOWN'?'unconfirmed':row.status==='completed'&&row.completed_at?'service_completed':row.status==='failed'&&!['OUTCALL_ACCESS_REVOKED','OUTCALL_CALL_CONFIGURATION_INVALID','OUTCALL_PROVIDER_NOT_READY','OUTCALL_DESTINATION_INTEGRITY_FAILED'].includes(row.failure_code)?'failed':null;
      const eligible=!!updatedAt&&row.provider==='twilio'&&row.source!=='test'&&!!row.started_at&&['processing','completed','failed'].includes(row.status)&&category!==null;
      const currentCategory=eligible?category:null;
      const base={tenantId,userId,callId:id,currentCategory,currentUpdatedAt:updatedAt,providerContacted:false as const};
      const events=await tx.execute(sql`SELECT id,safe_payload,created_at AT TIME ZONE current_setting('TimeZone') AS created_at,provider_event_id FROM outcall_events
        WHERE tenant_id=${tenantId} AND call_request_id=${id} AND event_type=${observationType} LIMIT 2`);
      if(events.rows.length>1||!updatedAt)return {state:'changed' as const};
      if(events.rows.length){
        const event=events.rows[0] as Row,v=observationRow.safeParse(event.safe_payload),recordedAt=observedAt(event.created_at);
        if(event.provider_event_id!==null||!v.success||!recordedAt||!z.string().uuid().safeParse(event.id).success)return {state:'changed' as const};
        const previous=v.data,exact=currentCategory===previous.observedCategory&&updatedAt===previous.observedUpdatedAt;
        if(input?.success&&(!exact||input.data.choice!==previous.choice||input.data.observedCategory!==previous.observedCategory||input.data.observedUpdatedAt!==previous.observedUpdatedAt))return {state:'changed' as const};
        return {state:'ok' as const,body:{...base,canRecord:false,observation:{...previous,id:String(event.id),recordedAt,matchesCurrentEvidence:exact}}};
      }
      if(!input)return {state:'ok' as const,body:{...base,canRecord:eligible,observation:null}};
      if(!input.success||!eligible||input.data.observedCategory!==currentCategory||input.data.observedUpdatedAt!==updatedAt)return {state:'changed' as const};
      const data=observationRow.parse({choice:input.data.choice,observedCategory:input.data.observedCategory,observedUpdatedAt:input.data.observedUpdatedAt});
      const inserted=await tx.execute(sql`INSERT INTO outcall_events(tenant_id,call_request_id,event_type,safe_payload) VALUES(${tenantId},${id},${observationType},${JSON.stringify(data)}::jsonb) RETURNING id,created_at AT TIME ZONE current_setting('TimeZone') AS created_at`);
      const saved=inserted.rows[0] as Row,recordedAt=observedAt(saved.created_at);
      if(!recordedAt)throw Error('Observation receipt timestamp unavailable.');
      return {state:'ok' as const,body:{...base,canRecord:false,observation:{...data,id:String(saved.id),recordedAt,matchesCurrentEvidence:true}}};
    });
    if(result.state==='missing')return reply.code(404).send({code:'OUTCALL_CALL_NOT_FOUND',error:'Call not found'});
    if(result.state==='changed')return reply.code(409).send({code:'OUTCALL_OBSERVATION_CHANGED',error:'Current callback evidence or observation changed. Reopen the saved request.'});
    return result.body;
  }
  app.get('/v1/modules/outcall/calls/:id/owner-observation',{preHandler:readGuards},(req,reply)=>observation(req,reply,false));
  app.post('/v1/modules/outcall/calls/:id/owner-observation',{preHandler:writeGuards,bodyLimit:1024},(req,reply)=>observation(req,reply,true));

  app.get('/v1/modules/outcall/calls/:id', { preHandler: readGuards }, async (request, reply) => {
    const { tenantId, userId } = context(request);
    const id = String((request.params as { id: string }).id);
    const result = await db.execute(sql`
      SELECT id,profile_id,destination_masked,source,status,provider,scheduled_at,
        started_at,completed_at,canceled_at,failure_code,created_at,updated_at
      FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} LIMIT 1
    `);
    if (!result.rows[0]) return reply.code(404).send({ error: 'Call not found', code: 'OUTCALL_CALL_NOT_FOUND' });
    return { call: camel(result.rows[0] as Row) };
  });

  app.post('/v1/modules/outcall/onboarding/accept-safety', { preHandler: writeGuards }, async (request, reply) => {
    const value = request.body as Record<string, unknown> | null;
    if (!value || value.accepted !== true) {
      return reply.code(400).send({ error: 'The OutCall safety disclaimer must be accepted', code: 'OUTCALL_DISCLAIMER_REQUIRED' });
    }
    const { tenantId, userId } = context(request);
    await db.execute(sql`
      INSERT INTO outcall_settings (tenant_id,user_id,disclaimer_accepted_at,onboarding_step)
      VALUES (${tenantId},${userId},NOW(),1)
      ON CONFLICT (tenant_id,user_id) DO UPDATE SET
        disclaimer_accepted_at=NOW(),onboarding_step=GREATEST(outcall_settings.onboarding_step,1),updated_at=NOW()
    `);
    await activity(request, 'outcall_settings', userId, 'safety.accepted', 'OutCall safety disclaimer accepted.');
    return { accepted: true };
  });

  app.post('/v1/modules/outcall/phone-verification', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parsePhoneVerification(request.body);
      const { tenantId, userId } = context(request);
      if(!await outCallSafetyAccepted(tenantId,userId))return safetyRequired(reply);
      const provider = await outCallReadyState();
      if (!provider.ready || provider.name !== 'test') {
        return reply.code(503).send({
          error: 'The compatibility verification route is available only to isolated tests',
          code: 'OUTCALL_VERIFY_NOT_READY',
        });
      }
      if (input.verificationCode !== '000000') {
        return reply.code(400).send({ error: 'Verification could not be completed', code: 'OUTCALL_VERIFY_FAILED' });
      }
      const ownership = await persistVerifiedPhone({ tenantId, userId, ...input });
      if(ownership==='disclaimer')return safetyRequired(reply);
      if (ownership==='conflict') {
        return reply.code(409).send({ error: 'This number is already verified to another account', code: 'OUTCALL_PHONE_OWNERSHIP_CONFLICT' });
      }
      await activity(request, 'outcall_settings', userId, 'phone.verified', 'OutCall phone ownership verified.');
      return { verified: true, phoneMasked: input.masked };
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/outcall/phone-verification/start', { preHandler: writeGuards }, async (request, reply) => {
    try {
      if ((request as any).moduleAccess?.source === 'trial') {
        return reply.code(403).send({ error: 'Trial access includes workspace setup; phone verification requires paid access.', code: 'OUTCALL_PAID_TELEPHONY_REQUIRED' });
      }
      const input = parsePhoneVerificationStart(request.body);
      const { tenantId, userId } = context(request);
      if(!await outCallSafetyAccepted(tenantId,userId))return safetyRequired(reply);
      const provider = await outCallReadyState();
      if (!provider.ready || provider.name !== 'twilio') {
        return reply.code(503).send({ error: provider.reason, code: 'OUTCALL_VERIFY_NOT_READY' });
      }
      if (!await consumeRateLimit({ tenantId, userId, scope: 'verify-start', max: 3, windowMs: 15 * 60_000 })) {
        return reply.code(429).send({ error: 'Please wait before requesting another verification code', code: 'OUTCALL_RATE_LIMITED' });
      }
      await startOutCallPhoneVerification(input.phone,{tenantId,userId,idempotencyKey:randomUUID()});
      await activity(request, 'outcall_settings', userId, 'phone.verification_started', 'OutCall phone verification started.');
      return { started: true, phoneMasked: input.masked };
    } catch (error) {
      if (validation(reply, error) || providerFailure(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/outcall/phone-verification/confirm', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parsePhoneVerification(request.body);
      const { tenantId, userId } = context(request);
      if(!await outCallSafetyAccepted(tenantId,userId))return safetyRequired(reply);
      const provider = await outCallReadyState();
      if (!provider.ready || provider.name !== 'twilio') {
        return reply.code(503).send({ error: provider.reason, code: 'OUTCALL_VERIFY_NOT_READY' });
      }
      if (!await consumeRateLimit({ tenantId, userId, scope: 'verify-confirm', max: 8, windowMs: 15 * 60_000 })) {
        return reply.code(429).send({ error: 'Please wait before checking another verification code', code: 'OUTCALL_RATE_LIMITED' });
      }
      if (!await confirmOutCallPhoneVerification(input.phone, input.verificationCode,{tenantId,userId,idempotencyKey:randomUUID()})) {
        return reply.code(400).send({ error: 'Verification could not be completed', code: 'OUTCALL_VERIFY_FAILED' });
      }
      const ownership = await persistVerifiedPhone({ tenantId, userId, ...input });
      if(ownership==='disclaimer')return safetyRequired(reply);
      if (ownership==='conflict') {
        return reply.code(409).send({ error: 'This number is already verified to another account', code: 'OUTCALL_PHONE_OWNERSHIP_CONFLICT' });
      }
      await activity(request, 'outcall_settings', userId, 'phone.verified', 'OutCall phone ownership verified.');
      return { verified: true, phoneMasked: input.masked };
    } catch (error) {
      if (validation(reply, error) || providerFailure(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/outcall/profiles', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseProfile(request.body);
      const { tenantId, userId } = context(request);
      const result = await db.execute(sql`
        INSERT INTO outcall_profiles (tenant_id,user_id,name,message,voice,language)
        VALUES (${tenantId},${userId},${input.name},${input.message},${input.voice},${input.language})
        RETURNING *
      `);
      const created = result.rows[0] as Row;
      await activity(request, 'outcall_profile', String(created.id), 'profile.created', 'OutCall rescue profile created.');
      return reply.code(201).send({ profile: camel(created) });
    } catch (error) {
      if (validation(reply, error)) return;
      if (String((error as any)?.code) === '23505') {
        return reply.code(409).send({ error: 'A profile with this name already exists', code: 'OUTCALL_PROFILE_CONFLICT' });
      }
      throw error;
    }
  });

  app.post('/v1/modules/outcall/triggers', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseTrigger(request.body);
      const { tenantId, userId } = context(request);
      const result = await db.execute(sql`
        INSERT INTO outcall_triggers (
          tenant_id,user_id,profile_id,phrase_ciphertext,phrase_digest,neutral_reply,delay_seconds
        ) SELECT
          ${tenantId},${userId},p.id,${input.ciphertext},${input.digest},${input.neutralReply},${input.delaySeconds}
        FROM outcall_profiles p
        WHERE p.tenant_id=${tenantId} AND p.user_id=${userId} AND p.id=${input.profileId}
          AND p.active=TRUE AND p.deleted_at IS NULL
        RETURNING id,tenant_id,user_id,profile_id,neutral_reply,delay_seconds,enabled,created_at,updated_at
      `);
      if (!result.rows[0]) {
        return reply.code(404).send({ error: 'Rescue profile not found', code: 'OUTCALL_PROFILE_NOT_FOUND' });
      }
      const created = result.rows[0] as Row;
      await activity(request, 'outcall_trigger', String(created.id), 'trigger.created', 'Private OutCall trigger created.');
      return reply.code(201).send({ trigger: camel(created) });
    } catch (error) {
      if (validation(reply, error)) return;
      if (String((error as any)?.code) === '23505') {
        return reply.code(409).send({ error: 'This private trigger already exists', code: 'OUTCALL_TRIGGER_CONFLICT' });
      }
      throw error;
    }
  });

  app.post('/v1/modules/outcall/calls', { preHandler: writeGuards }, async (request, reply) => {
    try {
      if ((request as any).moduleAccess?.source === 'trial') {
        return reply.code(403).send({ error: 'Trial access includes workspace setup; placing or scheduling paid calls requires paid access.', code: 'OUTCALL_PAID_TELEPHONY_REQUIRED' });
      }
      const identity = parseScheduleIdentity(request.body);
      const reviewedProfileRevision=reviewedOutCallProfileRevision(identity.idempotencyKey);
      const reviewedPhone=parseOutCallReviewedPhone(request.body);
      if(reviewedPhone.kind==='invalid')return reply.code(400).send({error:'Review the verified mobile again before requesting a callback.',code:'OUTCALL_PHONE_REVIEW_INVALID'});
      const { tenantId, userId } = context(request);
      const existing = await db.execute(sql`
        SELECT * FROM outcall_call_requests
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${identity.idempotencyKey} LIMIT 1
      `);
      if (existing.rows[0]) {
        const prior = existing.rows[0] as Row;
        const runAt = (request.body as { runAt?: unknown }).runAt;
        if (prior.source!=='web'||String(prior.profile_id) !== identity.profileId
          || (reviewedPhone.kind==='reviewed'&&String(prior.destination_masked)!==reviewedPhone.phoneMasked)
          || (runAt != null && new Date(String(runAt)).getTime() !== new Date(prior.scheduled_at).getTime())) {
          return reply.code(409).send({ error: 'This request key belongs to a different call', code: 'OUTCALL_IDEMPOTENCY_CONFLICT' });
        }
        const call=outCallOwnedReceipt(prior,{tenantId,userId});
        if(!call)throw new Error('OutCall persisted request identity mismatch');
        return { call, replayed: true };
      }
      const input = parseSchedule(request.body);
      const provider = await outCallReadyState();
      if (!provider.ready) {
        return reply.code(503).send({ error: provider.reason, code: 'OUTCALL_PROVIDER_NOT_READY' });
      }
      if (!await consumeRateLimit({ tenantId, userId, scope: 'schedule', max: 5, windowMs: 5 * 60_000 })) {
        return reply.code(429).send({ error: 'Please wait before scheduling another call', code: 'OUTCALL_RATE_LIMITED' });
      }
      const moduleId = await outcallModuleId();
      const result = await db.transaction(async (tx) => {
        const settings = await tx.execute(sql`
          SELECT phone_ciphertext,phone_fingerprint,phone_masked,
            to_char((phone_verified_at AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS phone_verified_at,disclaimer_accepted_at
          FROM outcall_settings WHERE tenant_id=${tenantId} AND user_id=${userId} FOR UPDATE
        `);
        const current = settings.rows[0] as Row | undefined;
        if (!current?.disclaimer_accepted_at) return { state: 'disclaimer' as const };
        if (!current?.phone_verified_at) return { state: 'phone' as const };
        if(!outCallReviewedPhoneMatches(reviewedPhone,current.phone_masked,current.phone_verified_at))
          return {state:'phone-changed' as const};
        const profile = await tx.execute(sql`
          SELECT id,version FROM outcall_profiles
          WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${input.profileId}
            AND active=TRUE AND deleted_at IS NULL LIMIT 1 FOR SHARE
        `);
        if (!profile.rows[0]) return { state: 'profile' as const };
        if(reviewedProfileRevision!==null&&Number(profile.rows[0].version)!==reviewedProfileRevision)return {state:'profile-changed' as const};
        if(provider.name!=='test') assertOutCallDestinationAllowed(unprotect(String(current.phone_ciphertext)));
        const inserted = await tx.execute(sql`
          INSERT INTO outcall_call_requests (
            tenant_id,user_id,profile_id,destination_fingerprint,destination_masked,
            source,status,provider,idempotency_key,scheduled_at
          ) VALUES (
            ${tenantId},${userId},${input.profileId},${String(current.phone_fingerprint)},
            ${String(current.phone_masked)},'web','scheduled',${provider.name},
            ${input.idempotencyKey},${input.runAt}
          )
          ON CONFLICT (tenant_id,user_id,idempotency_key) DO NOTHING
          RETURNING *
        `);
        let row = inserted.rows[0] as Row | undefined;
        const duplicate = !row;
        if (!row) {
          const existing = await tx.execute(sql`
            SELECT * FROM outcall_call_requests
            WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${input.idempotencyKey}
          `);
          row = existing.rows[0] as Row;
        }
        if (duplicate && (row.source!=='web'||String(row.profile_id) !== input.profileId
          || (reviewedPhone.kind==='reviewed'&&(String(row.destination_masked)!==reviewedPhone.phoneMasked||String(row.destination_fingerprint)!==String(current.phone_fingerprint)))
          || ((request.body as { runAt?: unknown }).runAt != null && new Date(row.scheduled_at).getTime() !== input.runAt.getTime()))) {
          return { state: 'conflict' as const };
        }
        if(provider.name!=='test') await reserveOutCallResource({tenantId,userId,operation:'voice',idempotencyKey:String(row.id),callId:String(row.id),dueAt:input.runAt},tx);
        await enqueueSharedJob({
          tenantId,
          moduleId,
          requestedByUserId: userId,
          handlerKey: OUTCALL_JOB,
          payload: { requestId: String(row.id) },
          idempotencyKey: `call:${String(row.id)}`,
          correlationId: request.id,
          runAt: input.runAt,
          maxAttempts: provider.name === 'test' ? 3 : 1,
        }, tx as any);
        return { state: 'ok' as const, row, duplicate };
      });
      if (result.state === 'disclaimer') return reply.code(409).send({ error: 'Accept the safety disclaimer first', code: 'OUTCALL_DISCLAIMER_REQUIRED' });
      if (result.state === 'phone') return reply.code(409).send({ error: 'Verify your own mobile number first', code: 'OUTCALL_PHONE_REQUIRED' });
      if(result.state==='phone-changed')return reply.code(409).send({error:'The verified mobile changed. Review the original callback request before scheduling again.',code:'OUTCALL_PHONE_REVIEW_CHANGED'});
      if(result.state==='profile-changed')return reply.code(409).send({error:'The callback profile changed before this request was accepted. Review its current message and schedule again.',code:'OUTCALL_PROFILE_REVIEW_CHANGED'});
      if (result.state === 'profile') return reply.code(404).send({ error: 'Rescue profile not found', code: 'OUTCALL_PROFILE_NOT_FOUND' });
      if (result.state === 'conflict') return reply.code(409).send({ error: 'This request key belongs to a different call', code: 'OUTCALL_IDEMPOTENCY_CONFLICT' });
      await activity(request, 'outcall_call', String(result.row.id), 'call.scheduled', 'Verified-self OutCall request scheduled.');
      const call=outCallOwnedReceipt(result.row,{tenantId,userId});
      if(!call)throw new Error('OutCall persisted request identity mismatch');
      return reply.code(result.duplicate ? 200 : 201).send({ call, replayed: result.duplicate });
    } catch (error) {
      if (validation(reply, error) || providerFailure(reply,error)) return;
      throw error;
    }
  });

  app.get('/v1/modules/outcall/profiles/:id/edit-review',{preHandler:readGuards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {tenantId,userId}=context(request),id=String((request.params as {id:string}).id);
    if(!/^[a-zA-Z0-9-]{1,36}$/.test(id)||Object.keys(request.query as object).length)return reply.code(400).send({error:'Choose one exact profile.'});
    const result=await db.transaction(async tx=>{
      const [profile]=(await tx.execute(sql`SELECT id,name,message,voice,language,version,active FROM outcall_profiles
       WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND deleted_at IS NULL FOR SHARE`)).rows;
      if(!profile)return null;
      const pending=await tx.execute(sql`SELECT id,status,scheduled_at FROM outcall_call_requests
       WHERE tenant_id=${tenantId} AND user_id=${userId} AND profile_id=${id}
       AND (status IN ('scheduled','processing') OR failure_code='OUTCALL_PROVIDER_OUTCOME_UNKNOWN')
       ORDER BY scheduled_at,id LIMIT 21`);
      const [triggers]=(await tx.execute(sql`SELECT count(*)::int AS total FROM outcall_triggers
       WHERE tenant_id=${tenantId} AND user_id=${userId} AND profile_id=${id} AND enabled=TRUE AND deleted_at IS NULL`)).rows;
      return {tenantId,userId,profile:camel(profile as Row),outstanding:pending.rows.slice(0,20).map(row=>camel(row as Row)),hasMore:pending.rows.length>20,
       linkedActiveTriggers:Number(triggers?.total??0),canEdit:profile.active===true&&!pending.rows.length,providerContacted:false};
    });
    if(!result)return reply.code(404).send({error:'Rescue profile not found',code:'OUTCALL_PROFILE_NOT_FOUND'});
    return result;
  });

  app.put('/v1/modules/outcall/profiles/:id', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseProfile(request.body);
      const { tenantId, userId } = context(request);
      const id = String((request.params as any).id);
      const body=request.body as {expectedVersion?:unknown;voice?:unknown;language?:unknown};
      const expected=body.expectedVersion;
      if(expected!==undefined&&(!Number.isSafeInteger(expected)||Number(expected)<1))return reply.code(400).send({error:'Review the exact current profile version.'});
      const result=await db.transaction(async tx=>{
        const [profile]=(await tx.execute(sql`SELECT id,version,voice,language FROM outcall_profiles
          WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND active=TRUE AND deleted_at IS NULL FOR UPDATE`)).rows;
        if(!profile)return {state:'missing' as const};
        if(expected!==undefined&&Number(profile.version)!==expected)return {state:'changed' as const};
        const pending=await tx.execute(sql`SELECT id FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId} AND profile_id=${id}
          AND (status IN ('scheduled','processing') OR failure_code='OUTCALL_PROVIDER_OUTCOME_UNKNOWN') LIMIT 1`);
        if(pending.rows.length)return {state:'pending' as const};
        const [saved]=(await tx.execute(sql`
          UPDATE outcall_profiles SET name=${input.name},message=${input.message},voice=${body.voice===undefined?String(profile.voice):input.voice},
            language=${body.language===undefined?String(profile.language):input.language},version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND version=${Number(profile.version)} AND active=TRUE AND deleted_at IS NULL RETURNING *
        `)).rows;
        return saved?{state:'saved' as const,profile:saved as Row}:{state:'changed' as const};
      });
      if(result.state==='missing')return reply.code(404).send({error:'Rescue profile not found',code:'OUTCALL_PROFILE_NOT_FOUND'});
      if(result.state==='changed')return reply.code(409).send({error:'The profile changed. Review the current version.',code:'OUTCALL_PROFILE_CHANGED'});
      if(result.state==='pending')return reply.code(409).send({error:'Review or cancel outstanding callback requests before changing this profile.',code:'OUTCALL_PROFILE_IN_USE'});
      await activity(request,'outcall_profile',id,'profile.updated','OutCall rescue profile updated.');
      return {profile:camel(result.profile),tenantId,userId};
    } catch (error) {
      if (validation(reply, error)) return;
      if (String((error as any)?.code) === '23505') {
        return reply.code(409).send({ error: 'A profile with this name already exists', code: 'OUTCALL_PROFILE_CONFLICT' });
      }
      throw error;
    }
  });

  app.delete('/v1/modules/outcall/profiles/:id', { preHandler: writeGuards }, async (request, reply) => {
    const { tenantId, userId } = context(request);
    const id = String((request.params as any).id);
    const result = await db.transaction(async (tx) => {
      const [owned]=(await tx.execute(sql`SELECT id FROM outcall_profiles WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id}
        AND deleted_at IS NULL FOR UPDATE`)).rows;
      if(!owned)return {state:'missing' as const};
      const pending = await tx.execute(sql`
        SELECT id FROM outcall_call_requests
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND profile_id=${id}
          AND (status IN ('scheduled','processing') OR failure_code='OUTCALL_PROVIDER_OUTCOME_UNKNOWN') LIMIT 1
      `);
      if (pending.rows[0]) return { state: 'pending' as const };
      const profile = await tx.execute(sql`
        UPDATE outcall_profiles SET active=FALSE,deleted_at=NOW(),updated_at=NOW()
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND deleted_at IS NULL
        RETURNING id
      `);
      if (!profile.rows[0]) return { state: 'missing' as const };
      await tx.execute(sql`
        UPDATE outcall_triggers SET enabled=FALSE,deleted_at=COALESCE(deleted_at,NOW()),updated_at=NOW()
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND profile_id=${id}
      `);
      return { state: 'deleted' as const };
    });
    if (result.state === 'pending') return reply.code(409).send({ error: 'Cancel pending calls before removing this profile', code: 'OUTCALL_PROFILE_IN_USE' });
    if (result.state === 'missing') return reply.code(404).send({ error: 'Rescue profile not found', code: 'OUTCALL_PROFILE_NOT_FOUND' });
    await activity(request, 'outcall_profile', id, 'profile.deleted', 'OutCall rescue profile removed.');
    return reply.code(204).send();
  });

  app.put('/v1/modules/outcall/triggers/:id', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseTrigger(request.body);
      const { tenantId, userId } = context(request);
      const id = String((request.params as any).id);
      const result = await db.execute(sql`
        UPDATE outcall_triggers t SET profile_id=p.id,phrase_ciphertext=${input.ciphertext},
          phrase_digest=${input.digest},neutral_reply=${input.neutralReply},delay_seconds=${input.delaySeconds},
          enabled=TRUE,updated_at=NOW()
        FROM outcall_profiles p
        WHERE t.tenant_id=${tenantId} AND t.user_id=${userId} AND t.id=${id} AND t.deleted_at IS NULL
          AND p.tenant_id=t.tenant_id AND p.user_id=t.user_id AND p.id=${input.profileId}
          AND p.active=TRUE AND p.deleted_at IS NULL
        RETURNING t.id,t.profile_id,t.neutral_reply,t.delay_seconds,t.enabled,t.created_at,t.updated_at
      `);
      if (!result.rows[0]) return reply.code(404).send({ error: 'Private trigger or rescue profile not found', code: 'OUTCALL_TRIGGER_NOT_FOUND' });
      await activity(request, 'outcall_trigger', id, 'trigger.updated', 'Private OutCall trigger updated.');
      return { trigger: camel(result.rows[0] as Row) };
    } catch (error) {
      if (validation(reply, error)) return;
      if (String((error as any)?.code) === '23505') {
        return reply.code(409).send({ error: 'This private trigger already exists', code: 'OUTCALL_TRIGGER_CONFLICT' });
      }
      throw error;
    }
  });

  app.delete('/v1/modules/outcall/triggers/:id', { preHandler: writeGuards }, async (request, reply) => {
    const { tenantId, userId } = context(request);
    const id = String((request.params as any).id);
    const result = await db.execute(sql`
      UPDATE outcall_triggers SET enabled=FALSE,deleted_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND deleted_at IS NULL
      RETURNING id
    `);
    if (!result.rows[0]) return reply.code(404).send({ error: 'Private trigger not found', code: 'OUTCALL_TRIGGER_NOT_FOUND' });
    await activity(request, 'outcall_trigger', id, 'trigger.deleted', 'Private OutCall trigger removed.');
    return reply.code(204).send();
  });

  app.post('/v1/modules/outcall/data-export', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseOutCallReauthentication(request.body);
      if (!await requireRecentPassword(request, input.password)) {
        return reply.code(401).send({ error: 'Password is incorrect', code: 'INVALID_CREDENTIALS' });
      }
      const { tenantId, userId } = context(request);
      const moduleId = await outcallModuleId();
      const [settings, profiles, triggers, calls, events, usage] = await Promise.all([
        db.execute(sql`SELECT * FROM outcall_settings WHERE tenant_id=${tenantId} AND user_id=${userId} LIMIT 1`),
        db.execute(sql`SELECT * FROM outcall_profiles WHERE tenant_id=${tenantId} AND user_id=${userId} ORDER BY created_at`),
        db.execute(sql`SELECT * FROM outcall_triggers WHERE tenant_id=${tenantId} AND user_id=${userId} ORDER BY created_at`),
        db.execute(sql`SELECT * FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId} ORDER BY created_at`),
        db.execute(sql`
          SELECT e.* FROM outcall_events e JOIN outcall_call_requests c
            ON c.tenant_id=e.tenant_id AND c.id=e.call_request_id
          WHERE c.tenant_id=${tenantId} AND c.user_id=${userId} ORDER BY e.created_at
        `),
        summarizeUsage({ tenantId, moduleId, userId }),
      ]);
      const setting = settings.rows[0] as Row | undefined;
      const payload = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        module: 'outcall',
        tenantId,
        phone: setting?.phone_ciphertext ? unprotect(String(setting.phone_ciphertext)) : null,
        settings: setting ? camel(setting) : null,
        profiles: profiles.rows.map(row => camel(row as Row)),
        triggers: triggers.rows.map(row => ({
          ...camel(row as Row),
          phrase: (row as Row).phrase_ciphertext ? unprotect(String((row as Row).phrase_ciphertext)) : null,
        })),
        calls: calls.rows.map(row => camel(row as Row)),
        events: events.rows.map(row => camel(row as Row)),
        usage: usage.map(row => camel(row as Row)),
      };
      await writeAudit({
        actorUserId: userId,
        tenantId,
        targetType: 'outcall_data',
        targetId: userId,
        action: 'outcall_data_exported',
        after: { profileCount: profiles.rows.length, triggerCount: triggers.rows.length, callCount: calls.rows.length },
        ipAddress: request.ip,
      }, request);
      reply.header('content-disposition', `attachment; filename="outcall-export-${new Date().toISOString().slice(0, 10)}.json"`);
      return { export: payload };
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/outcall/data-deletion', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseOutCallReauthentication(request.body, true);
      if (!await requireRecentPassword(request, input.password)) {
        return reply.code(401).send({ error: 'Password is incorrect', code: 'INVALID_CREDENTIALS' });
      }
      const { tenantId, userId } = context(request);
      const moduleId = await outcallModuleId();
      const result = await db.transaction(async (tx) => {
        const current = await tx.execute(sql`
          SELECT phone_fingerprint FROM outcall_settings
          WHERE tenant_id=${tenantId} AND user_id=${userId} FOR UPDATE
        `);
        const ownedCalls = await tx.execute(sql`
          SELECT id,status FROM outcall_call_requests
          WHERE tenant_id=${tenantId} AND user_id=${userId}
          ORDER BY id FOR UPDATE
        `);
        if (ownedCalls.rows.some(row=>row.status==='processing')) return { deleted: false, inFlight: true };
        const phoneFingerprint = current.rows[0]?.phone_fingerprint ? String(current.rows[0].phone_fingerprint) : null;
        await tx.execute(sql`
          UPDATE shared_jobs SET status='cancelled',completed_at=NOW(),updated_at=NOW()
          WHERE tenant_id=${tenantId} AND module_id=${moduleId} AND requested_by_user_id=${userId}
            AND status IN ('pending','retry')
        `);
        await tx.execute(sql`
          DELETE FROM shared_webhook_receipts
          WHERE tenant_id=${tenantId} AND module_id=${moduleId}
            AND (
              safe_payload_json->>'userId'=${userId}
              OR safe_payload_json->>'callId' IN (
                SELECT id::text FROM outcall_call_requests
                WHERE tenant_id=${tenantId} AND user_id=${userId}
              )
            )
        `);
        await clearOutCallResourceOwner(tenantId,userId,tx);
        await tx.execute(sql`DELETE FROM outcall_events WHERE call_request_id IN (
          SELECT id FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId}
        )`);
        await tx.execute(sql`DELETE FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId}`);
        await tx.execute(sql`DELETE FROM outcall_triggers WHERE tenant_id=${tenantId} AND user_id=${userId}`);
        await tx.execute(sql`DELETE FROM outcall_profiles WHERE tenant_id=${tenantId} AND user_id=${userId}`);
        await tx.execute(sql`DELETE FROM outcall_rate_limits WHERE tenant_id=${tenantId} AND user_id=${userId}`);
        await tx.execute(sql`DELETE FROM outcall_settings WHERE tenant_id=${tenantId} AND user_id=${userId}`);
        if (phoneFingerprint) {
          await tx.execute(sql`
            DELETE FROM outcall_phone_owners p
            WHERE p.phone_fingerprint=${phoneFingerprint} AND p.user_id=${userId}
              AND NOT EXISTS (
                SELECT 1 FROM outcall_settings s WHERE s.phone_fingerprint=p.phone_fingerprint
              )
          `);
        }
        return { deleted: Boolean(current.rows[0]), inFlight: false };
      });
      if (result.inFlight) {
        return reply.code(409).send({
          error: 'A call is currently in progress. Try again after it finishes.',
          code: 'OUTCALL_CALL_IN_PROGRESS',
        });
      }
      await writeAudit({
        actorUserId: userId,
        tenantId,
        targetType: 'outcall_data',
        targetId: userId,
        action: 'outcall_data_deleted',
        before: { existed: result.deleted },
        after: { deleted: true, retained: ['platform audit', 'billing usage'] },
        ipAddress: request.ip,
      }, request);
      return { deleted: true, retained: ['Platform audit and billing usage records required by OperatorOS'] };
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });

  // The exact detail screen reviews one current, owner-bound request. The
  // token includes provider-start markers without revealing them to the client.
  const cancellationSnapshot=(row:Row,tenantId:string,userId:string)=>{
    const canCancel=row.status==='scheduled'&&!row.started_at&&!row.provider_call_sid&&row.failure_code!=='OUTCALL_PROVIDER_OUTCOME_UNKNOWN';
    const facts={id:String(row.id),status:String(row.status),scheduledAt:new Date(row.scheduled_at).toISOString(),updatedAt:new Date(row.updated_at).toISOString(),
      destinationMasked:String(row.destination_masked),profileId:String(row.profile_id),canceledAt:row.canceled_at?new Date(row.canceled_at).toISOString():null};
    const token=createHash('sha256').update(JSON.stringify({tenantId,userId,...facts,startedAt:row.started_at??null,
      providerCallSid:row.provider_call_sid??null,failureCode:row.failure_code??null})).digest('hex');
    return {tenantId,userId,call:facts,canCancel,reviewToken:token,providerContacted:false};
  };
  app.get('/v1/modules/outcall/calls/:id/cancel-review',{preHandler:readGuards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {tenantId,userId}=context(request),id=String((request.params as {id:string}).id);
    if(!/^[a-zA-Z0-9-]{1,36}$/.test(id)||Object.keys(request.query as object).length)return reply.code(400).send({error:'Choose one exact request.'});
    const result=await db.execute(sql`SELECT id,status,scheduled_at,updated_at,destination_masked,profile_id,canceled_at,started_at,provider_call_sid,failure_code
      FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} LIMIT 1`);
    if(!result.rows[0])return reply.code(404).send({error:'Call not found',code:'OUTCALL_CALL_NOT_FOUND'});
    return cancellationSnapshot(result.rows[0] as Row,tenantId,userId);
  });

  app.post('/v1/modules/outcall/calls/:id/cancel', { preHandler: writeGuards }, async (request, reply) => {
    const { tenantId, userId } = context(request);
    const id = String((request.params as any).id);
    reply.header('Cache-Control','private, no-store');
    const body=request.body as {reviewToken?:unknown;confirmedCancellation?:unknown}|undefined;
    const reviewed=body!==undefined;
    if(reviewed&&(!body||Object.keys(body).length!==2||typeof body.reviewToken!=='string'||!/^[a-f0-9]{64}$/.test(body.reviewToken)||body.confirmedCancellation!==true))
      return reply.code(400).send({error:'Review the exact pending request before canceling.'});
    const result = await db.transaction(async (tx) => {
      if(reviewed){
        const current=await tx.execute(sql`SELECT id,status,scheduled_at,updated_at,destination_masked,profile_id,canceled_at,started_at,provider_call_sid,failure_code
          FROM outcall_call_requests WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} FOR UPDATE`);
        if(!current.rows[0])return null;
        const snapshot=cancellationSnapshot(current.rows[0] as Row,tenantId,userId);
        if(!snapshot.canCancel||snapshot.reviewToken!==body?.reviewToken)return null;
      }
      const call = await tx.execute(sql`
        UPDATE outcall_call_requests
        SET status='canceled',canceled_at=NOW(),updated_at=NOW()
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND status='scheduled' AND started_at IS NULL AND provider_call_sid IS NULL AND failure_code IS DISTINCT FROM 'OUTCALL_PROVIDER_OUTCOME_UNKNOWN'
        RETURNING *
      `);
      if (!call.rows[0]) return null;
      await finishOutCallCallResource(id,'released',tx);
      await tx.execute(sql`
        UPDATE shared_jobs SET status='cancelled',completed_at=NOW(),updated_at=NOW()
        WHERE tenant_id=${tenantId} AND requested_by_user_id=${userId}
          AND handler_key=${OUTCALL_JOB} AND payload_json->>'requestId'=${id}
          AND status IN ('pending','retry')
      `);
      return call.rows[0] as Row;
    });
    if (!result) {
      return reply.code(409).send({ error: 'Only a pending call can be canceled', code: 'OUTCALL_CANCEL_CONFLICT' });
    }
    await activity(request, 'outcall_call', id, 'call.canceled', 'Pending OutCall request canceled.');
    return reviewed?cancellationSnapshot(result,tenantId,userId):{ call: camel(result) };
  });

  app.post('/v1/modules/outcall/webhooks/twilio/voice/status', async (request, reply) => {
    const body = webhookBody(request);
    const signature = request.headers['x-twilio-signature'] as string | undefined;
    if (!verifyOutCallTwilioSignature(request.url, body, signature)) {
      return reply.code(403).send({ error: 'Invalid signature', code: 'OUTCALL_SIGNATURE_INVALID' });
    }
    const sid = String(body.CallSid ?? '');
    const requestId = String((request.query as any)?.request_id ?? '');
    if (!/^CA[a-zA-Z0-9]{8,}$/.test(sid) || !/^[a-zA-Z0-9-]{1,36}$/.test(requestId)) {
      return reply.code(400).send({ error: 'Provider identifiers are invalid', code: 'OUTCALL_PROVIDER_IDENTIFIER_INVALID' });
    }
    const call = await db.execute(sql`
      SELECT tenant_id,id FROM outcall_call_requests
      WHERE id=${requestId} AND provider='twilio'
        AND (provider_call_sid IS NULL OR provider_call_sid=${sid}) LIMIT 1
    `);
    if (!call.rows[0]) return reply.code(404).send({ error: 'Call not found', code: 'OUTCALL_CALL_NOT_FOUND' });
    const status = mapProviderStatus(String(body.CallStatus ?? ''));
    if (!status) return reply.code(400).send({ error: 'Provider status is invalid', code: 'OUTCALL_PROVIDER_STATUS_INVALID' });
    const raw = webhookBytes(request, body);
    const sequence = /^\d{1,10}$/.test(String(body.SequenceNumber ?? ''))
      ? String(body.SequenceNumber)
      : createHash('sha256').update(raw).digest('hex').slice(0, 24);
    const failureCode = status === 'failed' && /^\d{3,8}$/.test(String(body.ErrorCode ?? ''))
      ? `TWILIO_${body.ErrorCode}`
      : null;
    const receipt = await receiveVerifiedWebhook({
      tenantId: String(call.rows[0].tenant_id),
      moduleId: await outcallModuleId(),
      provider: 'twilio-outcall',
      providerEventId: `${sid}:status:${sequence}`,
      eventType: `call.status.${status}`,
      handlerKey: OUTCALL_STATUS_WEBHOOK,
      rawBody: raw,
      safePayload: { callId: requestId, sid, status, failureCode },
      correlationId: request.id,
    });
    if (receipt.status !== 'processed') return reply.code(503).send({ error: 'Webhook queued for retry', code: 'OUTCALL_WEBHOOK_RETRY' });
    return { ok: true, duplicate: receipt.duplicate };
  });

  app.post('/v1/modules/outcall/webhooks/twilio/voice/gather', async (request, reply) => {
    const body = webhookBody(request);
    const signature = request.headers['x-twilio-signature'] as string | undefined;
    if (!verifyOutCallTwilioSignature(request.url, body, signature)) {
      return reply.code(403).send({ error: 'Invalid signature', code: 'OUTCALL_SIGNATURE_INVALID' });
    }
    const sid = String(body.CallSid ?? '');
    const requestId = String((request.query as any)?.request_id ?? '');
    if (!/^CA[a-zA-Z0-9]{8,}$/.test(sid) || !/^[a-zA-Z0-9-]{1,36}$/.test(requestId)) {
      return twiml(reply, '<Say>This request is unavailable.</Say><Hangup/>');
    }
    const call = await db.execute(sql`
      SELECT tenant_id,id FROM outcall_call_requests
      WHERE id=${requestId} AND provider='twilio'
        AND (provider_call_sid IS NULL OR provider_call_sid=${sid}) LIMIT 1
    `);
    if (!call.rows[0]) return twiml(reply, '<Say>This request is unavailable.</Say><Hangup/>');
    const raw = webhookBytes(request, body);
    const digest = createHash('sha256').update(raw).digest('hex').slice(0, 24);
    const receipt = await receiveVerifiedWebhook({
      tenantId: String(call.rows[0].tenant_id),
      moduleId: await outcallModuleId(),
      provider: 'twilio-outcall',
      providerEventId: `${sid}:gather:${digest}`,
      eventType: 'call.dtmf',
      handlerKey: OUTCALL_GATHER_WEBHOOK,
      rawBody: raw,
      safePayload: { callId: requestId, confirmed: body.Digits === '1' },
      correlationId: request.id,
    });
    if (receipt.status !== 'processed') return twiml(reply, '<Say>Confirmation could not be saved.</Say><Hangup/>');
    return twiml(reply, body.Digits === '1'
      ? '<Say>Confirmation received. Goodbye.</Say><Hangup/>'
      : '<Say>No confirmation was recorded. Goodbye.</Say><Hangup/>');
  });

  app.post('/v1/modules/outcall/webhooks/twilio/sms', async (request, reply) => {
    const body = webhookBody(request);
    const signature = request.headers['x-twilio-signature'] as string | undefined;
    if (!verifyOutCallTwilioSignature(request.url, body, signature)) {
      return reply.code(403).send({ error: 'Invalid signature', code: 'OUTCALL_SIGNATURE_INVALID' });
    }
    const messageSid = String(body.MessageSid ?? '');
    let from: string;
    let to: string;
    let normalized: string;
    try {
      if (!/^SM[a-zA-Z0-9]{8,}$/.test(messageSid)) throw new Error('invalid sid');
      from = normalizeOutCallProviderPhone(body.From);
      to = normalizeOutCallProviderPhone(body.To);
      normalized = String(body.Body ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');
      if (!normalized || normalized.length > 120 || !isOutCallInboundNumber(to)) throw new Error('invalid sms');
    } catch {
      return outCallSmsReply(request,reply, '<Message>Request received.</Message>');
    }
    const keyword = await recordOperatorOsMessagingKeyword({
      phoneNumber: from,
      body: body.Body,
      optOutType: body.OptOutType,
      providerEventId: messageSid,
      sourceUrl: `${process.env.OUTCALL_PUBLIC_URL?.replace(/\/$/, '') || 'https://outcall.operatoros.net'}/api/modules/outcall/webhooks/twilio/sms`,
      provider: 'twilio-outcall',
      clientAddress: request.ip,
      userAgent: request.headers['user-agent'],
    });
    if (keyword.handled) {
      if (body.OptOutType) return twiml(reply, '');
      if (keyword.type === 'HELP') {
        return outCallSmsReply(request,reply, '<Message>OperatorOS: Help is available at operatoros.net/john or john@shotgunninjas.com. Reply STOP to unsubscribe.</Message>');
      }
      if (keyword.type === 'START' && keyword.changed) {
        return outCallSmsReply(request,reply, '<Message>OperatorOS: You are resubscribed to service messages. Reply STOP to unsubscribe or HELP for help.</Message>');
      }
      if (keyword.type === 'STOP') {
        return outCallSmsReply(request,reply, '<Message>OperatorOS: You have been unsubscribed and will receive no further messages from this program.</Message>');
      }
      return twiml(reply, '');
    }
    // STOP remains effective for subsequent phrases and their automatic reply.
    if (await isOperatorOsSmsRevoked(from)) return twiml(reply, '');
    if(!(await outCallReadyState()).ready)return twiml(reply,'');
    const phoneDigest = fingerprint(`phone:${from}`);
    const triggerDigest = fingerprint(`trigger:${normalized}`);
    const candidate = await db.execute(sql`
      SELECT s.tenant_id,s.user_id,t.id AS trigger_id
      FROM outcall_phone_owners o
      JOIN users u ON u.id=o.user_id AND u.status='active'
      JOIN outcall_settings s ON s.user_id=o.user_id AND s.tenant_id=u.current_tenant_id
      JOIN outcall_triggers t ON t.tenant_id=s.tenant_id AND t.user_id=s.user_id
      JOIN outcall_profiles p ON p.tenant_id=t.tenant_id AND p.user_id=t.user_id AND p.id=t.profile_id
      WHERE o.phone_fingerprint=${phoneDigest} AND s.phone_fingerprint=o.phone_fingerprint
        AND s.phone_verified_at IS NOT NULL AND s.disclaimer_accepted_at IS NOT NULL
        AND t.phrase_digest=${triggerDigest} AND t.enabled=TRUE AND t.deleted_at IS NULL
        AND p.active=TRUE AND p.deleted_at IS NULL
      LIMIT 1
    `);
    const match = candidate.rows[0] as Row | undefined;
    if (!match) return outCallSmsReply(request,reply, '<Message>Request received.</Message>');
    const tenantId = String(match.tenant_id);
    const userId = String(match.user_id);
    if (!await canPlaceOutCall(userId, tenantId) || !await consumeRateLimit({ tenantId, userId, scope: 'sms-trigger', max: 5, windowMs: 15 * 60_000 })) {
      return outCallSmsReply(request,reply, '<Message>Request received.</Message>');
    }
    const raw = webhookBytes(request, body);
    const receipt = await receiveVerifiedWebhook({
      tenantId,
      moduleId: await outcallModuleId(),
      provider: 'twilio-outcall',
      providerEventId: messageSid,
      eventType: 'sms.trigger',
      handlerKey: OUTCALL_SMS_WEBHOOK,
      rawBody: raw,
      safePayload: { userId, triggerId: String(match.trigger_id), messageSid },
      correlationId: request.id,
      maxAttempts: 1,
    });
    if (receipt.status !== 'processed') return reply.code(503).send({ error: 'Trigger could not be queued', code: 'OUTCALL_WEBHOOK_RETRY' });
    return outCallSmsReply(request,reply, '<Message>Request received.</Message>');
  });
}
