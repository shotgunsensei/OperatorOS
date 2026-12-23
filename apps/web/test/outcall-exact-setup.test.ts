import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeOutCallPhone,maskedOutCallPhone,exactVerificationReceipt,initialCallbackProfile,validCallbackProfile,exactOutCallScheduleReceipt,outCallScheduleScopeMatches,outCallScheduleOwnerMatches} from '../src/components/module-shells/outcall-exact-setup.ts';
test('callback profile is only auto-selected when there is one initial choice; no fallback on removal',()=>{
  const profiles=[{id:'first'},{id:'second'}];
  assert.equal(initialCallbackProfile(profiles),'');
  assert.equal(initialCallbackProfile([profiles[1]]),'second');
  assert.equal(validCallbackProfile(profiles,'second'),true);
  assert.equal(validCallbackProfile([profiles[0]],'second'),false);
});
test('verification normalizes phone and matches exact masked provider receipt',()=>{
  const phone=normalizeOutCallPhone('+1 (555) 123-4567');
  assert.equal(phone,'+15551234567');
  assert.equal(normalizeOutCallPhone('555-123-4567'),null);
  assert.equal(maskedOutCallPhone(phone!),' +15••••4567'.trim());
  assert.equal(exactVerificationReceipt(phone!,{started:true,phoneMasked:'+15••••4567'},'started'),true);
  assert.equal(exactVerificationReceipt(phone!,{started:true,phoneMasked:'+15••••9999'},'started'),false);
  assert.equal(exactVerificationReceipt(phone!,{verified:false,phoneMasked:'+15••••4567'},'verified'),false);
  assert.equal(exactVerificationReceipt(phone!,{verified:true,phoneMasked:'+15••••4567'},'verified'),true);
});
const basis={tenantId:'tenant',userId:'user',phoneMasked:'+15••••4567',phoneVerifiedAt:'2027-06-10T10:00:00Z'};
const request={profileId:'profile',idempotencyKey:'key-1',runAt:'2027-06-10T12:00:00Z'};
const call={id:'call',tenantId:'tenant',userId:'user',profileId:'profile',idempotencyKey:'key-1',
 destinationMasked:'+15••••4567',source:'web',status:'scheduled',scheduledAt:'2027-06-10T12:00:00.000Z'};
test('schedule receipt verifies exact request key, user, tenant, destination, profile and explicit time',()=>{
 assert.equal(exactOutCallScheduleReceipt(basis,request,{call,replayed:false}),true);
 assert.equal(exactOutCallScheduleReceipt(basis,request,{call:{...call,status:'completed'},replayed:true}),true);
 for(const change of [{tenantId:'other'},{userId:'other'},{profileId:'other'},{idempotencyKey:'other'},{destinationMasked:'+15••••9999'},{source:'sms'},
 {scheduledAt:'2027-06-10T13:00:00Z'},{id:''},{status:'unknown'}]){
  assert.equal(exactOutCallScheduleReceipt(basis,request,{call:{...call,...change},replayed:false}),false);
 }
 assert.equal(exactOutCallScheduleReceipt(basis,request,{call:{id:'call'}}),false);
});
test('retry can only use the original verified account and phone verification revision',()=>{
 assert.equal(outCallScheduleScopeMatches(basis,basis,'tenant'),true);
 assert.equal(outCallScheduleScopeMatches(basis,{...basis,phoneVerifiedAt:'2027-06-10T11:00:00Z'},'tenant'),false);
 assert.equal(outCallScheduleScopeMatches(basis,{...basis,userId:'other'},'tenant'),false);
 assert.equal(outCallScheduleScopeMatches(basis,basis,'other'),false);
});

test('read-only recovery permits changed verification but never changed tenant or user',()=>{
 assert.equal(outCallScheduleOwnerMatches(basis,{...basis,phoneVerifiedAt:null},'tenant'),true);
 assert.equal(outCallScheduleOwnerMatches(basis,{...basis,phoneMasked:'+15••••9999'},'tenant'),true);
 assert.equal(outCallScheduleOwnerMatches(basis,{...basis,userId:'other'},'tenant'),false);
 assert.equal(outCallScheduleOwnerMatches(basis,basis,'other'),false);
});
