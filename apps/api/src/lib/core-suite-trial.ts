import crypto from 'node:crypto';
import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { getAllModules, MODULE_CATALOG_BY_SLUG } from '@operatoros/sdk';
import { db } from '../db.js';
import { accountTrials, tenants, tenantUsers, users, type AccountTrialRow } from '../schema.js';
import { isV2SubscribedModule } from './v2-subscription-access.js';

// Preserve the historical offer and its original duration. New signups use
// a separate policy; neither a login nor a manual start can renew an offer.
export const CORE_SUITE_TRIAL_OFFER_CODE = 'main-modules-7d-v1';
export const CORE_SUITE_TRIAL_POLICY_VERSION = 1;
export const CORE_SUITE_TRIAL_IDENTITY_KEY_VERSION = 1;
export const CORE_SUITE_TRIAL_DURATION_DAYS = 7;
export const CORE_SUITE_TRIAL_DURATION_HOURS = 168;
export const CORE_SUITE_TRIAL_MODULE_SLUGS = Object.freeze([
  'tradeflowkit',
  'techdeck',
  'pulsedesk',
] as const);
export const PLATFORM_TRIAL_OFFER_CODE = 'platform-30d-v2';
export const PLATFORM_TRIAL_POLICY_VERSION = 2;
export const PLATFORM_TRIAL_DURATION_DAYS = 30;
export const PLATFORM_TRIAL_DURATION_HOURS = 720;
const supportedOffers = [CORE_SUITE_TRIAL_OFFER_CODE, PLATFORM_TRIAL_OFFER_CODE] as const;
const industrySlugs = [
  'church-ops', 'consignment', 'permit-warranty', 'food-truck-ops',
  'hoa-property-management', 'pet-service-manager',
] as const;
export function platformTrialModuleSlugs(): string[] {
  return [...new Set([...getAllModules().map(m => m.slug), ...industrySlugs])]
    .filter(isV2SubscribedModule);
}

export type CoreSuiteTrialModuleSlug = (typeof CORE_SUITE_TRIAL_MODULE_SLUGS)[number];
export type CoreSuiteTrialState =
  | 'unavailable' | 'verification_required' | 'eligible'
  | 'active' | 'expired' | 'revoked' | 'already_used';
export interface TrialConversionSummary {
  status: 'active' | 'expired';
  startedAt: string;
  endsAt: string;
  durationDays: number;
}
export interface CoreSuiteTrialStatus {
  offerCode: string;
  policyVersion: number;
  durationDays: number;
  durationHours: number;
  modules: readonly string[];
  featureEnabled: boolean;
  emailVerified: boolean;
  personalTenantId: string | null;
  state: CoreSuiteTrialState;
  startedAt: string | null;
  endsAt: string | null;
  remainingSeconds: number;
  showConversion: boolean;
}
export interface CoreSuiteTrialStartResult { trial: CoreSuiteTrialStatus; created: boolean }
export class CoreSuiteTrialError extends Error {
  constructor(public readonly statusCode: number, public readonly code: string, message: string) {
    super(message); this.name = 'CoreSuiteTrialError';
  }
}
type TrialDatabase = Pick<typeof db, 'select' | 'insert' | 'update' | 'execute'>;
export function coreSuiteTrialsEnabled(): boolean {
  return ['1', 'true'].includes(String(process.env.OPERATOROS_SELF_SERVICE_TRIALS_ENABLED).toLowerCase());
}
function trialIdentitySecret(): string | null {
  const value = process.env.OPERATOROS_TRIAL_IDENTITY_HMAC_SECRET?.trim();
  return value && value.length >= 32 ? value : null;
}
export function assertCoreSuiteTrialCatalog(): void {
  for (const slug of CORE_SUITE_TRIAL_MODULE_SLUGS) {
    const entry = MODULE_CATALOG_BY_SLUG[slug];
    if (!entry || entry.applicationType !== 'main-module') throw new Error(`Core Suite trial catalog invariant failed for ${slug}`);
  }
}
export function coreSuiteTrialIdentityFingerprint(email: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(email.trim().toLowerCase(), 'utf8').digest('hex');
}
function isPlatformTrial(trial: AccountTrialRow): boolean {
  return trial.offerCode === PLATFORM_TRIAL_OFFER_CODE && trial.policyVersion === PLATFORM_TRIAL_POLICY_VERSION;
}
function isActivatedTrial(trial: AccountTrialRow): boolean {
  return trial.offerCode === CORE_SUITE_TRIAL_OFFER_CODE
    ? trial.policyVersion === CORE_SUITE_TRIAL_POLICY_VERSION
    : isPlatformTrial(trial) && trial.metadata?.enrollment === 'activated';
}
function publicStatus(args: {
  enabled: boolean; emailVerified: boolean; personalTenantId: string | null;
  state: CoreSuiteTrialState; trial?: AccountTrialRow | null; showConversion?: boolean;
}): CoreSuiteTrialStatus {
  const legacy = args.trial?.offerCode === CORE_SUITE_TRIAL_OFFER_CODE;
  const activated = !!args.trial && isActivatedTrial(args.trial);
  const startsAt = activated ? args.trial!.startedAt : null;
  const endsAt = activated ? args.trial!.endsAt : null;
  return {
    offerCode: legacy ? CORE_SUITE_TRIAL_OFFER_CODE : PLATFORM_TRIAL_OFFER_CODE,
    policyVersion: legacy ? CORE_SUITE_TRIAL_POLICY_VERSION : PLATFORM_TRIAL_POLICY_VERSION,
    durationDays: legacy ? CORE_SUITE_TRIAL_DURATION_DAYS : PLATFORM_TRIAL_DURATION_DAYS,
    durationHours: legacy ? CORE_SUITE_TRIAL_DURATION_HOURS : PLATFORM_TRIAL_DURATION_HOURS,
    modules: legacy ? CORE_SUITE_TRIAL_MODULE_SLUGS : platformTrialModuleSlugs(),
    featureEnabled: args.enabled, emailVerified: args.emailVerified,
    personalTenantId: args.personalTenantId, state: args.state,
    startedAt: startsAt?.toISOString() ?? null, endsAt: endsAt?.toISOString() ?? null,
    remainingSeconds: endsAt ? Math.max(0, Math.floor((endsAt.getTime() - Date.now()) / 1000)) : 0,
    showConversion: args.showConversion === true,
  };
}

/** Exact tenant commercial evidence suppresses conversion; never infer a paid
 * subscription from a free account or this ledger. The canonical V2 subscription
 * scope/settled provider history preserves conversion after cancellation,
 * while incomplete checkout attempts do not consume a trial. Historic null-scope rows
 * for the owner only suppress promotion in their own personal workspace. */
async function hasCommercialAccess(database: TrialDatabase, userId: string, tenantId: string): Promise<boolean> {
  const result = await database.execute(sql`SELECT (
    EXISTS (
      SELECT 1 FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
      WHERE (s.tenant_id = ${tenantId} OR (s.tenant_id IS NULL AND s.user_id = ${userId}))
        AND (s.status IN ('active','trialing','past_due','canceling')
          OR (s.status IN ('canceled','expired')
            AND (s.scope_type = 'operatoros-v2' OR s.stripe_subscription_id IS NOT NULL)))
        AND (p.price > 0 OR s.scope_type = 'operatoros-v2' OR s.stripe_subscription_id IS NOT NULL)
    ) OR EXISTS (
      SELECT 1 FROM tenant_application_subscriptions s WHERE s.tenant_id = ${tenantId}
        AND (s.status IN ('active','trialing','past_due','canceling')
          OR (s.status IN ('canceled','expired') AND s.stripe_subscription_id IS NOT NULL))
    ) OR EXISTS (
      SELECT 1 FROM addon_subscriptions s
      WHERE (s.tenant_id = ${tenantId} OR (s.tenant_id IS NULL AND s.user_id = ${userId}))
        AND s.status IN ('active','trialing','past_due','canceling')
        AND (s.amount > 0 OR s.stripe_subscription_id IS NOT NULL)
    ) OR EXISTS (
      SELECT 1 FROM tenant_entitlements e WHERE e.tenant_id = ${tenantId} AND e.active = true
        AND e.source IN ('stripe','selected_free_companion')
        AND e.entitlement_type IN ('core_product','companion_module','seat_pack')
    ) OR EXISTS (
      SELECT 1 FROM tenant_modules m WHERE m.tenant_id = ${tenantId}
        AND m.status = 'purchased' AND m.source = 'addon'
    )
  ) AS commercial`);
  return (result.rows[0] as { commercial?: boolean } | undefined)?.commercial !== false;
}

/** Only called by successful NEW public registration. The provisional
 * fingerprint is random, so a never-verified account cannot consume a
 * different person's email identity. No subscription or grant is materialized. */
export async function reservePlatformTrialForNewSignup(database: TrialDatabase, userId: string, tenantId: string): Promise<void> {
  if (!coreSuiteTrialsEnabled() || !trialIdentitySecret()) return;
  await database.insert(accountTrials).values({
    subjectUserId: userId, trialTenantId: tenantId,
    identityFingerprint: crypto.randomBytes(32).toString('hex'),
    identityKeyVersion: CORE_SUITE_TRIAL_IDENTITY_KEY_VERSION,
    offerCode: PLATFORM_TRIAL_OFFER_CODE, policyVersion: PLATFORM_TRIAL_POLICY_VERSION,
    status: 'active',
    // A positive placeholder window satisfies the existing schema; the
    // authorization gate never treats a pending reservation as usable.
    startedAt: sql`NOW()`,
    endsAt: sql`NOW() + (${PLATFORM_TRIAL_DURATION_HOURS} * INTERVAL '1 hour')`,
    metadata: { scope: 'personal_workspace', seat: 'single_user', enrollment: 'pending_verification' },
  }).onConflictDoNothing();
}

/** Run within the successful verification transaction, after its user lock.
 * First verified proof starts the full clock; all replays are no-ops. */
export async function activateReservedPlatformTrial(database: TrialDatabase, userId: string, verifiedEmail: string): Promise<boolean> {
  const secret = trialIdentitySecret();
  if (!coreSuiteTrialsEnabled() || !secret) return false;
  const [pending] = await database.select().from(accountTrials).where(and(
    eq(accountTrials.subjectUserId, userId), eq(accountTrials.offerCode, PLATFORM_TRIAL_OFFER_CODE),
    eq(accountTrials.policyVersion, PLATFORM_TRIAL_POLICY_VERSION), eq(accountTrials.status, 'active'),
    sql`${accountTrials.metadata}->>'enrollment' = 'pending_verification'`,
  )).limit(1);
  if (!pending?.trialTenantId || pending.convertedAt) return false;
  const [membership] = await database.select({ tenantId: tenants.id }).from(tenants)
    .innerJoin(tenantUsers, and(eq(tenantUsers.tenantId, tenants.id), eq(tenantUsers.userId, userId)))
    .where(and(eq(tenants.id, pending.trialTenantId), eq(tenants.ownerUserId, userId),
      eq(tenants.type, 'personal'), eq(tenants.status, 'active'), eq(tenantUsers.role, 'owner'))).limit(1);
  if (!membership) return false;
  const fingerprint = coreSuiteTrialIdentityFingerprint(verifiedEmail, secret);
  // Same lock for either offer; unique indexes protect same-offer races too.
  await database.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${fingerprint}, 0))`);
  const [consumed] = await database.select({ id: accountTrials.id }).from(accountTrials).where(and(
    inArray(accountTrials.offerCode, [...supportedOffers]), ne(accountTrials.id, pending.id),
    or(eq(accountTrials.subjectUserId, userId), eq(accountTrials.identityFingerprint, fingerprint)),
  )).limit(1);
  if (consumed || await hasCommercialAccess(database, userId, pending.trialTenantId)) {
    await database.update(accountTrials).set({
      status: 'revoked', revokedAt: sql`NOW()`,
      revokedReason: consumed ? 'previous_evaluation' : 'commercial_access',
      updatedAt: sql`NOW()`, metadata: { ...pending.metadata, enrollment: 'declined' },
    }).where(and(eq(accountTrials.id, pending.id),
      sql`${accountTrials.metadata}->>'enrollment' = 'pending_verification'`));
    return false;
  }
  const [activated] = await database.update(accountTrials).set({
    identityFingerprint: fingerprint,
    startedAt: sql`NOW()`,
    endsAt: sql`NOW() + (${PLATFORM_TRIAL_DURATION_HOURS} * INTERVAL '1 hour')`,
    metadata: { scope: 'personal_workspace', seat: 'single_user', enrollment: 'activated' },
    updatedAt: sql`NOW()`,
  }).where(and(eq(accountTrials.id, pending.id), eq(accountTrials.status, 'active'),
    sql`${accountTrials.metadata}->>'enrollment' = 'pending_verification'`))
    .returning({ id: accountTrials.id });
  return !!activated;
}

/** Verified address changes must not create a fresh identity loophole. Keep
 * a terminal HMAC tombstone for the new address if this account consumed an
 * evaluation; old addresses remain occupied. No personal data stored here. */
export async function retainChangedTrialIdentity(database: TrialDatabase, userId: string, verifiedEmail: string): Promise<void> {
  const rows = await database.select().from(accountTrials).where(and(
    eq(accountTrials.subjectUserId, userId), inArray(accountTrials.offerCode, [...supportedOffers]),
  )).limit(2);
  if (!rows.some(isActivatedTrial)) return;
  const secret = trialIdentitySecret();
  if (!secret) throw new CoreSuiteTrialError(503, 'TRIAL_IDENTITY_UNAVAILABLE', 'Identity verification is temporarily unavailable.');
  const fingerprint = coreSuiteTrialIdentityFingerprint(verifiedEmail, secret);
  await database.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${fingerprint}, 0))`);
  const [existing] = await database.select({ id: accountTrials.id }).from(accountTrials).where(and(
    eq(accountTrials.identityFingerprint, fingerprint), inArray(accountTrials.offerCode, [...supportedOffers]),
  )).limit(1);
  if (existing) return;
  await database.insert(accountTrials).values({
    subjectUserId: null, trialTenantId: null, identityFingerprint: fingerprint,
    identityKeyVersion: CORE_SUITE_TRIAL_IDENTITY_KEY_VERSION,
    offerCode: PLATFORM_TRIAL_OFFER_CODE, policyVersion: PLATFORM_TRIAL_POLICY_VERSION,
    status: 'revoked', startedAt: sql`NOW()`, endsAt: sql`NOW() + INTERVAL '1 second'`,
    revokedAt: sql`NOW()`, revokedReason: 'verified_identity_change',
    metadata: { enrollment: 'consumed_identity_alias' },
  }).onConflictDoNothing();
}

/** Actor/tenant-specific UI evidence. Null means no promotional UI. */
export async function getTrialConversionSummary(userId: string, tenantId: string): Promise<TrialConversionSummary | null> {
  const result = await db.execute(sql`SELECT tr.started_at, tr.ends_at, tr.offer_code,
    CASE WHEN tr.ends_at > NOW() THEN 'active' ELSE 'expired' END AS trial_status
    FROM account_trials tr
    JOIN tenants t ON t.id = tr.trial_tenant_id
    JOIN users u ON u.id = tr.subject_user_id
    JOIN tenant_users m ON m.tenant_id = t.id AND m.user_id = u.id
    WHERE tr.subject_user_id = ${userId} AND tr.trial_tenant_id = ${tenantId}
      AND tr.status = 'active' AND tr.converted_at IS NULL
      AND u.status = 'active' AND u.email_verified_at IS NOT NULL
      AND t.type = 'personal' AND t.owner_user_id = u.id AND t.status = 'active' AND m.role = 'owner'
      AND ((tr.offer_code = ${CORE_SUITE_TRIAL_OFFER_CODE} AND tr.policy_version = 1)
        OR (tr.offer_code = ${PLATFORM_TRIAL_OFFER_CODE}
          AND tr.policy_version = 2 AND tr.metadata->>'enrollment' = 'activated'))
    LIMIT 2`);
  if (result.rows.length !== 1 || await hasCommercialAccess(db, userId, tenantId)) return null;
  const row = result.rows[0] as { started_at: Date | string; ends_at: Date | string; offer_code: string; trial_status: 'active' | 'expired' };
  return {
    status: row.trial_status, startedAt: new Date(row.started_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    durationDays: row.offer_code === PLATFORM_TRIAL_OFFER_CODE ? PLATFORM_TRIAL_DURATION_DAYS : CORE_SUITE_TRIAL_DURATION_DAYS,
  };
}
/** A pending reservation is not a trial grant. Show recovery only to its
 * actual, unverified personal-workspace owner when enrollment is enabled. */
export async function getTrialMembershipUi(userId: string, tenantId: string): Promise<{
  trial: TrialConversionSummary | null;
  trialVerificationRequired?: true;
}> {
  if (coreSuiteTrialsEnabled() && trialIdentitySecret()) {
    const pending = await db.execute(sql`SELECT tr.id FROM account_trials tr
      JOIN tenants t ON t.id = tr.trial_tenant_id
      JOIN users u ON u.id = tr.subject_user_id
      JOIN tenant_users m ON m.tenant_id = t.id AND m.user_id = u.id
      WHERE tr.subject_user_id = ${userId} AND tr.trial_tenant_id = ${tenantId}
        AND tr.offer_code = ${PLATFORM_TRIAL_OFFER_CODE}
        AND tr.policy_version = ${PLATFORM_TRIAL_POLICY_VERSION}
        AND tr.status = 'active' AND tr.converted_at IS NULL
        AND tr.metadata->>'enrollment' = 'pending_verification'
        AND u.status = 'active' AND u.email_verified_at IS NULL
        AND t.type = 'personal' AND t.owner_user_id = u.id AND t.status = 'active' AND m.role = 'owner'
      LIMIT 2`);
    if (pending.rows.length === 1 && !await hasCommercialAccess(db, userId, tenantId)) {
      return { trial: null, trialVerificationRequired: true };
    }
  }
  return { trial: await getTrialConversionSummary(userId, tenantId) };
}

export async function getCoreSuiteTrialStatus(userId: string, selectedTenantId?: string | null): Promise<CoreSuiteTrialStatus> {
  assertCoreSuiteTrialCatalog();
  const enabled = coreSuiteTrialsEnabled();
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const unavailable = (emailVerified = false) => publicStatus({ enabled, emailVerified, personalTenantId: null, state: 'unavailable' });
  if (!user || user.status !== 'active') return unavailable();
  const tenantId = selectedTenantId === undefined ? user.currentTenantId : selectedTenantId;
  if (!tenantId) return unavailable(!!user.emailVerifiedAt);
  const [tenant] = await db.select({ id: tenants.id }).from(tenants)
    .innerJoin(tenantUsers, and(eq(tenantUsers.tenantId, tenants.id), eq(tenantUsers.userId, userId)))
    .where(and(eq(tenants.id, tenantId), eq(tenants.ownerUserId, userId),
      eq(tenants.type, 'personal'), eq(tenants.status, 'active'), eq(tenantUsers.role, 'owner'))).limit(1);
  if (!tenant || await hasCommercialAccess(db, userId, tenantId)) return unavailable(!!user.emailVerifiedAt);
  const trials = await db.select().from(accountTrials).where(and(
    eq(accountTrials.subjectUserId, userId), eq(accountTrials.trialTenantId, tenant.id),
    inArray(accountTrials.offerCode, [...supportedOffers]),
  )).limit(2);
  const trial = trials.find(isActivatedTrial) ?? trials[0];
  if (!trial) return unavailable(!!user.emailVerifiedAt);
  if (trial.status === 'revoked') {
    return publicStatus({ enabled, emailVerified: !!user.emailVerifiedAt, personalTenantId: tenant.id,
      state: trial.revokedReason === 'previous_evaluation' ? 'already_used' : 'revoked' });
  }
  if (trial.convertedAt) return unavailable(!!user.emailVerifiedAt);
  if (!user.emailVerifiedAt || !isActivatedTrial(trial)) {
    return publicStatus({ enabled, emailVerified: !!user.emailVerifiedAt, personalTenantId: tenant.id, state: 'verification_required' });
  }
  const summary = await getTrialConversionSummary(userId, tenantId);
  if (!summary) return unavailable(true);
  return publicStatus({ enabled, emailVerified: true, personalTenantId: tenant.id,
    state: summary.status, trial, showConversion: true });
}

/** Compatibility endpoint: only an idempotent status check, never issuance. */
export async function startCoreSuiteTrial(userId: string, selectedTenantId?: string | null): Promise<CoreSuiteTrialStartResult> {
  const trial = await getCoreSuiteTrialStatus(userId, selectedTenantId);
  if (trial.state === 'active') return { trial, created: false };
  if (trial.state === 'verification_required') {
    throw new CoreSuiteTrialError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email address to activate the reserved trial.');
  }
  if (['expired', 'revoked', 'already_used'].includes(trial.state)) {
    throw new CoreSuiteTrialError(409, 'TRIAL_ALREADY_USED', 'This account has already used its evaluation trial.');
  }
  throw new CoreSuiteTrialError(409, 'TRIAL_UNAVAILABLE', 'An evaluation trial is only enrolled during new public account creation.');
}

export async function resolveCoreSuiteTrialAccess(
  userId: string, tenantId: string, moduleSlug: string,
): Promise<{ granted: boolean; expiresAt: Date | null; platformTrial?: true }> {
  const legacyModule = CORE_SUITE_TRIAL_MODULE_SLUGS.includes(moduleSlug as CoreSuiteTrialModuleSlug);
  const platformModule = isV2SubscribedModule(moduleSlug);
  if (!legacyModule && !platformModule) return { granted: false, expiresAt: null };
  const result = await db.execute(sql`SELECT account_trials.ends_at, account_trials.offer_code
    FROM account_trials
    JOIN tenants ON tenants.id = account_trials.trial_tenant_id
    JOIN users ON users.id = account_trials.subject_user_id
    JOIN tenant_users ON tenant_users.tenant_id = tenants.id AND tenant_users.user_id = users.id
    WHERE account_trials.subject_user_id = ${userId}
      AND account_trials.trial_tenant_id = ${tenantId}
      AND account_trials.status = 'active' AND account_trials.converted_at IS NULL
      AND account_trials.ends_at > NOW()
      AND tenants.type = 'personal' AND tenants.owner_user_id = account_trials.subject_user_id
      AND tenants.status = 'active' AND users.status = 'active'
      AND ((${legacyModule} AND account_trials.offer_code = ${CORE_SUITE_TRIAL_OFFER_CODE}
          AND account_trials.policy_version = 1)
        OR (${platformModule} AND account_trials.offer_code = ${PLATFORM_TRIAL_OFFER_CODE}
          AND account_trials.policy_version = 2 AND account_trials.metadata->>'enrollment' = 'activated'
          AND users.email_verified_at IS NOT NULL AND tenant_users.role = 'owner'))
    LIMIT 2`);
  const row = result.rows.length === 1
    ? result.rows[0] as { ends_at: Date | string; offer_code: string }
    : undefined;
  if (!row) return { granted: false, expiresAt: null };
  const platformTrial = row.offer_code === PLATFORM_TRIAL_OFFER_CODE;
  if (platformTrial && await hasCommercialAccess(db, userId, tenantId)) return { granted: false, expiresAt: null };
  return { granted: true, expiresAt: new Date(row.ends_at), ...(platformTrial ? { platformTrial: true as const } : {}) };
}
