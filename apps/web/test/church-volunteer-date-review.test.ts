import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assignmentDates,assignmentMatches,exactReviewAssignment} from '../src/components/industry/church-volunteer-date-review.ts';
const row={coverageId:'one',coverageVersion:2,serviceVersion:1,date:'2027-12-05',status:'assigned',location:'Sanctuary'};
test('recorded service date composes with exact status and location, no timezone conversion',()=>{
  const other={...row,date:'2027-12-12',status:'confirmed',location:'Sanctuary Annex'};
  assert.deepEqual(assignmentDates([other,row,row,{...row,date:'2027-02-30'}]),['2027-12-05','2027-12-12']);
  assert.equal(assignmentMatches(row,'assigned','Sanctuary','2027-12-05'),true);
  assert.equal(assignmentMatches(other,'assigned','Sanctuary','2027-12-05'),false);
  assert.equal(assignmentMatches(other,'all','','2027-12-05'),false);
  assert.equal(assignmentMatches(other,'confirmed','Sanctuary Annex',''),true);
});
test('pending response is displayed only against the exact saved service and coverage versions',()=>{
  assert.equal(exactReviewAssignment(row,{coverageId:'one',coverageVersion:2,serviceVersion:1}),true);
  assert.equal(exactReviewAssignment(row,{coverageId:'one',coverageVersion:3,serviceVersion:1}),false);
  assert.equal(exactReviewAssignment(row,{coverageId:'one',coverageVersion:2,serviceVersion:2}),false);
  assert.equal(exactReviewAssignment(row,{coverageId:'other',coverageVersion:2,serviceVersion:1}),false);
  assert.equal(exactReviewAssignment(row,null),false);
});
