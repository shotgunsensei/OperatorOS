import assert from 'node:assert/strict';
import test from 'node:test';
import { newPurchaseIntent, readPurchaseIntent, matchesPurchaseQuote, exactCheckoutPurchase, exactPurchaseStatus } from '../src/components/module-shells/torqueshed-exact-purchase.ts';
const diagnostic='a0000000-0000-4000-8000-000000000001';
const id='b0000000-0000-4000-8000-000000000001';
const quote={key:'roadside', units:25000, amountMinor:500, currency:'usd'};
const readiness={providerMode:'test',catalogVersion:'v1'};
const intent=newPurchaseIntent(diagnostic,quote,readiness,'key-original-123')!;
test('reload preserves exact diagnostic, pack, quote, provider mode and original idempotency key',()=>{
  assert.deepEqual(readPurchaseIntent(JSON.stringify(intent)),intent);
  assert.equal(matchesPurchaseQuote(intent,diagnostic,quote,readiness),true);
  assert.equal(matchesPurchaseQuote(intent,'different',quote,readiness),false);
  assert.equal(matchesPurchaseQuote(intent,diagnostic,{...quote,amountMinor:600},readiness),false);
  assert.equal(matchesPurchaseQuote(intent,diagnostic,quote,{...readiness,providerMode:'live'}),false);
  assert.throws(()=>readPurchaseIntent('{"key":"bad"}'));
});
test('checkout receipt accepts only exact diagnostic/package/units/price/mode and binds its ID',()=>{
  const receipt={id,diagnosticSessionId:diagnostic,packageKey:quote.key,units:'25000',amountMinor:'500',currency:'usd',providerMode:'test',catalogVersion:'v1',status:'checkout_open'};
  assert.equal(exactCheckoutPurchase(intent,receipt),true);
  assert.equal(exactCheckoutPurchase(intent,{...receipt,amountMinor:501}),false);
  assert.equal(exactCheckoutPurchase(intent,{...receipt,diagnosticSessionId:'other'}),false);
  assert.equal(exactCheckoutPurchase({...intent,purchaseId:id},{...receipt,id:'c0000000-0000-4000-8000-000000000001'}),false);
});
test('only authoritative matched terminal statuses release the pending intent',()=>{
  const status={purchaseId:id,diagnosticSessionId:diagnostic,packageKey:quote.key,units:25000,amountMinor:500,currency:'usd',providerMode:'test',catalogVersion:'v1',authority:'operatoros_ledger',state:'credited',terminal:true,credited:true,balance:25000,settlementPolicy:{state:'none',units:0}};
  assert.equal(exactPurchaseStatus(id,status,{...intent,purchaseId:id}),true);
  assert.equal(exactPurchaseStatus(id,{...status,credited:false},{...intent,purchaseId:id}),false);
  assert.equal(exactPurchaseStatus(id,{...status,purchaseId:'other'},{...intent,purchaseId:id}),false);
  assert.equal(exactPurchaseStatus(id,{...status,authority:'other'},{...intent,purchaseId:id}),false);
  assert.equal(exactPurchaseStatus(id,{...status,state:'paid_pending_credit',terminal:false,credited:false},{...intent,purchaseId:id}),true);
  assert.equal(exactPurchaseStatus(id,{...status,state:'paid_pending_credit',terminal:true,credited:false},{...intent,purchaseId:id}),false);
});

test('unbound return requires the exact original request key and immutable receipt before recovery',()=>{
  const status={purchaseId:id,diagnosticSessionId:diagnostic,packageKey:quote.key,units:25000,amountMinor:500,currency:'usd',providerMode:'test',catalogVersion:'v1',authority:'operatoros_ledger',state:'credited',terminal:true,credited:true,balance:25000,settlementPolicy:{state:'none',units:0}};
  assert.equal(exactPurchaseStatus(id,status,intent),false);
  assert.equal(exactPurchaseStatus(id,{...status,idempotencyKey:'different-key'},intent),false);
  assert.equal(exactPurchaseStatus(id,{...status,idempotencyKey:intent.key,amountMinor:501},intent),false);
  assert.equal(exactPurchaseStatus(id,{...status,idempotencyKey:intent.key},intent),true);
  assert.equal(exactPurchaseStatus(id,{...status,idempotencyKey:intent.key,state:'payment_pending',terminal:false,credited:false},intent),true);
  assert.equal(exactPurchaseStatus(id,{...status,idempotencyKey:'different-key'},{...intent,purchaseId:id}),false);
});
