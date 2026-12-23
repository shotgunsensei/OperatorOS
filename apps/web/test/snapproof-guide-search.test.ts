import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesSnapProofGuide } from '../src/components/module-shells/snapproof-guide-search.ts';

const item = {name:'Delivery condition',description:'Record cargo on arrival',defaultJobType:'delivery_condition',sections:[{label:'Packaging condition',guidance:'Record damaged seal'}]};
test('search finds names, job types and exact guide step terms',()=>{
  for(const q of ['delivery packaging','DAMAGED SEAL','delivery_condition','  cargo   arrival ']) assert.equal(matchesSnapProofGuide(item,q),true,q);
  assert.equal(matchesSnapProofGuide(item,'warranty'),false);
  assert.equal(matchesSnapProofGuide(item,''),true);
  assert.equal(matchesSnapProofGuide({name:'Other',sections:null},'delivery'),false);
});
