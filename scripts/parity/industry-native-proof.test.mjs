import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {industryNativeProofCases, industryNativeProofGrep, auditIndustryNativeProof} from './lib/industry-native-proof.mjs';

const completed = () => industryNativeProofCases.map(({file, title}) =>
  ({file, title, expectedStatus: 'passed', outcome: 'expected', statuses: ['passed']}));
test('the thirty-eight declared native browser cases point to exact tracked fixture titles', () => {
  const pattern = new RegExp(industryNativeProofGrep);
  assert.equal(industryNativeProofCases.length, 38);
  const ids = new Set(industryNativeProofCases.map(({id}) => id));
  assert.equal(ids.size, 38);
  for (const id of ['church', 'consignment', 'food-truck', 'food-receipt-export-validation', 'permit-warranty', 'pet', 'hoa', 'shared-sign-in',
    'church-volunteer-handoff', 'consignment-clerk-return', 'pet-care-handoff', 'permit-proof-return', 'consignment-mapped-receipt', 'pet-dispatch-booking-version', 'pet-agenda-date-navigation', 'pet-agenda-seven-days', 'pet-cancellation-review', 'permit-project-site-search', 'consignment-current-holds', 'consignment-receiving-triage', 'consignment-checkout-exact-basket', 'consignment-checkout-release', 'consignment-bin-movement-history', 'consignment-archive-close-picker', 'consignment-drawer-exact-source-page', 'consignment-pickup-attestation', 'church-saved-location-schedule', 'pet-first-visit', 'pet-first-visit-household-choice', 'pet-time-snapshot-exact-intent', 'pet-graduation-approval-receipt', 'pet-package-credit-ledger-filter', 'pet-care-sealed-restart', 'pet-booked-handoff-recovery']) assert.ok(ids.has(id), id);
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
  assert.equal(industryNativeProofGroups.length,3);
  assert.equal(nativeProofGroup('sealed-visit-restart').ordinal,3);
  assert.equal(nativeProofGroup('sealed-visit-restart').authentications,4);
  assert.deepEqual(nativeProofGroup('sealed-visit-restart').ids,['pet-care-sealed-restart','pet-booked-handoff-recovery']);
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
