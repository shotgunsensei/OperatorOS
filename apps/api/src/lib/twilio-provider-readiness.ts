import { restAuthHeader, type TelephonyRestCredentials } from './telephony.js';

const ACCOUNT = /^AC[0-9a-fA-F]{32}$/;
const API_KEY = /^SK[0-9a-fA-F]{32}$/;
const VERIFY = /^VA[0-9a-fA-F]{32}$/;
const NUMBER = /^PN[0-9a-fA-F]{32}$/;
const E164 = /^\+[1-9]\d{7,14}$/;
const CREDENTIAL = /^[A-Za-z0-9]{20,256}$/;
const TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 128_000;

export type PlatformTwilioDiagnosticInput = {
  credentials: TelephonyRestCredentials | null;
  sender: string | null;
  signingConfigured: boolean;
  verifyServiceSid: string | null;
};
export type PlatformTwilioDiagnosticInputs = {
  callcommand: PlatformTwilioDiagnosticInput;
  outcall: PlatformTwilioDiagnosticInput;
};

type ReadFailure = 'auth_required' | 'provider_unavailable' | 'not_found_or_inaccessible' | 'response_mismatch';
type AccountStatus = 'not_configured' | 'active' | 'inactive' | ReadFailure;
type SenderStatus = 'not_configured' | 'invalid_format' | 'not_checked' | 'owned_voice_capable' | 'owned_without_voice' | 'not_owned' | ReadFailure;
type VerifyStatus = 'not_configured' | 'invalid_format' | 'not_checked' | 'account_verified' | ReadFailure;
type ReadResult = { ok: true; body: Record<string, unknown> } | { ok: false; status: ReadFailure };
type Fetcher = typeof fetch;
type ModuleReport = {
  source: 'env' | 'connector' | null;
  account: AccountStatus;
  sender: SenderStatus;
  senderSuffix: string | null;
  verifyService: VerifyStatus;
  signingTokenConfigured: boolean;
  activeAccountHint: string | null;
};
type Report = {
  mode: 'read-only-platform-provider-check';
  callcommand: ModuleReport;
  outcall: ModuleReport;
  distinctSenders: 'distinct' | 'conflict' | 'not_confirmed';
  providerReadChecksPassed: boolean;
  liveCallingVerified: false;
};

function validCredentials(value: TelephonyRestCredentials | null): value is TelephonyRestCredentials {
  return !!value && ACCOUNT.test(value.accountSid) && CREDENTIAL.test(value.authToken)
    && (value.apiKeySid === undefined || API_KEY.test(value.apiKeySid))
    && (value.source === 'env' || value.source === 'connector');
}
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Fixed-host, bounded, GET-only provider reader; never forwards redirects or
 * returns raw provider data/errors to the operator report. */
async function readProvider(url: URL, credentials: TelephonyRestCredentials, fetcher: Fetcher): Promise<ReadResult> {
  try {
    const response = await fetcher(url, {
      method: 'GET',
      headers: { Authorization: restAuthHeader(credentials), Accept: 'application/json', 'Cache-Control': 'no-cache' },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) return { ok: false, status: 'auth_required' };
    if (response.status === 404) return { ok: false, status: 'not_found_or_inaccessible' };
    if (response.status !== 200) return { ok: false, status: 'provider_unavailable' };
    if (Number(response.headers.get('content-length') ?? '0') > MAX_RESPONSE_BYTES || !response.body) {
      return { ok: false, status: 'response_mismatch' };
    }
    // Bound actual bytes even when Content-Length is absent.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0, json = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return { ok: false, status: 'response_mismatch' };
        }
        json += decoder.decode(value, { stream: true });
      }
      json += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    let body: Record<string, unknown> | null;
    try { body = object(JSON.parse(json)); } catch { body = null; }
    return body ? { ok: true, body } : { ok: false, status: 'response_mismatch' };
  } catch {
    return { ok: false, status: 'provider_unavailable' };
  }
}

async function accountStatus(credentials: TelephonyRestCredentials, fetcher: Fetcher): Promise<AccountStatus> {
  const url = new URL(`https://api.twilio.com/2010-04-01/Accounts/${credentials.accountSid}.json`);
  const result = await readProvider(url, credentials, fetcher);
  if (!result.ok) return result.status;
  if (result.body.sid !== credentials.accountSid) return 'response_mismatch';
  if (result.body.status === 'active') return 'active';
  return result.body.status === 'suspended' || result.body.status === 'closed' ? 'inactive' : 'response_mismatch';
}

async function senderStatus(credentials: TelephonyRestCredentials, phone: string, fetcher: Fetcher): Promise<SenderStatus> {
  const url = new URL(`https://api.twilio.com/2010-04-01/Accounts/${credentials.accountSid}/IncomingPhoneNumbers.json`);
  // E.164 validated above this function: no partial match or wildcard allowed.
  // One exact phone filter, not an unbounded account inventory listing.
  url.searchParams.set('PhoneNumber', phone);
  url.searchParams.set('PageSize', '2');
  const result = await readProvider(url, credentials, fetcher);
  if (!result.ok) return result.status;
  const rows = result.body.incoming_phone_numbers;
  // An empty complete exact result proves absence; pagination or malformed
  // rows prove neither ownership nor absence. Never follow a returned link.
  if (!Array.isArray(rows) || result.body.next_page_uri !== null || rows.length > 1) return 'response_mismatch';
  if (rows.length === 0) return 'not_owned';
  const row = object(rows[0]);
  if (!row || row.account_sid !== credentials.accountSid || row.phone_number !== phone
    || typeof row.sid !== 'string' || !NUMBER.test(row.sid)) return 'response_mismatch';
  const capability = object(row.capabilities)?.voice;
  return capability === true ? 'owned_voice_capable'
    : capability === false ? 'owned_without_voice' : 'response_mismatch';
}

async function verifyStatus(credentials: TelephonyRestCredentials, sid: string, fetcher: Fetcher): Promise<VerifyStatus> {
  const result = await readProvider(new URL(`https://verify.twilio.com/v2/Services/${sid}`), credentials, fetcher);
  if (!result.ok) return result.status;
  return result.body.sid === sid && result.body.account_sid === credentials.accountSid
    ? 'account_verified' : 'response_mismatch';
}

async function checkModule(input: PlatformTwilioDiagnosticInput, fetcher: Fetcher): Promise<ModuleReport> {
  const validSender = !!input.sender && E164.test(input.sender);
  const validVerify = !!input.verifyServiceSid && VERIFY.test(input.verifyServiceSid);
  const report: ModuleReport = {
    source: validCredentials(input.credentials) ? input.credentials.source : null,
    account: 'not_configured',
    sender: !input.sender ? 'not_configured' : validSender ? 'not_checked' : 'invalid_format',
    senderSuffix: validSender ? input.sender!.slice(-4) : null,
    verifyService: !input.verifyServiceSid ? 'not_configured' : validVerify ? 'not_checked' : 'invalid_format',
    signingTokenConfigured: input.signingConfigured,
    activeAccountHint: null,
  };
  if (!validCredentials(input.credentials)) return report;
  const credentials = input.credentials;
  report.account = await accountStatus(credentials, fetcher);
  if (report.account !== 'active') return report;
  report.activeAccountHint = 'AC…'+credentials.accountSid.slice(-4);
  const [sender, verify] = await Promise.all([
    validSender ? senderStatus(credentials, input.sender!, fetcher) : report.sender,
    validVerify ? verifyStatus(credentials, input.verifyServiceSid!, fetcher) : report.verifyService,
  ]);
  report.sender = sender;
  report.verifyService = verify;
  return report;
}

/** One explicit operator invocation. Does not purchase a number, configure a
 * route, send a Verify challenge or make a call; no DB, background worker, or
 * tenant API is involved. Configuration/ownership evidence is not live proof. */
export async function checkPlatformTwilioProviderSetup(
  inputs: PlatformTwilioDiagnosticInputs, fetcher: Fetcher,
): Promise<Report> {
  const left = inputs.callcommand.sender;
  const right = inputs.outcall.sender;
  // Detect an identical configured value even if both are malformed. Never
  // normalize or guess a number for a provider lookup.
  const distinctSenders = left && right && left === right ? 'conflict'
    : left && right && E164.test(left) && E164.test(right) ? 'distinct' : 'not_confirmed';
  const [callcommand, outcall] = await Promise.all([
    checkModule(inputs.callcommand, fetcher), checkModule(inputs.outcall, fetcher),
  ]);
  const providerReadChecksPassed = distinctSenders === 'distinct' && [callcommand, outcall].every(module =>
    module.account === 'active' && module.sender === 'owned_voice_capable' && module.verifyService === 'account_verified');
  return { mode: 'read-only-platform-provider-check', callcommand, outcall, distinctSenders, providerReadChecksPassed, liveCallingVerified:false };
}

const accountText: Record<AccountStatus,string> = {
  not_configured: 'REST credentials missing or invalid.',
  active: 'Exact selected account returned active.',
  inactive: 'Selected account is suspended or closed.',
  auth_required: 'Provider rejected credentials or permissions (401/403).',
  provider_unavailable: 'Provider unavailable or response not confirmed; retry explicitly.',
  not_found_or_inaccessible: 'Selected account was not found or accessible.',
  response_mismatch: 'Provider response could not prove the exact account.',
};
const senderText: Record<SenderStatus,string> = {
  not_configured: 'Sender missing.',
  invalid_format: 'Sender must be exact E.164.',
  not_checked: 'Ownership not checked; confirm account first.',
  owned_voice_capable: 'Exact sender owned by the selected account and voice capable.',
  owned_without_voice: 'Exact sender owned, but Voice capability is not enabled.',
  not_owned: 'No exact matching owned sender on the selected account. Select an existing distinct owned line or obtain separate purchase approval.',
  auth_required: 'Provider rejected credentials or permissions for sender inventory.',
  provider_unavailable: 'Sender lookup unavailable; no ownership evidence.',
  not_found_or_inaccessible: 'Exact sender inventory endpoint unavailable.',
  response_mismatch: 'Returned sender, account, or pagination could not prove exact ownership.',
};
const verifyText: Record<VerifyStatus,string> = {
  not_configured: 'Verify service missing.',
  invalid_format: 'Verify service SID malformed.',
  not_checked: 'Service not checked; confirm account first.',
  account_verified: 'Exact Verify service belongs to the selected account. SMS delivery was not tested.',
  auth_required: 'Provider rejected Verify credentials or permissions.',
  provider_unavailable: 'Verify lookup unavailable.',
  not_found_or_inaccessible: 'Verify service not found or inaccessible under selected credentials.',
  response_mismatch: 'Provider response did not confirm the exact service and account.',
};

export function formatPlatformTwilioProviderSetup(report: Report): string {
  const lines = ['OperatorOS platform Twilio setup — explicit read-only check'];
  for (const [label, item] of [['CallCommand (TWILIO_FROM_NUMBER or bound connector sender)',report.callcommand],['OutCall (TWILIO_PHONE_NUMBER)',report.outcall]] as const) {
    lines.push(label);
    lines.push('  REST source: '+(item.source ?? 'not configured'));
    lines.push('  Account: '+accountText[item.account]+(item.activeAccountHint?' ('+item.activeAccountHint+')':''));
    lines.push('  Sender'+(item.senderSuffix?' ending '+item.senderSuffix:'')+': '+senderText[item.sender]);
    lines.push('  Verify (TWILIO_VERIFY_SERVICE_SID): '+verifyText[item.verifyService]);
    lines.push('  Separate primary signing token configured: '+(item.signingTokenConfigured?'yes (not validated)':'no'));
  }
  lines.push('Distinct senders: '+(report.distinctSenders === 'conflict' ? 'CONFLICT — both modules select the same configured number; use distinct exact E.164 owned senders.' : report.distinctSenders === 'distinct' ? 'Distinct configured numbers; see ownership above.' : 'Not confirmed.'));
  lines.push(report.providerReadChecksPassed ? 'Provider read checks passed.' : 'Provider read checks incomplete or blocked.');
  lines.push('Live calling, routing, tenant ownership, consent and SMS delivery are NOT validated. No charges or changes initiated.');
  return lines.join('\n');
}
