import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { users, revokedSessionTokens, adminAuditLogs } from '../schema.js';
import { eq, sql } from 'drizzle-orm';
import {
  hashPassword,
  verifyPassword,
  signToken,
  authenticate,
  sanitizeUser,
  logAudit,
  logUserActivity,
  recordFailedLogin,
  resetFailedLogins,
  sessionNeedsRefresh,
} from '../lib/auth.js';
import { listBrowserSessions, revokeBrowserSession } from '../lib/auth-browser-sessions.js';
import { issueEmailChange, confirmEmailChange, isEmailChangeToken, cancelEmailChange } from '../lib/auth-email-change.js';
import { checkPersistentAuthRateLimit as checkRateLimit } from '../lib/auth-request-limits.js';
import {
  ensureFreeAccountAppsWithDatabase,
  ensurePersonalTenantWithDatabase,
} from '../lib/saas-db-init.js';
import {
  getSessionClearCookieOptions,
  getSessionCookieOptions,
  SESSION_COOKIE_NAME,
} from '../../../../packages/auth/index.js';
import { enforcePlatformPublicAuthHost } from '../lib/public-auth-host.js';
import {
  getPendingTenantInvitationForRegistrationWithDatabase,
  isTenantInviteToken,
  TenantInvitationError,
} from '../lib/tenant-invitations.js';
import {
  AuthMfaError,
  verifySensitiveActionMfa,
  beginAuthMfaEnrollment,
  confirmAuthMfaEnrollment,
  consumeAuthMfaLoginChallenge,
  createAuthMfaLoginChallenge,
  disableAuthMfa,
  getAuthMfaStatus,
  MFA_CHALLENGE_COOKIE_NAME,
  MFA_CHALLENGE_TTL_SECONDS,
  regenerateAuthMfaRecoveryCodes,
} from '../lib/auth-mfa.js';
import {
  confirmEmailVerificationToken,
  issueEmailVerificationToken,
} from '../lib/email-verification.js';
import {
  buildEmailVerificationUrl,
  sendEmailVerification,
  sendEmailChangeConfirmation,
  sendEmailChangedNotice,
  sendPasswordResetEmail,
  PASSWORD_RESET_EMAIL_TIMEOUT_MS,
} from '../lib/email-service.js';
import { issuePasswordResetForAddress, consumePasswordReset } from '../lib/password-reset.js';
import { isOperatorOSDeterministicProviderTestEnvironment } from '../lib/shared-service-safety.js';
import { resolveTenantModuleAccess } from '../lib/tenant-entitlements.js';
import { reservePlatformTrialForNewSignup, PLATFORM_TRIAL_OFFER_CODE, PLATFORM_TRIAL_DURATION_DAYS } from '../lib/core-suite-trial.js';

const AUTH_IP_RATE_LIMIT = 10;
const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_PER_ACCOUNT_LIMIT = 4;
const EMAIL_VERIFICATION_RATE_LIMIT = 4;

function getIp(request: any): string {
  return (request.ip as string) ?? 'unknown';
}

function setAuthResponseHeaders(reply: any) {
  reply.header('Cache-Control', 'no-store');
  reply.header('Pragma', 'no-cache');
  reply.header('Referrer-Policy', 'no-referrer');
}

async function limitSensitiveAccountChange(request: any, reply: any) {
  if (!await checkRateLimit(`account-change:${request.user.id}:${request.routeOptions.url}`, 10, 15 * 60_000)) {
    return reply.code(429).send({ error: 'Too many account-change attempts. Try again in 15 minutes.', code: 'RATE_LIMITED' });
  }
}

async function requireAccountChangeCode(request: any, reply: any) {
  if (await verifySensitiveActionMfa(request.user.id, request.body ?? {})) return true;
  reply.code(403).send({ error: 'Enter a current authenticator code or an unused recovery code to confirm this change.', code: 'MFA_VERIFICATION_REQUIRED' });
  return false;
}

function getMfaChallengeCookieOptions() {
  return { ...getSessionCookieOptions(), maxAge: MFA_CHALLENGE_TTL_SECONDS };
}

function sendMfaError(reply: any, error: unknown) {
  if (error instanceof AuthMfaError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  throw error;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN_LENGTH = 8;

function validateEmail(email: string): string | null {
  if (!email || typeof email !== 'string') return 'Email is required';
  const trimmed = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(trimmed)) return 'Invalid email format';
  if (trimmed.length > 255) return 'Email too long';
  return null;
}

function validatePassword(password: string): string | null {
  if (!password || typeof password !== 'string') return 'Password is required';
  if (password.length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  if (password.length > 128) return 'Password too long';
  return null;
}

function validateName(name: string): string | null {
  if (!name || typeof name !== 'string' || name.trim().length === 0) return 'Name is required';
  if (name.trim().length > 100) return 'Name too long';
  return null;
}

async function sendVerificationForAddress(email: string, requestedIp: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
  if (!user || user.status !== 'active' || user.emailVerifiedAt) return;

  const issued = await issueEmailVerificationToken(user.id, requestedIp);
  const delivery = await sendEmailVerification({
    to: user.email,
    verifyUrl: buildEmailVerificationUrl(issued.token),
    expiresAt: issued.expiresAt,
  });
  await logAudit(user.id, 'email_verification_requested', user.id, {
    provider: delivery.provider,
    providerAccepted: delivery.provider === 'resend' && delivery.ok,
    deliveryOutcome: delivery.provider === 'test' && delivery.ok ? 'test' : delivery.ok ? 'accepted' : 'not_confirmed',
    error: delivery.error ?? null,
    expiresAt: issued.expiresAt.toISOString(),
  }, requestedIp);
}

export async function registerAuthRoutes(app: FastifyInstance) {
  app.post('/v1/auth/register', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    const ip = getIp(request);
    if (!await checkRateLimit(`register:${ip}`, AUTH_IP_RATE_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
    }

    const { email, password, name } = request.body as any;

    const emailErr = validateEmail(email);
    if (emailErr) return reply.code(400).send({ error: emailErr, code: 'VALIDATION_ERROR' });
    const passErr = validatePassword(password);
    if (passErr) return reply.code(400).send({ error: passErr, code: 'VALIDATION_ERROR' });
    const nameErr = validateName(name);
    if (nameErr) return reply.code(400).send({ error: nameErr, code: 'VALIDATION_ERROR' });

    const normalizedEmail = email.toLowerCase().trim();

    const existing = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
    let user: typeof users.$inferSelect | null = existing[0] ?? null;
    if (!user) {
      const passwordHash = await hashPassword(password);
      user = await db.transaction(async tx => {
        const [createdUser] = await tx.insert(users).values({
          email: normalizedEmail,
          passwordHash,
          name: name.trim(),
          role: 'user',
          status: 'active',
        }).onConflictDoNothing({ target: users.email }).returning();

        // A concurrent request may have won the unique-email race. Preserve
        // the non-enumerating response without mutating that existing account.
        if (!createdUser) return null;

        const { tenant } = await ensurePersonalTenantWithDatabase(tx, createdUser);
        await ensureFreeAccountAppsWithDatabase(tx, tenant.id, createdUser.id);
        await reservePlatformTrialForNewSignup(tx, createdUser.id, tenant.id);
        return createdUser;
      });
      if (user) {
        await logUserActivity(user.id, 'registered', 'user', user.id);
        await logAudit(user.id, 'user_registered', user.id, { email: normalizedEmail });
      }
    }

    // The response remains identical for new, existing, verified, and
    // unverified addresses. Delivery details and account existence never
    // cross the public boundary.
    await sendVerificationForAddress(normalizedEmail, ip);
    return reply.code(202).send({ ok: true });
  });

  app.post('/v1/auth/email-verification/request', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    setAuthResponseHeaders(reply);
    const ip = getIp(request);
    const { email } = (request.body ?? {}) as { email?: string };
    const emailErr = validateEmail(email ?? '');
    if (emailErr) return reply.code(400).send({ error: emailErr, code: 'VALIDATION_ERROR' });
    const normalizedEmail = email!.trim().toLowerCase();
    if (
      !await checkRateLimit(`email-verification:ip:${ip}`, EMAIL_VERIFICATION_RATE_LIMIT, AUTH_RATE_WINDOW_MS)
      || !await checkRateLimit(`email-verification:email:${normalizedEmail}`, EMAIL_VERIFICATION_RATE_LIMIT, AUTH_RATE_WINDOW_MS)
    ) {
      return reply.code(429).send({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
    }
    await sendVerificationForAddress(normalizedEmail, ip);
    return reply.code(202).send({ ok: true });
  });

  app.post('/v1/auth/email-verification/confirm', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    setAuthResponseHeaders(reply);
    const { token } = (request.body ?? {}) as { token?: string };
    if (isEmailChangeToken(token)) {
      if (!await checkRateLimit(`confirm-email-change:${getIp(request)}`, 20, AUTH_RATE_WINDOW_MS)) return reply.code(429).send({ error: 'Too many attempts. Try again later.', code: 'RATE_LIMITED' });
      const changed = await confirmEmailChange(token);
      if (!changed) return reply.code(400).send({ error: 'Verification link is invalid or expired.', code: 'EMAIL_VERIFICATION_INVALID' });
      reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
      const notice = await sendEmailChangedNotice(changed.oldEmail);
      await logAudit(changed.userId, 'email_change_notice', changed.userId, { deliveryAccepted: notice.ok, provider: notice.provider }, request.ip);
      return { ok: true, emailChanged: true, signedOutEverywhere: true, verifiedAt: changed.verifiedAt.toISOString() };
    }
    const confirmed = await confirmEmailVerificationToken(token ?? '');
    if (!confirmed) {
      return reply.code(400).send({ error: 'Verification link is invalid or expired.', code: 'EMAIL_VERIFICATION_INVALID' });
    }
    await logAudit(confirmed.userId, 'email_verified', confirmed.userId, {
      verifiedAt: confirmed.verifiedAt.toISOString(),
    }, request.ip);
    if (confirmed.trialActivated) {
      await logAudit(confirmed.userId, 'platform_trial_activated', confirmed.userId, {
        offerCode: PLATFORM_TRIAL_OFFER_CODE, verifiedAt: confirmed.verifiedAt.toISOString(),
      }, request.ip);
    }
    return { ok: true, verifiedAt: confirmed.verifiedAt.toISOString(), ...(confirmed.trialActivated ? { platformTrial: { durationDays: PLATFORM_TRIAL_DURATION_DAYS } } : {}) };
  });

  // Invitation-specific registration creates a normal OperatorOS account and
  // its default personal tenant in one transaction. Possession of the opaque
  // invite link proves the invited email, but does not grant tenant access:
  // the authenticated recipient must explicitly accept or decline next.
  app.post('/v1/auth/register-with-invite', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    const ip = getIp(request);
    if (!await checkRateLimit(`register:${ip}`, AUTH_IP_RATE_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
    }

    const { token, password, name } = (request.body ?? {}) as any;
    if (!isTenantInviteToken(token)) {
      return reply.code(404).send({ error: 'Invite not found', code: 'INVITE_NOT_FOUND' });
    }
    const passErr = validatePassword(password);
    if (passErr) return reply.code(400).send({ error: passErr, code: 'VALIDATION_ERROR' });
    const nameErr = validateName(name);
    if (nameErr) return reply.code(400).send({ error: nameErr, code: 'VALIDATION_ERROR' });

    const passwordHash = await hashPassword(password);
    try {
      const created = await db.transaction(async tx => {
        const invitation = await getPendingTenantInvitationForRegistrationWithDatabase(tx, token);
        const invite = invitation.invite;

        const normalizedEmail = invite.email.trim().toLowerCase();
        const [existing] = await tx.select({ id: users.id }).from(users)
          .where(eq(users.email, normalizedEmail)).limit(1);
        if (existing) {
          const conflict: any = new Error('An account already exists for this invited email. Sign in to join the organization.');
          conflict.statusCode = 409;
          conflict.code = 'INVITE_ACCOUNT_EXISTS';
          throw conflict;
        }

        const [createdUser] = await tx.insert(users).values({
          email: normalizedEmail,
          passwordHash,
          name: name.trim(),
          role: 'user',
          status: 'active',
          emailVerifiedAt: new Date(),
        }).onConflictDoNothing({ target: users.email }).returning();
        if (!createdUser) {
          const conflict: any = new Error('An account already exists for this invited email. Sign in to join the organization.');
          conflict.statusCode = 409;
          conflict.code = 'INVITE_ACCOUNT_EXISTS';
          throw conflict;
        }

        const { tenant: personalTenant } = await ensurePersonalTenantWithDatabase(tx, createdUser);
        await ensureFreeAccountAppsWithDatabase(tx, personalTenant.id, createdUser.id);
        const [updatedUser] = await tx.select().from(users)
          .where(eq(users.id, createdUser.id)).limit(1);
        return {
          user: updatedUser,
          personalTenantId: personalTenant.id,
          invitation: {
            tenantName: invitation.tenant.name,
            role: invite.role,
          },
        };
      });

      await logUserActivity(created.user.id, 'registered', 'user', created.user.id, {
        source: 'tenant_invite_pending_consent',
      });
      await logAudit(created.user.id, 'user_registered', created.user.id, {
        email: created.user.email,
        source: 'tenant_invite_pending_consent',
      });
      const sessionToken = signToken({
        userId: created.user.id,
        email: created.user.email,
        role: created.user.role,
        tokenVersion: created.user.tokenVersion,
        sessionType: 'platform',
      });
      reply.setCookie(SESSION_COOKIE_NAME, sessionToken, getSessionCookieOptions());
      return reply.code(201).send({
        user: sanitizeUser(created.user),
        personalTenantId: created.personalTenantId,
        invitation: {
          tenantName: created.invitation.tenantName,
          role: created.invitation.role,
          status: 'pending',
        },
      });
    } catch (error: any) {
      if (error instanceof TenantInvitationError) {
        return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      }
      if (error?.code === 'INVITE_ACCOUNT_EXISTS') {
        return reply.code(409).send({ error: error.message, code: error.code });
      }
      throw error;
    }
  });

  app.post('/v1/auth/login', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    const ip = getIp(request);
    if (!await checkRateLimit(`login:${ip}`, AUTH_IP_RATE_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
    }

    const { email, password } = request.body as any;

    const emailErr = validateEmail(email);
    if (emailErr) return reply.code(400).send({ error: emailErr, code: 'VALIDATION_ERROR' });
    if (!password || typeof password !== 'string') {
      return reply.code(400).send({ error: 'Password is required', code: 'VALIDATION_ERROR' });
    }

    const normalizedEmail = email.toLowerCase().trim();

    if (!await checkRateLimit(`login:${ip}:${normalizedEmail}`, LOGIN_PER_ACCOUNT_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many login attempts for this account. Please try again later.', code: 'RATE_LIMITED' });
    }

    const [user] = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);

    if (!user) {
      return reply.code(401).send({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutesLeft = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      await logAudit(user.id, 'login_failed', user.id, { reason: 'account_locked', minutesLeft }, request.ip);
      return reply.code(403).send({
        error: `Account temporarily locked. Try again in ${minutesLeft} minute(s).`,
        code: 'ACCOUNT_LOCKED',
        lockedUntil: user.lockedUntil.toISOString(),
      });
    }

    if (user.status === 'suspended') {
      await logAudit(user.id, 'login_failed', user.id, { reason: 'account_suspended' }, request.ip);
      return reply.code(403).send({ error: 'Account suspended. Contact support for assistance.', code: 'ACCOUNT_SUSPENDED', suspended: true });
    }
    if (user.status === 'deleted') {
      return reply.code(401).send({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      await recordFailedLogin(user.id);
      await logAudit(user.id, 'login_failed', user.id, { reason: 'wrong_password' }, request.ip);
      return reply.code(401).send({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    await resetFailedLogins(user.id);
    const mfaStatus = await getAuthMfaStatus(user.id);
    if (mfaStatus.enabled) {
      const challengeToken = await createAuthMfaLoginChallenge(user.id);
      reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
      reply.setCookie(MFA_CHALLENGE_COOKIE_NAME, challengeToken, getMfaChallengeCookieOptions());
      await logAudit(user.id, 'login_mfa_challenge_created', user.id, { email: normalizedEmail }, request.ip);
      return {
        mfaRequired: true,
        methods: ['totp', 'recovery_code'],
        challengeExpiresIn: MFA_CHALLENGE_TTL_SECONDS,
      };
    }

    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const [refreshedUser] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
    await logAudit(user.id, 'login_success', user.id, { email: normalizedEmail }, request.ip);

    const token = signToken({
      userId: refreshedUser.id,
      email: refreshedUser.email,
      role: refreshedUser.role,
      tokenVersion: refreshedUser.tokenVersion,
      sessionType: 'platform',
    });

    reply.setCookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions());

    return { user: sanitizeUser(refreshedUser) };
  });

  app.post('/v1/auth/login/mfa', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    const ip = getIp(request);
    if (!await checkRateLimit(`login-mfa:${ip}`, AUTH_IP_RATE_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many MFA attempts. Please sign in again later.', code: 'RATE_LIMITED' });
    }
    const challengeToken = String((request as any).cookies?.[MFA_CHALLENGE_COOKIE_NAME] ?? '');
    const { code, recoveryCode } = (request.body ?? {}) as any;
    if (!challengeToken) {
      return reply.code(401).send({ error: 'The MFA login challenge is missing or expired', code: 'MFA_CHALLENGE_INVALID' });
    }
    if ((!code || typeof code !== 'string') && (!recoveryCode || typeof recoveryCode !== 'string')) {
      return reply.code(400).send({ error: 'An authenticator or recovery code is required', code: 'VALIDATION_ERROR' });
    }
    try {
      const result = await consumeAuthMfaLoginChallenge({ challengeToken, code, recoveryCode });
      if (!result.verified) {
        if (result.attemptsRemaining === 0) reply.clearCookie(MFA_CHALLENGE_COOKIE_NAME, getSessionClearCookieOptions());
        return reply.code(401).send({
          error: result.attemptsRemaining > 0
            ? 'The authenticator or recovery code is invalid'
            : 'Too many invalid MFA attempts. Sign in again.',
          code: 'MFA_CODE_INVALID',
          attemptsRemaining: result.attemptsRemaining,
        });
      }

      const [user] = await db.select().from(users).where(eq(users.id, result.userId)).limit(1);
      if (!user || user.status !== 'active' || (user.lockedUntil && user.lockedUntil > new Date())) {
        reply.clearCookie(MFA_CHALLENGE_COOKIE_NAME, getSessionClearCookieOptions());
        return reply.code(401).send({ error: 'This account cannot complete sign in', code: 'MFA_ACCOUNT_UNAVAILABLE' });
      }
      await resetFailedLogins(user.id);
      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      const [refreshedUser] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
      const token = signToken({
        userId: refreshedUser.id,
        email: refreshedUser.email,
        role: refreshedUser.role,
        tokenVersion: refreshedUser.tokenVersion,
        sessionType: 'platform',
      });
      reply.clearCookie(MFA_CHALLENGE_COOKIE_NAME, getSessionClearCookieOptions());
      reply.setCookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions());
      await logAudit(user.id, 'login_success', user.id, { email: user.email, mfa: true }, request.ip);
      return { user: sanitizeUser(refreshedUser), mfaVerified: true };
    } catch (error) {
      reply.clearCookie(MFA_CHALLENGE_COOKIE_NAME, getSessionClearCookieOptions());
      return sendMfaError(reply, error);
    }
  });

  app.get('/v1/auth/sessions', { preHandler: [authenticate] }, async (request: any, reply) => {
    setAuthResponseHeaders(reply);
    return { sessions: await listBrowserSessions(request.user.id, request.user.tokenVersion, request.authTokenFingerprint) };
  });
  app.post('/v1/auth/sessions/:id/revoke', { preHandler: [authenticate] }, async (request: any, reply) => {
    setAuthResponseHeaders(reply);
    const id = String(request.params.id ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return reply.code(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
    const result = await revokeBrowserSession(request.user.id, id, request.authTokenFingerprint);
    if (!result) return reply.code(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
    if (result.currentSessionRevoked) reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
    return result;
  });

  app.get('/v1/auth/mfa/status', { preHandler: [authenticate] }, async (request: any, reply) => {
    setAuthResponseHeaders(reply);
    return getAuthMfaStatus(request.user.id);
  });

  app.post('/v1/auth/mfa/setup', { preHandler: [authenticate, limitSensitiveAccountChange] }, async (request: any, reply) => {
    setAuthResponseHeaders(reply);
    try {
      const setup = await beginAuthMfaEnrollment({ userId: request.user.id, email: request.user.email });
      await logAudit(request.user.id, 'mfa_enrollment_started', request.user.id, {}, request.ip);
      return setup;
    } catch (error) {
      return sendMfaError(reply, error);
    }
  });

  app.post('/v1/auth/mfa/verify', { preHandler: [authenticate, limitSensitiveAccountChange] }, async (request: any, reply) => {
    setAuthResponseHeaders(reply);
    const { code } = (request.body ?? {}) as any;
    if (!code || typeof code !== 'string') {
      return reply.code(400).send({ error: 'Authenticator code is required', code: 'VALIDATION_ERROR' });
    }
    try {
      const result = await confirmAuthMfaEnrollment({ userId: request.user.id, code });
      await logAudit(request.user.id, 'mfa_enabled', request.user.id, { recoveryCodeCount: result.recoveryCodes.length }, request.ip);
      return result;
    } catch (error) {
      return sendMfaError(reply, error);
    }
  });

  app.post('/v1/auth/mfa/disable', { preHandler: [authenticate, limitSensitiveAccountChange] }, async (request: any, reply) => {
    setAuthResponseHeaders(reply);
    const { password, code, recoveryCode } = (request.body ?? {}) as any;
    if (!password || typeof password !== 'string') {
      return reply.code(400).send({ error: 'Current password is required', code: 'VALIDATION_ERROR' });
    }
    if (!await verifyPassword(password, request.user.passwordHash)) {
      return reply.code(401).send({ error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
    }
    try {
      const result = await disableAuthMfa({ userId: request.user.id, code, recoveryCode });
      await db.update(users).set({ tokenVersion: sql`token_version + 1`, updatedAt: new Date() }).where(eq(users.id, request.user.id));
      await logAudit(request.user.id, 'mfa_disabled', request.user.id, {}, request.ip);
      reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
      return { ...result, signedOutEverywhere: true };
    } catch (error) {
      return sendMfaError(reply, error);
    }
  });

  app.post('/v1/auth/mfa/recovery-codes', { preHandler: [authenticate, limitSensitiveAccountChange] }, async (request: any, reply) => {
    setAuthResponseHeaders(reply);
    const { code, recoveryCode } = (request.body ?? {}) as any;
    try {
      const result = await regenerateAuthMfaRecoveryCodes({ userId: request.user.id, code, recoveryCode });
      await logAudit(request.user.id, 'mfa_recovery_codes_regenerated', request.user.id, { recoveryCodeCount: result.recoveryCodes.length }, request.ip);
      return result;
    } catch (error) {
      return sendMfaError(reply, error);
    }
  });

  const logoutHandler = async (request: any, reply: any) => {
    const user = (request as any).user;
    const session = (request as any).authSession;
    const tokenHash = (request as any).authTokenFingerprint;
    if (!tokenHash || typeof session?.exp !== 'number') {
      return reply.code(500).send({ error: 'Session metadata unavailable', code: 'SESSION_METADATA_MISSING' });
    }
    await db.insert(revokedSessionTokens).values({
      tokenHash,
      userId: user.id,
      sessionType: session.sessionType,
      tenantId: session.tenantId ?? null,
      moduleId: session.moduleId ?? null,
      expiresAt: new Date(session.exp * 1000),
      reason: 'local_logout',
    }).onConflictDoNothing();
    await logAudit(user.id, 'logout', user.id, {
      scope: 'current_host_session',
      sessionType: session.sessionType,
      moduleId: session.moduleId ?? null,
    }, request.ip);
    reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
    return { ok: true };
  };
  app.post('/v1/auth/logout', { preHandler: [authenticate] }, logoutHandler);
  app.post('/api/auth/logout', { preHandler: [authenticate] }, logoutHandler);

  const globalLogoutHandler = async (request: any, reply: any) => {
    setAuthResponseHeaders(reply);
    const user = (request as any).user;
    await db.update(users)
      .set({ tokenVersion: sql`token_version + 1`, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    await logAudit(user.id, 'logout_all', user.id, { scope: 'all_operatoros_hosts' }, request.ip);
    reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
    return { ok: true, revokedAllSessions: true };
  };
  app.post('/v1/auth/logout-all', { preHandler: [authenticate] }, globalLogoutHandler);
  app.post('/api/auth/logout-all', { preHandler: [authenticate] }, globalLogoutHandler);

  const meHandler = async (request: any) => {
    const session = (request as any).authSession;
    const authoritativeUser = (request as any).user;
    const user = sanitizeUser(authoritativeUser) as Record<string, unknown>;
    if (session?.sessionType === 'module' && session.tenantId && session.moduleId) {
      user.currentTenantId = session.tenantId;
      return {
        user,
        session: {
          type: 'module',
          tenantId: session.tenantId,
          moduleId: session.moduleId,
        },
      };
    }
    return { user, session: { type: 'platform' } };
  };
  app.get('/v1/auth/me', { preHandler: [authenticate] }, meHandler);
  app.get('/api/auth/me', { preHandler: [authenticate] }, meHandler);

  const refreshHandler = async (request: any, reply: any) => {
    setAuthResponseHeaders(reply);
    const user = request.user;
    const session = request.authSession;
    if (!session || typeof session.exp !== 'number' || !request.authTokenFingerprint) {
      return reply.code(500).send({ error: 'Session metadata unavailable', code: 'SESSION_METADATA_MISSING' });
    }

    let moduleAccessExpiresAt: Date | null = null;
    if (session.sessionType === 'module') {
      const access = await resolveTenantModuleAccess(user.id, session.tenantId, session.moduleId);
      if (!access.hasAccess) {
        reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
        return reply.code(403).send({
          error: 'Module access is no longer active.',
          code: 'MODULE_ACCESS_DENIED',
          moduleId: session.moduleId,
          reason: access.reason,
        });
      }
      moduleAccessExpiresAt = access.expiresAt ?? null;
    }

    if (!sessionNeedsRefresh(session)) {
      return {
        ok: true,
        refreshed: false,
        expiresAt: new Date(session.exp * 1000).toISOString(),
      };
    }

    const moduleMaxAge = moduleAccessExpiresAt
      ? Math.max(1, Math.floor((moduleAccessExpiresAt.getTime() - Date.now()) / 1000))
      : undefined;
    const token = signToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion,
      sessionType: session.sessionType,
      ...(session.sessionType === 'module'
        ? { tenantId: session.tenantId, moduleId: session.moduleId }
        : {}),
    }, { expiresInSeconds: moduleMaxAge });

    await db.insert(revokedSessionTokens).values({
      tokenHash: request.authTokenFingerprint,
      userId: user.id,
      sessionType: session.sessionType,
      tenantId: session.tenantId ?? null,
      moduleId: session.moduleId ?? null,
      expiresAt: new Date(session.exp * 1000),
      reason: 'session_refresh',
    }).onConflictDoNothing();
    reply.setCookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions({ maxAge: moduleMaxAge }));
    await logAudit(user.id, 'session_refreshed', user.id, {
      scope: session.sessionType,
      moduleId: session.moduleId ?? null,
    }, request.ip);
    return { ok: true, refreshed: true };
  };
  app.post('/v1/auth/refresh', { preHandler: [authenticate] }, refreshHandler);
  app.post('/api/auth/refresh', { preHandler: [authenticate] }, refreshHandler);

  app.post('/v1/auth/forgot-password', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    setAuthResponseHeaders(reply);
    const ip = getIp(request);
    if (!await checkRateLimit(`forgot:${ip}`, AUTH_IP_RATE_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
    }

    const { email } = request.body as any;
    const emailErr = validateEmail(email);
    if (emailErr) return reply.code(400).send({ error: emailErr, code: 'VALIDATION_ERROR' });

    const normalizedEmail = email.toLowerCase().trim();
    // The persistence helper hashes every limiter key; this limit applies to
    // both absent and existing addresses without revealing which.
    if (!await checkRateLimit(`forgot:email:${normalizedEmail}`, EMAIL_VERIFICATION_RATE_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
    }

    // Existing platform mail is synchronous. Give both lookup outcomes the
    // same bounded response floor, longer than the reset-specific timeout.
    // Never keep a database lock open during email delivery or the padding.
    const started = performance.now();
    const floorMs = isOperatorOSDeterministicProviderTestEnvironment() ? 0 : PASSWORD_RESET_EMAIL_TIMEOUT_MS + 500;
    try {
      const issued = await issuePasswordResetForAddress(normalizedEmail);
      if (issued) {
        const delivery = await sendPasswordResetEmail({to:issued.email,token:issued.token,expiresAt:issued.expiresAt});
        await db.insert(adminAuditLogs).values({ adminId: issued.userId, action: 'password_reset_requested', targetUserId: issued.userId, ipAddress: ip, details: {
          provider: delivery.provider,
          providerAccepted: delivery.provider === 'resend' && delivery.ok,
          deliveryOutcome: delivery.provider === 'test' && delivery.ok ? 'test' : delivery.ok ? 'accepted' : 'not_confirmed',
          error: delivery.error ?? null,
          expiresAt: issued.expiresAt.toISOString(),
        } });
      }
    } catch {
      // Do not expose known-account failures, raw provider exceptions, the
      // recipient address, or the reset capability in logs/responses.
      request.log.warn('Password reset processing could not be confirmed');
    } finally {
      const remaining = floorMs - (performance.now() - started);
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
    }

    return { message: 'If an eligible account exists, reset instructions may arrive shortly. If you do not receive them, try again later.' };
  });

  app.post('/v1/auth/reset-password', async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    setAuthResponseHeaders(reply);
    if (!await checkRateLimit(`reset:${getIp(request)}`, AUTH_IP_RATE_LIMIT, AUTH_RATE_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
    }
    const { token, newPassword } = request.body as any;
    if (!token || typeof token !== 'string') {
      return reply.code(400).send({ error: 'Reset token is required', code: 'VALIDATION_ERROR' });
    }
    const passErr = validatePassword(newPassword);
    if (passErr) return reply.code(400).send({ error: passErr, code: 'VALIDATION_ERROR' });

    const userId = await consumePasswordReset(token, newPassword);
    if (!userId) {
      return reply.code(400).send({ error: 'Invalid or expired reset token', code: 'INVALID_TOKEN' });
    }

    await resetFailedLogins(userId);
    await db.insert(adminAuditLogs).values({ adminId: userId, action: 'password_reset_completed', targetUserId: userId, ipAddress: request.ip, details: {} });

    return { message: 'Password reset successfully' };
  });

  app.put('/v1/auth/profile', { preHandler: [authenticate] }, async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    const user = (request as any).user;
    const { name, avatarUrl } = request.body as any;
    const updates: any = { updatedAt: new Date() };

    if (name !== undefined) {
      const nameErr = validateName(name);
      if (nameErr) return reply.code(400).send({ error: nameErr, code: 'VALIDATION_ERROR' });
      updates.name = name.trim();
    }
    if (avatarUrl !== undefined) updates.avatarUrl = avatarUrl;

    const [updated] = await db.update(users).set(updates).where(eq(users.id, user.id)).returning();
    await logAudit(user.id, 'profile_updated', user.id, { fields: Object.keys(updates).filter(k => k !== 'updatedAt') }, request.ip);
    return { user: sanitizeUser(updated) };
  });

  app.put('/v1/auth/change-password', { preHandler: [authenticate, limitSensitiveAccountChange] }, async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    setAuthResponseHeaders(reply);
    const user = (request as any).user;
    const { currentPassword, newPassword } = request.body as any;

    if (!currentPassword || typeof currentPassword !== 'string') {
      return reply.code(400).send({ error: 'Current password is required', code: 'VALIDATION_ERROR' });
    }
    const passErr = validatePassword(newPassword);
    if (passErr) return reply.code(400).send({ error: passErr, code: 'VALIDATION_ERROR' });

    if (currentPassword === newPassword) {
      return reply.code(400).send({ error: 'New password must be different from current password', code: 'SAME_PASSWORD' });
    }

    const valid = await verifyPassword(currentPassword, user.passwordHash);
    if (!valid) {
      await logAudit(user.id, 'password_change_failed', user.id, { reason: 'wrong_current_password' }, request.ip);
      return reply.code(401).send({ error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
    }

    if (!await requireAccountChangeCode(request, reply)) return reply;
    const passwordHash = await hashPassword(newPassword);
    const [updated] = await db.update(users).set({
      passwordHash,
      tokenVersion: sql`token_version + 1`,
      updatedAt: new Date(),
    }).where(eq(users.id, user.id)).returning();
    await logAudit(user.id, 'password_changed', user.id, {}, request.ip);
    await logUserActivity(user.id, 'password_changed', 'user', user.id);

    const token = signToken({
      userId: updated.id,
      email: updated.email,
      role: updated.role,
      tokenVersion: updated.tokenVersion,
      sessionType: 'platform',
    });

    reply.setCookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions());

    return { user: sanitizeUser(updated), message: 'Password changed successfully' };
  });

  app.put('/v1/auth/change-email', { preHandler: [authenticate, limitSensitiveAccountChange] }, async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    setAuthResponseHeaders(reply);
    const user = (request as any).user;
    const { newEmail, password } = request.body as any;

    const emailErr = validateEmail(newEmail);
    if (emailErr) return reply.code(400).send({ error: emailErr, code: 'VALIDATION_ERROR' });
    if (!password || typeof password !== 'string') {
      return reply.code(400).send({ error: 'Password is required to change email', code: 'VALIDATION_ERROR' });
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      return reply.code(401).send({ error: 'Password is incorrect', code: 'INVALID_CREDENTIALS' });
    }

    const normalizedEmail = newEmail.toLowerCase().trim();
    if (normalizedEmail === user.email) {
      return reply.code(400).send({ error: 'New email is the same as current email', code: 'SAME_EMAIL' });
    }

    const [existing] = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
    if (existing) {
      return reply.code(409).send({ error: 'Email already in use', code: 'EMAIL_EXISTS' });
    }

    if (!await requireAccountChangeCode(request, reply)) return reply;
    const pending = await issueEmailChange(user.id, normalizedEmail);
    const delivery = await sendEmailChangeConfirmation({ to: normalizedEmail, verifyUrl: buildEmailVerificationUrl(pending.token), expiresAt: pending.expiresAt });
    if (!delivery.ok) {
      await cancelEmailChange(user.id, pending.id);
      return reply.code(503).send({ error: 'We could not send the confirmation email. Your current sign-in email is unchanged. Try again later.', code: 'EMAIL_CHANGE_DELIVERY_UNAVAILABLE' });
    }
    return reply.code(202).send({ pendingVerification: true, message: 'Check your new email for a confirmation link. Your current sign-in email stays active until you confirm.' });
  });

  app.post('/v1/auth/request-deletion', { preHandler: [authenticate, limitSensitiveAccountChange] }, async (request, reply) => {
    if (!enforcePlatformPublicAuthHost(request, reply)) return reply;
    const user = (request as any).user;
    const { password } = request.body as any;

    if (!password || typeof password !== 'string') {
      return reply.code(400).send({ error: 'Password is required to delete account', code: 'VALIDATION_ERROR' });
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      return reply.code(401).send({ error: 'Password is incorrect', code: 'INVALID_CREDENTIALS' });
    }

    if (!await requireAccountChangeCode(request, reply)) return reply;
    if (user.role === 'admin') {
      return reply.code(400).send({ error: 'Admin accounts cannot self-delete. Contact another admin.', code: 'ADMIN_CANNOT_SELF_DELETE' });
    }

    await db.update(users).set({
      status: 'deleted',
      deletedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(users.id, user.id));

    await logAudit(user.id, 'account_deletion_requested', user.id, {}, request.ip);
    await logUserActivity(user.id, 'account_deleted', 'user', user.id);

    reply.clearCookie(SESSION_COOKIE_NAME, getSessionClearCookieOptions());
    return { ok: true, message: 'Account has been deleted' };
  });
}
