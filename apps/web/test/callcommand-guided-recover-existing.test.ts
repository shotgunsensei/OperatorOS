import assert from 'node:assert/strict';
import test from 'node:test';
import {exactRecoveredSetup} from '../src/components/module-shells/callcommand-exact-setup.ts';
const tenant='tenant',id='44444444-4444-4444-8444-444444444444',phone='+19105550604',numberOrderId='55555555-5555-4555-8555-555555555555';
const before={id,tenantId:tenant,phone,profileId:'profile',flowId:'flow',monthlyAmountCents:500,idempotencyKey:'setup-existing',status:'provisioning',channelId:null,lastErrorCode:'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED'};
const after={...before,status:'attention',channelId:'channel',lastErrorCode:'NUMBER_RECOVERED_REPAIR_REQUIRED'};
const receipt={tenantId:tenant,setupOrderId:id,numberOrderId,phone,channelId:'channel',state:'attention',duplicate:false,readyForLiveCalls:false};
test('recovery receipt confirms the exact previously owned paused line and never implies go-live',()=>{
 assert.equal(exactRecoveredSetup(before,receipt,after,tenant,numberOrderId),true);
 for(const patch of [{tenantId:'other'},{setupOrderId:'other'},{numberOrderId:'other'},{phone:'+19105550601'},{channelId:'other'},{state:'ready'},{readyForLiveCalls:true}]){
  assert.equal(exactRecoveredSetup(before,{...receipt,...patch},after,tenant,numberOrderId),false);
 }
 assert.equal(exactRecoveredSetup(before,{...receipt,duplicate:true},after,tenant,numberOrderId),true);
 assert.equal(exactRecoveredSetup(before,receipt,{...after,lastErrorCode:null},tenant,numberOrderId),false);
});
