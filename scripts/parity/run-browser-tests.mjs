import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILD_ROOT, REPOSITORY_ROOT } from './lib/compiler.mjs';
import {
  assertLocalBrowserTestEnvironment,
  stripExternalProviderEnvironment,
} from './lib/database.mjs';
import { runCaptured, spawnLogged, stopChild, waitForHttp, waitForPort } from './lib/process.mjs';
import { industryNativeProofGroups, nativeProofGroup } from './lib/industry-native-proof.mjs';
import { runNativeProofs } from './lib/industry-native-runner.mjs';

const suiteIndex = process.argv.indexOf('--suite');
const suite = suiteIndex >= 0 ? process.argv[suiteIndex + 1] : 'all';
const grepIndex = process.argv.indexOf('--grep');
const grep = grepIndex >= 0 ? process.argv[grepIndex + 1] : undefined;
if (grepIndex >= 0 && (!grep || grep.startsWith('--') || !['polish','business-readiness'].includes(suite))) {
  throw new Error('--grep requires a pattern and --suite polish or business-readiness');
}
const webRoot = join(REPOSITORY_ROOT, 'apps/web');
const playwrightCli = join(webRoot, 'node_modules', '@playwright', 'test', 'cli.js');
if (!['e2e', 'visual', 'polish', 'industry-proofs', 'industry-launchpad', 'industry-native-ops', 'industry-native-proof-group', 'industry-offline-cash-proof', 'food-reviewed-stop-register', 'business-readiness', 'all'].includes(suite)) throw new Error('--suite must be e2e, visual, polish, industry-proofs, industry-launchpad, industry-native-ops, industry-offline-cash-proof, food-reviewed-stop-register, business-readiness, or all');
const rawProxyPort = process.env.E2E_PROXY_PORT ?? '443';
const proxyPort = /^\d{1,5}$/.test(rawProxyPort) ? Number(rawProxyPort) : 0;
if (proxyPort < 1 || proxyPort > 65535) throw new Error('Invalid local E2E TLS proxy port');
const browserEnv = {
  ...stripExternalProviderEnvironment(process.env),
  CI: 'true',
  ALLOW_LEGACY_SSO_ROLLBACK: 'false',
  OPERATOROS_SELF_SERVICE_TRIALS_ENABLED: 'false',
  E2E_PRODUCTION_HOSTS: '1',
  E2E_ROOT_URL: 'https://operatoros.net',
  E2E_API_URL: 'http://127.0.0.1:5001',
  E2E_WEB_URL: 'http://127.0.0.1:5000',
  E2E_PROXY_HOST: '127.0.0.1',
  E2E_PROXY_PORT: String(proxyPort),
  E2E_PROXY_TARGET: 'http://127.0.0.1:5000',
  INTERNAL_API_URL: 'http://127.0.0.1:5001',
  APP_BASE_URL: 'https://app.operatoros.net',
  WEB_BASE_URL: 'https://operatoros.net',
  INVITE_ACCEPT_BASE_URL: 'https://app.operatoros.net',
  OPERATOROS_BASE_URL: 'https://operatoros.net',
  OPERATOROS_APPS_URL: 'https://app.operatoros.net/',
  E2E_APP_URL: 'https://app.operatoros.net',
  E2E_WEB_BASE_URL: 'https://operatoros.net',
  E2E_MESSENGER_ROOT_URL: 'https://app.operatoros.net',
  HELP_CENTER_E2E_URL: 'https://operatoros.net',
  BRAND_E2E_BASE_URL: 'https://brandforgeos.operatoros.net',
  E2E_BRANDFORGEOS_URL: 'https://brandforgeos.operatoros.net',
  E2E_TORQUESHED_URL: 'https://torqueshed.operatoros.net',
  E2E_SNAPPROOFOS_URL: 'https://snapproofos.operatoros.net',
  E2E_STUDYFORGE_URL: 'https://studyforge-ai.operatoros.net',
  TRADEFLOWKIT_URL: 'https://tradeflowkit.operatoros.net',
  TORQUESHED_URL: 'https://torqueshed.operatoros.net',
  TECHDECK_URL: 'https://techdeck.operatoros.net',
  PULSEDESK_URL: 'https://pulsedesk.operatoros.net',
  FAULTLINELAB_URL: 'https://faultlinelab.operatoros.net',
  OPERATOR_POOL_HALL_URL: 'https://operatorpoolhall.operatoros.net',
  NINJA_POOL_HALL_URL: 'https://operatorpoolhall.operatoros.net',
  BRANDFORGEOS_URL: 'https://brandforgeos.operatoros.net',
  SNAPPROOFOS_URL: 'https://snapproofos.operatoros.net',
  STUDYFORGE_AI_URL: 'https://studyforge-ai.operatoros.net',
  DEPLOY_OPS_URL: 'https://deployops.operatoros.net',
  NINJA_LAUNCH_KIT_URL: 'https://deployops.operatoros.net',
  CALLCOMMAND_AI_URL: 'https://callcommand-ai.operatoros.net',
  // Fixed non-secret production callback origin; never copy provider credentials.
  TWILIO_PUBLIC_BASE_URL: 'https://callcommand-ai.operatoros.net',
  SCRIPT_OPS_URL: 'https://scriptops.operatoros.net',
  NINJAMATION_URL: 'https://scriptops.operatoros.net',
  OUTCALL_URL: 'https://outcall.operatoros.net',
};
assertLocalBrowserTestEnvironment(browserEnv, { requireExactHosts: true });
delete browserEnv.OPERATOROS_BROWSER_AUDIT_LANE;
// Ignore caller-supplied quick-pick proof and tenant switches. Only the
// fresh selected tenant created in the guarded suite below can write badges.
delete browserEnv.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID;
delete browserEnv.OPERATOROS_FOOD_EXACT_QUICK_PICK_VIEW_PROOF;
delete browserEnv.OPERATOROS_FOOD_REGISTER_CUSTOMER_STATUS_PILOT_ENABLED;
// Never inherit native register stock-limit activation in ordinary browser runs.
delete browserEnv.OPERATOROS_FOOD_NATIVE_POS_STOCK_LIMITS_ENABLED;
// Never inherit the separate resident disposition pilot switch.
delete browserEnv.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED;
delete browserEnv.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_ENABLED;
delete browserEnv.OPERATOROS_CH_GROUP_MEETING_INTENT_ENABLED;
delete browserEnv.OPERATOROS_CH_GROUP_MEETING_INTENT_PILOT_TENANT_ID;
delete browserEnv.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_PILOT_TENANT_ID;
delete browserEnv.OPERATOROS_PW_HOMEOWNER_DEFECT_ENABLED;
delete browserEnv.OPERATOROS_CONSIGNOR_PAYOUT_HISTORY_ENABLED;
delete browserEnv.OPERATOROS_CONSIGNOR_STATEMENT_HISTORY_ENABLED;
delete browserEnv.OPERATOROS_PET_OWNER_TIMING_RESULT_ENABLED;
// Never inherit private pilot enablement or tenant identifiers. New pilot
// tenants are allocated only inside the corresponding guarded disposable
// native group after exact database identity has been checked.
for (const group of industryNativeProofGroups) {
  for (const pilot of group.pilots ?? []) {
    delete browserEnv[pilot.enabled];
    delete browserEnv[pilot.tenant];
  }
}
if (suite === 'industry-native-ops') process.exit(await runNativeProofs(browserEnv));
const proofGroupIndex = process.argv.indexOf('--proof-group');
const nativeProof = suite === 'industry-native-proof-group' && proofGroupIndex >= 0
  ? nativeProofGroup(process.argv[proofGroupIndex + 1]) : null;
if (suite === 'industry-native-proof-group' && (!nativeProof || !/^[a-f0-9]{32}$/.test(browserEnv.OPERATOROS_NATIVE_PROOF_RUN ?? '') ||
    new URL(browserEnv.DATABASE_URL).pathname !== '/operatoros_native_test_' + browserEnv.OPERATOROS_NATIVE_PROOF_RUN + '_' + nativeProof.ordinal)) {
  throw new Error('Native proof group requires its own fresh disposable database');
}
if (nativeProof) {
  if (nativeProof.id === 'food-native-pos-cap') {
    browserEnv.OPERATOROS_FOOD_NATIVE_POS_STOCK_LIMITS_ENABLED = '1';
  }
  for (const pilot of nativeProof.pilots ?? []) {
    browserEnv[pilot.enabled] = '1';
    browserEnv[pilot.tenant] = randomUUID();
  }
  // The exact guarded resident tenant is already allocated; enable the
  // status/correction subpath only in this disposable native proof group.
  if (nativeProof.id === 'private-customer-portals') {
    browserEnv.OPERATOROS_PW_HOMEOWNER_DEFECT_ENABLED = '1';
    browserEnv.OPERATOROS_CONSIGNOR_PAYOUT_HISTORY_ENABLED = '1';
    browserEnv.OPERATOROS_CONSIGNOR_STATEMENT_HISTORY_ENABLED = '1';
  }
  if (nativeProof.id === 'private-pet-new-visit') {
    browserEnv.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED = '1';
    browserEnv.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID = browserEnv.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID;
    browserEnv.OPERATOROS_PET_OWNER_TIMING_RESULT_ENABLED = '1';
  }
  if (nativeProof.id === 'private-resident-volunteer') {
    browserEnv.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED = '1';
    browserEnv.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_ENABLED = '1';
    browserEnv.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_PILOT_TENANT_ID = browserEnv.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID;
    browserEnv.OPERATOROS_HOA_VENDOR_OFFERS_ENABLED = '1';
    browserEnv.OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED = '1';
    browserEnv.OPERATOROS_HOA_VENDOR_VISIT_PROPOSALS_ENABLED = '1';
    browserEnv.OPERATOROS_HOA_VENDOR_VISIT_ACK_ENABLED = '1';
    browserEnv.OPERATOROS_CH_GROUP_MEETING_INTENT_ENABLED = '1';
    browserEnv.OPERATOROS_CH_GROUP_MEETING_INTENT_PILOT_TENANT_ID = browserEnv.OPERATOROS_CH_VOLUNTEER_INTEREST_PILOT_TENANT_ID;
  }
}

// Allocate per run only after proving the harness uses a disposable DB and
// the guarded local exact-host proxy. Test identities create this tenant;
// never arm an inherited tenant from a developer shell or hosted deploy.
if (suite === 'all' || suite === 'e2e') {
  const pilotTenant = randomUUID();
  browserEnv.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID = pilotTenant;
  // Exercise the customer status branch in the existing signed two-device
  // pickup case once, using only this freshly allocated disposable tenant.
  browserEnv.OPERATOROS_FOOD_REGISTER_CUSTOMER_STATUS_PILOT_ENABLED = '1';
  browserEnv.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID = pilotTenant;
  browserEnv.OPERATOROS_FOOD_EXACT_QUICK_PICK_VIEW_PROOF = '1';
}
if (suite === 'industry-offline-cash-proof') {
  browserEnv.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID = randomUUID();
}
mkdirSync(BUILD_ROOT, { recursive: true });

const runtimeEnv = {
  ...browserEnv,
  APP_ENV: 'production',
  NODE_ENV: 'production',
  INTERNAL_API_URL: 'http://localhost:5001',
  OPERATOROS_DETERMINISTIC_PROVIDER_MODE: '1',
  // This harness runs behind its own exact-host reverse proxy. Trusting that
  // bounded proxy keeps production IP-based abuse controls active while each
  // disposable browser identity retains its explicit test client address.
  TRUST_PROXY: '1',
  PORT: '5000',
  API_PORT: '5001',
};
let runtime;
let proxy;
let exitCode = 0;
const focusedOutCallPattern = process.env.PARITY_BROWSER_GREP?.trim();
const outcallCaseTitle = 'e2e/phase50-outcall-routes.spec.ts Phase 50 OutCall route application owner routes, verified-self test-adapter journey, history, and accessibility pass';
const runOutCallTestAdapter = ['all','e2e'].includes(suite) && (!focusedOutCallPattern || new RegExp(focusedOutCallPattern).test(outcallCaseTitle));
try {
  runtime = spawnLogged(process.execPath, ['scripts/start-unified-runtime.mjs'], {
    cwd: REPOSITORY_ROOT,
    env: runtimeEnv,
    logPath: join(BUILD_ROOT, nativeProof ? 'runtime-' + nativeProof.id + '.log' : 'runtime.log'),
    mirrorToParent: false,
  });
  await waitForHttp('http://127.0.0.1:5000/api/health', runtime, 180_000);
  proxy = spawnLogged(process.execPath, ['apps/web/e2e/production-host-proxy.mjs'], {
    cwd: REPOSITORY_ROOT,
    env: runtimeEnv,
    logPath: join(BUILD_ROOT, nativeProof ? 'exact-host-proxy-' + nativeProof.id + '.log' : 'exact-host-proxy.log'),
    mirrorToParent: false,
  });
  await waitForPort(proxyPort, '127.0.0.1', 30_000, proxy);
  if (suite === 'polish') {
    const result = await runCaptured(process.execPath, [playwrightCli, 'test', '--retries=0', 'e2e/module-clarity-polish.spec.ts', 'e2e/help-center.spec.ts', 'e2e/sso-v1.spec.ts', ...(grep ? ['--grep', grep] : [])], { cwd: webRoot, env: runtimeEnv });
    exitCode = result.status;
  }
  if (suite === 'industry-launchpad') {
    const launchCases = ['e2e/six-industry-launchpad-exact-host.spec.ts', 'e2e/church-producer-exact-host.spec.ts'];
    const proof = await runCaptured(process.execPath, [playwrightCli, 'test', '--retries=0', ...launchCases],
      { cwd: webRoot, env: runtimeEnv });
    exitCode = proof.status;
  }
  if (suite === 'business-readiness') {
    // A production-shaped runtime on a verified disposable DB. This suite
    // tests existing records/workflows and anonymous pricing navigation, not
    // checkout, providers, production access, or all-module completion.
    const cases = [
      'e2e/techdeck-resolution-workspace.spec.ts',
      'e2e/tradeflowkit-first-outcome.spec.ts',
      'e2e/pricing-selection.spec.ts',
    ];
    const proof = await runCaptured(process.execPath,
      [playwrightCli, 'test', '--retries=0', ...cases, ...(grep ? ['--grep', grep] : [])],
      { cwd: webRoot, env: runtimeEnv });
    exitCode = proof.status;
  }
  if (suite === 'industry-proofs') {
    // Run the capture-heavy signed workflows against their own fresh disposable
    // database. Do not weaken production authentication limits or send.
    const cases = [
      'e2e/food-pickup-allocation-exact-host.spec.ts',
      'e2e/permit-unit-price-exact-host.spec.ts',
      'e2e/pet-renewal-exact-host.spec.ts',
      'e2e/pet-renewal-balance-window.spec.ts',
      'e2e/pet-invoice-evidence-sources.spec.ts',
      'e2e/pet-migration-preview-exact-host.spec.ts',
      'e2e/church-campus-schedule.spec.ts',
      'e2e/church-resource-reservations.spec.ts',
      'e2e/church-overnight-resource.spec.ts',
      'e2e/church-small-group-release.spec.ts',
    ];
    if (runtimeEnv.OPERATOROS_HOA_ADVISORY_POLLS_ENABLED === '1') {
      cases.push('e2e/property-advisory-poll-exact-host.spec.ts');
    }
    if (runtimeEnv.OPERATOROS_HOA_PREVENTIVE_WORK_ORDER_ENABLED === '1') {
      cases.push('e2e/hoa-preventive-batch-exact-host.spec.ts');
    }
    if (runtimeEnv.OPERATOROS_HOA_GOVERNANCE_BUDGET_ENABLED === '1') {
      cases.push('e2e/hoa-governance-budget-exact-host.spec.ts');
    }
    const result = await runCaptured(process.execPath, [playwrightCli, 'test', '--retries=0', ...cases], {
      cwd: webRoot,
      env: runtimeEnv,
    });
    exitCode = result.status;
  }
  if (suite === 'food-reviewed-stop-register') {
    // Dedicated actual-clock signed manager/cashier proof. Not added to the
    // shared login-budget groups, and never uses a deployed hostname target.
    const result=await runCaptured(process.execPath,[playwrightCli,'test','--retries=0','e2e/food-reviewed-stop-register-exact-host.spec.ts'],{cwd:webRoot,env:runtimeEnv});
    exitCode=result.status;
  }
  if (suite === 'industry-offline-cash-proof') {
    // Separate disposable tenant, PostgreSQL fixture and no retries. A second
    // run uses a new database and tenant rather than the same pilot identity.
    const proof = await runCaptured(process.execPath, [playwrightCli, 'test', '--retries=0',
      'e2e/food-offline-sealed-sync-exact-host.spec.ts'], { cwd: webRoot, env: runtimeEnv });
    exitCode = proof.status;
  }
  if (suite === 'e2e' || suite === 'all') {
    const browserArgs = [
      'test',
      'e2e/john-portfolio.spec.ts',
      'e2e/lunch-break.spec.ts',
      'e2e/sso-v1.spec.ts',
      'e2e/techdeck-resolution-ingestion.spec.ts',
      'e2e/techdeck-resolution-workspace.spec.ts',
      'e2e/techdeck-resolution-documents.spec.ts',
      'e2e/parity-route-control.spec.ts',
      'e2e/tradeflowkit-first-outcome.spec.ts',
      'e2e/module-messenger-handoff-exact-host.spec.ts',
      'e2e/twilio-compliance.spec.ts',
      'e2e/callcommand-provider-callback-ingress.spec.ts',
      'e2e/callcommand-guided-setup.spec.ts',
      'e2e/callcommand-number-inventory-component.spec.ts',
      'e2e/callcommand-workspace-retry-component.spec.ts',
      'e2e/callcommand-live-history-component.spec.ts',
      'e2e/account-setup-overview-component.spec.ts',
      'e2e/workspace-access-ordering-component.spec.ts',
      'e2e/tradeflowkit-quote-followup.spec.ts',
      'e2e/tradeflowkit-followup-outcome.spec.ts',
      'e2e/outcall-readiness-component.spec.ts',
      'e2e/tradeflowkit-job-revenue-desk.spec.ts',
      'e2e/tradeflow-revenue-records.spec.ts',
      'e2e/faultline-mission-desk-component.spec.ts',
      'e2e/studyforge-learning-desk-component.spec.ts',
      // This test requires the isolated test-only provider adapter; it runs
      // once after the production-artifact runtime shuts down below.
      'e2e/pet-migration-review-component.spec.ts',
      'e2e/pet-invoice-evidence-sources.spec.ts',
      'e2e/pet-class-readiness-lifetime.spec.ts',
      'e2e/pet-care-followthrough.spec.ts',
      'e2e/pet-dispatch-reconciliation.spec.ts',
      'e2e/pet-class-closeout.spec.ts',
      'e2e/pet-series-cancellation.spec.ts',
      'e2e/pet-owner-class-attendance.spec.ts',
      'e2e/pet-owner-class-request.spec.ts',
      'e2e/pet-native-import.spec.ts',
      'e2e/pet-credit-review.spec.ts',
      'e2e/pet-training-followup.spec.ts',
      'e2e/pet-class-transfer.spec.ts',
      'e2e/pet-summary-revision.spec.ts',
      'e2e/pet-series-extension.spec.ts',
      'e2e/pet-worker-period.spec.ts',
      'e2e/pet-owner-timing-withdrawal.spec.ts',
      'e2e/pet-package-freeze-replacement.spec.ts',
      'e2e/pet-waitlist-transfer.spec.ts',
      'e2e/pet-class-readiness-release.spec.ts',
      'e2e/pet-intake-correction.spec.ts',
      'e2e/pet-daily-handoff.spec.ts',
      'e2e/pet-worker-absence.spec.ts',
      'e2e/pet-renewal-batch.spec.ts',
      'e2e/pet-day-move.spec.ts',
      'e2e/pet-readiness-visit-release.spec.ts',
      'e2e/pet-care-queue.spec.ts',
      'e2e/pet-training-outcome.spec.ts',
      'e2e/permit-deadline-assignment-receipt.spec.ts',
      'e2e/permit-exception-window-mobile.spec.ts',
      'e2e/consignment-bin-batch.spec.ts',
      'e2e/permit-intake-batch-mobile.spec.ts',
      'e2e/pet-new-visit-correction.spec.ts',
      'e2e/consignment-pickup-followup-batch.spec.ts',
      'e2e/permit-my-correction-work-mobile.spec.ts',
      'e2e/consignment-unpaid-hold-release.spec.ts',
      'e2e/permit-correction-review-work-mobile.spec.ts',
      'e2e/pet-multipet-booking.spec.ts',
      'e2e/consignment-camera-tag.spec.ts',
      'e2e/permit-crew-batch-dispatch-mobile.spec.ts',
      'e2e/consignment-drawer-count-basis.spec.ts',
      'e2e/permit-punch-worker-batch-mobile.spec.ts',
      'e2e/consignment-checkout-return-batch.spec.ts',
      'e2e/permit-punch-manager-batch-mobile.spec.ts',
      'e2e/pet-offer-rotation.spec.ts',
      'e2e/consignment-intake-resolution-cohort.spec.ts',
      'e2e/permit-my-subcontractor-work-mobile.spec.ts',
      'e2e/pet-prospect-intake.spec.ts',
      'e2e/consignment-future-terms-cohort.spec.ts',
      'e2e/permit-warranty-resolution-work-mobile.spec.ts',
      'e2e/pet-proactive-renewal.spec.ts',
      'e2e/consignment-pos-source-replacement.spec.ts',
      'e2e/permit-missing-reference-work-mobile.spec.ts',
      'e2e/pet-renewal-schedule-replacement.spec.ts',
      'e2e/consignor-self-withdrawal.spec.ts',
      'e2e/consignment-independent-payout-desk.spec.ts',
      'e2e/consignment-mixed-tag-desk.spec.ts',
      'e2e/pet-my-class-assignments.spec.ts',
      'e2e/consignment-empty-drawer-void.spec.ts',
      'e2e/permit-field-day.spec.ts',
      'e2e/food-shift-workboard.spec.ts',
      'e2e/consignment-day-desk.spec.ts',
      'e2e/pet-arrival-exception.spec.ts',
      'e2e/permit-actual-cost-group-mobile.spec.ts',
      'e2e/consignment-owned-bin-count.spec.ts',
      'e2e/church-small-groups.spec.ts',
      'e2e/consignment-owned-missing.spec.ts',
      'e2e/church-readiness-create-batch.spec.ts',
      'e2e/property-arc-desk.spec.ts',
      'e2e/property-arc-routing-round.spec.ts',
      'e2e/property-arc-decision-round.spec.ts',
      'e2e/consignment-handoff-tag.spec.ts',
      'e2e/food-register-postgres-browser.spec.ts',
      'e2e/consignment-unpaid-hold-batch.spec.ts',
      'e2e/consignment-resume-holds.spec.ts',
      'e2e/consignment-return-counter.spec.ts',
      'e2e/consignment-consignor-counter.spec.ts',
      'e2e/consignment-own-drawer-history.spec.ts',
      'e2e/property-preventive-program-component.spec.ts',
      'e2e/consignment-manual-floor-batch.spec.ts',
      'e2e/consignment-pos-reconciliation-worksheet.spec.ts',
      'e2e/consignment-return-custody-counter.spec.ts',
      'e2e/property-preventive-field-cohort-component.spec.ts',
      'e2e/pet-care-followup-visit.spec.ts',
      'e2e/consignment-location-correction.spec.ts',
      'e2e/permit-exception-followthrough-mobile.spec.ts',
      'e2e/property-board-completion-cohort-component.spec.ts',
      'e2e/property-arc-condition-desk.spec.ts',
      'e2e/consignment-receipt-copy.spec.ts',
      'e2e/permit-preinspection-planning-work-mobile.spec.ts',
      'e2e/consignment-receiving-location.spec.ts',
      'e2e/permit-turnover-setup-mobile.spec.ts',
      'e2e/consignment-manual-floor-release.spec.ts',
      'e2e/church-communication-drafts.spec.ts',
      'e2e/pet-worker-reassignment.spec.ts',
      'e2e/permit-my-warranty-service-mobile.spec.ts',
      'e2e/food-held-response-check.spec.ts',
      'e2e/consignment-intake-csv.spec.ts',
      'e2e/church-coverage-review.spec.ts',
      'e2e/permit-subcontractor-completion-review-desk.spec.ts',
      'e2e/consignment-private-intake-photo.spec.ts',
      'e2e/church-volunteer-self.spec.ts',
      'e2e/church-free-events.spec.ts',
      'e2e/consignment-received-catalog-correction.spec.ts',
      'e2e/church-volunteer-self-availability.spec.ts',
      'e2e/consignment-quarantine-placement-batch.spec.ts',
      'e2e/property-assessment-review-desk.spec.ts',
      'e2e/permit-intake-disposition.spec.ts',
      'e2e/property-ownership-desk.spec.ts',
      'e2e/property-asset-register.spec.ts',
      'e2e/property-vendor-directory.spec.ts',
      'e2e/property-vendor-fund-allocation.spec.ts',
      'e2e/property-arc-condition-plan.spec.ts',
      'e2e/property-resident-ack.spec.ts',
      'e2e/property-prepared-record-recall.spec.ts',
      'e2e/property-appeal-disposition.spec.ts',
      'e2e/property-reviewed-advisory-draft.spec.ts',
      'e2e/property-period-evidence-desk.spec.ts',
      'e2e/property-board-close-bundle.spec.ts',
      'e2e/industry-operations-component.spec.ts',
      'e2e/snapproof-template-guide-component.spec.ts',
      'e2e/workspace-quick-switch-component.spec.ts',
      'e2e/tradeflowkit-dispatch-day.spec.ts',
      'e2e/tradeflowkit-my-work.spec.ts',
      'e2e/torqueshed-garage-spread-component.spec.ts',
      'e2e/torqueshed-vehicle-ledger-component.spec.ts',
      'e2e/snapproof-offline-scope.spec.ts',
      'e2e/tradeflowkit-workday-component.spec.ts',
      'e2e/tradeflowkit-dispatch-desk.spec.ts',
      'e2e/tradeflowkit-reviewed-closeout.spec.ts',
      'e2e/workspace-taskbar-component.spec.ts',
      'e2e/tool-products.spec.ts',
      'e2e/pulsedesk-ticket-attachments-component.spec.ts',
      'e2e/deployops-native-workday.spec.ts',
      'e2e/studyforge-session-agenda.spec.ts',
      'e2e/faultline-debrief-workbench-component.spec.ts',
      'e2e/pulsedesk-resolution-review.spec.ts',
      'e2e/pulsedesk-assigned-decision.spec.ts',
      'e2e/pulsedesk-escalation-clearance.spec.ts',
      'e2e/studyforge-quiz-workbench-component.spec.ts',
      'e2e/pulsedesk-vendor-followthrough.spec.ts',
      'e2e/scriptops-revision-comparison.spec.ts',
      'e2e/studyforge-plan-workday-component.spec.ts',
      'e2e/techdeck-resume-followup.spec.ts',
      'e2e/ninjamation-phase36.spec.ts',
      'e2e/faultline-revision-desk-component.spec.ts',
      'e2e/pulsedesk-work-time.spec.ts',
      'e2e/pulsedesk-asset-location.spec.ts',
      'e2e/faultline-assignment-workday-component.spec.ts',
      'e2e/techdeck-native-worklog-focus.spec.ts',
      'e2e/studyforge-exam-workday-component.spec.ts',
      'e2e/pulsedesk-internal-handoff.spec.ts',
      'e2e/techdeck-native-followup-focus.spec.ts',
      'e2e/techdeck-native-runbook-focus.spec.ts',
      'e2e/pulsedesk-equipment-issue.spec.ts',
      'e2e/pulsedesk-linked-facility-intake.spec.ts',
      'e2e/pulsedesk-assignment-desk.spec.ts',
      'e2e/pulsedesk-knowledge-outcome.spec.ts',
      'e2e/studyforge-folder-workbench-component.spec.ts',
      'e2e/techdeck-native-dispatch-focus.spec.ts',
      'e2e/techdeck-resume-followup-handoff.spec.ts',
      'e2e/torqueshed-measurement-bay-component.spec.ts',
      'e2e/brandforge-offer-workbench-component.spec.ts',
      'e2e/brandforge-calendar-workbench-component.spec.ts',
      'e2e/studyforge-plan-planner-component.spec.ts',
      'e2e/snapproof-share-controls-component.spec.ts',
      'e2e/pulsedesk-supply-followthrough.spec.ts',
      'e2e/brandforge-task-workday-component.spec.ts',
      'e2e/brandforge-template-workbench-component.spec.ts',
      'e2e/torqueshed-diagnostic-closeout-component.spec.ts',
      'e2e/studyforge-recall-desk-component.spec.ts',
      'e2e/pulsedesk-knowledge-desk.spec.ts',
      'e2e/techdeck-priority-review.spec.ts',
      'e2e/studyforge-flashcard-focus-component.spec.ts',
      'e2e/snapproof-evidence-download.spec.ts',
      'e2e/techdeck-runbook-attempt.spec.ts',
      'e2e/brandforge-creative-handoff-component.spec.ts',
      'e2e/snapproofos-phase32.spec.ts',
      'e2e/tradeflowkit-field-start.spec.ts',
      'e2e/tradeflowkit-field-blocker.spec.ts',
      'e2e/torqueshed-build-workbench-component.spec.ts',
      'e2e/pulsedesk-facility-work.spec.ts',
      'e2e/brandforge-landing-draft-component.spec.ts',
      'e2e/outcall-personal-observation.spec.ts',
      'e2e/scriptops-local-file-check.spec.ts',
      'e2e/tradeflowkit-execution-handoff.spec.ts',
      'e2e/pulsedesk-call-intake-review.spec.ts',
      'e2e/torqueshed-phase49-routes.spec.ts',
      'e2e/tradeflowkit-exact-job-focus-component.spec.ts',
      'e2e/fieldnode-management-recovery-component.spec.ts',
      'e2e/fieldnode-native-entry-component.spec.ts',
      'e2e/tenant-workdesk-component.spec.ts',
      'e2e/account-quality-component.spec.ts',
      'e2e/operatoros-branding.spec.ts',
      'e2e/operational-search-ordering-component.spec.ts',
      'e2e/cross-module-data-fabric-phase38.spec.ts',
      'e2e/torqueshed-phase28.spec.ts',
      'e2e/torqueshed-credit-readiness-component.spec.ts',
      'e2e/ninja-pool-hall-phase30.spec.ts',
      'e2e/brandforgeos-phase31.spec.ts',
      'e2e/phase39-accessibility-performance.spec.ts',
      'e2e/snapproof-header-layout.spec.ts',
      'e2e/pulsedesk-first-paint-component.spec.ts',
      'e2e/audience-lanes.spec.ts',
      'e2e/pricing-selection.spec.ts',
      'e2e/billing-read-truth.spec.ts',
      'e2e/v2-sandbox-checkout-lifetime.spec.ts',
      'e2e/v2-owner-test-checkout-component.spec.ts',
      'e2e/auth-tenant-lifetimes.spec.ts',
      'e2e/food-register-exact-host.spec.ts',
      'e2e/food-combo-menu.spec.ts',
      'e2e/food-receipt-history.spec.ts',
      'e2e/food-drawer-opening-component.spec.ts',
      'e2e/food-discount-exact-receipt.spec.ts',
      'e2e/food-discount-request.spec.ts',
      'e2e/food-menu-confirmation.spec.ts',
      'e2e/food-kitchen-reconnect.spec.ts',
      'e2e/food-kitchen-expo.spec.ts',
      'e2e/food-paid-extra-waste.spec.ts',
      'e2e/food-held-correction.spec.ts',
      'e2e/food-shift-journal.spec.ts',
      'e2e/food-native-stock-adjustment.spec.ts',
      'e2e/food-pickup-staff-queue.spec.ts',
      'e2e/food-stop-receipt-contribution.spec.ts',
      'e2e/food-partial-cash-queue.spec.ts',
      'e2e/food-stop-register-ledger-component.spec.ts',
      'e2e/food-station-close-csv.spec.ts',
      'e2e/consignment-checkout-exact-host.spec.ts',
      'e2e/consignment-stock-page-recovery.spec.ts',
      'e2e/consignment-return-quarantine.spec.ts',
      'e2e/consignment-quarantine-batch.spec.ts',
      'e2e/consignment-split-cohort.spec.ts',
      'e2e/consignment-override-review.spec.ts',
      'e2e/consignment-owned-tag-desk.spec.ts',
      'e2e/consignment-owned-movement-batch.spec.ts',
      'e2e/consignment-owned-tag-batch.spec.ts',
      'e2e/consignment-pickup-tag.spec.ts',
      'e2e/consignment-pickup-batch.spec.ts',
      'e2e/consignment-drawer-recount.spec.ts',
      'e2e/consignment-drawer-denominations.spec.ts',
      'e2e/consignment-period-journal-component.spec.ts',
      'e2e/consignment-pos-sale-batch.spec.ts',
      'e2e/consignment-mapped-pos-batch.spec.ts',
      'e2e/consignment-tender-ledger.spec.ts',
      'e2e/consignment-daily-drawer-review.spec.ts',
      'e2e/consignment-credit-reconciliation.spec.ts',
      'e2e/consignment-cycle-count-bin-phone.spec.ts',
      'e2e/consignment-markdown-batch.spec.ts',
      'e2e/consignment-due-markdown-batch.spec.ts',
      'e2e/consignment-store-credit.spec.ts',
      'e2e/consignment-document-scope.spec.ts',
      'e2e/consignment-stock-cohort-drill.spec.ts',
      'e2e/church-volunteer-exact-host.spec.ts',
      'e2e/church-volunteer-private-calendar.spec.ts',
      'e2e/church-my-work.spec.ts',
      'e2e/church-volunteer-substitution-offer-phone.spec.ts',
      'e2e/church-group-calendar-exact-host.spec.ts',
      'e2e/church-campus-batch.spec.ts',
      'e2e/church-group-availability.spec.ts',
      'e2e/church-group-schedule-change.spec.ts',
      'e2e/church-no-show.spec.ts',
      'e2e/church-coverage-shortlist.spec.ts',
      'e2e/church-coverage-reconciliation.spec.ts',
      'e2e/church-qualification-renewal.spec.ts',
      'e2e/church-qualification-gap-offer.spec.ts',
      'e2e/church-readiness-filters.spec.ts',
      'e2e/church-blocker-work.spec.ts',
      'e2e/church-readiness-batch-assignment.spec.ts',
      'e2e/church-my-readiness-tasks.spec.ts',
      'e2e/church-blocker-handoff.spec.ts',
      'e2e/church-resource-turnover.spec.ts',
      'e2e/church-resource-series.spec.ts',
      'e2e/church-room-reconciliation.spec.ts',
      'e2e/church-campus-schedule.spec.ts',
      'e2e/church-cue-batch.spec.ts',
      'e2e/church-cross-campus-duration.spec.ts',
      'e2e/permit-crew-daily-agenda.spec.ts',
      'e2e/permit-work-order-return.spec.ts',
      'e2e/church-newcomer-intake.spec.ts',
      'e2e/church-newcomer-optout.spec.ts',
      'e2e/church-newcomer-workload.spec.ts',
      'e2e/church-adult-service-door.spec.ts',
      'e2e/church-staffing-closeout-followup.spec.ts',
      'e2e/church-after-service-due.spec.ts',
      'e2e/church-staffing-followup-return.spec.ts',
      'e2e/church-volunteer-role-brief.spec.ts',
      'e2e/church-producer-monitor-phone.spec.ts',
      'e2e/church-producer-plan.spec.ts',
      'e2e/church-producer-control.spec.ts',
      'e2e/church-producer-resources.spec.ts',
      'e2e/church-free-event-capacity-exact-host.spec.ts',
      'e2e/church-free-event-household.spec.ts',
      'e2e/church-event-capacity-reduction.spec.ts',
      'e2e/church-free-event-companion-count.spec.ts',
      'e2e/church-free-event-readiness.spec.ts',
      'e2e/church-free-event-opening-reserve.spec.ts',
      'e2e/church-roster-capability-refresh.spec.ts',
      'e2e/church-declined-role-shortcut.spec.ts',
      'e2e/church-giving-count-check.spec.ts',
      'e2e/permit-capability-refresh.spec.ts',
      'e2e/permit-closeout-readiness.spec.ts',
      'e2e/permit-closeout-verified-zip.spec.ts',
      'e2e/permit-warranty-callback-resolution-exact-host.spec.ts',
      'e2e/permit-callback-triage.spec.ts',
      'e2e/property-preventive-work-order.spec.ts',
      'e2e/property-preventive-maintenance.spec.ts',
      'e2e/property-bank-reference-preview.spec.ts',
      'e2e/property-board-followthrough-desk.spec.ts',
      'e2e/property-board-return-cohort-component.spec.ts',
      'e2e/property-board-correction-cohort-component.spec.ts',
      'e2e/property-policy-preparation-start-component.spec.ts',
      'e2e/property-advisory-follow-up-component.spec.ts',
      'e2e/food-catering-prep-lane.spec.ts',
      'e2e/food-catering-handoff-batch.spec.ts',
      'e2e/church-free-event-attendance-correction.spec.ts',
      'e2e/permit-equipment-warranty-date-review-mobile.spec.ts',
      'e2e/permit-equipment-expiry-workbench.spec.ts',
      'e2e/permit-warranty-clock-mobile.spec.ts',
      'e2e/permit-warranty-clock-callback-mobile.spec.ts',
      'e2e/permit-inspection-corrections-mobile.spec.ts',
      'e2e/permit-punch-walkthrough-mobile.spec.ts',
      'e2e/permit-punch-walkthrough-assignment-mobile.spec.ts',
      'e2e/permit-punch-batch-mobile.spec.ts',
      'e2e/permit-punch-agenda-mobile.spec.ts',
      'e2e/property-issue-cure-desk.spec.ts',
      'e2e/pet-elapsed-offer-shortcut.spec.ts',
      'e2e/pet-time-preview-scope.spec.ts',
      'e2e/pet-room-over-capacity.spec.ts',
      'e2e/pet-room-reschedule-compare.spec.ts',
      'e2e/pet-booking-exact-receipt.spec.ts',
      'e2e/pet-new-visit-closure.spec.ts',
      'e2e/scriptops-reviewed-catalog-component.spec.ts',
      'e2e/scriptops-runbook-receipt.spec.ts',
      'e2e/pet-visit-contact-visibility.spec.ts',
      'e2e/pet-owner-homework-v134.spec.ts',
      'e2e/pet-eligibility-exact-window.spec.ts',
      'e2e/food-upcoming-menu-review-shortcut.spec.ts',
      'e2e/food-register-availability-find.spec.ts',
      'e2e/food-pilot-landing.spec.ts',
      'e2e/food-repeat-quick-pick.spec.ts',
      'e2e/food-close-held-recheck.spec.ts',
      'e2e/food-held-ticket-lookup.spec.ts',
      'e2e/food-stock-count-run.spec.ts',
      'e2e/food-modifier-recipe.spec.ts',
      'e2e/food-prep-ingredient-plan.spec.ts',
      'e2e/food-catering-menu-draft.spec.ts',
      'e2e/food-catering-prep-batch.spec.ts',
      'e2e/food-stock-exceptions.spec.ts',
      'e2e/food-reorder-exact-receipt.spec.ts',
      'e2e/food-reorder-physical-delivery.spec.ts',
      'e2e/food-cash-movement-recovery.spec.ts',
      'e2e/food-cash-result-exact.spec.ts',
      'e2e/food-pickup-slot-refresh.spec.ts',
      'e2e/permit-work-order-withdrawal.spec.ts',
      'e2e/property-maintenance-handoff-desk.spec.ts',
      'e2e/hoa-native-vendor-closeout.spec.ts',
      'e2e/hoa-internal-maintenance.spec.ts',
      'e2e/hoa-internal-maintenance-batch.spec.ts',
      'e2e/hoa-internal-maintenance-acceptance-batch.spec.ts',
      'e2e/property-preventive-exceptions-desk.spec.ts',
      'e2e/property-policy-records-desk.spec.ts',
      'e2e/food-handoff-summary.spec.ts',
      'e2e/food-void-review-recovery.spec.ts',
      'e2e/permit-warranty-handback.spec.ts',
      'e2e/permit-warranty-same-asset.spec.ts',
      'e2e/permit-warranty-duplicate-receipt.spec.ts',
      'e2e/permit-crew-completion-handoff.spec.ts',
      'e2e/permit-reviewed-milestone-completion.spec.ts',
      'e2e/permit-crew-native-completion.spec.ts',
      'e2e/permit-personal-crew-work-mobile.spec.ts',
      'e2e/permit-crew-review-work-mobile.spec.ts',
      'e2e/permit-crew-predecessor-receipt.spec.ts',
      'e2e/permit-cross-job-crew-agenda.spec.ts',
      'e2e/permit-resource-schedule-component.spec.ts',
      'e2e/permit-trade-bids-mobile.spec.ts',
      'e2e/permit-homeowner-viewed-receipt.spec.ts',
      'e2e/permit-estimate-revision-compare.spec.ts',
      'e2e/permit-estimate-proposal-document.spec.ts',
      'e2e/permit-change-proposal-preview.spec.ts',
      'e2e/permit-approved-crew-impact.spec.ts',
      'e2e/permit-approved-turnover-target.spec.ts',
      'e2e/permit-milestone-billing-preview.spec.ts',
      'e2e/permit-recorded-visit-focus.spec.ts',
      'e2e/permit-inspection-windows.spec.ts',
      'e2e/consignment-physical-handback.spec.ts',
      'e2e/consignment-withdraw-to-pickup-bin.spec.ts',
      'e2e/property-private-exact-host.spec.ts',
      'e2e/property-private-cases.spec.ts',
      'e2e/permit-submission-exact-host.spec.ts',
      'e2e/permit-submission-filing-receipt.spec.ts',
      'e2e/permit-jurisdiction-template-source-review.spec.ts',
      'e2e/permit-jurisdiction-batch-mobile.spec.ts',
      'e2e/permit-jurisdiction-ready-batch-mobile.spec.ts',
      'e2e/permit-preinspection-plan-mobile.spec.ts',
      'e2e/permit-preinspection-daily-review-mobile.spec.ts',
      'e2e/permit-preinspection-corrected-mobile.spec.ts',
      'e2e/property-vendor-exact-host.spec.ts',
      'e2e/property-vendor-offers-desk.spec.ts',
      'e2e/property-vendor-closeout-desk.spec.ts',
      'e2e/property-vendor-visit-pilot.spec.ts',
      'e2e/property-vendor-visit-ack.spec.ts',
      'e2e/property-vendor-proof-readback.spec.ts',
      'e2e/food-offline-journal.spec.ts',
      'e2e/food-offline-receipt-recovery.spec.ts',
      'e2e/food-offline-shell.spec.ts',
      'e2e/food-pickup-display-component.spec.ts',
      'e2e/food-pickup-disposition-recovery.spec.ts',
    ];
    // The exact release gate requires first-attempt evidence. A diagnostic
    // retry belongs in a focused follow-up, not the already-red full run.
    if (suite === 'all') browserArgs.push('--retries=0', '--fail-on-flaky-tests');
    const focusedPattern = process.env.PARITY_BROWSER_GREP?.trim();
    if (focusedPattern) browserArgs.push('--grep', focusedPattern);
    const requireFullBrowserAudit = suite === 'all' && !focusedPattern;
    const auditPath = join(BUILD_ROOT, 'playwright-skip-audit.json');
    if (requireFullBrowserAudit) rmSync(auditPath, { force: true });
    const browserResult = await runCaptured(process.execPath, [playwrightCli, ...browserArgs], {
      cwd: webRoot,
      env: { ...runtimeEnv, OPERATOROS_FULL_BROWSER_GATE: requireFullBrowserAudit ? '1' : '0' },
    });
    exitCode = browserResult.status;
    if (focusedPattern && runOutCallTestAdapter && exitCode !== 0 &&
      /No tests found/u.test(browserResult.stdout + browserResult.stderr) && !/\d+ failed/u.test(browserResult.stdout + browserResult.stderr)) {
      // The requested test belongs exclusively to the isolated adapter lane.
      exitCode = 0;
    }
    if (requireFullBrowserAudit && exitCode === 0) {
      const audit = JSON.parse(readFileSync(auditPath, 'utf8'));
      const selected = audit.primary?.selected;
      if (audit.schemaVersion !== 1 || !Array.isArray(audit.skipped) || audit.skipped.length !== 0
        || !Number.isSafeInteger(selected) || selected < 1 || audit.primary.firstPass !== selected) {
        throw new Error('Required full browser run has no clean first-pass inventory');
      }
    }
    if (suite === 'all' && !focusedPattern && exitCode === 0) {
      // Exercise these cases from the large component-fixture files without
      // treating mocked receipts as signed host evidence or replacing artifacts
      // from the exact-host suite.
      const receiptCases = [
        'pet manager approves an exact-cent internal invoice and downloads only billing details',
        '390px Pet visit invoice waits for the exact draft receipt',
        '390px Pet visit invoice waits for the exact approved receipt',
        'manager receives a distinct batch, rejects duplicate input, and opens one immutable intake receipt on a phone',
        'manager releases two exact matched intake items on phone and checks original lost receipt without repeating write',
        'manager closes a past month and downloads its fixed statement, not the current payable',
        'manager reviewed checkout uses net line prices, explicit tax, and reopens a mobile receipt',
        'manager receives shop-owned property and reopens its separate receipt on a phone',
        'manager scans complete signed location cohort and seals a misplaced tag on phone',
        'manager associates existing negative POS row and retains file reconciliation on phone',
        'manager prepares minimum payout review and an independent bookkeeper unlocks exact external recording on phone',
        'manager exports exact reconciled stock sources from phone',
        'manager verifies the exact dated pickup work-list receipt on a phone (wrong-reviewed-day)',
        'pet manager time off shows incomplete private evidence without breaking the rest of the desk',
        'pet issuer and booking desk reflect one credit across reservation, completed attendance and reload',
        'pet progress can go on an owner report only after an explicit share choice',
        'pet owner report downloads pinned approved practice without staff notes',
        'pet assigned care checklist is timestamped and only explicitly shared observations export',
        'Pet signed worker cannot download cached owner report or handout after exact visit access or revision changes',
        'mobile workday opens exact native completion and training panels without discarding another draft or showing other worker assignments',
        'mobile manager handles actual access blocker from workday, then opens exact native scheduling form without changing appointment',
        'mobile assigned worker records actual arrival directly in workday through the native visit transition',
        'mobile worker finishes observed activity then opens actual completion without submitting or discarding report',
        'mobile manager handles current dispatch directly from workday then opens exact reassigned appointment',
        'mobile manager repeats exact completed service without copying private notes, resources or old package',
        'mobile manager starts intake from exact selected pet and adds household sibling without copying contact',
        'Pet manager checks exact room capacity while moving a visit without reserving on a phone',
        'Pet front desk shifts exact same-day appointment and saves only reviewed native time on a phone',
        'mobile front desk books from exact current pet profile without re-entering identity or copying private care',
        'mobile manager opens exact appointment no-send reminder review from agenda',
        'mobile manager reserves and waitlists exact selected pet from current household profile',
        'mobile manager schedules standalone zoned group class and records actual drop-in through native workflow',
        'mobile manager starts exact verified staff request directly from current appointment',
        'phone register removes a held item only after the exact release receipt (wrong item)',
        'phone register removes a held item only after the exact release receipt (matching)',
      ];
      const receiptReportPath = join(BUILD_ROOT, 'receipt-component-results.json');
      rmSync(receiptReportPath, { force: true });
      const receiptProof = await runCaptured(process.execPath, [playwrightCli, 'test', '--retries=0',
        '--output=test-results/receipt-components', '--reporter=line,json',
        '--grep', '(?:' + receiptCases.map(title => title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$',
        'e2e/pet-service-workflows.spec.ts', 'e2e/consignment-stock-tag.spec.ts'], {
        cwd: webRoot, env: { ...runtimeEnv, PLAYWRIGHT_JSON_OUTPUT_FILE: receiptReportPath },
      });
      exitCode = receiptProof.status;
      if (exitCode === 0) {
        const report = JSON.parse(readFileSync(receiptReportPath, 'utf8'));
        const specs = (report.suites ?? []).flatMap(function collect(suite) {
          return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(collect)];
        });
        if (specs.length !== receiptCases.length || !receiptCases.every((title) => {
          const matches = specs.filter(spec => spec.title === title);
          const [test] = matches[0]?.tests ?? [];
          return matches.length === 1 && matches[0].tests.length === 1 && test?.status === 'expected'
            && test.results.length === 1 && test.results[0].status === 'passed';
        })) throw new Error('Required receipt component cases did not each run and pass exactly once');
      }
    }
  }
  if (nativeProof) {
    const cases = nativeProof.cases.map(({ file }) => 'e2e/' + file);
    const proof = await runCaptured(process.execPath, [playwrightCli, 'test', '--retries=0',
      '--output=test-results/native-' + nativeProof.id, '--reporter=line,./e2e/industry-native-proof-reporter.ts', '--grep', nativeProof.grep, ...cases],
      { cwd: webRoot, env: { ...runtimeEnv, OPERATOROS_NATIVE_PROOF_GROUP: nativeProof.id } });
    exitCode = proof.status;
  }
  if (suite === 'visual' || (suite === 'all' && exitCode === 0)) {
    const visualArgs = ['test', '--config', 'playwright.visual.config.ts'];
    // Explicit regeneration must capture current copy even when a small text
    // change falls below the normal full-page comparison tolerance.
    if (process.env.PARITY_UPDATE_SNAPSHOTS === '1') visualArgs.push('--update-snapshots=all');
    const visualResult = await runCaptured(process.execPath, [playwrightCli, ...visualArgs], {
      cwd: webRoot,
      env: runtimeEnv,
    });
    if (exitCode === 0) exitCode = visualResult.status;
  }
} finally {
  // Try both owned children even if one cannot be reaped. Treat cleanup
  // failure separately from the browser result so a passing suite cannot
  // look green while the disposable proxy/runtime remains occupied.
  const cleanup = await Promise.allSettled([stopChild(proxy), stopChild(runtime)]);
  const failed = cleanup.filter(result => result.status === 'rejected');
  if (failed.length > 0) {
    for (const result of failed) console.error(result.reason instanceof Error ? result.reason.message : String(result.reason));
    if (exitCode === 0) exitCode = 1;
  }
}
// OutCall's self-verification fixture deliberately refuses the synthetic
// adapter under production APP_ENV or NODE_ENV. Keep that guard intact and
// run the mandatory unchanged exact-host case once in the separate disposable
// test API runtime. Never enable it in the production-artifact process.
if (runOutCallTestAdapter && exitCode === 0) {
  const outcallAuditPath = join(BUILD_ROOT, 'playwright-outcall-test-adapter-audit.json');
  rmSync(outcallAuditPath, { force: true });
  const result = await runCaptured(process.execPath, ['scripts/phase50-business-operations-browser.mjs'], {
    cwd: REPOSITORY_ROOT,
    env: { ...browserEnv, PHASE50_BROWSER_SPEC: 'outcall', PHASE50_SKIP_BUILD: '1',
      OPERATOROS_BROWSER_AUDIT_LANE: 'outcall-test-adapter', OPERATOROS_FULL_BROWSER_GATE: '1' },
  });
  exitCode = result.status;
  if (exitCode === 0) {
    const outcallAudit = JSON.parse(readFileSync(outcallAuditPath, 'utf8'));
    if (outcallAudit.schemaVersion !== 1 || !Array.isArray(outcallAudit.skipped) || outcallAudit.skipped.length !== 0 ||
        outcallAudit.primary?.selected !== 1 || outcallAudit.primary?.firstPass !== 1) {
      throw new Error('Required isolated OutCall browser case did not pass exactly once');
    }
    if (suite === 'all' && !focusedOutCallPattern) {
      const auditPath = join(BUILD_ROOT, 'playwright-skip-audit.json');
      const production = JSON.parse(readFileSync(auditPath, 'utf8'));
      if (production.schemaVersion !== 1 || !Array.isArray(production.skipped) || production.skipped.length !== 0 ||
          !Number.isSafeInteger(production.primary?.selected) || production.primary.selected < 1 ||
          production.primary.selected !== production.primary.firstPass) throw new Error('Production browser inventory is incomplete');
      writeFileSync(join(BUILD_ROOT, 'playwright-production-skip-audit.json'), JSON.stringify(production, null, 2)+'\n');
      // Preserve the exact primary total while explicitly identifying the
      // different runtime boundaries and separate original audit records.
      writeFileSync(auditPath, JSON.stringify({...production, primary:{
        selected:production.primary.selected+1, firstPass:production.primary.firstPass+1},
        partitions:{production:production.primary,outcallTestAdapter:outcallAudit.primary}}, null, 2)+'\n');
    }
  }
}
// Restart the exact runtime after the ordinary suite, but also use a fresh
// database per native group: the real limiter is persisted, not in memory.
if (suite === 'all' && exitCode === 0 && !process.env.PARITY_BROWSER_GREP?.trim()) {
  const proofCode = await runNativeProofs(browserEnv);
  if (exitCode === 0) exitCode = proofCode;
}
process.exitCode = exitCode;
