import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesSnapProofGuide, matchesSnapProofGuideFamily } from '../src/components/module-shells/snapproof-guide-search.ts';

const item = {name:'Delivery condition',description:'Record cargo on arrival',defaultJobType:'delivery_condition',sections:[{label:'Packaging condition',guidance:'Record damaged seal'}]};
test('search finds names, job types and exact guide step terms',()=>{
  for(const q of ['delivery packaging','DAMAGED SEAL','delivery_condition','  cargo   arrival ']) assert.equal(matchesSnapProofGuide(item,q),true,q);
  assert.equal(matchesSnapProofGuide(item,'warranty'),false);
  assert.equal(matchesSnapProofGuide(item,''),true);
  assert.equal(matchesSnapProofGuide({name:'Other',sections:null},'delivery'),false);
});

test('capture guide family and search combine without exposing custom guides under built-ins',()=>{
 const food={name:'Food truck shift close evidence',defaultJobType:'food_truck_shift_close',isSystem:true,sections:[{label:'Stock and cleanup exceptions'}]};
 assert.equal(matchesSnapProofGuideFamily(food,'operations'),true);
 assert.equal(matchesSnapProofGuide(food,'cleanup stock'),true);
 assert.equal(matchesSnapProofGuideFamily(food,'trade'),false);
 assert.equal(matchesSnapProofGuideFamily({...food,isSystem:false},'operations'),false);
 assert.equal(matchesSnapProofGuideFamily({...food,isSystem:false},'custom'),true);
 assert.equal(matchesSnapProofGuideFamily({defaultJobType:'it_change_acceptance',isSystem:true},'it'),true);
 assert.equal(matchesSnapProofGuideFamily({defaultJobType:'permit_inspection_readiness',isSystem:true},'trade'),true);
});
