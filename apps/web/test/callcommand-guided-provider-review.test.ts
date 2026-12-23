import assert from 'node:assert/strict';
import test from 'node:test';
import {setupNeedsProviderReview} from '../src/components/module-shells/callcommand-exact-setup.ts';
test('uncertain provider ownership remains review-only across saved setup reload',()=>{
 for(const lastErrorCode of ['CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED','CALLCOMMAND_NUMBER_ORDER_PENDING_REVIEW']){
  assert.equal(setupNeedsProviderReview({status:'selected',channelId:null,lastErrorCode}),true);
  assert.equal(setupNeedsProviderReview({status:'provisioning',channelId:null,lastErrorCode}),true);
  assert.equal(setupNeedsProviderReview({status:'ready',channelId:'verified',lastErrorCode}),false);
 }
 assert.equal(setupNeedsProviderReview({status:'awaiting_payment',channelId:null}),false);
 assert.equal(setupNeedsProviderReview(null),false);
});
