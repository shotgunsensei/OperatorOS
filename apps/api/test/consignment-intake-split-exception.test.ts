import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseConsignmentSplitException, matchesSplitExceptionPredecessor} from '../src/lib/industry/consignment-split-exception.js';
const id='11111111-1111-4111-8111-111111111111';
const body={consignorId:id,agreementId:id,agreementVersion:2,baseShareBps:6025,exceptionShareBps:5750,sku:' sku-1 ',
  askingCents:1800,itemTitle:'Tagged item',reference:'review-001',reason:'Management reviewed a one-item exception.',verified:true};
test('only one exact active predecessor and finite, different whole basis points qualify',()=>{
 const parsed=parseConsignmentSplitException(body);
 assert.equal(parsed.sku,'SKU-1');
 assert.equal(parsed.reference,'REVIEW-001');
 assert(matchesSplitExceptionPredecessor(parsed,{id,version:2,data:{consignorShareBps:6025}}));
 assert(!matchesSplitExceptionPredecessor(parsed,{id,version:3,data:{consignorShareBps:6025}}));
 assert(!matchesSplitExceptionPredecessor(parsed,{id,version:2,data:{consignorShareBps:6000}}));
 for(const patch of [{exceptionShareBps:6025},{exceptionShareBps:10001},{exceptionShareBps:50.5},{reason:''},{approvedExternally:true}])
   assert.throws(()=>parseConsignmentSplitException({...body,...patch}));
});
