import assert from 'node:assert/strict';
import test from 'node:test';
import { propertyOwnerStatementReadiness } from '../src/lib/industry/property-owner-statement-readiness.js';

test('confirmed exact-cent review plus exact owner cannot be interpreted as an obligation or balance', () => {
  const status = propertyOwnerStatementReadiness({
    exactDatedDesignation: 'verified',
    assessmentReview: 'confirmed-internal-review',
  });
  assert.deepEqual(status, {
    state: 'unresolved',
    reasons: ['NO_POSTED_ASSESSMENT_SOURCE', 'NO_SIGNED_RECEIPT_AND_REVERSAL_SOURCE', 'NO_VERIFIED_OPENING_OR_RANGE_COVERAGE'],
    assessmentReviewIsNotAnObligation: true,
  });
});

test('missing designation does not reveal amounts and cannot be treated as an empty statement', () => {
  const context = {
    exactDatedDesignation: 'unresolved',
    assessmentReview: 'not-confirmed',
    rawFixtureCents: 4250,
    unitId: 'synthetic-private-unit',
  } as const;
  const status = propertyOwnerStatementReadiness(context);
  assert.equal(status.state, 'unresolved');
  assert.ok(status.reasons.includes('OWNERSHIP_SCOPE_UNRESOLVED'));
  assert.deepEqual(Object.keys(status).sort(), ['assessmentReviewIsNotAnObligation', 'reasons', 'state']);
  assert.doesNotMatch(JSON.stringify(status), /4250|synthetic-private-unit/);
});
