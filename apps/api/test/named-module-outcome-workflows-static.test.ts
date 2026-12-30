import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewedScriptIdentity } from '../../web/src/lib/scriptops-reviewed-download.ts';
import { isLiveProviderCall } from '../../web/src/components/module-shells/callcommand-live-history.ts';
import { buildBrandSvgConcept } from '../../web/src/components/module-shells/BrandSvgConceptExporter.tsx';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('outcome handoffs preview, confirm, recover the accepted run, and return safe deep links', () => {
  const component = read('apps/web/src/components/module-shells/OutcomeWorkflowAction.tsx');
  const auth = read('apps/web/src/lib/auth.ts');

  assert.match(auth, /startDataFabricWorkflow:[\s\S]*\$\{dataFabricApiBase\(tenantId\)\}\/workflows\/\$\{encodeURIComponent\(workflowKey\)\}/);
  assert.match(auth, /dataFabricWorkflowReadiness:[\s\S]*\$\{dataFabricApiBase\(tenantId\)\}\/workflows\/\$\{encodeURIComponent\(workflowKey\)\}\/readiness/);
  assert.match(component, /sharedPlatformApi\.dataFabricWorkflowReadiness/);
  assert.match(component, /disabled=\{disabled \|\| accessCheck\.status !== 'ready'\}/);
  assert.match(component, /Open My Apps/);
  assert.match(component, /contributor or manager access/i);
  assert.match(component, /This will create:/);
  assert.match(component, /type="checkbox"/);
  assert.match(component, /Confirm and create/);
  assert.match(component, /sessionStorage\.getItem/);
  assert.match(component, /sessionStorage\.setItem/);
  assert.match(component, /sourceVersion/);
  assert.match(auth, /expectedSourceVersion: string \| number/);
  assert.match(component, /expectedSourceVersion: sourceVersion/);
  assert.match(component, /FABRIC_SOURCE_VERSION_CHANGED/);
  assert.match(component, /Refresh it, review the latest details, and confirm again/);
  assert.match(component, /delivery_error_code/);
  assert.match(component, /deliveryErrorCode/);
  assert.match(component, /idempotencyScope/);
  assert.match(component, /sourceModuleSlug/);
  assert.match(component, /sharedPlatformApi\.dataFabricRun/);
  assert.match(component, /destination_deep_link/);
  assert.match(component, /safeDeepLink/);
  assert.doesNotMatch(component, /replayDataFabricInbox/);
  assert.doesNotMatch(component, /completed_call_to_|diagnosis_to_faultlinelab/);
});

test('CallCommand simulations cannot create production connected-workflow records', () => {
  const callCommand = read('apps/web/src/components/module-shells/CallCommandCommercialWorkspace.tsx');

  // The legacy fabric path still needs actual analysis; the separate operator
  // review path cannot masquerade as analysis or reuse a completed handoff.
  assert.match(callCommand, /handoffReady = Boolean\(callId && completed && analyzed && canWrite && realCall && !manualHandoffSaved\)/);
  assert.match(callCommand, /manualHandoffSaved=rows\(detail\?\.actions\)\.some\(action=>action\.safeResult\?\.operatorReviewedNativeIntake===true\)/);
  assert.match(callCommand, /\{detail && call && realCall && \(/);
  assert.match(callCommand, /canWrite&&call\.direction==='inbound'&&hasRecordedCarrierTerminal\(call\)&&call\.providerOutcome==='completed'&&\(!analyzed\|\|rows\(detail\.actions\)\.some\(action=>action\.safeResult\?\.operatorReviewedNativeIntake===true\)\)&&<CallCommandManualNativeIntake/);
  const manual = read('apps/api/src/routes/callcommand-manual-intake-routes.ts');
  assert.match(manual, /preHandler:\[requireTenantMember,requireTenantModuleAccess\(slug\),requireTenantModuleWriteAccess\]/);
  assert.match(manual, /c\.tenant_id=\$\{a\.tenantId\} AND c\.id=\$\{callId\} AND c\.provider='twilio' AND c\.direction='inbound'/);
  assert.match(manual, /e\.source='twilio' AND e\.provider_event_id=c\.provider_call_sid\|\|':incoming' AND e\.status='processed'/);
  assert.match(manual, /evidence\.signed_incoming===true&&evidence\.open_admission===false&&evidence\.current_line===true&&!!evidence\.terminal_reconciled_at&&evidence\.provider_outcome==='completed'/);
  assert.match(manual, /!evidence\.analyzed_at&&evidence\.existing_work===false/);
  assert.match(manual, /!current\.eligible\|\|current\.sourceVersion!==input\.sourceVersion\|\|current\.destination!==input\.destination\|\|current\.routeDigest!==input\.routeDigest/);
  assert.doesNotMatch(manual, /SET analyzed_at|enqueueOutboxMessage|enqueueOutboundWebhook|processCall\(/);
  assert.match(callCommand, /Complete and analyze a verified live call/);
  assert.match(callCommand, /const realCall = isLiveProviderCall\(call\)/);
  // Commercial history includes verified real inbound and consent-gated native
  // outbound calls, while MSP linkage is deliberately inbound-only.
  const incoming = {provider:'twilio',direction:'inbound',providerCallSid:'CA-synthetic'};
  assert.equal(isLiveProviderCall(incoming), true);
  assert.equal(isLiveProviderCall({...incoming,direction:'outbound'}), true);
  for (const invalid of [null, {...incoming, provider:'simulation'}, {...incoming,direction:'simulation'},
    {...incoming,providerCallSid:null}, {...incoming,providerCallSid:'  '}, {...incoming,providerCallSid:123}])
    assert.equal(Boolean(isLiveProviderCall(invalid)), false);
  const msp = read('apps/api/src/routes/callcommand-msp-routes.ts');
  assert.match(msp, /c\.provider='twilio' AND c\.direction='inbound' AND NULLIF\(btrim\(c\.provider_call_sid\),''\) IS NOT NULL AND x\.provider_call_id=c\.provider_call_sid/);
  assert.doesNotMatch(callCommand, /productSimulate|button-callcommand-place-test-call/);
  assert.match(callCommand, /operationsOnlyApproved: true/);
  assert.match(callCommand, /contains no patient or clinical data/);
});

test('BrandForge creates local visual files and saves a validated PNG logo', () => {
  const brand = read('apps/web/src/components/module-shells/BrandForgeWorkspace.tsx');
  const exporter = read('apps/web/src/components/module-shells/BrandSvgConceptExporter.tsx');

  assert.match(brand, /brandforgeos\.campaign_to_launchkit/);
  assert.match(brand, /sourceVersion=\{campaign\.version\}/);
  assert.match(brand, /One Deploy Ops campaign kit/);
  assert.match(brand, /does not publish ads, send messages, buy media, or deploy a website/);
  assert.match(exporter, /image\/svg\+xml/);
  assert.match(exporter, /canvas\.toBlob/);
  assert.match(exporter, /Save wordmark as brand logo/);
  assert.match(exporter, /Save monogram as brand logo/);
  assert.match(brand, /moduleShellApi\.brandforgeos\.saveLogo/);
  assert.match(exporter, /file handoff; BrandForgeOS does not log in to or create a design inside either service/);
  assert.match(exporter, /passed the required format and safety checks/);
  assert.doesNotMatch(exporter, /serve it after the file passes its security scan/);
});

test('SVG concepts escape saved names and use saved brand colors', () => {
  const svg = buildBrandSvgConcept({
    id: '00000000-0000-4000-8000-000000000001',
    name: 'North <script>alert(1)</script> Star',
    description: null,
    primaryColor: '#123456',
    secondaryColor: '#654321',
    accentColor: '#abcdef',
    headingFont: 'Inter',
    bodyFont: null,
    voiceTone: null,
    guidelines: null,
    logoAttachmentId: null,
    assetSummary: [],
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }, 'wordmark');
  assert.match(svg, /#123456/);
  assert.match(svg, /#654321/);
  assert.match(svg, /#abcdef/);
  assert.match(svg, /North &lt;script&gt;alert\(1\)&lt;\/script&gt; Star/);
  assert.doesNotMatch(svg, /<script>/);
});

test('Script Ops and SnapProof expose only qualified, non-executing handoffs', () => {
  const scripts = read('apps/web/src/components/module-shells/NinjamationShell.tsx');
  const snap = read('apps/web/src/components/module-shells/SnapProofFieldWorkspace.tsx');

  const guardedHandoff = /reviewedScriptIdentity\(detail\.script\)\s*&&\s*\(\s*<div[^>]*>\s*<ScriptOpsRunbookReceipt\s+key=\{detail\.script\.id\s*\+\s*":"\s*\+\s*detail\.script\.currentVersionNumber\}\s+edition=\{reviewedScriptIdentity\(detail\.script\)!\}\s*\/>\s*<OutcomeWorkflowAction\s+workflowKey="ninjamation\.script_to_techdeck"([\s\S]*?)\/>\s*<\/div>\s*\)\}/.exec(scripts);
  assert.ok(guardedHandoff, 'Exact receipt and runbook handoff both require the approved current script edition');
  assert.equal([...scripts.matchAll(/<ScriptOpsRunbookReceipt\b/g)].length, 1);
  assert.equal([...scripts.matchAll(/workflowKey="ninjamation\.script_to_techdeck"/g)].length, 1);
  assert.match(guardedHandoff[1], /aggregateId=\{detail\.script\.id\}/);
  assert.match(guardedHandoff[1], /sourceVersion=\{detail\.script\.currentVersionNumber\s*\?\?\s*detail\.script\.version\}/);
  assert.match(guardedHandoff[1], /disabled=\{!canWrite\}/);
  const approved = { id: 'script-a', status: 'approved', syncState: 'active', currentVersionNumber: 1, contentSha256: 'a'.repeat(64) };
  assert.equal(reviewedScriptIdentity(approved)?.id, approved.id);
  assert.equal(reviewedScriptIdentity({ ...approved, status: 'pending' }), null);
  assert.equal(reviewedScriptIdentity({ ...approved, syncState: 'retired' }), null);
  assert.equal(reviewedScriptIdentity({ ...approved, currentVersionNumber: 0 }), null);
  assert.equal(reviewedScriptIdentity({ ...approved, contentSha256: '' }), null);
  assert.match(scripts, /One draft TechDeck runbook/);
  assert.match(scripts, /does not execute the script, change an endpoint, or approve the runbook/);

  assert.match(snap, /sourceContext\.sourceModule === 'tradeflowkit'/);
  assert.match(snap, /exports\.filter\(\(exported\)\s*=>\s*exported\.caseId\s*===\s*job\?\.id\s*&&\s*exactExportReceipt\(exported,\s*item\.id,\s*exported\.format\)\)/);
  assert.match(snap, /row\.reportId\s*===\s*reportId/);
  assert.match(snap, /const hasVerifiedPdf\s*=\s*verifiedExports\.some\(exported\s*=>\s*exported\.format\s*===\s*'pdf'\)/);
  assert.match(snap, /if \(!hasVerifiedPdf\)[\s\S]{0,1300}snapproof\.approved_report_to_tradeflowkit/);
  assert.match(snap, /snapproof\.approved_report_to_tradeflowkit/);
  assert.match(snap, /payload=\{\{ tradeFlowJobId \}\}/);
  assert.match(snap, /available only when the field job originated from a TradeFlowKit job/);
  assert.match(snap, /does not send it to the customer, issue an invoice, collect payment, or change job status/);
});

test('StudyForge and Deploy Ops dashboards lead with their next completed deliverable', () => {
  const study = read('apps/web/src/components/module-shells/StudyForgeCompleteWorkspace.tsx');
  const deploy = read('apps/web/src/components/module-shells/NinjaLaunchKitCompleteWorkspace.tsx');

  assert.match(study, /data-testid="studyforge-next-completed-outcome"/);
  assert.match(study, /Continue a saved set/);
  assert.match(study, /Summary \+ key terms/);
  assert.match(study, /Multiple choice \+ written quiz/);
  assert.match(study, /hrefFor\(nextSet \? `\/sets\/\$\{nextSet\.id\}` : '\/sets'\)/);

  assert.match(deploy, /data-testid="deployops-release-handoff"/);
  assert.match(deploy, /Finish the campaign package/);
  assert.match(deploy, /Review campaign deliverables/);
  assert.match(deploy, /Export campaign package/);
  assert.match(deploy, /does not publish ads, send campaigns, purchase media, or deploy a website/);
});
