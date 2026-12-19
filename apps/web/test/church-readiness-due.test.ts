import assert from 'node:assert/strict';
import test from 'node:test';
import {churchReadinessDueDay,churchReadinessInRange} from '../src/components/industry/church-readiness-due.ts';
test('readiness urgency separates overdue from due today without overlap',()=>{
  const anchor=churchReadinessDueDay('2027-06-10');
  assert.equal(churchReadinessInRange('2027-06-09',anchor,'overdue'),true);
  assert.equal(churchReadinessInRange('2027-06-10',anchor,'overdue'),false);
  assert.equal(churchReadinessInRange('2027-06-09',anchor,'today'),false);
  assert.equal(churchReadinessInRange('2027-06-10',anchor,'today'),true);
  assert.equal(churchReadinessInRange('2027-06-10',anchor,'current'),true);
});
test('the next seven calendar days exclude the review day and invalid dates',()=>{
  const anchor=churchReadinessDueDay('2027-12-29');
  assert.equal(churchReadinessInRange('2028-01-05',anchor,'week'),true);
  for(const value of ['2027-12-29','2028-01-06','2027-12-32',null])
    assert.equal(churchReadinessInRange(value,anchor,'week'),false);
  assert.equal(churchReadinessInRange('2027-12-29',NaN,'current'),false);
});
