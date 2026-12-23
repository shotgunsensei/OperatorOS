import assert from 'node:assert/strict';
import test from 'node:test';
import {parseOutCallReviewedPhone,outCallReviewedPhoneMatches} from '../src/lib/outcall-reviewed-phone.js';
const basis={expectedPhoneMasked:'+12••••0102',expectedPhoneVerifiedAt:'2027-06-10T10:00:00.000Z'};
test('reviewed phone accepts an exact mask and absolute verification instant together, not a raw destination',()=>{
 assert.deepEqual(parseOutCallReviewedPhone({}),{kind:'legacy'});
 assert.deepEqual(parseOutCallReviewedPhone(basis),{kind:'reviewed',phoneMasked:basis.expectedPhoneMasked,verifiedAt:Date.parse(basis.expectedPhoneVerifiedAt)});
 for(const bad of [{expectedPhoneMasked:basis.expectedPhoneMasked},{expectedPhoneVerifiedAt:basis.expectedPhoneVerifiedAt},
 {...basis,expectedPhoneMasked:'+12025550102'},{...basis,expectedPhoneVerifiedAt:'2027-06-10T10:00:00'},
 {...basis,expectedPhoneVerifiedAt:null},{...basis,expectedPhoneVerifiedAt:'2027-02-30T10:00:00Z'},
 {...basis,expectedPhoneVerifiedAt:'2027-06-10 10:00:00.123456'},
 {...basis,expectedPhoneVerifiedAt:'2027-06-10T10:00:00.123456Z'},
 {...basis,expectedPhoneVerifiedAt:'2027-06-10T10:00:00.000+00:00'}])
  assert.deepEqual(parseOutCallReviewedPhone(bad),{kind:'invalid'});
});
test('changed phone or verification revision is rejected before new scheduling, legacy callers still use locked server phone',()=>{
 const reviewed=parseOutCallReviewedPhone(basis);
 assert.equal(outCallReviewedPhoneMatches(reviewed,basis.expectedPhoneMasked,new Date(basis.expectedPhoneVerifiedAt)),true);
 assert.equal(outCallReviewedPhoneMatches(reviewed,'+12••••0103',new Date(basis.expectedPhoneVerifiedAt)),false);
 assert.equal(outCallReviewedPhoneMatches(reviewed,basis.expectedPhoneMasked,'2027-06-10T10:01:00Z'),false);
 assert.equal(outCallReviewedPhoneMatches(reviewed,basis.expectedPhoneMasked,null),false);
 assert.equal(outCallReviewedPhoneMatches({kind:'invalid'},basis.expectedPhoneMasked,basis.expectedPhoneVerifiedAt),false);
 assert.equal(outCallReviewedPhoneMatches({kind:'legacy'},basis.expectedPhoneMasked,basis.expectedPhoneVerifiedAt),true);
});
