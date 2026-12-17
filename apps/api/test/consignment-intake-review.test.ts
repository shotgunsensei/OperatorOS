import test from 'node:test';
import assert from 'node:assert/strict';
import {intakeReviewFits} from '../src/lib/industry/consignment-intake-review.js';
const base={id:'x',sku:'A',version:2,status:'received',batchId:'b'};
const reported={id:'x',version:2,result:'not_located' as const};
test('requires every original tag / exact current received version and batch',()=>{
 assert.equal(intakeReviewFits('b',[{id:'x',sku:'A'}],[reported],[base]),true);
 assert.equal(intakeReviewFits('b',[{id:'x',sku:'A'},{id:'y',sku:'B'}],[reported],[base]),false);
 for(const changed of [{version:3},{sku:'X'},{status:'held'},{batchId:'wrong'}]) {
  assert.equal(intakeReviewFits('b',[{id:'x',sku:'A'}],[reported],[{...base,...changed}]),false);
 }
});
