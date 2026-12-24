import assert from 'node:assert/strict';
import test from 'node:test';
import { clearTelephonyCache, resolveTelephonyConfig, resolveTelephonyRestCredentials, twilioVerificationFailure } from '../src/lib/telephony.js';

test('REST-only setup cannot require an already-owned sender and never authorizes voice configuration',async()=>{
  const keys=['NODE_ENV','APP_ENV','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_FROM_NUMBER','TWILIO_PUBLIC_BASE_URL','APP_URL','REPLIT_CONNECTORS_HOSTNAME','REPL_IDENTITY','WEB_REPL_RENEWAL'] as const;
  const previous=keys.map(key=>[key,process.env[key]] as const),priorFetch=globalThis.fetch;
  const account='AC'+'a'.repeat(32),token='synthetic-token-only';
  let proxyReads=0;
  globalThis.fetch=async(input,init)=>{
    assert.equal(String(input),'https://synthetic.invalid/api/v2/connection?include_secrets=true');
    assert.equal(init?.method,'GET');
    proxyReads++;
    return new Response(JSON.stringify({items:[{connector_name:'twilio',settings:{
      account_sid:'AC'+'b'.repeat(32),api_key:'SK'+'c'.repeat(32),api_key_secret:'synthetic-key-only'
    }}]}),{status:200});
  };
  try {
    for(const key of keys)delete process.env[key];
    process.env.NODE_ENV='test';process.env.APP_ENV='test';
    process.env.TWILIO_ACCOUNT_SID=account;process.env.TWILIO_AUTH_TOKEN=token;
    clearTelephonyCache();
    assert.equal(await resolveTelephonyConfig(),null);
    assert.deepEqual(await resolveTelephonyRestCredentials(),{accountSid:account,authToken:token,source:'env'});
    assert.equal(proxyReads,0);
    process.env.TWILIO_FROM_NUMBER='+12025550123';process.env.TWILIO_PUBLIC_BASE_URL='https://example.invalid';
    clearTelephonyCache();
    assert.equal((await resolveTelephonyConfig())?.fromNumber,'+12025550123');
    assert.deepEqual(await resolveTelephonyRestCredentials(),{accountSid:account,authToken:token,source:'env'});
    delete process.env.TWILIO_FROM_NUMBER;delete process.env.TWILIO_PUBLIC_BASE_URL;
    process.env.NODE_ENV='development';process.env.REPLIT_CONNECTORS_HOSTNAME='synthetic.invalid';process.env.REPL_IDENTITY='synthetic-repl';
    clearTelephonyCache();
    assert.equal(await resolveTelephonyConfig(),null);
    assert.deepEqual(await resolveTelephonyRestCredentials(),{accountSid:'AC'+'b'.repeat(32),authToken:'synthetic-key-only',apiKeySid:'SK'+'c'.repeat(32),source:'connector'});
    assert.equal(proxyReads,1);
    assert.equal(await resolveTelephonyConfig(),null);
    assert.equal(proxyReads,1);
  } finally {
    globalThis.fetch=priorFetch;
    for(const [key,value] of previous)if(value===undefined)delete process.env[key];else process.env[key]=value;
    clearTelephonyCache();
  }
});

test('Verify HTTP auth rejection is provider unavailable, never approval or a user code rejection',()=>{
  for(const action of ['start','check'] as const)for(const status of [401,403]){
    const result=twilioVerificationFailure({status,message:'secret must never leave'},action);
    assert.deepEqual(result,{ok:false,status:'provider_unavailable',reasonCode:'TWILIO_VERIFY_AUTH_REQUIRED'});
    assert.doesNotMatch(JSON.stringify(result),/secret must never leave/);
  }
  assert.deepEqual(twilioVerificationFailure({status:400},'check'),{ok:false,status:'failed',reasonCode:'TWILIO_VERIFY_CHECK_FAILED'});
  assert.deepEqual(twilioVerificationFailure({status:500},'start'),{ok:false,status:'failed',reasonCode:'TWILIO_VERIFY_DISPATCH_FAILED'});
});
