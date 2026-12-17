import test from 'node:test';
import assert from 'node:assert/strict';
import {canRecordReturnMedium,parseReturnMediumReview} from '../src/lib/industry/consignment-return-medium-review.js';
const rid='11111111-1111-4111-8111-111111111111';
const r={returnId:rid,returnVersion:1,cents:2510,refundReference:'ORIG-REFUND',medium:'documented_external_store_credit',
  evidenceReference:'REVIEW-EVIDENCE',reason:'Reviewed the original outside record.',priorReviewId:null,reviewed:true};
test('only exact reviewed scope, action and follow-up can classify an outside medium',()=>{
 assert.equal(parseReturnMediumReview(r).refundReference,'ORIG-REFUND');
 for(const candidate of [{buyerId:'known'}, {cents:25.10},{medium:'issue_credit'},{reason:''},{priorReviewId:'conflict'}]){
  assert.throws(()=>parseReturnMediumReview({...r,...candidate}));
 }
 assert(canRecordReturnMedium('recorded_actor','independent',null,[],r.medium));
 assert(!canRecordReturnMedium('recorded_actor','recorded_actor',null,[],r.medium));
 assert(canRecordReturnMedium('recorded_actor','independent',rid,[{id:rid,medium:'unresolved'}],r.medium));
 assert(!canRecordReturnMedium('recorded_actor','independent',rid,[{id:rid,medium:'external_card'}],r.medium));
 assert(!canRecordReturnMedium('recorded_actor','independent',rid,[{id:rid,medium:'unresolved'}],'unresolved'));
});
