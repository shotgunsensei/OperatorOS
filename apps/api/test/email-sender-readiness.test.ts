import assert from 'node:assert/strict';
import test from 'node:test';
import {checkTransactionalSender,formatTransactionalSender} from '../src/lib/email-sender-readiness.js';
const env={EMAIL_FROM:'OperatorOS <private-fixture@sender.example>',INVITE_FROM_EMAIL:'fallback@other.example',RESEND_API_KEY:'re_fixture_dummy'};
const exact={name:'sender.example',status:'verified',capabilities:{sending:'enabled'},click_tracking:false};
const list=(data:unknown[],has_more=false)=>Response.json({object:'list',data,has_more});
const fixture=(response:Response)=>async (url:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal(String(url),'https://api.resend.com/domains?limit=100');
  assert.equal(init?.method,'GET');
  assert.equal(init?.redirect,'error');
  assert.equal(new Headers(init?.headers).get('authorization'),'Bearer re_fixture_dummy');
  assert.ok(init?.signal);
  return response;
};
test('exact domain, selected source, capability and click tracking are checked by one non-mutating GET',async()=>{
  const result=await checkTransactionalSender(env,fixture(list([exact])));
  assert.equal(result.status,'domain_verified_sending_enabled');
  assert.equal(result.senderSource,'EMAIL_FROM');
  assert.equal(result.clickTracking,'disabled');
  assert.equal(result.inboxDeliveryVerified,false);
  const output=formatTransactionalSender(result);
  assert.ok(output.includes('sender.example'));
  assert.ok(!output.includes('private-fixture'));
  assert.ok(!output.includes(env.RESEND_API_KEY));
  const fallback=await checkTransactionalSender({...env,EMAIL_FROM:undefined},fixture(list([{...exact,name:'other.example'}])));
  assert.equal(fallback.senderSource,'INVITE_FROM_EMAIL');
  assert.equal(fallback.status,'domain_verified_sending_enabled');
});
test('incomplete configuration never reads provider, even when a fallback exists',async()=>{
  const noFetch=async()=>{throw new Error('unexpected provider call')};
  for(const [override,status] of [
    [{EMAIL_FROM:'broken'},'sender_invalid'],[{EMAIL_FROM:'test@resend.dev'},'testing_domain'],[{RESEND_API_KEY:undefined},'key_missing'],[{RESEND_API_KEY:'invalid'},'key_invalid']
  ] as const){
    let calls=0;
    const result=await checkTransactionalSender({...env,...override},async()=>{calls++;return noFetch();});
    assert.equal(result.status,status);assert.equal(calls,0);
  }
});
test('scope denial is never treated as failed sender verification or disclosed raw',async()=>{
  for(const [http,name,status] of [[401,'restricted_api_key','read_restricted'],[403,'validation_error','auth_or_scope_unconfirmed'],[401,'missing_api_key','auth_or_scope_unconfirmed'],[429,'rate_limit_exceeded','provider_unavailable']] as const){
    const result=await checkTransactionalSender(env,fixture(Response.json({name,message:'private-error-fixture'},{status:http})));
    assert.equal(result.status,status);
    assert.ok(!formatTransactionalSender(result).includes('private-error-fixture'));
  }
  assert.equal((await checkTransactionalSender(env,async()=>{throw new Error('private-network-fixture');})).status,'provider_unavailable');
});
test('exact domain status is distinct from missing, incomplete, ambiguous or unavailable list results',async()=>{
  for(const [rows,more,status] of [
    [[{...exact,name:'sub.sender.example'}],false,'domain_not_listed'],[[],true,'domain_list_incomplete'],
    [[exact,exact],false,'response_unconfirmed'],[[{...exact,status:'pending'}],false,'domain_not_verified'],
    [[{...exact,capabilities:{sending:'disabled'}}],false,'domain_sending_disabled'],
    [[{...exact,capabilities:undefined}],false,'domain_verified_sending_unknown']
  ] as const){
    assert.equal((await checkTransactionalSender(env,fixture(list([...rows],more)))).status,status);
  }
  const tracked=await checkTransactionalSender(env,fixture(list([{...exact,click_tracking:true}])));
  assert.equal(tracked.clickTracking,'enabled');
  assert.equal((await checkTransactionalSender(env,fixture(Response.json({data:[]})))).status,'response_unconfirmed');
});
