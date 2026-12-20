import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesDeadlineResolutionReceipt,findDeadlineResolutionReceipt} from '../src/components/industry/construction-deadline-resolution-receipt';

const task={id:'task-1',version:2,due:'2027-06-10',projectId:'north',correctionId:'exit-sign',correctionVersion:4,
 instruction:'Confirm the replacement.',workerNote:'Replacement measured.',managerNote:null,status:'returned',current:true};
const note='Reviewed the replacement measurements.';
const saved={...task,version:3,managerNote:note,status:'resolved'};
const witness={asOf:'2027-06-09',through:'2027-06-16',sha256:'a'.repeat(64),reviewId:'review-1'};
const group={due:task.due,sha256:witness.sha256,current:{id:witness.reviewId},followThrough:[saved]};
const desk={asOf:witness.asOf,through:witness.through,groups:[group]};

test('manager resolution only confirms the exact current successor and disposition',()=>{
 assert.equal(matchesDeadlineResolutionReceipt(saved,task,note),true);
 for(const different of [{id:'different'},{version:4},{due:'2027-06-11'},{projectId:'south'},{correctionId:'other'},
  {correctionVersion:5},{instruction:'Other'},{workerNote:'Different response.'},{managerNote:'Other note'},
  {status:'returned'},{current:false}]){
  assert.equal(matchesDeadlineResolutionReceipt({...saved,...different},task,note),false);
 }
 assert.equal(matchesDeadlineResolutionReceipt(null,task,note),false);
});

test('readback requires the same window and exactly one matching reviewed group and record',()=>{
 assert.deepEqual(findDeadlineResolutionReceipt(desk,witness,task,note),saved);
 for(const different of [{asOf:'2027-06-10'},{through:'2027-06-17'},{groups:[group,group]},
  {groups:[{...group,sha256:'b'.repeat(64)}]},{groups:[{...group,current:{id:'review-2'}}]},
  {groups:[{...group,followThrough:[saved,{...saved,version:4}]}]},{groups:[{...group,followThrough:[task]}]}]){
  assert.equal(findDeadlineResolutionReceipt({...desk,...different},witness,task,note),undefined);
 }
});
