import test from 'node:test';
import assert from 'node:assert/strict';
import {churchReviewedOpenObligation} from '../src/components/industry/church-review-open-obligation.ts';
test('review handoff requires one exact current open unallocated role and a signed open flag',()=>{
  const slot={id:'slot',version:4,coverageStatus:'open',volunteer:null,flags:['open']};
  assert.equal(churchReviewedOpenObligation([slot,{...slot,id:'other'}],'slot',4),true);
  for(const rows of [[{...slot,version:5}],[{...slot,coverageStatus:'assigned'}],[{...slot,volunteer:'Name'}],
    [{...slot,flags:['proof-missing']}],[slot,{...slot,version:5}],[null,{id:'other'}]]) {
    assert.equal(churchReviewedOpenObligation(rows,'slot',4),false);
  }
  assert.equal(churchReviewedOpenObligation([slot],'slot',0),false);
});
