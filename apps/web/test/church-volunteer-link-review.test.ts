import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {exactLinkReview,linkActionAllowed} from '../src/components/industry/church-volunteer-link-review.ts';
const pair={userId:'user-a',volunteerId:'roster-a'};
test('only exact pair and recognized state are reviewable',()=>{
  assert.deepEqual(exactLinkReview(pair,{...pair,state:'available'}),{...pair,state:'available'});
  assert.equal(exactLinkReview(pair,{...pair,userId:'other',state:'linked'}),null);
  assert.equal(exactLinkReview(pair,{...pair,state:'unknown'}),null);
  assert.equal(exactLinkReview(pair,{linked:true}),null);
});
test('only reviewed available or linked pair permits its matching action',()=>{
  for(const state of ['available','linked','conflict','unavailable'] as const){
    const review={...pair,state};
    assert.equal(linkActionAllowed(pair,review,'link'),state==='available');
    assert.equal(linkActionAllowed(pair,review,'revoke'),state==='linked');
    assert.equal(linkActionAllowed({...pair,volunteerId:'other'},review,'revoke'),false);
  }
  assert.equal(linkActionAllowed(pair,null,'link'),false);
});
