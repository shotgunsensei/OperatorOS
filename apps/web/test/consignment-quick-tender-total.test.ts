import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewedTenderTotal,changeTenderDraft,emptyTenderDraft} from '../src/components/industry/consignment-quick-tender-total.ts';

test('reviewed total is integer cents, requires valid tax and tender method',()=>{
  assert.equal(reviewedTenderTotal(1100,'0.25','cash'),1125);
  assert.equal(reviewedTenderTotal(1100,'0.26','external_card'),1126);
  for(const tax of ['','1.111','-1','1e2','1000000.00'])assert.equal(reviewedTenderTotal(1100,tax,'cash'),null);
  assert.equal(reviewedTenderTotal(1100,'0.00',''),null);
  assert.equal(reviewedTenderTotal(0,'0.00','cash'),null);
  assert.equal(reviewedTenderTotal(799999992,'999999.99','cash'),899999991);
  assert.equal(reviewedTenderTotal(799999993,'0.00','cash'),null);
});
test('method, tax, receipt, amount and drawer changes retire old attestation',()=>{
  const draft={...emptyTenderDraft('q'),method:'cash',tax:'0.25',reference:'R',tender:'11.25',attach:true,verified:true};
  const method=changeTenderDraft(draft,'method','external_card');
  assert.deepEqual(method,{...draft,method:'external_card',tender:'',attach:false,verified:false});
  assert.deepEqual(changeTenderDraft(draft,'tax','0.26'),{...draft,tax:'0.26',tender:'',verified:false});
  assert.deepEqual(changeTenderDraft(draft,'reference','R2'),{...draft,reference:'R2',verified:false});
  assert.deepEqual(changeTenderDraft(draft,'tender','11.00'),{...draft,tender:'11.00',verified:false});
  assert.deepEqual(changeTenderDraft(draft,'attach',false),{...draft,attach:false,verified:false});
});
