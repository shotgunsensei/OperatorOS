import test from 'node:test';
import assert from 'node:assert/strict';
import {findConfirmedCorrectionSubmission} from '../src/components/industry/construction-correction-confirmation';

const pending={id:'correction',version:1,evidenceId:'repair-proof',assigneeId:'assigned-worker'};
const saved={id:'correction',status:'submitted',version:2,data:{projectId:'job',evidenceId:'repair-proof',
  assigneeId:'assigned-worker',submittedBy:'assigned-worker',submittedAt:'2026-12-13T22:01:00Z'}};

test('confirms only the immediate saved proof for the original assignee through fresh scoped readback',()=>{
  assert.equal(findConfirmedCorrectionSubmission([saved],pending,'job'),saved);
  const mismatches=[
    {...saved,id:'other'}, {...saved,version:3}, {...saved,status:'verified'},
    {...saved,data:{...saved.data,projectId:'other'}},
    {...saved,data:{...saved.data,evidenceId:'different-proof'}},
    {...saved,data:{...saved.data,submittedAt:'invalid'}},
    {...saved,data:{...saved.data,submittedBy:'another-worker'}},
    {...saved,data:{...saved.data,assigneeId:'another-worker',submittedBy:'another-worker'}},
  ];
  for(const record of mismatches)assert.equal(findConfirmedCorrectionSubmission([record],pending,'job'),undefined);
  assert.equal(findConfirmedCorrectionSubmission([saved,saved],pending,'job'),undefined);
  assert.equal(findConfirmedCorrectionSubmission([saved],{...pending,assigneeId:''},'job'),undefined);
});
