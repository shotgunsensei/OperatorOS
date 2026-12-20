import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesChurchStaffingVerification} from '../src/components/industry/church-staffing-verification-receipt';

const expected={taskId:'task-a',expectedVersion:4,expectedCompletedAt:'2027-01-08T12:00:00.000Z',
 archiveId:'archive-a',closeoutId:'close-a',requestId:'attempt-a'};
const receipt={id:'saved-proof',taskId:expected.taskId,completionVersion:4,completedAt:expected.expectedCompletedAt,
 archiveId:expected.archiveId,closeoutId:expected.closeoutId,requestId:expected.requestId};

test('independent staffing verification must be bound to the exact existing task and attempt',()=>{
 assert.equal(matchesChurchStaffingVerification(receipt,expected),true);
 for(const difference of [{id:' '},{taskId:'other'},{completionVersion:5},{completedAt:'2027-01-08T13:00:00.000Z'},
  {archiveId:'other'},{closeoutId:'other'},{requestId:'second-request'}]){
  assert.equal(matchesChurchStaffingVerification({...receipt,...difference},expected),false);
 }
 assert.equal(matchesChurchStaffingVerification({id:'old-shape',completionVersion:4},expected),false);
 assert.equal(matchesChurchStaffingVerification(null,expected),false);
});
