import assert from 'node:assert/strict';
import test from 'node:test';
import {quickPickPreview} from '../src/components/industry/food-quick-pick-preview.ts';

test('only a single ordinary variant previews an immediate add',()=>{
  const ordinary={variants:[{priceCents:200}],modifierGroups:[]};
  assert.deepEqual(quickPickPreview(ordinary),{baseCents:200,from:false,review:false});
  assert.deepEqual(quickPickPreview({...ordinary,allergyNotes:'Wheat'}),{baseCents:200,from:false,review:true});
  assert.deepEqual(quickPickPreview({...ordinary,modifierGroups:[{}]}),{baseCents:200,from:false,review:true});
  assert.deepEqual(quickPickPreview({...ordinary,variants:[{priceCents:300},{priceCents:200}]}),{baseCents:200,from:true,review:true});
});
test('unverified prices do not produce a base estimate',()=>{
  for(const variants of [[],[{priceCents:0.5}],[{priceCents:200},{priceCents:-1}]]){
    assert.equal(quickPickPreview({variants,modifierGroups:[]}).baseCents,null);
  }
});
