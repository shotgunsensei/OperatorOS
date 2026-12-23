import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyCorrectionReadback,findConfirmedCorrectionSubmission} from '../src/components/industry/construction-correction-confirmation';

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

test('only a fresh exact writable assignment with still-eligible evidence permits an explicit second attempt',()=>{
  const ticket={...pending,failureId:'failure',knownSaved:false};
  const assigned={id:pending.id,status:'assigned',version:1,canSubmit:true,data:{projectId:'job',failureId:'failure',assigneeId:pending.assigneeId}};
  assert.deepEqual(classifyCorrectionReadback([assigned],ticket,'job',true),{status:'same'});
  assert.deepEqual(classifyCorrectionReadback([assigned],ticket,'job',false),{status:'changed'});
  for(const row of [{...assigned,version:2},{...assigned,canSubmit:false},
    {...assigned,data:{...assigned.data,assigneeId:'new-worker'}},
    {...assigned,data:{...assigned.data,failureId:'new-failure'}}]){
    assert.deepEqual(classifyCorrectionReadback([row],ticket,'job',true),{status:'changed'});
  }
  assert.deepEqual(classifyCorrectionReadback([assigned,assigned],ticket,'job',true),{status:'changed'});
  assert.deepEqual(classifyCorrectionReadback([],ticket,'job',true),{status:'changed'});
  const record={...saved,data:{...saved.data,failureId:'failure'}};
  assert.deepEqual(classifyCorrectionReadback([record],ticket,'job',false),{status:'confirmed',record});
  assert.deepEqual(classifyCorrectionReadback([saved],ticket,'job',true),{status:'changed'});
});

test('proof with a private file requires the exact saved file and never confirms reference-only on mismatch',()=>{
  const privateFile={id:'12345678-1111-2222-3333-123456789abc',attachmentVersion:2,sha256:'a'.repeat(64)};
  const expected={...pending,privateFile};
  const pinned={...saved,data:{...saved.data,privateFile:JSON.stringify({...privateFile,stagedRevision:pending.version})}};
  assert.equal(findConfirmedCorrectionSubmission([pinned],expected,'job'),pinned);
  assert.equal(findConfirmedCorrectionSubmission([saved],expected,'job'),undefined);
  assert.equal(findConfirmedCorrectionSubmission([pinned],pending,'job'),undefined);
  for(const over of [{attachmentVersion:3},{stagedRevision:2},{sha256:'b'.repeat(64)}]){
    const wrong={...pinned,data:{...pinned.data,privateFile:JSON.stringify({...privateFile,stagedRevision:pending.version,...over})}};
    assert.equal(findConfirmedCorrectionSubmission([wrong],expected,'job'),undefined);
  }
});
