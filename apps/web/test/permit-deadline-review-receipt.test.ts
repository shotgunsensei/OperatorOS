import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesDeadlineReviewReceipt} from '../src/components/industry/construction-deadline-review-receipt';

const deadlines=[
  {id:'exit',kind:'inspection_correction',projectId:'north',status:'submitted',version:4,sourceReference:'COR-2'},
  {id:'door',kind:'warranty',projectId:'south',status:'reported',version:2,sourceReference:null},
];
const target={due:'2027-06-10',expectedSha256:'a'.repeat(64),previousReviewId:'previous',
  decision:'triage_plan_recorded',note:'Review these work items together.',deadlines};
const review={...target,id:'saved',sourceSha256:target.expectedSha256,reviewedAt:'2027-06-09T12:00:00Z'};

test('accepts exactly the chosen dated decision and source set on new and repeated requests',()=>{
  assert.equal(matchesDeadlineReviewReceipt({review,replayed:false},target),true);
  assert.equal(matchesDeadlineReviewReceipt({review:{...review,deadlines:[...deadlines].reverse()},replayed:true},target),true);
  assert.equal(matchesDeadlineReviewReceipt({review:{...review,previousReviewId:null}},{...target,previousReviewId:null}),true);
});
test('withholds success for another digest, deadline, decision, note or incomplete source proof',()=>{
  for(const changed of [
    {id:'previous'},{id:''},{due:'2027-06-11'},{sourceSha256:'b'.repeat(64)},{previousReviewId:null},
    {decision:'exception_open'},{note:'Other note'},{reviewedAt:'invalid'},
    {deadlines:[deadlines[0],deadlines[0]]},{deadlines:[deadlines[0]]},
    ...Object.entries({id:'other',kind:'warranty',projectId:'other',status:'assigned',version:5,sourceReference:'COR-3'})
      .map(([key,value])=>({deadlines:[{...deadlines[0],[key]:value},deadlines[1]]})),
  ]) assert.equal(matchesDeadlineReviewReceipt({review:{...review,...changed}},target),false,JSON.stringify(changed));
  for(const raw of [null,{}, {review:null}])assert.equal(matchesDeadlineReviewReceipt(raw,target),false);
});
