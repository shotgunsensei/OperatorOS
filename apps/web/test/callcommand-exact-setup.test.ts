import assert from 'node:assert/strict';
import test from 'node:test';
import { exactSetupOrder, exactContinuedOrder, setupActivationFacts, exactActivationReceipt, readSavedSetup, readOriginalSetupSelection,setupSelectionStorageKey,readSetupSelectionMarker,voiceReadiness } from '../src/components/module-shells/callcommand-exact-setup.ts';
const tenant='tenant-a',id='44444444-4444-4444-8444-444444444444',profileId='profile',flowId='flow',channelId='channel',phone='+19105550101';
const choice={tenant,phone,profileId,flowId,monthlyAmountCents:500,idempotencyKey:'setup:exact-key'};
const selected={id,tenantId:tenant,phone,profileId,flowId,monthlyAmountCents:'500',idempotencyKey:choice.idempotencyKey,status:'selected',channelId:null};
test('exact number selection rejects a different latest order, tenant, phone, price or assignment',()=>{
 assert.equal(exactSetupOrder(selected,tenant,id,choice),true);
 for(const patch of [{id:'other'},{tenantId:'other'},{phone:'+19105550102'},{monthlyAmountCents:'800'},{flowId:'other'},{idempotencyKey:'different'}]){
  assert.equal(exactSetupOrder({...selected,...patch},tenant,id,choice),false);
 }
});
test('continue requires the exact original saved order and consistent channel/state',()=>{
 const ready={...selected,status:'ready',channelId};
 assert.equal(exactContinuedOrder(selected,{state:'ready',channelId},ready,tenant),true);
 assert.equal(exactContinuedOrder(selected,{state:'ready',channelId:'wrong'},ready,tenant),false);
 assert.equal(exactContinuedOrder(selected,{state:'ready',channelId},{...ready,id:'other'},tenant),false);
 assert.equal(exactContinuedOrder(selected,{state:'awaiting_payment',checkoutUrl:'http://bad.invalid'},{...selected,status:'awaiting_payment'},tenant),false);
});
test('activation and repair fail closed unless exact selected channel/assignment and full provider evidence agree',()=>{
 const order={...selected,channelId,status:'ready'};
 const channel={id:channelId,phoneE164:phone,dialNumber:phone,profileId,activeFlowId:flowId,status:'active',lifecycleState:'ACTIVE',
   providerReady:true,profileReady:true,workflowReady:true,providerNumberStatus:'active',providerVerifiedAt:'2026-12-22T12:00:00Z',
   healthStatus:'healthy',healthCheckedAt:'2026-12-22T12:00:00Z',routingMode:'general',billingStatus:'active'};
 const valid=setupActivationFacts(order,channel,true);
 assert.equal(valid.canActivate,true);assert.equal(valid.exactChannel,true);
 assert.equal(setupActivationFacts(order,{...channel,phoneE164:'+19105550102'},true).canRepair,false);
 assert.equal(setupActivationFacts(order,{...channel,workflowReady:false},true).canActivate,false);
 assert.equal(setupActivationFacts(order,{...channel,providerVerifiedAt:null},true).canActivate,false);
 assert.equal(setupActivationFacts(order,channel,false).canActivate,false);
 assert.equal(exactActivationReceipt({activationChannelId:channelId,runtime:{realtimeEnabled:true}},channelId),true);
 assert.equal(exactActivationReceipt({activationChannelId:'wrong',runtime:{realtimeEnabled:true}},channelId),false);
});
test('saved setup read accepts explicit empty or exact order, never malformed or wrong tenant',()=>{
 assert.equal(readSavedSetup({order:null},tenant),null);
 assert.deepEqual(readSavedSetup({order:selected},tenant),selected);
 assert.throws(()=>readSavedSetup({},tenant));
 assert.throws(()=>readSavedSetup(null,tenant));
 assert.throws(()=>readSavedSetup({order:{...selected,tenantId:'different'}},tenant));
 assert.throws(()=>readSavedSetup({order:null},tenant,selected));
});
test('commitment only allowed after explicit current voice readiness',()=>{
 for(const status of [undefined,null,{}, {readiness:{}},{readiness:{realtimeConfigured:false}},{readiness:{realtimeConfigured:'true'}}]){
  assert.notEqual(voiceReadiness(status), 'ready');
 }
 assert.equal(voiceReadiness({readiness:{realtimeConfigured:false}}),'unconfigured');
 assert.equal(voiceReadiness({readiness:{realtimeConfigured:true}}),'ready');
});

test('real commercial workspace uses dialNumber, not the masked-out phoneE164 column',()=>{
 const order={...selected,channelId,status:'ready'};
 const actual={id:channelId,dialNumber:phone,profileId,activeFlowId:flowId,status:'active',lifecycleState:'ACTIVE',
  providerReady:true,profileReady:true,workflowReady:true,providerNumberStatus:'active',providerVerifiedAt:'2026-12-22T12:00:00Z',
  healthStatus:'healthy',healthCheckedAt:'2026-12-22T12:00:00Z',routingMode:'general',billingStatus:'active'};
 assert.equal(setupActivationFacts(order,actual,true).canActivate,true);
 assert.equal(setupActivationFacts(order,{...actual,dialNumber:'+19105550102'},true).canActivate,false);
 assert.equal(setupActivationFacts(order,{...actual,phoneE164:'+19105550102'},true).canActivate,false);
 assert.equal(setupActivationFacts(order,{...actual,dialNumber:undefined},true).canActivate,false);
});

test('original selection lookup never accepts another order, tenant, choice or price',()=>{
 assert.deepEqual(readOriginalSetupSelection({order:selected},choice,tenant),selected);
 assert.equal(readOriginalSetupSelection({order:null},choice,tenant),null);
 for(const mismatch of [{...selected,idempotencyKey:'other-key'},{...selected,tenantId:'other'},{...selected,phone:'+19105550102'},{...selected,flowId:'other'},{...selected,monthlyAmountCents:800}])
  assert.throws(()=>readOriginalSetupSelection({order:mismatch},choice,tenant));
 assert.throws(()=>readOriginalSetupSelection({},choice,tenant));
 assert.throws(()=>readOriginalSetupSelection({order:selected},choice,'other'));
});

test('pending number marker survives reload only for the same signed actor and tenant',()=>{
 const actor='actor-a', serialized=JSON.stringify({...choice,actor});
 assert.notEqual(setupSelectionStorageKey(actor,tenant),setupSelectionStorageKey('actor-b',tenant));
 assert.notEqual(setupSelectionStorageKey(actor,tenant),setupSelectionStorageKey(actor,'tenant-b'));
 assert.deepEqual(readSetupSelectionMarker(serialized,actor,tenant),choice);
 assert.equal(readSetupSelectionMarker(null,actor,tenant),null);
 for(const value of [{...choice,actor:'actor-b'},{...choice,actor,tenant:'tenant-b'},{...choice,actor,phone:'123'},{...choice,actor,monthlyAmountCents:'500'},{...choice,actor,idempotencyKey:'new-choice'}]){
  assert.throws(()=>readSetupSelectionMarker(JSON.stringify(value),actor,tenant));
 }
 assert.throws(()=>readSetupSelectionMarker(serialized,'',tenant));
 assert.throws(()=>readSetupSelectionMarker('{',actor,tenant));
});

import * as setupGuide from '../src/components/module-shells/callcommand-exact-setup.ts';
const {setupNextAction}=setupGuide;
const baseGuide={order:selected,readiness:'ready' as const,canAdmin:true,canActivate:false,live:false,callVerified:false,checkoutAvailable:false,canRepair:false,exactChannel:false,billingReady:false};
test('guided next action prioritizes exact ownership and otherwise preserves the saved order',()=>{
 assert.equal(setupNextAction({...baseGuide,order:{...selected,lastErrorCode:'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED'},checkoutAvailable:true}).kind,'ownership');
 assert.equal(setupNextAction({...baseGuide,readiness:'unconfigured'}).kind,'voice');
 assert.equal(setupNextAction({...baseGuide,order:{...selected,status:'awaiting_payment'},checkoutAvailable:true}).kind,'payment');
 assert.equal(setupNextAction({...baseGuide,order:{...selected,status:'awaiting_payment'}}).kind,'settlement');
 assert.equal(setupNextAction(baseGuide).kind,'continue');
});
test('guided next action never recommends activation or repair against mismatched or stale readiness',()=>{
 const order={...selected,status:'ready',channelId};
 assert.equal(setupNextAction({...baseGuide,order,canRepair:true,exactChannel:false}).kind,'review');
 assert.equal(setupNextAction({...baseGuide,order,exactChannel:true,canRepair:true,billingReady:true,readiness:'unverified',canActivate:true,live:true}).kind,'refresh');
 assert.equal(setupNextAction({...baseGuide,order,exactChannel:true,billingReady:false,canRepair:true}).kind,'billing');
 assert.equal(setupNextAction({...baseGuide,order,exactChannel:true,billingReady:true,canRepair:true}).kind,'repair');
 assert.equal(setupNextAction({...baseGuide,order,exactChannel:true,billingReady:true,canActivate:true}).kind,'activate');
 assert.equal(setupNextAction({...baseGuide,order,exactChannel:true,billingReady:true,canActivate:true,live:true}).kind,'test-call');
 assert.equal(setupNextAction({...baseGuide,order,exactChannel:true,billingReady:true,canActivate:true,live:true,callVerified:true}).kind,'review-calls');
 assert.equal(setupNextAction({...baseGuide,canAdmin:false}).kind,'admin');
});
