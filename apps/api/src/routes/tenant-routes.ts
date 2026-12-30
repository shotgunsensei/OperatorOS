/**
 * Gate 1 — Minimal tenant routes.
 *
 *   GET  /v1/tenants                — list ALL tenants (super_admin only)
 *   GET  /v1/tenants/:tenantId      — fetch one tenant (member or super_admin)
 *   GET  /v1/me/tenants             — list tenants the caller belongs to
 *   POST /v1/tenants/:tenantId/switch — set users.current_tenant_id
 *
 * HTTP code policy:
 *   - cross-tenant or missing tenant -> 404 TENANT_NOT_FOUND
 *   - platform-only route w/ non-super_admin -> 403 PLATFORM_ROLE_REQUIRED
 *   - validation error -> 400
 */

import type { FastifyInstance } from 'fastify';
import { eq, and, inArray } from 'drizzle-orm';
import { db } from '../db.js';
import { tenants, tenantUsers, users } from '../schema.js';
import { authenticate } from '../lib/auth.js';
import { requireSuperAdmin, requireTenantMember } from '../lib/tenant-auth.js';
import { hasPlatformAdminAuthority } from '../lib/rbac.js';
import { checkRateLimit } from '../lib/rate-limiter.js';
import {
  ensureFreeAccountAppsWithDatabase,
  ensurePersonalTenantWithDatabase,
} from '../lib/saas-db-init.js';
import { writeAudit } from '../lib/audit.js';
import { getTrialConversionSummary } from '../lib/core-suite-trial.js';

const PERSONAL_TENANT_REPAIR_LIMIT = 5;
const PERSONAL_TENANT_REPAIR_WINDOW_MS = 15 * 60 * 1000;

export async function registerTenantRoutes(app: FastifyInstance) {
  // Idempotent recovery for an account created before transactional personal-
  // tenant provisioning existed. The client supplies no tenant identifier:
  // the server derives the collision-safe personal slug from the session user.
  app.post('/v1/me/tenant/ensure', { preHandler: [authenticate] }, async (request, reply) => {
    const user = (request as any).user;
    const key = `personal-tenant:${user.id}:${request.ip ?? 'unknown'}`;
    if (!checkRateLimit(key, PERSONAL_TENANT_REPAIR_LIMIT, PERSONAL_TENANT_REPAIR_WINDOW_MS)) {
      return reply.code(429).send({ error: 'Too many organization setup attempts. Please try again later.', code: 'RATE_LIMITED' });
    }

    const result = await db.transaction(async tx => {
      const ensured = await ensurePersonalTenantWithDatabase(tx, user);
      await ensureFreeAccountAppsWithDatabase(tx, ensured.tenant.id, user.id);
      await writeAudit({
        actorUserId: user.id,
        tenantId: ensured.tenant.id,
        targetType: 'tenant',
        targetId: ensured.tenant.id,
        action: ensured.created ? 'personal_tenant_created' : 'personal_tenant_reconciled',
        after: { type: 'personal', freeAccountAppsEnsured: true },
        ipAddress: request.ip,
      }, request, tx);
      return ensured;
    });

    return reply.code(result.created ? 201 : 200).send({
      ok: true,
      created: result.created,
      tenant: {
        id: result.tenant.id,
        slug: result.tenant.slug,
        name: result.tenant.name,
        type: result.tenant.type,
      },
    });
  });

  // ──────────────────────────────────────────────────────────────────────
  // Platform: list every tenant (super_admin only).
  // ──────────────────────────────────────────────────────────────────────
  app.get('/v1/tenants', { preHandler: [requireSuperAdmin] }, async (_req, reply) => {
    const rows = await db.select().from(tenants);
    return reply.send({ tenants: rows, total: rows.length });
  });

  // ──────────────────────────────────────────────────────────────────────
  // Fetch one tenant. Membership enforced by `requireTenantMember`,
  // which collapses non-membership to 404 to avoid leaking existence.
  // ──────────────────────────────────────────────────────────────────────
  app.get<{ Params: { tenantId: string } }>(
    '/v1/tenants/:tenantId',
    { preHandler: [requireTenantMember] },
    async (request, reply) => {
      const ctx = (request as any).tenantContext;
      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
      // The pre-handler already verified existence + membership; this is a
      // belt-and-braces guard against a race where the tenant is deleted
      // between the pre-handler and the handler.
      if (!tenant) return reply.code(404).send({ error: 'Tenant not found', code: 'TENANT_NOT_FOUND' });
      return reply.send({
        tenant,
        membership: {
          role: ctx.role,
          membershipRole: ctx.membershipRole,
          viaPlatformRole: ctx.viaPlatformRole,
        },
      });
    },
  );

  // ──────────────────────────────────────────────────────────────────────
  // List the caller's tenants. Always at least one row (their personal tenant).
  // ──────────────────────────────────────────────────────────────────────
  app.get('/v1/me/tenants', { preHandler: [authenticate] }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = (request as any).user;
    const session = (request as any).authSession;
    if (session?.sessionType === 'module' && session.tenantId) {
      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, session.tenantId)).limit(1);
      if (!tenant) return reply.send({ tenants: [], current: null, sessionBound: true });
      const [membership] = await db.select().from(tenantUsers)
        .where(and(eq(tenantUsers.tenantId, session.tenantId), eq(tenantUsers.userId, user.id)))
        .limit(1);
      const role = membership?.role ?? (hasPlatformAdminAuthority(user) ? 'owner' : null);
      if (!role) return reply.send({ tenants: [], current: null, sessionBound: true });
      return reply.send({
        tenants: [{ ...tenant, role, trial:
          membership?.role === 'owner' && tenant.type === 'personal' && tenant.status === 'active' && tenant.ownerUserId === user.id
            ? await getTrialConversionSummary(user.id, tenant.id) : null }],
        current: session.tenantId,
        sessionBound: true,
      });
    }
    const memberships = await db.select().from(tenantUsers).where(eq(tenantUsers.userId, user.id));
    if (memberships.length === 0) {
      return reply.send({ tenants: [], current: null });
    }
    const tenantIds = memberships.map(m => m.tenantId);
    const rows = await db.select().from(tenants).where(inArray(tenants.id, tenantIds));
    const roleByTenant = Object.fromEntries(memberships.map(m => [m.tenantId, m.role]));
    return reply.send({
      tenants: await Promise.all(rows.map(async t => ({ ...t, role: roleByTenant[t.id], trial:
        roleByTenant[t.id] === 'owner' && t.type === 'personal' && t.status === 'active' && t.ownerUserId === user.id
          ? await getTrialConversionSummary(user.id, t.id) : null }))),
      current: user.currentTenantId ?? null,
    });
  });

  // ──────────────────────────────────────────────────────────────────────
  // Switch the caller's active tenant. Verifies membership; returns 404
  // when the caller is not a member (do not reveal tenant existence).
  // ──────────────────────────────────────────────────────────────────────
  app.post<{ Params: { tenantId: string } }>(
    '/v1/tenants/:tenantId/switch',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const user = (request as any).user;
      const { tenantId } = request.params;
      if (!tenantId) {
        return reply.code(400).send({ error: 'tenantId is required', code: 'BAD_REQUEST' });
      }
      // Direct (tenantId, userId) predicate — single-row indexed lookup,
      // no in-memory filter. Membership existence implies tenant existence
      // so we can collapse both checks into one query.
      const [membership] = await db.select().from(tenantUsers)
        .where(and(eq(tenantUsers.tenantId, tenantId), eq(tenantUsers.userId, user.id)))
        .limit(1);
      if (!membership && !hasPlatformAdminAuthority(user)) {
        return reply.code(404).send({ error: 'Tenant not found', code: 'TENANT_NOT_FOUND' });
      }
      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!tenant) {
        return reply.code(404).send({ error: 'Tenant not found', code: 'TENANT_NOT_FOUND' });
      }
      // Archived tenants are invisible to non-super-admins; suspended tenants
      // are visible but cannot be made the active tenant for the session.
      if ((tenant as any).status === 'archived' && !hasPlatformAdminAuthority(user)) {
        return reply.code(404).send({ error: 'Tenant not found', code: 'TENANT_NOT_FOUND' });
      }
      if ((tenant as any).status === 'suspended' && !hasPlatformAdminAuthority(user)) {
        return reply.code(403).send({
          error: 'Tenant is suspended. Contact platform administrator.',
          code: 'TENANT_SUSPENDED',
        });
      }
      await db.update(users)
        .set({ currentTenantId: tenantId, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      return reply.send({
        ok: true,
        currentTenantId: tenantId,
        tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, type: tenant.type },
      });
    },
  );
}
