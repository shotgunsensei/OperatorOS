import assert from 'node:assert/strict';
import test from 'node:test';
import { findSnapProofStarterTemplate, snapProofStarterTemplates } from '../src/lib/snapproof-starter-templates.js';

test('built-in capture guides have stable, distinct IDs and usable section snapshots', () => {
  const ids = ['builtin-sp-install-1', 'builtin-sp-turnover-1', 'builtin-sp-warranty-1', 'builtin-sp-maintenance-1', 'builtin-sp-final-inspection-1', 'builtin-sp-damage-assessment-1', 'builtin-sp-delivery-condition-1', 'builtin-sp-service-diagnostics-1', 'builtin-sp-hvac-service-1', 'builtin-sp-plumbing-leak-1', 'builtin-sp-electrical-service-1', 'builtin-sp-roof-exterior-1', 'builtin-sp-network-closet-1', 'builtin-sp-endpoint-handoff-1', 'builtin-sp-vehicle-walkaround-1', 'builtin-sp-site-cleaning-1', 'builtin-sp-it-change-acceptance-1', 'builtin-sp-food-shift-close-1', 'builtin-sp-property-vendor-proof-1', 'builtin-sp-permit-readiness-1', 'builtin-sp-consignment-condition-1', 'builtin-sp-pet-nonclinical-visit-1', 'builtin-sp-church-resource-return-1'];
  assert.deepEqual(snapProofStarterTemplates.map((template) => template.id), ids);
  assert.equal(new Set(snapProofStarterTemplates.map((template) => template.default_job_type)).size, ids.length);
  for (const template of snapProofStarterTemplates) {
    assert.equal(findSnapProofStarterTemplate(template.id), template);
    assert.equal(template.is_system, true);
    assert.equal(template.sections.length, 3);
    assert.equal(new Set(template.sections.map((step) => step.key)).size, 3);
    for (const step of template.sections) {
      assert.ok(step.label.trim());
      assert.ok(step.guidance.trim());
    }
  }
  assert.equal(findSnapProofStarterTemplate('not-a-system-template'), undefined);
});

test('new network closet guide is ready for a real handoff without storing secrets', () => {
  const guide = findSnapProofStarterTemplate('builtin-sp-network-closet-1');
  assert.ok(guide);
  assert.equal(guide.default_job_type, 'network_closet_audit');
  assert.deepEqual(guide.sections.map(step => step.key), ['baseline', 'layout', 'handoff']);
  assert.match(guide.sections[1].guidance, /passwords|credentials/i);
  assert.match(guide.sections[2].guidance, /unresolved|follow-up/i);
});

test('industry capture guides retain separate native operational authority and avoid private evidence',()=>{
  const guides={
    'builtin-sp-it-change-acceptance-1':/not automatic acceptance/i,
    'builtin-sp-food-shift-close-1':/native register close/i,
    'builtin-sp-property-vendor-proof-1':/does not approve payment/i,
    'builtin-sp-permit-readiness-1':/not a permit or approval/i,
    'builtin-sp-consignment-condition-1':/payouts and acceptance/i,
    'builtin-sp-pet-nonclinical-visit-1':/does not release evidence/i,
    'builtin-sp-church-resource-return-1':/does not settle liability/i,
  };
  for(const [id,guard] of Object.entries(guides)){
    const template=findSnapProofStarterTemplate(id);assert.ok(template);assert.match(template.sections[2].guidance,guard);
    assert.match(template.sections[0].guidance,/avoid|do not|no people/i);
  }
});
