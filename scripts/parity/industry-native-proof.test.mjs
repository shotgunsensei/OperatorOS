import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {industryNativeProofCases, industryNativeProofGrep, auditIndustryNativeProof} from './lib/industry-native-proof.mjs';

const completed = () => industryNativeProofCases.map(({file, title}) =>
  ({file, title, expectedStatus: 'passed', outcome: 'expected', statuses: ['passed']}));
test('the forty-seven declared native browser cases point to exact tracked fixture titles', () => {
  const pattern = new RegExp(industryNativeProofGrep);
  assert.equal(industryNativeProofCases.length, 47);
  const ids = new Set(industryNativeProofCases.map(({id}) => id));
  assert.equal(ids.size, 47);
  for (const id of ['church', 'consignment', 'food-truck', 'food-receipt-export-validation', 'permit-warranty', 'pet', 'hoa', 'shared-sign-in',
    'church-volunteer-handoff', 'consignment-clerk-return', 'pet-care-handoff', 'permit-proof-return', 'consignment-mapped-receipt', 'pet-dispatch-booking-version', 'pet-agenda-date-navigation', 'pet-agenda-seven-days', 'pet-cancellation-review', 'permit-project-site-search', 'consignment-current-holds', 'consignment-receiving-triage', 'consignment-checkout-exact-basket', 'consignment-checkout-release', 'consignment-bin-movement-history', 'consignment-archive-close-picker', 'consignment-drawer-exact-source-page', 'consignment-pickup-attestation', 'church-saved-location-schedule', 'pet-first-visit', 'pet-first-visit-household-choice', 'pet-time-snapshot-exact-intent', 'pet-graduation-approval-receipt', 'pet-package-credit-ledger-filter', 'pet-care-sealed-restart', 'pet-booked-handoff-recovery', 'consignment-private-portal', 'permit-private-homeowner', 'hoa-resident-arc-intake', 'church-adult-interest', 'pet-owner-practice-progress', 'pet-owner-waiver', 'pet-owner-new-visit-request', 'pet-owner-report-follow-up', 'food-native-pos-cap']) assert.ok(ids.has(id), id);
  for (const {file, title} of industryNativeProofCases) {
    const body = readFileSync(new URL('../../apps/web/e2e/' + file, import.meta.url), 'utf8');
    assert.ok(body.includes("test('" + title + "'") || body.includes('test("' + title + '"'), file);
    assert.match('[chromium] ' + file + ' ' + title, pattern);
    assert.doesNotMatch(title + ' not this test', pattern);
  }
  assert.equal(auditIndustryNativeProof(completed()).passed, true);
});

test('missing, duplicate, unexpected, skipped or retried native browser cases cannot pass', () => {
  const baseline = completed();
  assert.equal(auditIndustryNativeProof(baseline.slice(1)).results[0].result, 'missing');
  assert.equal(auditIndustryNativeProof([...baseline, baseline[0]]).results[0].result, 'duplicate');
  assert.equal(auditIndustryNativeProof([...baseline, {...baseline[0], title:'Another native case'}]).unexpected, 1);
  for (const overrides of [
    {outcome:'skipped', statuses:['skipped']},
    {expectedStatus:'failed', statuses:['failed']},
    {outcome:'flaky', statuses:['failed','passed']},
    {statuses:[]},
  ]) {
    assert.equal(auditIndustryNativeProof([{...baseline[0], ...overrides}, ...baseline.slice(1)]).passed, false);
  }
});

test('native acceptance uses a complete, duplicate-free split below the real shared login budget',async()=>{
  const {industryNativeProofGroups,nativeProofGroup}=await import('./lib/industry-native-proof.mjs');
  const ids=industryNativeProofGroups.flatMap(group=>group.ids);
  assert.equal(ids.length,industryNativeProofCases.length);
  assert.deepEqual([...new Set(ids)].sort(),industryNativeProofCases.map(({id})=>id).sort());
  assert.equal(industryNativeProofGroups.length,9);
  assert.equal(nativeProofGroup('sealed-visit-restart').ordinal,3);
  assert.equal(nativeProofGroup('sealed-visit-restart').authentications,4);
  assert.deepEqual(nativeProofGroup('sealed-visit-restart').ids,['pet-care-sealed-restart','pet-booked-handoff-recovery']);
  assert.equal(nativeProofGroup('private-customer-portals').ordinal,4);
  assert.equal(nativeProofGroup('private-customer-portals').authentications,7);
  assert.deepEqual(nativeProofGroup('private-customer-portals').ids,["consignment-private-portal","permit-private-homeowner"]);
  assert.deepEqual(nativeProofGroup('private-customer-portals').pilots,[{"enabled":"OPERATOROS_CONSIGNOR_PORTAL_ENABLED","tenant":"OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID"},{"enabled":"OPERATOROS_PW_HOMEOWNER_PORTAL_ENABLED","tenant":"OPERATOROS_PW_HOMEOWNER_PORTAL_PILOT_TENANT_ID"}]);
  assert.equal(nativeProofGroup('private-resident-volunteer').ordinal,5);
  assert.equal(nativeProofGroup('private-resident-volunteer').authentications,7);
  assert.deepEqual(nativeProofGroup('private-resident-volunteer').ids,["hoa-resident-arc-intake","church-adult-interest"]);
  assert.deepEqual(nativeProofGroup('private-resident-volunteer').pilots,[{"enabled":"OPERATOROS_HOA_ARC_RESIDENT_INTAKE_ENABLED","tenant":"OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID"},{"enabled":"OPERATOROS_CH_VOLUNTEER_INTEREST_ENABLED","tenant":"OPERATOROS_CH_VOLUNTEER_INTEREST_PILOT_TENANT_ID"}]);
  assert.equal(nativeProofGroup('private-pet-household').ordinal,6);
  assert.equal(nativeProofGroup('private-pet-household').authentications,7);
  assert.deepEqual(nativeProofGroup('private-pet-household').ids,["pet-owner-practice-progress","pet-owner-waiver"]);
  assert.deepEqual(nativeProofGroup('private-pet-household').pilots,[{"enabled":"OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED","tenant":"OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID"},{"enabled":"OPERATOROS_PET_OWNER_WAIVER_PORTAL_ENABLED","tenant":"OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID"}]);
  assert.equal(nativeProofGroup('private-pet-new-visit').ordinal,7);
  assert.equal(nativeProofGroup('private-pet-new-visit').authentications,3);
  assert.deepEqual(nativeProofGroup('private-pet-new-visit').ids,['pet-owner-new-visit-request']);
  assert.deepEqual(nativeProofGroup('private-pet-new-visit').pilots,[{enabled:'OPERATOROS_PET_NEW_VISIT_ENABLED',tenant:'OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID'}]);
  assert.equal(nativeProofGroup('food-native-pos-cap').ordinal,8);
  assert.equal(nativeProofGroup('food-native-pos-cap').authentications,3);
  assert.deepEqual(nativeProofGroup('food-native-pos-cap').ids,['food-native-pos-cap']);
  assert.equal(nativeProofGroup('private-pet-report-follow-up').ordinal,9);
  assert.equal(nativeProofGroup('private-pet-report-follow-up').authentications,4);
  assert.deepEqual(nativeProofGroup('private-pet-report-follow-up').ids,['pet-owner-report-follow-up']);
  assert.deepEqual(nativeProofGroup('private-pet-report-follow-up').pilots,[{enabled:'OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED',tenant:'OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID'}]);
  const privateFlags=industryNativeProofGroups.flatMap(group=>(group.pilots??[]).flatMap(pilot=>[pilot.enabled,pilot.tenant]));
  assert.equal(new Set(privateFlags).size,14);
  for(const group of industryNativeProofGroups)assert.ok(group.authentications<=8,group.id);
  const receiptGroup = industryNativeProofGroups.find(group => group.ids.includes('consignment-mapped-receipt'));
  assert.equal(receiptGroup?.id,'inspection-care-property');
  assert.equal(receiptGroup?.authentications,8);
  assert.ok(receiptGroup?.ids.includes('pet-dispatch-booking-version'));
});


test('the two-actor Pet handoff uses the isolated database only, not the shared browser run',()=>{
  const runner=readFileSync(new URL('./run-browser-tests.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(runner,/['"]e2e\/pet-booked-handoff-exact-host\.spec\.ts['"]/);
  const moved=industryNativeProofCases.filter(row=>row.file==='pet-booked-handoff-exact-host.spec.ts');
  assert.deepEqual(moved.map(row=>row.id),['pet-booked-handoff-recovery']);
});

test('new private pilot identifiers are never inherited and are only allocated after guarding the native database',()=>{
  const runner=readFileSync(new URL('./run-browser-tests.mjs',import.meta.url),'utf8');
  const clear=runner.indexOf('delete browserEnv[pilot.tenant]');
  const guard=runner.indexOf('Native proof group requires its own fresh disposable database');
  const allocate=runner.indexOf('browserEnv[pilot.tenant] = randomUUID()');
  assert.ok(clear>=0 && guard>clear && allocate>guard);
  for(const file of ["consignor-portal-exact-host.spec.ts","permit-homeowner-schedule-exact-host.spec.ts","hoa-resident-arc-intake-exact-host.spec.ts","church-volunteer-interest-exact-host.spec.ts","pet-owner-practice-progress-exact-host.spec.ts","pet-owner-waiver-exact-host.spec.ts","pet-new-visit-request-exact-host.spec.ts"]){
    assert.ok(!runner.includes('e2e/'+file),file+' must use its isolated native group, not the ordinary suite');
  }
});

test('customer pickup status only arms the existing selected disposable pickup tenant',()=>{
  const runner=readFileSync(new URL('./run-browser-tests.mjs',import.meta.url),'utf8');
  const clear=runner.indexOf('delete browserEnv.OPERATOROS_FOOD_REGISTER_CUSTOMER_STATUS_PILOT_ENABLED');
  const allocated=runner.indexOf('browserEnv.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID = pilotTenant');
  const armed=runner.indexOf('browserEnv.OPERATOROS_FOOD_REGISTER_CUSTOMER_STATUS_PILOT_ENABLED =');
  assert.ok(clear>=0 && allocated>clear && armed>allocated);
  assert.match(runner,/if \(suite === 'all' \|\| suite === 'e2e'\) \{\s+const pilotTenant = randomUUID\(\);/);
});


test('resident disposition only arms the guarded disposable resident proof group',()=>{
  const runner=readFileSync(new URL('./run-browser-tests.mjs',import.meta.url),'utf8');
  const clear=runner.indexOf('delete browserEnv.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED');
  const guard=runner.indexOf('Native proof group requires its own fresh disposable database');
  const allocate=runner.indexOf('browserEnv[pilot.tenant] = randomUUID()');
  const armed=runner.indexOf('browserEnv.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED =');
  assert.ok(clear>=0 && guard>clear && allocate>guard && armed>allocate);
  assert.match(runner,/if \(nativeProof\.id === 'private-resident-volunteer'\) \{\s+browserEnv\.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED = '1';/);
});


test('native POS cap activation is cleared by default and armed only in its own guarded disposable group',()=>{
  const runner=readFileSync(new URL('./run-browser-tests.mjs',import.meta.url),'utf8');
  const clear=runner.indexOf('delete browserEnv.OPERATOROS_FOOD_NATIVE_POS_STOCK_LIMITS_ENABLED');
  const guard=runner.indexOf('Native proof group requires its own fresh disposable database');
  const armed=runner.indexOf('browserEnv.OPERATOROS_FOOD_NATIVE_POS_STOCK_LIMITS_ENABLED =');
  assert.ok(clear>=0 && guard>clear && armed>guard);
  assert.match(runner,/if \(nativeProof\.id === 'food-native-pos-cap'\) \{\s+browserEnv\.OPERATOROS_FOOD_NATIVE_POS_STOCK_LIMITS_ENABLED = '1';/);
  assert.doesNotMatch(runner,/['"]e2e\/food-native-pos-cap-exact-host\.spec\.ts['"]/);
});
