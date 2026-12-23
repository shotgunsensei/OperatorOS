import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {exactPrivateReport,exactPrivateFollowup,exactPrivateReview} from '../src/components/industry/property-private-exact-receipts.ts';
const receipt={id:'original',status:'received',version:1,update:null};
test('report receipt must match original ID and valid status/version/update',()=>{
 assert.equal(exactPrivateReport(receipt,'original'),true);
 for(const patch of [{id:'other'},{status:'unknown'},{version:0},{version:'1'},{update:{private:'wrong'}}]){
  assert.equal(exactPrivateReport({...receipt,...patch},'original'),false);
 }
 assert.equal(exactPrivateReport(null,'original'),false);
});
test('follow-up and assigned review require exact original identity and non-malformed response',()=>{
 const note={id:'draft',note:'Check gate',receivedAt:'2026-12-22T13:00:00Z'};
 assert.equal(exactPrivateFollowup(note,'draft','Check gate'),true);
 for(const patch of [{id:'other'},{note:'Other private note'},{receivedAt:'not a date'}])assert.equal(exactPrivateFollowup({...note,...patch},'draft','Check gate'),false);
 const review={...receipt,description:'Check gate',internalNote:null};
 assert.equal(exactPrivateReview(review,'original'),true);
 assert.equal(exactPrivateReview({...review,id:'other'},'original'),false);
 assert.equal(exactPrivateReview({...review,internalNote:42},'original'),false);
 assert.equal(exactPrivateReview({...review,description:null},'original'),false);
});
