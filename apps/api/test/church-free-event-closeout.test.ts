import assert from 'node:assert/strict';
import test from 'node:test';
import {churchEventCloseoutBasis} from '../src/lib/industry/church-free-event-closeout.ts';
test('after-action counts effective evidence only, preserve unmatched history, and never infer missing as no-show',()=>{
  const event={id:'e',version:9,date:'2027-12-05'},seats=[{id:'one',version:1},{id:'two',version:2}];
  const seen={id:'receipt',registrationId:'one',registrationVersion:1,eventVersion:9,date:event.date,effectiveId:'decision',
    outcome:'attended' as const,revision:1,openReviews:0};
  const historic={...seen,id:'historical',registrationId:'two',registrationVersion:1,outcome:'no-show' as const,openReviews:1};
  const baseline=churchEventCloseoutBasis(event,seats,[seen,historic]);
  assert.deepEqual(baseline.counts,{confirmed:2,attended:1,noShow:0,unobserved:1,historicalUnmatched:1,pendingReviews:0});
  assert.deepEqual(churchEventCloseoutBasis(event,[...seats].reverse(),[historic,seen]),baseline);
  const newCorrection=churchEventCloseoutBasis(event,seats,[{...seen,effectiveId:'new',outcome:'no-show',revision:2},historic]);
  assert.notEqual(newCorrection.digest,baseline.digest);
  assert.equal(newCorrection.counts.noShow,1);
  assert.throws(()=>churchEventCloseoutBasis(event,seats,[seen,{...seen,id:'duplicate'}]),/duplicated/);
});
