import assert from 'node:assert/strict';
import test from 'node:test';
import {exactReorderQuantity,reorderDraft,reorderReview} from '../src/lib/industry/food-stock-reorder-shape.js';
test('reorder arithmetic respects counted low threshold, zero opening stock and whole units',()=>{
  assert.equal(exactReorderQuantity(90,90,500),410);
  assert.equal(exactReorderQuantity(0,0,300),300);
  for(const [onHand,threshold,target] of [[null,10,100],[5,null,100],[11,10,100],[5,10,10],[0,0,1000000000],[0,5,7.5]] as const)
    assert.equal(exactReorderQuantity(onHand,threshold,target),null);
});
test('private reorder inputs reject extra fields, contact references and fake approval',()=>{
  const draft={stockRevision:2,targetQuantity:500,sourceRef:'SYN-REF',note:'Internal restock plan'};
  assert.equal(reorderDraft.safeParse(draft).success,true);
  assert.equal(reorderDraft.safeParse({...draft,sourceRef:'not-an-email@example.invalid'}).success,false);
  assert.equal(reorderDraft.safeParse({...draft,unit:'mL'}).success,false);
  assert.equal(reorderReview.safeParse({reason:'Checked current count',reviewed:false}).success,false);
});
