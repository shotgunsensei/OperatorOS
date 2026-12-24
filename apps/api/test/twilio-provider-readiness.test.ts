import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkPlatformTwilioProviderSetup, formatPlatformTwilioProviderSetup, type PlatformTwilioDiagnosticInputs } from '../src/lib/twilio-provider-readiness.js';

const ACCOUNT='AC'+'a'.repeat(32), OTHER='AC'+'b'.repeat(32), KEY='SK'+'c'.repeat(32);
const SECRET='SyntheticOnlyCredential123456789', VERIFY='VA'+'d'.repeat(32), NUMBER='PN'+'e'.repeat(32);
const CALL='+12025550123', OUT='+12025550124';
function fixture() : PlatformTwilioDiagnosticInputs {
  const credentials={accountSid:ACCOUNT,authToken:SECRET,apiKeySid:KEY,source:'env' as const};
  return {
    callcommand:{credentials, sender:CALL, signingConfigured:true, verifyServiceSid:VERIFY},
    outcall:{credentials, sender:OUT, signingConfigured:true, verifyServiceSid:VERIFY},
  };
}
function json(value: unknown, status=200) {
  return Response.json(value,{status});
}
function mock(overrides: {account?:()=>Response, sender?:(phone:string)=>Response, verify?:()=>Response}={}) {
  const calls: Array<{kind:string, phone?:string}>=[];
  const fetcher: typeof fetch = async (input,init)=>{
    const url=new URL(String(input));
    assert.equal(init?.method,'GET');
    assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('cache-control'),'no-cache');
    assert.ok(init?.signal instanceof AbortSignal);
    assert.equal(new Headers(init?.headers).get('authorization'),'Basic '+Buffer.from(KEY+':'+SECRET).toString('base64'));
    if(url.hostname==='api.twilio.com' && url.pathname==='/2010-04-01/Accounts/'+ACCOUNT+'.json'){
      assert.equal(url.search,'');calls.push({kind:'account'});
      return overrides.account?.() ?? json({sid:ACCOUNT,status:'active'});
    }
    if(url.hostname==='api.twilio.com' && url.pathname==='/2010-04-01/Accounts/'+ACCOUNT+'/IncomingPhoneNumbers.json'){
      const phone=url.searchParams.get('PhoneNumber');
      assert.ok(phone===CALL||phone===OUT);
      assert.equal(url.searchParams.get('PageSize'),'2');
      assert.equal([...url.searchParams.keys()].length,2);
      calls.push({kind:'sender',phone});
      return overrides.sender?.(phone) ?? json({next_page_uri:null,incoming_phone_numbers:[{sid:NUMBER,account_sid:ACCOUNT,phone_number:phone,capabilities:{voice:true}}]});
    }
    assert.equal(url.hostname,'verify.twilio.com');
    assert.equal(url.pathname,'/v2/Services/'+VERIFY);
    assert.equal(url.search,'');calls.push({kind:'verify'});
    return overrides.verify?.() ?? json({sid:VERIFY,account_sid:ACCOUNT,private_data:SECRET});
  };
  return {fetcher,calls};
}

test('duplicate unowned senders remain blocked even with active account and exact Verify service',async()=>{
  const inputs=fixture();inputs.outcall.sender=CALL;
  const m=mock({sender:()=>json({next_page_uri:null,incoming_phone_numbers:[]})});
  const result=await checkPlatformTwilioProviderSetup(inputs,m.fetcher);
  assert.equal(result.distinctSenders,'conflict');
  for(const item of [result.callcommand,result.outcall]){
    assert.equal(item.account,'active');
    assert.equal(item.sender,'not_owned');
    assert.equal(item.verifyService,'account_verified');
    assert.equal(item.senderSuffix,'0123');
  }
  assert.equal(result.providerReadChecksPassed,false);
  assert.equal(result.liveCallingVerified,false);
  assert.equal(m.calls.length,6);
  const serialized=JSON.stringify(result)+'\n'+formatPlatformTwilioProviderSetup(result);
  for(const value of [ACCOUNT,OTHER,KEY,SECRET,VERIFY,NUMBER,CALL,OUT])assert.ok(!serialized.includes(value));
  assert.match(serialized,/CONFLICT/);
  assert.match(serialized,/NOT validated/);
});

test('distinct exact owned voice senders and service association pass only read checks, not live calling',async()=>{
  const m=mock(), inputs=fixture();
  inputs.callcommand.signingConfigured=false;
  const r=await checkPlatformTwilioProviderSetup(inputs,m.fetcher);
  assert.equal(r.providerReadChecksPassed,true);
  assert.equal(r.liveCallingVerified,false);
  assert.equal(r.callcommand.signingTokenConfigured,false);
  assert.equal(r.distinctSenders,'distinct');
  assert.equal(r.callcommand.sender,'owned_voice_capable');
  assert.equal(r.outcall.sender,'owned_voice_capable');
  assert.equal(m.calls.length,6);
});

test('account rejection prevents downstream calls and distinguishes auth, inactivity, outage and mismatch',async()=>{
  for(const [account,expected] of [
    [()=>json({message:SECRET},401),'auth_required'],
    [()=>json({message:SECRET},403),'auth_required'],
    [()=>json({message:SECRET},429),'provider_unavailable'],
    [()=>json({message:SECRET},503),'provider_unavailable'],
    [()=>json({sid:ACCOUNT,status:'suspended'}),'inactive'],
    [()=>json({sid:OTHER,status:'active'}),'response_mismatch'],
  ] as const){
    const m=mock({account});
    const r=await checkPlatformTwilioProviderSetup(fixture(),m.fetcher);
    assert.equal(r.callcommand.account,expected);
    assert.equal(r.callcommand.sender,'not_checked');
    assert.equal(r.callcommand.verifyService,'not_checked');
    assert.equal(r.providerReadChecksPassed,false);
    assert.deepEqual(m.calls,[{kind:'account'},{kind:'account'}]);
    assert.ok(!formatPlatformTwilioProviderSetup(r).includes(SECRET));
  }
});

test('sender ownership is exact and complete; pagination or wrong account/number does not certify absence or ownership',async()=>{
  const responseRow=(phone:string)=>({sid:NUMBER,account_sid:ACCOUNT,phone_number:phone,capabilities:{voice:true}});
  for(const [sender,expected] of [
    [()=>json({next_page_uri:'/untrusted/next',incoming_phone_numbers:[] }),'response_mismatch'],
    [()=>json({incoming_phone_numbers:[] }),'response_mismatch'],
    [(phone:string)=>json({next_page_uri:null,incoming_phone_numbers:[{...responseRow(phone),account_sid:OTHER}]}),'response_mismatch'],
    [()=>json({next_page_uri:null,incoming_phone_numbers:[responseRow('+12025550199')]}),'response_mismatch'],
    [(phone:string)=>json({next_page_uri:null,incoming_phone_numbers:[responseRow(phone),responseRow(phone)]}),'response_mismatch'],
    [(phone:string)=>json({next_page_uri:null,incoming_phone_numbers:[{...responseRow(phone),capabilities:{voice:false}}]}),'owned_without_voice'],
    [()=>json({message:SECRET},401),'auth_required'],
    [()=>json({message:SECRET},503),'provider_unavailable'],
  ] as const){
    const m=mock({sender});
    const r=await checkPlatformTwilioProviderSetup(fixture(),m.fetcher);
    assert.equal(r.callcommand.sender,expected);
    assert.equal(r.callcommand.verifyService,'account_verified');
    assert.equal(r.providerReadChecksPassed,false);
    assert.equal(m.calls.length,6);
  }
});

test('Verify exact account binding, permission and missing-service cases never dispatch a challenge',async()=>{
  for(const [verify,expected] of [
    [()=>json({sid:VERIFY,account_sid:OTHER}),'response_mismatch'],
    [()=>json({sid:'VA'+'f'.repeat(32),account_sid:ACCOUNT}),'response_mismatch'],
    [()=>json({message:SECRET},404),'not_found_or_inaccessible'],
    [()=>json({message:SECRET},403),'auth_required'],
    [()=>json({message:SECRET},429),'provider_unavailable'],
  ] as const){
    const m=mock({verify});
    const r=await checkPlatformTwilioProviderSetup(fixture(),m.fetcher);
    assert.equal(r.callcommand.verifyService,expected);
    assert.equal(r.callcommand.sender,'owned_voice_capable');
    assert.equal(r.providerReadChecksPassed,false);
    assert.equal(m.calls.filter(x=>x.kind==='verify').length,2);
  }
});

test('malformed or absent settings do not result in guessed queries or unsafe fallback',async()=>{
  const inputs=fixture();
  inputs.callcommand.credentials={accountSid:'AC-invalid',authToken:SECRET,source:'connector'};
  inputs.outcall.sender='++12025550124';
  inputs.outcall.verifyServiceSid='VA-not-a-service';
  const m=mock(), r=await checkPlatformTwilioProviderSetup(inputs,m.fetcher);
  assert.equal(r.callcommand.account,'not_configured');
  assert.equal(r.callcommand.sender,'not_checked');
  assert.equal(r.outcall.sender,'invalid_format');
  assert.equal(r.outcall.verifyService,'invalid_format');
  assert.equal(r.outcall.account,'active');
  assert.equal(r.distinctSenders,'not_confirmed');
  assert.deepEqual(m.calls,[{kind:'account'}]);
});

test('identical digits-only settings expose a conflict but do not guess or look up a malformed number',async()=>{
  const inputs=fixture();
  inputs.callcommand.sender='12025550123';
  inputs.outcall.sender='12025550123';
  const m=mock(), r=await checkPlatformTwilioProviderSetup(inputs,m.fetcher);
  assert.equal(r.distinctSenders,'conflict');
  assert.equal(r.callcommand.sender,'invalid_format');
  assert.equal(r.outcall.sender,'invalid_format');
  assert.equal(r.providerReadChecksPassed,false);
  assert.equal(m.calls.filter(x=>x.kind==='sender').length,0);
});

test('explicit operator CLI refuses unspecified actions and never calls providers in CI',()=>{
  const script=fileURLToPath(new URL('../src/scripts/twilio-provider-readiness.ts',import.meta.url));
  for(const args of [[],['--apply'],['--check-provider','--apply'],['--check-provider']]){
    const child=spawnSync(process.execPath,['--import','tsx',script,...args],{
      env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',APP_ENV:'test',CI:'true'},encoding:'utf8',
    });
    assert.ifError(child.error);
    assert.equal(child.status,2,child.stderr);
    assert.match(child.stderr,args.length===1&&args[0]==='--check-provider'?/disabled in test and CI/:/Usage:/);
    assert.equal(child.stdout,'');
  }
});
