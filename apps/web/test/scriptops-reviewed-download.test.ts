import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewedScriptIdentity,verifyReviewedScriptBlob} from '../src/lib/scriptops-reviewed-download.ts';
const content='Write-Output "synthetic reviewed content"';
const hash=createHash('sha256').update(content).digest('hex');
const script={id:'abc',status:'approved',syncState:'active',currentVersionNumber:3,contentSha256:hash};
test('only current active approved identified scripts are download-ready',()=>{
  assert.deepEqual(reviewedScriptIdentity(script),{id:'abc',expectedVersion:3,expectedSha256:hash});
  assert.equal(reviewedScriptIdentity({...script,status:'draft'}),null);
  assert.equal(reviewedScriptIdentity({...script,syncState:'deprecated'}),null);
  assert.equal(reviewedScriptIdentity({...script,contentSha256:'short'}),null);
});
test('downloaded blob must match exact reviewed bytes',async()=>{
  assert.equal(await verifyReviewedScriptBlob(new Blob([content]),hash),true);
  assert.equal(await verifyReviewedScriptBlob(new Blob(['not reviewed']),hash),false);
});
