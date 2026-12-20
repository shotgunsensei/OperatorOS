import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewChurchGivingBatch} from '../src/lib/industry/church-giving-batch-review.js';

const batch={tenantId:'church-a',batchId:'giving-1',version:2,preparedBy:'preparer',
  allocations:[{fundId:'general',cashCents:1234,checkCents:0},{fundId:'missions',cashCents:1,checkCents:750}]};
const count={tenantId:'church-a',batchId:'giving-1',version:2,reviewedBy:'reviewer',cashCents:1235,checkCents:750};

test('separate fund allocations tie to the exact independent cash and check counts',()=>{
  assert.deepEqual(reviewChurchGivingBatch(batch,count),{state:'count-matches',batchVersion:2,fundCount:2,
    expectedCashCents:1235,expectedCheckCents:750,countedCashCents:1235,countedCheckCents:750,
    cashVarianceCents:0,checkVarianceCents:0});
});
test('offsetting one-cent tender differences never read as a match',()=>{
  assert.deepEqual(reviewChurchGivingBatch(batch,{...count,cashCents:1234,checkCents:751}),{
    state:'tender-mismatch',batchVersion:2,fundCount:2,expectedCashCents:1235,expectedCheckCents:750,
    countedCashCents:1234,countedCheckCents:751,cashVarianceCents:-1,checkVarianceCents:1});
});
test('other tenants, batches, versions and the batch preparer disclose no summary',()=>{
  for(const wrong of [{tenantId:'church-b'},{batchId:'different'},{version:1}]){
    assert.deepEqual(reviewChurchGivingBatch(batch,{...count,...wrong}),{state:'scope-mismatch'});
  }
  for(const reviewedBy of ['preparer',''])assert.deepEqual(reviewChurchGivingBatch(batch,{...count,reviewedBy}),{state:'independent-review-required'});
});
test('explicit zero is allowed and duplicate funds, fractions, negative values and overflow are not',()=>{
  const zero={...batch.allocations[0],cashCents:0};
  assert.equal(reviewChurchGivingBatch({...batch,allocations:[zero]},{...count,cashCents:0,checkCents:0}).state,'count-matches');
  for(const allocations of [[],[zero,zero],[{...zero,cashCents:0.2}],[{...zero,checkCents:-1}],
      [{...zero,cashCents:999_999_999},{...batch.allocations[1]}]]){
    assert.deepEqual(reviewChurchGivingBatch({...batch,allocations},count),{state:'invalid-evidence'});
  }
  assert.deepEqual(reviewChurchGivingBatch(batch,{...count,cashCents:999_999_999}),{state:'invalid-evidence'});
});
