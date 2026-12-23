import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as setup from '../src/components/module-shells/callcommand-exact-setup.ts';

const search={country:'US',numberType:'local',areaCode:'910',locality:'',region:'NC',postalCode:'',contains:''};
const candidate={phoneE164:'+19105550101',isoCountry:'US',numberType:'local',capabilities:{voice:true},region:'NC'};
test('commercial number offers are bound to exact tenant and filters and are never purchasable after switching organization',()=>{
 const build=(setup as any).commercialNumberOffers;
 const current=(setup as any).commercialOfferCurrent;
 assert.equal(typeof build,'function');
 const offers=build({numbers:[candidate]},search,'tenant-a','request-1');
 assert.equal(offers.length,1);
 assert.equal(offers[0].uiIdempotencyKey,'commercial-number:request-1:+19105550101');
 assert.equal(current(offers[0],search,'tenant-a'),true);
 assert.equal(current(offers[0],search,'tenant-b'),false);
 assert.equal(current(offers[0],{...search,areaCode:'919'},'tenant-a'),false);
 assert.equal(current(offers[0],search,null),false);
 assert.equal(current({...offers[0],phoneE164:'+19105550222'},search,'tenant-a'),false);
});
test('commercial number inventory fails closed when it is malformed, mismatched, duplicated, or not voice capable',()=>{
 const build=(setup as any).commercialNumberOffers;
 assert.equal(typeof build,'function');
 assert.deepEqual(build({numbers:[]},search,'tenant-a','request-1'),[]);
 for(const invalid of [{},{numbers:[{...candidate,isoCountry:'CA'}]},{numbers:[{...candidate,phoneE164:'+19195550101'}]},
 {numbers:[{...candidate,numberType:'toll_free'}]},{numbers:[{...candidate,capabilities:{voice:false}}]},
 {numbers:[candidate,candidate]},{numbers:[{...candidate,phoneE164:'+19105550101',phone:'+19105550222'}]}]){
  assert.throws(()=>build(invalid,search,'tenant-a','request-1'),/could not verify/i);
 }
 assert.throws(()=>build({numbers:[candidate]},search,null,'request-1'),/could not verify/i);
});

test('number search diagnostics distinguish operator credentials, login, rate limit and bad filters without verbatim provider error',()=>{
 const explain=(setup as any).numberSearchMessage;
 assert.equal(typeof explain,'function');
 const hidden='raw Twilio token or internal diagnostics';
 assert.match(explain({code:'PROVIDER_SEARCH_AUTH_REQUIRED',status:409,error:hidden}),/support needs to check the Twilio connection/i);
 assert.match(explain({status:403,error:hidden}),/sign in again/i);
 assert.match(explain({code:'PROVIDER_SEARCH_RATE_LIMITED',status:503,error:hidden}),/too many requests.*wait/i);
 assert.match(explain({code:'PROVIDER_SEARCH_FILTER_REJECTED',status:400,error:hidden}),/fewer filters/i);
 assert.match(explain({status:503,error:hidden}),/temporarily unavailable/i);
 assert.doesNotMatch(explain({code:'unknown',error:hidden}),/raw Twilio token/);
});

test('commercial provision result must pin the exact request and distinguish a pending order from an acquired line',()=>{
 const expected={tenant:'tenant-a',phone:candidate.phoneE164,idempotencyKey:'commercial-number:request-1:'+candidate.phoneE164};
 const receipt={tenantId:expected.tenant,phone:expected.phone,idempotencyKey:expected.idempotencyKey,orderId:'order',channelId:null,state:'pending'};
 const read=(setup as any).commercialProvisionState;
 assert.equal(typeof read,'function');
 assert.equal(read({receipt,providerActionConfirmed:false},expected),'pending');
 const acquired={...receipt,channelId:'line',state:'acquired'};
 const result={receipt:acquired,providerActionConfirmed:true,readyForLiveCalls:false,lifecycleState:'ACTIVE',channel:{id:'line'}};
 assert.equal(read(result,expected),'acquired');
 for(const wrong of [{...result,receipt:{...acquired,tenantId:'tenant-b'}},{...result,receipt:{...acquired,phone:'+19105550999'}},
 {...result,receipt:{...acquired,idempotencyKey:'wrong'}},{...result,channel:{id:'other'}},{...result,providerActionConfirmed:false},
 {...result,readyForLiveCalls:true},{providerActionConfirmed:true,channel:{id:'line'}}])
 assert.equal(read(wrong,expected),'unverified');
});
