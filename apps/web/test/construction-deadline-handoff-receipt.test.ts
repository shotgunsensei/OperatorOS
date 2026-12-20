import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesDeadlineHandoffReceipt} from '../src/components/industry/construction-deadline-handoff-receipt';

test('manager follow-through confirmation requires the exact saved instruction and review',()=>{
 const expected={requestId:'attempt-1',reviewId:'review-1',expectedSha256:'a'.repeat(64),due:'2027-06-10',
  projectId:'north',correctionId:'exit-sign',expectedCorrectionVersion:4,instruction:'Confirm the replacement.'};
 const task={id:'task-1',version:1,current:true,status:'assigned',due:expected.due,projectId:expected.projectId,
  correctionId:expected.correctionId,correctionVersion:4,instruction:expected.instruction};
 const receipt={task,requestId:expected.requestId,reviewId:expected.reviewId,sourceSha256:expected.expectedSha256,replayed:false};
 assert.equal(matchesDeadlineHandoffReceipt(receipt,expected),true);
 assert.equal(matchesDeadlineHandoffReceipt({...receipt,replayed:true,task:{...task,version:2,status:'acknowledged'}},expected),true);
 for(const different of [{requestId:'other'},{reviewId:'other'},{sourceSha256:'b'.repeat(64)},
  {task:{...task,projectId:'other'}},{task:{...task,correctionVersion:5}},{task:{...task,instruction:'Other'}},{task:{...task,current:false}}]){
  assert.equal(matchesDeadlineHandoffReceipt({...receipt,...different},expected),false);
 }
 assert.equal(matchesDeadlineHandoffReceipt({task},expected),false);
 assert.equal(matchesDeadlineHandoffReceipt(null,expected),false);
});
