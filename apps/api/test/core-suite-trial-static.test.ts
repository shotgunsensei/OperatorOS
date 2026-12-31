import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('Core Suite trial remains server-owned and does not impersonate billing or tenant grants', () => {
  const policy = read('apps/api/src/lib/core-suite-trial.ts');
  const entitlement = read('apps/api/src/lib/tenant-entitlements.ts');
  const routes = read('apps/api/src/routes/core-suite-trial-routes.ts');
  const schema = read('apps/api/src/lib/core-suite-trial-db-init.ts');
  const tenantRoutes = read('apps/api/src/routes/tenant-routes.ts');
  const authRoutes = read('apps/api/src/routes/auth-routes.ts');
  const verification = read('apps/api/src/lib/email-verification.ts');
  const sso = read('apps/api/src/routes/sso-routes.ts');
  const login = read('apps/web/src/app/login/page.tsx');

  assert.match(policy, /'tradeflowkit',[\s\S]*'techdeck',[\s\S]*'pulsedesk'/);
  assert.match(policy, /PLATFORM_TRIAL_DURATION_HOURS = 720/);
  assert.match(policy, /filter\(isV2SubscribedModule\)/);
  assert.match(policy, /enrollment: 'pending_verification'/);
  assert.match(policy, /enrollment: 'activated'/);
  assert.match(policy, /account_trials\.converted_at IS NULL/);
  assert.match(policy, /users\.email_verified_at IS NOT NULL/);
  assert.match(policy, /tenant_users\.role = 'owner'/);
  const start = policy.slice(policy.indexOf('export async function startCoreSuiteTrial'), policy.indexOf('export async function resolveCoreSuiteTrialAccess'));
  assert.doesNotMatch(start, /insert\(accountTrials\)|update\(accountTrials\)/);
  assert.doesNotMatch(policy, /insert\((subscriptions|tenantModules|tenantEntitlements)\)/);
  assert.match(policy, /account_trials\.ends_at > NOW\(\)/);
  assert.match(policy, /tenants\.type = 'personal'/);
  assert.match(entitlement, /const trial = await resolveCoreSuiteTrialAccess/);
  assert.ok(entitlement.indexOf('ownerPlanGrantsModule') < entitlement.lastIndexOf('resolveCoreSuiteTrialAccess'));
  assert.doesNotMatch(routes, /stripe|card|tenantModules|tenantEntitlements/);
  assert.match(schema, /ON DELETE SET NULL/);
  assert.match(schema, /uq_account_trials_identity_offer/);
  assert.match(schema, /ends_at > started_at/);
  assert.match(tenantRoutes, /membership\?\.role === 'owner'/);
  assert.match(tenantRoutes, /getTrialMembershipUi\(user.id, tenant.id\)/);
  assert.match(policy, /return \{ trial: await getTrialConversionSummary\(userId, tenantId\) \}/);
  assert.match(policy, /u\.email_verified_at IS NULL/);
  assert.match(policy, /trialVerificationRequired: true/);
  assert.match(tenantRoutes, /Cache-Control', 'private, no-store'/);
  assert.match(policy, /hasCommercialAccess\(db, userId, tenantId\)/);
  assert.equal((authRoutes.match(/await reservePlatformTrialForNewSignup\(/g) || []).length, 1);
  assert.match(verification, /activateReservedPlatformTrial\(tx, user.id, user.email\)/);
  assert.match(authRoutes, /\/v1\/auth\/email-verification\/request/);
  assert.match(authRoutes, /\/v1\/auth\/email-verification\/confirm/);
  // A replacement address stays pending; the verified sign-in identity is
  // changed only after the new address proves ownership.
  const emailChange = read('apps/api/src/lib/auth-email-change.ts');
  assert.match(authRoutes, /issueEmailChange\(user.id, normalizedEmail\)/);
  assert.match(authRoutes, /pendingVerification: true/);
  assert.match(emailChange, /email_verified_at=NOW\(\)/);
  assert.match(emailChange, /retainChangedTrialIdentity\(tx, userId/);
  assert.match(verification, /createHash\('sha256'\)/);
  assert.match(verification, /fingerprintEmail\(currentUser\.email\) !== verification\.email_fingerprint/);
  assert.doesNotMatch(verification, /token:\s*text\(|token:\s*varchar\(/);
  assert.match(sso, /moduleSessionMaxAgeSeconds\(moduleAccessExpiresAt\)/);
  assert.match(login, /mode === 'verify-email'/);
});
