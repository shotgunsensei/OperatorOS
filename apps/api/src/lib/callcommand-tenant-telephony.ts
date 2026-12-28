import twilio from 'twilio';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { normalizeE164 } from './callcommand.js';
import { resolveEncryptedSecretReference } from './shared-secret-vault.js';
import { verifyTwilioSignature, resolveTelephonyRestCredentials } from './telephony.js';

type Row = Record<string, any>;

const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
const AUTH_TOKEN = /^[A-Za-z0-9]{20,256}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

interface StoredTwilioCredential {
  provider: 'twilio';
  providerAccountId: string;
  authToken: string;
}

function parseCredential(value: string, expectedAccountSid: string): StoredTwilioCredential | null {
  try {
    const parsed = JSON.parse(value) as Partial<StoredTwilioCredential>;
    if (parsed.provider !== 'twilio'
      || !ACCOUNT_SID.test(String(parsed.providerAccountId ?? ''))
      || parsed.providerAccountId !== expectedAccountSid
      || !AUTH_TOKEN.test(String(parsed.authToken ?? ''))) return null;
    return parsed as StoredTwilioCredential;
  } catch {
    return null;
  }
}

async function tenantSigningAuthority(input: {
  params: Record<string, string>;
  callId?: string | null;
}): Promise<Row | null> {
  let to: string | null = null;
  try {
    if (input.params.To) to = normalizeE164(input.params.To, 'To');
  } catch {
    // SIP-side callbacks can have a SIP URI in To. A known server call
    // still identifies its tenant signing credential below.
    to = null;
  }

  const callId = input.callId && UUID.test(input.callId) ? input.callId : null;
  const providerCallSid = /^CA[A-Za-z0-9]{20,62}$/.test(input.params.CallSid ?? '')
    ? input.params.CallSid
    : null;
  const result = await db.execute(sql`
    SELECT c.tenant_id,c.id AS channel_id,a.provider_account_sid,a.secret_reference_id
    FROM callcommand_channels c
    JOIN callcommand_telephony_accounts a
      ON a.tenant_id=c.tenant_id AND a.id=c.telephony_account_id
      AND a.provider='twilio' AND a.archived_at IS NULL
    LEFT JOIN callcommand_calls cc
      ON cc.tenant_id=c.tenant_id AND cc.channel_id=c.id
      AND (
        (${callId}::text IS NOT NULL AND cc.id=${callId})
        OR (${providerCallSid}::text IS NOT NULL AND cc.provider='twilio' AND cc.provider_call_sid=${providerCallSid})
      )
    WHERE c.deleted_at IS NULL
      AND (
        (${callId}::text IS NOT NULL AND cc.id=${callId})
        OR (${callId}::text IS NULL AND ${to}::text IS NOT NULL AND c.phone_e164=${to})
        OR (${callId}::text IS NULL AND ${to}::text IS NULL AND ${providerCallSid}::text IS NOT NULL AND cc.id IS NOT NULL)
      )
    ORDER BY CASE WHEN ${to}::text IS NOT NULL AND c.phone_e164=${to} THEN 0 ELSE 1 END
    LIMIT 1
  `);
  return (result.rows[0] as Row | undefined) ?? null;
}

/**
 * Validates Twilio webhooks with the exact tenant subaccount Auth Token when a
 * commercial number is mapped to one. Legacy channels continue to use the
 * existing platform-level verifier. No signing credential is returned to a
 * route or browser.
 */
export async function verifyCallCommandTwilioSignature(input: {
  url: string;
  params: Record<string, string>;
  signature?: string;
  callId?: string | null;
  requireManagedCallAuthority?: boolean;
}): Promise<boolean> {
  if (!input.signature) return false;
  const authority = await tenantSigningAuthority({ params: input.params, callId: input.callId });
  if (!authority) {
    // A known managed call's missing/archived tenant account must not widen
    // trust back to the platform credential. Legacy/manual status retains its
    // original fallback policy; other callback contracts remain unchanged.
    if (input.requireManagedCallAuthority && input.callId && UUID.test(input.callId)) {
      const managed=await db.execute(sql`
        SELECT 1 FROM callcommand_calls cc JOIN callcommand_channels c
          ON c.tenant_id=cc.tenant_id AND c.id=cc.channel_id
        WHERE cc.id=${input.callId} AND c.acquisition_mode IN ('platform_provisioned','byon') LIMIT 1
      `);
      if (managed.rows[0]) return false;
    }
    return verifyTwilioSignature(input.url, input.params, input.signature);
  }
  const accountSid = String(authority.provider_account_sid ?? '');
  const secretId = String(authority.secret_reference_id ?? '');
  if (!ACCOUNT_SID.test(accountSid) || !UUID.test(secretId)) return false;
  const stored = await resolveEncryptedSecretReference({
    tenantId: String(authority.tenant_id),
    id: secretId,
  });
  if (!stored) return false;
  const credential = parseCredential(stored, accountSid);
  return credential
    ? twilio.validateRequest(credential.authToken, input.signature, input.url, input.params)
    : false;
}

/** Resolve the credential for this exact stored parent call, never a caller-supplied account or fallback managed credential. */
export async function resolveCallCommandParentRestCredentials(input:{tenantId:string;callId:string;channelId:string;parentSid:string}) {
  const result=await db.execute(sql`SELECT c.acquisition_mode,c.telephony_account_id,a.provider_account_sid,a.secret_reference_id
    FROM callcommand_calls cc JOIN callcommand_channels c ON c.tenant_id=cc.tenant_id AND c.id=cc.channel_id
    LEFT JOIN callcommand_telephony_accounts a ON a.tenant_id=c.tenant_id AND a.id=c.telephony_account_id AND a.provider='twilio' AND a.archived_at IS NULL
    WHERE cc.tenant_id=${input.tenantId} AND cc.id=${input.callId} AND cc.channel_id=${input.channelId}
      AND cc.provider='twilio' AND cc.provider_call_sid=${input.parentSid} AND c.deleted_at IS NULL LIMIT 1`);
  const row=result.rows[0] as Row|undefined;
  if (!row) return null;
  if (row.telephony_account_id || ['platform_provisioned','byon'].includes(String(row.acquisition_mode))) {
    const accountSid=String(row.provider_account_sid??''),secretId=String(row.secret_reference_id??'');
    if (!ACCOUNT_SID.test(accountSid)||!UUID.test(secretId)) return null;
    const stored=await resolveEncryptedSecretReference({tenantId:input.tenantId,id:secretId});
    const credential=stored?parseCredential(stored,accountSid):null;
    return credential?{accountSid,authToken:credential.authToken,apiKeySid:undefined}:null;
  }
  return resolveTelephonyRestCredentials();
}
