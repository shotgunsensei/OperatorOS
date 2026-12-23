import assert from 'node:assert/strict';
import test from 'node:test';
import { findSnapProofStarterTemplate, snapProofStarterTemplates } from '../src/lib/snapproof-starter-templates.js';

test('built-in capture guides have stable, distinct IDs and usable section snapshots', () => {
  const ids = ['builtin-sp-install-1', 'builtin-sp-turnover-1', 'builtin-sp-warranty-1', 'builtin-sp-maintenance-1', 'builtin-sp-final-inspection-1', 'builtin-sp-damage-assessment-1', 'builtin-sp-delivery-condition-1', 'builtin-sp-service-diagnostics-1'];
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
