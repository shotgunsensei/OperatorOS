import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewedDownloadCheck} from '../src/lib/ninjamation-reviewed-download.ts';
const hash='a'.repeat(64);
test('legacy download, exact reviewed version and digest; stale and malformed rejected',()=>{
  assert.equal(reviewedDownloadCheck({},2,hash),'legacy');
  assert.equal(reviewedDownloadCheck({expectedVersion:2,expectedSha256:hash},2,hash),'exact');
  assert.equal(reviewedDownloadCheck({expectedVersion:1,expectedSha256:hash},2,hash),'stale');
  assert.equal(reviewedDownloadCheck({expectedVersion:2,expectedSha256:'b'.repeat(64)},2,hash),'stale');
  assert.equal(reviewedDownloadCheck({expectedVersion:2},2,hash),'invalid');
  assert.equal(reviewedDownloadCheck({expectedVersion:'2',expectedSha256:hash},2,hash),'invalid');
  assert.equal(reviewedDownloadCheck({expectedVersion:2,expectedSha256:'short'},2,hash),'invalid');
});
