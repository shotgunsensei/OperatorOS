import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseConsignmentDiscrepancyReview as parse,getConsignmentNotFoundSource as source,reviewStillMatchesStock as matches} from '../src/lib/industry/consignment-discrepancy-review.js';
const stockId='10000000-0000-4000-8000-000000000001',countId='10000000-0000-4000-8000-000000000002';
const raw={countId,stockId,expectedVersion:2,outcome:'located',reference:' rec-01 ',reason:' Recounted display shelf. ',reviewed:true};
test('independently attested recount records only the supported evidence and disposition',()=>{
  assert.deepEqual(parse(raw),{countId,stockId,expectedVersion:2,outcome:'located',reference:'REC-01',reason:'Recounted display shelf.'});
  assert.equal(parse({...raw,outcome:'still_missing'}).outcome,'still_missing');
  for(const invalid of [{reviewed:false},{outcome:'donate'},{reference:'xx'},{expectedVersion:2.5},
    {expectedVersion:0},{reason:'short'},{stockId:'bad'},{stockAdjustmentCents:20},{reviewerId:stockId}])
    assert.throws(()=>parse({...raw,...invalid}),/CONSIGNMENT_DISCREPANCY_REVIEW_INVALID/);
});
test('source must be a single original missing count line, not a present or duplicate line',()=>{
  const stored={id:stockId,version:2,sku:'RECOUNT-01',observation:'missing'};
  assert.deepEqual(source(JSON.stringify([stored]),stockId),{sku:'RECOUNT-01',version:2});
  assert.equal(source(JSON.stringify([{...stored,observation:'seen'}]),stockId),null);
  assert.equal(source(JSON.stringify([stored,stored]),stockId),null);
  assert.equal(source(JSON.stringify([{...stored,id:countId}]),stockId),null);
  assert.equal(source('unexpected json',stockId),null);
});
test('only unchanged on-floor version and exact sealed SKU can receive a conclusion',()=>{
  const observed={sku:'RECOUNT-01',version:2},item={status:'on_floor',version:2,data:{sku:'RECOUNT-01'}};
  assert(matches(parse(raw),observed,item));
  assert(!matches(parse(raw),observed,{...item,status:'held'}));
  assert(!matches(parse(raw),observed,{...item,status:'sold'}));
  assert(!matches(parse(raw),observed,{...item,version:3}));
  assert(!matches(parse(raw),observed,{...item,data:{sku:'RECOUNT-02'}}));
});
