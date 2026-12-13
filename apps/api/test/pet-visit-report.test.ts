import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { petContract } from '../src/lib/industry/pet.js';

const visit = { petId: '33333333-3333-4333-8333-333333333333', date: '2027-01-09',
  startTime: '10:00', duration: 30, staff: 'Casey', location: 'Training room', instruction: 'Staff only.', followUp: '' };

test('a service report is accepted only at completion and leaves legacy visits readable', () => {
  const spec = petContract.service_booking;
  const data = spec.parse(visit);
  assert.equal(data.careOutcome, undefined);
  const complete = { ...visit, followUp: 'Discuss the change with scheduling.', careOutcome: 'adapted', ownerSummary: '  Practiced shorter sessions today.  ' };
  const report = spec.parse(complete);
  assert.equal(report.ownerSummary, 'Practiced shorter sessions today.');
  assert.throws(() => spec.validateState({ status: 'arrived', data: report }, {status:'arrived',data}), /completed visit/);
  assert.doesNotThrow(() => spec.validateState({status:'completed',data:report}, {status:'arrived',data}));
  assert.throws(() => spec.validateState({status:'completed',data:report}, {status:'completed',data:report}), /cannot be changed/);
  assert.throws(() => spec.parse({...complete, careOutcome:'invented'}), /PET_CARE_OUTCOME_INVALID/);
  assert.throws(() => spec.parse({...complete, ownerSummary:'  '}), /PET_TEXT_INVALID/);
  assert.throws(() => spec.parse({...visit, careOutcome:'as_planned'}), /PET_RECORD_INVALID/);
  assert.throws(() => spec.parse({...visit, ownerSummary:'outcome missing'}), /PET_RECORD_INVALID/);
});

test('eligibility reviews require valid inclusive dates and cannot be edited', () => {
  const spec = petContract.eligibility_review;
  const clear = { petId: visit.petId, decision: 'cleared', effectiveFrom: '2027-01-01', validThrough: '2027-01-09', reviewNote: 'Reviewed the current intake requirements.' };
  assert.equal(spec.managerOnly, true);
  assert.equal(spec.parse(clear).validThrough, visit.date);
  assert.throws(() => spec.parse({...clear, validThrough:'2026-12-31'}), /PET_ELIGIBILITY_DATES_INVALID/);
  assert.throws(() => spec.parse({...clear, decision:'hold'}), /PET_ELIGIBILITY_DATES_INVALID/);
  const hold = spec.parse({...clear, decision:'hold', validThrough:null});
  assert.doesNotThrow(() => spec.validateState({status:'recorded',data:hold}));
  assert.throws(() => spec.validateState({status:'recorded',data:hold},{status:'recorded',data:hold}), /cannot be changed/);
});
