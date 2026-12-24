/**
 * Email service abstraction.
 *
 * Explicit delivery states:
 *   - `disabled` — production/development fail safely when unconfigured.
 *   - `test`     — deterministic delivery metadata in isolated test mode.
 *   - `resend` — posts to the Resend HTTPS API when an API key and explicit
 *                sender address are configured.
 *
 * Provider selection is derived only from server-side environment state.
 *
 * The public surface is deliberately small (`sendInviteEmail`) so callers
 * never have to know which provider is active. New transactional emails
 * should be added here as named functions, not as ad-hoc HTTP calls in
 * route handlers.
 */
import { isProductionEnv, resolveAppBaseUrl, resolvePlatformBaseUrl } from './public-url.js';
import { isOperatorOSDeterministicProviderTestEnvironment } from './shared-service-safety.js';

export interface InviteEmailInput {
  to: string;
  tenantName: string;
  inviterName: string;
  inviterEmail: string;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  acceptUrl: string;
  expiresAt: Date;
}

export interface EmailVerificationInput {
  to: string;
  verifyUrl: string;
  expiresAt: Date;
}

export interface SendResult {
  ok: boolean;
  provider: 'disabled' | 'test' | 'resend';
  /** Provider-issued message id, when available. */
  id?: string;
  /** Populated when ok=false; safe to surface in audit logs. */
  error?: string;
}

function inviteSubject(input: InviteEmailInput): string {
  return `${input.inviterName} invited you to ${input.tenantName} on OperatorOS`;
}

function inviteText(input: InviteEmailInput): string {
  const expires = input.expiresAt.toUTCString();
  return [
    `Hi,`,
    ``,
    `${input.inviterName} (${input.inviterEmail}) has invited you to join the`,
    `"${input.tenantName}" workspace on OperatorOS as a ${input.role}.`,
    ``,
    `Review the invitation here:`,
    input.acceptUrl,
    ``,
    `After you sign in or create your OperatorOS account, you can choose to`,
    `join or decline. Your existing workspace remains unchanged unless you join.`,
    ``,
    `This invite expires on ${expires}.`,
    ``,
    `If you weren't expecting this email you can safely ignore it.`,
    ``,
    `— OperatorOS`,
  ].join('\n');
}

function inviteHtml(input: InviteEmailInput): string {
  const expires = input.expiresAt.toUTCString();
  // Inline styles only — every meaningful mail client strips <style> blocks.
  return `<!doctype html>
<html><body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; color: #111; line-height: 1.5;">
  <p>Hi,</p>
  <p>
    <strong>${escapeHtml(input.inviterName)}</strong>
    (${escapeHtml(input.inviterEmail)}) has invited you to join the
    <strong>${escapeHtml(input.tenantName)}</strong> workspace on OperatorOS
    as a <strong>${escapeHtml(input.role)}</strong>.
  </p>
  <p>
    <a href="${escapeAttr(input.acceptUrl)}"
       style="display:inline-block;padding:10px 18px;background:#3b82f6;color:#fff;border-radius:6px;text-decoration:none;font-weight:600;">
      Review invitation
    </a>
  </p>
  <p style="color:#555;font-size:13px;">
    Or paste this link into your browser:<br/>
    <a href="${escapeAttr(input.acceptUrl)}">${escapeHtml(input.acceptUrl)}</a>
  </p>
  <p style="color:#555;font-size:13px;">
    After you sign in or create your OperatorOS account, you can choose to join
    or decline. Your existing workspace remains unchanged unless you join.
  </p>
  <p style="color:#555;font-size:13px;">This invite expires on ${escapeHtml(expires)}.</p>
  <p style="color:#888;font-size:12px;">If you weren't expecting this email you can safely ignore it.</p>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
function escapeAttr(s: string): string { return escapeHtml(s); }

/** Server-only exact sender selection; the operator preflight uses the same
 * precedence as all transactional emails, never silently switching a bad
 * primary sender to a fallback. */
export function selectConfiguredEmailSender(env: Record<string,string|undefined> = process.env) {
  if (env.EMAIL_FROM) return {source:'EMAIL_FROM' as const,value:env.EMAIL_FROM};
  if (env.INVITE_FROM_EMAIL) return {source:'INVITE_FROM_EMAIL' as const,value:env.INVITE_FROM_EMAIL};
  return null;
}
function getFromAddress(): string {
  return selectConfiguredEmailSender()?.value || 'OperatorOS <no-reply@operatoros.local>';
}

/** Public probe used by /v1/platform/health. Booleans only — never the value. */
export function getEmailFromHealth(): { configured: boolean; provider: 'resend' | 'test' | 'disabled' } {
  const testEnvironment = isOperatorOSDeterministicProviderTestEnvironment();
  const resendConfigured = Boolean(
    process.env.RESEND_API_KEY && selectConfiguredEmailSender(),
  );
  return {
    configured: !testEnvironment && resendConfigured,
    provider: testEnvironment ? 'test' : (resendConfigured ? 'resend' : 'disabled'),
  };
}

interface TransactionalEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  testId: string;
  timeoutMs?: number;
}

async function sendViaResend(input: TransactionalEmail): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY!;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: getFromAddress(),
      to: [input.to],
      subject: input.subject,
      text: input.text,
      html: input.html,
    }),
    signal: AbortSignal.timeout(input.timeoutMs ?? 15_000),
    redirect: 'error',
  });
  if (!res.ok) {
    return {
      ok: false,
      provider: 'resend',
      error: `RESEND_HTTP_${res.status}`,
    };
  }
  const data = (await res.json().catch(() => ({}))) as { id?: string };
  if (!data.id) return { ok: false, provider: 'resend', error: 'RESEND_RESPONSE_INVALID' };
  return { ok: true, provider: 'resend', id: data.id };
}

function sendViaTest(input: TransactionalEmail): SendResult {
  return { ok: true, provider: 'test', id: input.testId };
}

async function sendTransactionalEmail(input: TransactionalEmail): Promise<SendResult> {
  const provider = getEmailFromHealth().provider;
  try {
    if (provider === 'test') {
      return sendViaTest(input);
    }
    if (provider === 'resend') {
      return await sendViaResend(input);
    }
    return { ok: false, provider: 'disabled', error: 'EMAIL_PROVIDER_DISABLED' };
  } catch (err: unknown) {
    // A network exception can contain provider request details. Keep it out of
    // audit logs, especially when the message contains a sign-in capability.
    const name = err instanceof Error ? err.name : '';
    return {
      ok: false,
      provider,
      error: name === 'TimeoutError' || name === 'AbortError' ? 'EMAIL_PROVIDER_TIMEOUT' : 'EMAIL_PROVIDER_UNAVAILABLE',
    };
  }
}

/** Keep the reset capability in a browser fragment so it is never sent in
 * the login request URL. Production always uses the trusted auth host; only
 * explicit loopback development may use a local host. */
export function buildPasswordResetUrl(token: string): string {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid reset capability shape');
  let origin = 'https://auth.operatoros.net';
  if (!isProductionEnv()) {
    try {
      const local = new URL(resolvePlatformBaseUrl());
      if ((local.protocol === 'http:' || local.protocol === 'https:') &&
        ['localhost','127.0.0.1','[::1]'].includes(local.hostname) &&
        !local.username && !local.password) origin = local.origin;
    } catch { /* Never use an untrusted origin. */ }
  }
  const url = new URL('/login', origin);
  url.searchParams.set('mode','reset-password');
  url.hash = new URLSearchParams({token}).toString();
  return url.toString();
}

// The public reset route uses a synchronized response floor longer than this
// timeout to reduce provider-driven account-enumeration timing differences.
export const PASSWORD_RESET_EMAIL_TIMEOUT_MS = 5_000;
export async function sendPasswordResetEmail(input: { to: string; token: string; expiresAt: Date }): Promise<SendResult> {
  const resetUrl = buildPasswordResetUrl(input.token);
  const expires = input.expiresAt.toUTCString();
  return sendTransactionalEmail({
    to: input.to, subject: 'Reset your OperatorOS password',
    text: ['Reset your OperatorOS password','',resetUrl,'','If the link is unavailable, open the reset-password screen and paste this single-use token:',input.token,'',`This link expires on ${expires}.`,'If you did not request a reset, ignore this email.'].join('\n'),
    html: `<p>Reset your OperatorOS password.</p><p><a href="${escapeAttr(resetUrl)}">Choose a new password</a></p><p>If the link is unavailable, paste this single-use token on the reset-password screen:</p><p>${escapeHtml(input.token)}</p><p>This link expires on ${escapeHtml(expires)}. If you did not request a reset, ignore this email.</p>`,
    testId:'operatoros-test-password-reset',timeoutMs:PASSWORD_RESET_EMAIL_TIMEOUT_MS,
  });
}

export async function sendEmailChangeConfirmation(input: EmailVerificationInput): Promise<SendResult> {
  const text = `Confirm your new OperatorOS sign-in email using this link: ${input.verifyUrl}\nThe link expires in one hour. Your current sign-in email will keep working until you confirm. If you did not request this change, ignore this message.`;
  return sendTransactionalEmail({ to: input.to, subject: 'Confirm your new OperatorOS sign-in email', text,
    html: `<p>Confirm your new OperatorOS sign-in email.</p><p><a href="${escapeAttr(input.verifyUrl)}">Confirm new email</a></p><p>This link expires in one hour. Your current sign-in email keeps working until you confirm. If you did not request this change, ignore this message.</p>`,
    testId: 'operatoros-test-email-change',
  });
}

export async function sendEmailChangedNotice(to: string): Promise<SendResult> {
  const text = 'Your OperatorOS sign-in email was changed after verification. Existing sessions have been signed out. If you did not make this change, contact OperatorOS support immediately.';
  return sendTransactionalEmail({ to, subject: 'Your OperatorOS sign-in email changed', text, html: `<p>${text}</p>`, testId: 'operatoros-test-email-change-notice' });
}

export async function sendInviteEmail(input: InviteEmailInput): Promise<SendResult> {
  return sendTransactionalEmail({
    to: input.to,
    subject: inviteSubject(input),
    text: inviteText(input),
    html: inviteHtml(input),
    testId: 'operatoros-test-invite',
  });
}

export async function sendEmailVerification(input: EmailVerificationInput): Promise<SendResult> {
  const expires = input.expiresAt.toUTCString();
  const text = [
    'Verify your OperatorOS email address',
    '',
    'Confirm this address to make verified-account features available:',
    input.verifyUrl,
    '',
    `This single-use link expires on ${expires}.`,
    '',
    'If you did not request this email, you can safely ignore it.',
    '',
    '— OperatorOS',
  ].join('\n');
  const html = `<!doctype html>
<html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111;line-height:1.5">
  <h1 style="font-size:20px">Verify your OperatorOS email</h1>
  <p>Confirm this address to make verified-account features available.</p>
  <p><a href="${escapeAttr(input.verifyUrl)}" style="display:inline-block;padding:10px 18px;background:#2563eb;color:#fff;border-radius:6px;text-decoration:none;font-weight:600">Verify email</a></p>
  <p style="color:#555;font-size:13px">Or paste this link into your browser:<br><a href="${escapeAttr(input.verifyUrl)}">${escapeHtml(input.verifyUrl)}</a></p>
  <p style="color:#555;font-size:13px">This single-use link expires on ${escapeHtml(expires)}.</p>
  <p style="color:#888;font-size:12px">If you did not request this email, you can safely ignore it.</p>
</body></html>`;
  return sendTransactionalEmail({
    to: input.to,
    subject: 'Verify your OperatorOS email address',
    text,
    html,
    testId: 'operatoros-test-email-verification',
  });
}

/**
 * Construct the user-facing accept URL for an invite token. We point at the
 * web app (not the bare API) so the recipient hits a normal browser flow that
 * can prompt them to sign in / sign up before the actual `POST
 * /v1/invites/:token/accept` call. Falls back to a localhost URL in dev.
 */
export function buildInviteAcceptUrl(token: string): string {
  const base = (
    process.env.OPERATOROS_BASE_URL ||
    process.env.INVITE_ACCEPT_BASE_URL ||
    process.env.APP_BASE_URL ||
    process.env.WEB_BASE_URL ||
    // Prod-aware fallback: never bake an unreachable localhost link into an
    // outbound invite email when running in production.
    resolveAppBaseUrl()
  ).replace(/\/+$/, '');
  return `${base}/invites/${encodeURIComponent(token)}`;
}

export function buildEmailVerificationUrl(token: string): string {
  const configured = (
    process.env.OPERATOROS_BASE_URL ||
    process.env.APP_BASE_URL ||
    process.env.WEB_BASE_URL ||
    resolveAppBaseUrl()
  ).replace(/\/+$/, '');
  const url = new URL(configured);
  if (url.hostname === 'operatoros.net' || url.hostname.endsWith('.operatoros.net')) {
    url.protocol = 'https:';
    url.port = '';
    url.hostname = 'auth.operatoros.net';
  }
  url.pathname = '/login';
  const params = new URLSearchParams({ mode: 'verify-email', token });
  url.search = params.toString();
  return url.toString();
}
