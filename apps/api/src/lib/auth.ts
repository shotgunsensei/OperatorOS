import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db.js';
import { users, subscriptions, adminAuditLogs, activityFeed, revokedSessionTokens } from '../schema.js';
import { eq, and } from 'drizzle-orm';
import { getUserPlanConfig, checkResourceLimit, checkFeatureAccess, withNativeTrialPlanAccess, type PlanFeatures, type PlanLimits } from './plans.js';
import { observeBrowserSession } from './auth-browser-sessions.js';
import { requireSessionSecret } from './session-secret.js';
import { SESSION_COOKIE_NAME } from '../../../../packages/auth/index.js';
import { resolveTorqueShedNativeAccessToken } from './torqueshed-native-auth.js';

const JWT_SECRET = requireSessionSecret();
const JWT_EXPIRY = '7d';
const JWT_ALGORITHM = 'HS256' as const;
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

export interface JWTPayload {
  userId: string;
  email: string;
  role: string;
  tokenVersion?: number;
  sessionVersion?: number;
  sessionType: 'platform' | 'module';
  tenantId?: string;
  moduleId?: string;
  exp?: number;
  iat?: number;
}

export const SESSION_CONTRACT_VERSION = 1;

export function isModuleSessionPathAllowed(moduleId: string, rawUrl: string): boolean {
  const path = rawUrl.split('?')[0] || '/';
  const fixed = new Set([
    '/v1/auth/me',
    '/api/auth/me',
    '/v1/auth/logout',
    '/api/auth/logout',
    '/v1/auth/logout-all',
    '/api/auth/logout-all',
    '/v1/auth/refresh',
    '/api/auth/refresh',
    '/v1/me/tenants',
    '/api/me/tenants',
  ]);
  if (fixed.has(path)) return true;

  // Tenant messenger is a shared authenticated platform capability. Module
  // sessions may use it, but tenant-messenger guards still resolve and verify
  // the tenant sealed into the session before exposing any member or message.
  if (path === '/v1/messenger' || path.startsWith('/v1/messenger/')) return true;
  if (path === '/api/messenger' || path.startsWith('/api/messenger/')) return true;

  const encodedModule = encodeURIComponent(moduleId);
  const directModulePath = [
    `/v1/modules/${encodedModule}`,
    `/api/modules/${encodedModule}`,
  ].some(prefix => path === prefix || path.startsWith(`${prefix}/`));
  if (directModulePath) return true;

  // Browser WebSocket clients cannot add X-Tenant-Id. Permit the same sealed
  // module surface with tenant context in the path; tenant-auth still checks
  // this value against the module session before any route handler runs.
  const segments = path.split('/').filter(Boolean);
  const tenantMessengerPath = segments.length >= 4
    && (segments[0] === 'v1' || segments[0] === 'api')
    && segments[1] === 'tenants'
    && Boolean(segments[2])
    && segments[3] === 'messenger';
  if (tenantMessengerPath) return true;
  return segments.length >= 5
    && (segments[0] === 'v1' || segments[0] === 'api')
    && segments[1] === 'tenants'
    && Boolean(segments[2])
    && segments[3] === 'modules'
    && segments[4] === encodedModule;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signToken(payload: JWTPayload, options: { expiresInSeconds?: number } = {}): string {
  const claims = { ...payload, sessionVersion: SESSION_CONTRACT_VERSION };
  if (!isJwtPayload(claims)) {
    throw new Error('Invalid OperatorOS session payload');
  }
  return jwt.sign(
    claims,
    JWT_SECRET,
    {
      expiresIn: options.expiresInSeconds
        ? Math.max(1, Math.floor(options.expiresInSeconds))
        : JWT_EXPIRY,
      algorithm: JWT_ALGORITHM,
      jwtid: crypto.randomUUID(),
    },
  );
}

export function verifyToken(token: string): JWTPayload | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
    if (!isJwtPayload(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function sessionTokenFingerprint(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export const SESSION_REFRESH_WINDOW_SECONDS = 24 * 60 * 60;

export function sessionNeedsRefresh(
  session: Pick<JWTPayload, 'exp'>,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  return typeof session.exp === 'number' && session.exp - nowSeconds <= SESSION_REFRESH_WINDOW_SECONDS;
}

function isJwtPayload(decoded: unknown): decoded is JWTPayload {
  if (!decoded || typeof decoded !== 'object') return false;
  const payload = decoded as Record<string, unknown>;
  const hasIdentity =
    typeof payload.userId === 'string' &&
    payload.userId.length > 0 &&
    typeof payload.email === 'string' &&
    payload.email.length > 0 &&
    typeof payload.role === 'string' &&
    payload.role.length > 0;
  if (!hasIdentity) return false;
  if (payload.sessionVersion !== SESSION_CONTRACT_VERSION) return false;
  if (payload.tokenVersion !== undefined && typeof payload.tokenVersion !== 'number') return false;
  if (payload.exp !== undefined && typeof payload.exp !== 'number') return false;
  if (payload.iat !== undefined && typeof payload.iat !== 'number') return false;
  if (payload.sessionType !== 'platform' && payload.sessionType !== 'module') return false;
  if (payload.tenantId !== undefined && (typeof payload.tenantId !== 'string' || !payload.tenantId)) return false;
  if (payload.moduleId !== undefined && (typeof payload.moduleId !== 'string' || !payload.moduleId)) return false;
  if (payload.sessionType === 'module' && (!payload.tenantId || !payload.moduleId)) return false;
  if (payload.sessionType === 'platform' && (payload.tenantId !== undefined || payload.moduleId !== undefined)) return false;
  return true;
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  const authHeader = request.headers.authorization;
  const cookieToken = (request as any).cookies?.[SESSION_COOKIE_NAME];
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : cookieToken;

  if (!token) {
    return reply.code(401).send({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
  }

  const signedPayload = verifyToken(token);
  const payload = signedPayload ?? await resolveTorqueShedNativeAccessToken(token);
  if (!payload) {
    return reply.code(401).send({ error: 'Invalid or expired token', code: 'TOKEN_INVALID' });
  }

  const tokenHash = sessionTokenFingerprint(token);
  const [revoked] = await db.select({ tokenHash: revokedSessionTokens.tokenHash })
    .from(revokedSessionTokens)
    .where(eq(revokedSessionTokens.tokenHash, tokenHash))
    .limit(1);
  if (revoked) {
    return reply.code(401).send({ error: 'Session has been logged out', code: 'SESSION_REVOKED' });
  }

  const [user] = await db.select().from(users).where(eq(users.id, payload.userId)).limit(1);
  if (!user) {
    return reply.code(401).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
  }

  const tokenVer = payload.tokenVersion ?? 0;
  if (tokenVer !== user.tokenVersion) {
    return reply.code(401).send({ error: 'Session has been invalidated. Please log in again.', code: 'TOKEN_REVOKED' });
  }

  if (
    payload.sessionType === 'module' &&
    !isModuleSessionPathAllowed(payload.moduleId!, request.url)
  ) {
    return reply.code(403).send({
      error: 'This module session is not authorized for the requested API surface',
      code: 'SESSION_SCOPE_DENIED',
    });
  }

  switch (user.status) {
    case 'suspended':
      return reply.code(403).send({ error: 'Account suspended. Contact support for assistance.', code: 'ACCOUNT_SUSPENDED', suspended: true });
    case 'deleted':
      return reply.code(401).send({ error: 'Account has been deleted', code: 'ACCOUNT_DELETED' });
    case 'pending':
      return reply.code(403).send({ error: 'Account is pending activation', code: 'ACCOUNT_PENDING' });
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    return reply.code(403).send({ error: 'Account temporarily locked due to too many failed login attempts', code: 'ACCOUNT_LOCKED' });
  }

  if (signedPayload) await observeBrowserSession(tokenHash, payload, String(request.headers['user-agent'] ?? ''));
  (request as any).user = user;
  (request as any).authSession = payload;
  (request as any).authTokenFingerprint = tokenHash;
}

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply);
  if (reply.sent) return;
  const user = (request as any).user;
  if (user.role !== 'admin') {
    reply.code(403).send({ error: 'Admin access required', code: 'ADMIN_REQUIRED' });
  }
}

export async function requireActiveSubscription(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply);
  if (reply.sent) return;
  const user = (request as any).user;

  const [sub] = await db.select().from(subscriptions)
    .where(and(eq(subscriptions.userId, user.id)))
    .limit(1);

  if (!sub) {
    (request as any).subscription = null;
    (request as any).subscriptionStatus = 'none';
    return;
  }

  (request as any).subscription = sub;
  (request as any).subscriptionStatus = sub.status;

  if (sub.status === 'past_due') {
    reply.code(402).send({ error: 'Subscription payment is past due. Please update your payment method.', code: 'SUBSCRIPTION_PAST_DUE' });
    return;
  }
  if (sub.status === 'canceled' || sub.status === 'expired') {
    reply.code(403).send({ error: 'Subscription is no longer active. Please resubscribe.', code: 'SUBSCRIPTION_INACTIVE' });
    return;
  }
}

export function requirePlanFeature(featureKey: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticate(request, reply);
    if (reply.sent) return;
    const user = (request as any).user;

    if (user.role === 'admin') return;

    const { resolveTenantContext } = await import('./tenant-auth.js');
    const ctx = await resolveTenantContext(request);
    if (!ctx) {
      reply.code(404).send({ error: 'Tenant not found', code: 'TENANT_NOT_FOUND' });
      return;
    }

    const result = await checkFeatureAccess(user.id, ctx.tenantId, featureKey as keyof PlanFeatures);
    if (!result.allowed) {
      const { config } = await getUserPlanConfig(user.id, ctx.tenantId);
      reply.code(403).send({
        error: result.message,
        code: 'PLAN_FEATURE_REQUIRED',
        feature: featureKey,
        currentPlan: config.slug,
        upgradeSlug: result.upgradeSlug,
        upgrade: true,
      });
    }
  };
}

export function requireUsageWithinLimit(resourceType: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticate(request, reply);
    if (reply.sent) return;
    const user = (request as any).user;

    if (user.role === 'admin') return;

    const resourceMap: Record<string, keyof PlanLimits> = {
      workspaces: 'maxWorkspaces',
      projects: 'maxProjects',
      tasks: 'maxTasks',
      teamMembers: 'maxTeamMembers',
      aiActions: 'maxAiActionsPerMonth',
    };

    const limitKey = resourceMap[resourceType];
    if (!limitKey) return;

    // Resource caps are now metered per (user, tenant). Pre-handlers must
    // resolve the active tenant before consulting limits — otherwise we
    // would either count globally (over-counting cross-tenant work) or
    // never count anything.
    const { resolveTenantContext } = await import('./tenant-auth.js');
    const ctx = await resolveTenantContext(request);
    if (!ctx) {
      reply.code(404).send({ error: 'Tenant not found', code: 'TENANT_NOT_FOUND' });
      return;
    }

    const result = await checkResourceLimit(user.id, ctx.tenantId, limitKey);
    if (!result.allowed) {
      const statusCode = resourceType === 'aiActions' ? 429 : 403;
      reply.code(statusCode).send({
        error: result.message,
        code: resourceType === 'aiActions' ? 'USAGE_LIMIT_REACHED' : 'RESOURCE_LIMIT_REACHED',
        resource: resourceType,
        limit: result.limit,
        used: result.used,
        upgradeSlug: result.upgradeSlug,
        upgrade: true,
      });
    }
  };
}

export async function getUserPlanLimits(userId: string, tenantId?: string): Promise<{
  maxWorkspaces: number; maxProjects: number; maxTasks: number;
  maxTeamMembers: number; maxAiActionsPerMonth: number;
  hasExports: boolean; hasAutomation: boolean; hasTemplates: boolean;
  hasAdvancedAnalytics: boolean; planSlug: string; planName: string;
}> {
  const { config: baseConfig } = await getUserPlanConfig(userId, tenantId);
  const config = await withNativeTrialPlanAccess(baseConfig, userId, tenantId);
  return {
    maxWorkspaces: config.limits.maxWorkspaces,
    maxProjects: config.limits.maxProjects,
    maxTasks: config.limits.maxTasks,
    maxTeamMembers: config.limits.maxTeamMembers,
    maxAiActionsPerMonth: config.limits.maxAiActionsPerMonth,
    hasExports: config.features.exports,
    hasAutomation: config.features.automation,
    hasTemplates: config.features.templates,
    hasAdvancedAnalytics: config.features.advancedAnalytics,
    planSlug: config.slug,
    planName: config.name,
  };
}

export function sanitizeUser(user: any) {
  const { passwordHash, failedLoginCount, lockedUntil, ...safe } = user;
  return safe;
}

export async function logAudit(userId: string, action: string, targetUserId?: string, details?: Record<string, unknown>, ipAddress?: string) {
  const [actor] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  await db.insert(adminAuditLogs).values({
    adminId: userId,
    actorEmailSnapshot: actor?.email ?? null,
    action,
    targetUserId,
    details,
    ipAddress,
  });
}

export async function logUserActivity(userId: string, action: string, entityType: string, entityId?: string, metadata?: Record<string, unknown>) {
  await db.insert(activityFeed).values({ userId, action, entityType, entityId, metadata });
}

export async function recordFailedLogin(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return;

  const newCount = (user.failedLoginCount || 0) + 1;
  const updates: any = { failedLoginCount: newCount, updatedAt: new Date() };

  if (newCount >= MAX_FAILED_LOGINS) {
    updates.lockedUntil = new Date(Date.now() + LOCKOUT_DURATION_MS);
  }

  await db.update(users).set(updates).where(eq(users.id, userId));
}

export async function resetFailedLogins(userId: string) {
  await db.update(users).set({ failedLoginCount: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(users.id, userId));
}

export { MAX_FAILED_LOGINS, LOCKOUT_DURATION_MS };
