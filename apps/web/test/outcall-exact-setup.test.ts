import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeOutCallPhone,maskedOutCallPhone,exactVerificationReceipt,initialCallbackProfile,validCallbackProfile} from '../src/components/module-shells/outcall-exact-setup.ts';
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
