import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  canStagePrivateCorrectionFile, maxPrivateCorrectionFileBytes, parsePrivateCorrectionFile,
  PrivateCorrectionFileInputError, readPrivateCorrectionPin, reviewAbandonedPrivateCorrectionFile,
} from '../src/lib/industry/construction-private-correction-file.js';

const bytes = Buffer.from('%PDF-1.7\n%Synthetic correction file\n');
const command = { expectedVersion: 4, requestId: '11111111-1111-4111-8111-111111111111',
  mimeType: 'application/pdf', sha256: createHash('sha256').update(bytes).digest('hex'),
  contentBase64: bytes.toString('base64') };

test('private proof binds canonical bytes, request and revision without accepting a supplied filename', () => {
  const proof = parsePrivateCorrectionFile(command);
  assert.deepEqual(proof.content, bytes);
  assert.equal(proof.expectedVersion, 4);
  assert.equal(proof.requestId, command.requestId);
  assert.equal(proof.confirmedSha256, command.sha256);
  assert.equal(proof.originalName, 'inspection-proof.pdf');
  assert.throws(() => parsePrivateCorrectionFile({ ...command, originalName: 'private-client-name.pdf' }), PrivateCorrectionFileInputError);
});

test('private proof refuses malformed, mismatched and oversized requests before storage', () => {
  for (const input of [ {...command, mimeType:'application/zip'}, {...command, mimeType:'toString'},
    {...command, contentBase64:command.contentBase64+'\n'}, {...command, sha256:'0'.repeat(64)},
    {...command, expectedVersion:0}, {...command, requestId:'client-reference'},
    {...command, contentBase64:Buffer.alloc(maxPrivateCorrectionFileBytes+1).toString('base64')}, null, [] ]) {
    assert.throws(() => parsePrivateCorrectionFile(input), PrivateCorrectionFileInputError);
  }
});

test('only the exact assigned worker may stage proof at the open correction revision', () => {
  const active = { currentAssigneeId:'worker-a', currentStatus:'assigned', currentVersion:4, actorId:'worker-a', expectedVersion:4 };
  assert.equal(canStagePrivateCorrectionFile(active), true);
  assert.equal(canStagePrivateCorrectionFile({...active, currentAssigneeId:'worker-b'}), false);
  assert.equal(canStagePrivateCorrectionFile({...active, currentStatus:'submitted'}), false);
  assert.equal(canStagePrivateCorrectionFile({...active, expectedVersion:3}), false);
});

test('submitted pin binds an older staging revision and exact file identity', () => {
  const pin={id:command.requestId,attachmentVersion:2,sha256:command.sha256,stagedRevision:4};
  assert.deepEqual(readPrivateCorrectionPin(JSON.stringify(pin),5),pin);
  assert.deepEqual(readPrivateCorrectionPin(JSON.stringify(pin),6),pin);
  assert.equal(readPrivateCorrectionPin(JSON.stringify(pin),4),null);
  assert.equal(readPrivateCorrectionPin(JSON.stringify({...pin,stagedRevision:0}),5),null);
  assert.equal(readPrivateCorrectionPin(JSON.stringify({...pin,sha256:'mismatch'}),5),null);
  assert.equal(readPrivateCorrectionPin(JSON.stringify({...pin,id:'other'}),5),null);
  assert.equal(readPrivateCorrectionPin(JSON.stringify({...pin,unexpected:'field'}),5),null);
});

test('retention review recognizes an exact expired current draft and preserves uncertain or submitted files',()=>{
  const correctionId='10000000-0000-4000-8000-000000000001',worker='20000000-0000-4000-8000-000000000002';
  const draft={correctionId,currentVersion:4,status:'assigned',assigneeId:worker,hasSubmittedPin:false,
    objectId:`correction:${correctionId}:4:${worker}`,createdBy:worker,expired:true};
  assert.equal(reviewAbandonedPrivateCorrectionFile(draft),'expired_unsubmitted_current_draft');
  for(const change of [{expired:false},{objectId:'unlinked'},{currentVersion:5},{status:'verified'},
    {hasSubmittedPin:true},{createdBy:'another-worker'},{assigneeId:'another-worker'},{correctionId:'invalid'}])
    assert.equal(reviewAbandonedPrivateCorrectionFile({...draft,...change}),'preserve');
});
