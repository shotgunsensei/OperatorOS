import assert from 'node:assert/strict';
import test from 'node:test';
import {exactRepairedSetup} from '../src/components/module-shells/callcommand-exact-setup.ts';
const tenant='tenant',id='44444444-4444-4444-8444-444444444444',phone='+19105550604',channelId='line';
const before={id,tenantId:tenant,phone,profileId:'profile',flowId:'flow',monthlyAmountCents:500,idempotencyKey:'setup-existing',status:'attention',channelId,lastErrorCode:'NUMBER_RECOVERED_REPAIR_REQUIRED'};
const result={tenantId:tenant,channelId,phone,repaired:true,readyForActivation:true,readyForLiveCalls:false,lifecycleState:'ACTIVE'};
const after={...before,status:'ready',lastErrorCode:null};
test('guided repair confirms the same saved line without treating readiness as activation',()=>{
 assert.equal(exactRepairedSetup(before,result,after,tenant),true);
 for(const patch of [{tenantId:'other'},{phone:'+19105550601'},{channelId:'other'},{readyForLiveCalls:true},{lifecycleState:'ACTION_REQUIRED'}])
  assert.equal(exactRepairedSetup(before,{...result,...patch},after,tenant),false);
 assert.equal(exactRepairedSetup(before,result,{...after,channelId:'other'},tenant),false);
 assert.equal(exactRepairedSetup(before,{...result,readyForActivation:false,lifecycleState:'ACTION_REQUIRED'},before,tenant),true);
});
