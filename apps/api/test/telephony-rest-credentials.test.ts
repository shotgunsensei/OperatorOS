import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { clearTelephonyCache, resolveTelephonyConfig, resolveTelephonyRestCredentials, resolvePlatformTelephonyDiagnosticInputs, restAuthHeader, verifyTwilioSignature, getTelephonyInfo, twilioVerificationFailure } from '../src/lib/telephony.js';

test('REST-only setup cannot require an already-owned sender and never authorizes voice configuration',async()=>{
  const keys=['NODE_ENV','APP_ENV','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_API_KEY_SID','TWILIO_API_KEY_SECRET','TWILIO_FROM_NUMBER','TWILIO_PUBLIC_BASE_URL','APP_URL','REPLIT_CONNECTORS_HOSTNAME','REPL_IDENTITY','WEB_REPL_RENEWAL'] as const;
  const previous=keys.map(key=>[key,process.env[key]] as const),priorFetch=globalThis.fetch;
  const account='AC'+'a'.repeat(32),token='synthetic-token-only';
  let proxyReads=0;
  globalThis.fetch=async(input,init)=>{
    assert.equal(String(input),'https://synthetic.invalid/api/v2/connection?include_secrets=true');
    assert.equal(init?.method,'GET');
    proxyReads++;
    return new Response(JSON.stringify({items:[{connector_name:'twilio',settings:{
      account_sid:'AC'+'b'.repeat(32),api_key:'SK'+'c'.repeat(32),api_key_secret:'SyntheticApiSecretConnector123456'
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
    assert.deepEqual(await resolveTelephonyRestCredentials(),{accountSid:'AC'+'b'.repeat(32),authToken:'SyntheticApiSecretConnector123456',apiKeySid:'SK'+'c'.repeat(32),source:'connector'});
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

test('explicit env REST key pair requires both fields and never substitutes its secret for webhook signing', async () => {
  const keys = ['NODE_ENV','APP_ENV','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_API_KEY_SID','TWILIO_API_KEY_SECRET','TWILIO_FROM_NUMBER','TWILIO_PUBLIC_BASE_URL','APP_URL','REPLIT_CONNECTORS_HOSTNAME','REPL_IDENTITY','WEB_REPL_RENEWAL'] as const;
  const previous=keys.map(key=>[key,process.env[key]] as const), priorFetch=globalThis.fetch;
  const account='AC'+'a'.repeat(32), key='SK'+'b'.repeat(32), secret='SyntheticApiSecret123456789012345', primary='synthetic-separate-primary-token';
  const url='https://synthetic.invalid/twilio/incoming', params={AccountSid:account,To:'+12025550123'};
  const signature=(token:string)=>createHmac('sha1',token).update(url+Object.keys(params).sort().map(k=>k+params[k as keyof typeof params]).join('')).digest('base64');
  globalThis.fetch=async()=>{throw Error('Unexpected network request');};
  try {
    for(const k of keys)delete process.env[k];
    Object.assign(process.env,{NODE_ENV:'test',APP_ENV:'test',TWILIO_ACCOUNT_SID:account,TWILIO_API_KEY_SID:key,TWILIO_API_KEY_SECRET:secret});
    clearTelephonyCache();
    const rest=await resolveTelephonyRestCredentials();
    assert.deepEqual(rest,{accountSid:account,authToken:secret,apiKeySid:key,source:'env'});
    assert.equal(restAuthHeader(rest!), 'Basic '+Buffer.from(key+':'+secret).toString('base64'));
    assert.equal(await resolveTelephonyConfig(),null);
    assert.equal((await getTelephonyInfo()).configured,false);
    Object.assign(process.env,{TWILIO_FROM_NUMBER:'+12025550123',TWILIO_PUBLIC_BASE_URL:'https://synthetic.invalid'});
    clearTelephonyCache();
    assert.equal(await resolveTelephonyConfig(),null);
    assert.equal(await verifyTwilioSignature(url,params,signature(secret)),false);
    process.env.TWILIO_AUTH_TOKEN=secret;clearTelephonyCache();
    assert.equal(await resolveTelephonyConfig(),null);
    process.env.TWILIO_AUTH_TOKEN=primary;clearTelephonyCache();
    assert.equal((await resolveTelephonyConfig())?.apiKeySid,key);
    assert.equal(await verifyTwilioSignature(url,params,signature(primary)),true);
    assert.equal(await verifyTwilioSignature(url,params,signature(secret)),false);
    const info=JSON.stringify(await getTelephonyInfo());
    assert.doesNotMatch(info,new RegExp(secret+'|'+primary+'|'+key));
    for(const [sid,value] of [[undefined,secret],[key,undefined],['',secret],[key,''],['AC'+'b'.repeat(32),secret],[key,'bad secret']]){
      if(sid===undefined)delete process.env.TWILIO_API_KEY_SID;else process.env.TWILIO_API_KEY_SID=sid;
      if(value===undefined)delete process.env.TWILIO_API_KEY_SECRET;else process.env.TWILIO_API_KEY_SECRET=value;
      clearTelephonyCache();
      assert.equal(await resolveTelephonyRestCredentials(),null);
      assert.equal(await resolveTelephonyConfig(),null);
    }
    Object.assign(process.env,{TWILIO_API_KEY_SID:key,TWILIO_API_KEY_SECRET:secret,TWILIO_ACCOUNT_SID:'invalid-account'});
    clearTelephonyCache();assert.equal(await resolveTelephonyRestCredentials(),null);
  } finally {
    globalThis.fetch=priorFetch;
    for(const [k,v] of previous)if(v===undefined)delete process.env[k];else process.env[k]=v;
    clearTelephonyCache();
  }
});

test('REST-only bound connector keeps account precedence; one cache and matching primary token for voice',async()=>{
  const keys=['NODE_ENV','APP_ENV','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_API_KEY_SID','TWILIO_API_KEY_SECRET','TWILIO_FROM_NUMBER','TWILIO_PUBLIC_BASE_URL','APP_URL','REPLIT_CONNECTORS_HOSTNAME','REPL_IDENTITY','WEB_REPL_RENEWAL'] as const;
  const previous=keys.map(key=>[key,process.env[key]] as const),priorFetch=globalThis.fetch;
  const envAccount='AC'+'a'.repeat(32),connectorAccount='AC'+'b'.repeat(32),key='SK'+'c'.repeat(32),secret='SyntheticConnectorSecret123456789',primary='synthetic-env-primary-token';
  const url='https://synthetic.invalid/incoming',params={To:'+12025550123'};
  const signature=(token:string)=>createHmac('sha1',token).update(url+'To'+params.To).digest('base64');
  let settings:Record<string,string>={account_sid:connectorAccount,api_key:key,api_key_secret:secret}, proxyReads=0;
  globalThis.fetch=async(input)=>{
    assert.equal(String(input),'https://synthetic.invalid/api/v2/connection?include_secrets=true');
    proxyReads++;
    return new Response(JSON.stringify({items:[{connector_name:'twilio',settings}]}),{status:200});
  };
  try{
    for(const k of keys)delete process.env[k];
    Object.assign(process.env,{NODE_ENV:'development',APP_ENV:'test',TWILIO_ACCOUNT_SID:envAccount,TWILIO_AUTH_TOKEN:primary,TWILIO_FROM_NUMBER:'+12025550123',TWILIO_PUBLIC_BASE_URL:'https://synthetic.invalid',REPLIT_CONNECTORS_HOSTNAME:'synthetic.invalid',REPL_IDENTITY:'fixture'});
    clearTelephonyCache();
    const [voice,rest]=await Promise.all([resolveTelephonyConfig(),resolveTelephonyRestCredentials()]);
    assert.equal(voice,null);assert.equal(rest?.accountSid,connectorAccount);assert.equal(proxyReads,1);
    settings={...settings,phone_number:'+12025550124'};clearTelephonyCache();
    assert.equal(await resolveTelephonyConfig(),null);
    assert.equal(await verifyTwilioSignature(url,params,signature(primary)),false);
    assert.equal((await resolveTelephonyRestCredentials())?.accountSid,connectorAccount);
    process.env.TWILIO_ACCOUNT_SID=connectorAccount;clearTelephonyCache();
    assert.equal((await resolveTelephonyConfig())?.source,'connector');
    assert.equal(await verifyTwilioSignature(url,params,signature(primary)),true);
    assert.equal(await verifyTwilioSignature(url,params,signature(secret)),false);
    settings={account_sid:connectorAccount,api_key:key,auth_token:primary};clearTelephonyCache();
    assert.equal(await resolveTelephonyRestCredentials(),null);
    assert.equal(await resolveTelephonyConfig(),null);
    const connectorPrimary='synthetic-connector-own-primary-token';
    settings={account_sid:connectorAccount,auth_token:connectorPrimary,phone_number:'+12025550124'};
    process.env.TWILIO_ACCOUNT_SID=envAccount;clearTelephonyCache();
    assert.equal(await verifyTwilioSignature(url,params,signature(connectorPrimary)),true);
    assert.equal(await verifyTwilioSignature(url,params,signature(primary)),false);
  }finally{
    globalThis.fetch=priorFetch;
    for(const [k,v] of previous)if(v===undefined)delete process.env[k];else process.env[k]=v;
    clearTelephonyCache();
  }
});

test('operator diagnostic inputs preserve the selected CallCommand connector account and separate OutCall environment authority',async()=>{
  const keys=['NODE_ENV','APP_ENV','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_API_KEY_SID','TWILIO_API_KEY_SECRET','TWILIO_FROM_NUMBER','TWILIO_PHONE_NUMBER','TWILIO_VERIFY_SERVICE_SID','TWILIO_PUBLIC_BASE_URL','APP_URL','REPLIT_CONNECTORS_HOSTNAME','REPL_IDENTITY','WEB_REPL_RENEWAL'] as const;
  const previous=keys.map(key=>[key,process.env[key]] as const),priorFetch=globalThis.fetch;
  const envAccount='AC'+'a'.repeat(32),connectorAccount='AC'+'b'.repeat(32),connectorKey='SK'+'c'.repeat(32),envKey='SK'+'d'.repeat(32);
  const secret='SyntheticConnectorSecret123456789',envSecret='SyntheticEnvironmentSecret123456';
  const verify='VA'+'e'.repeat(32);
  globalThis.fetch=async(input)=>{
    assert.equal(String(input),'https://synthetic.invalid/api/v2/connection?include_secrets=true');
    return new Response(JSON.stringify({items:[{connector_name:'twilio',settings:{account_sid:connectorAccount,api_key:connectorKey,api_key_secret:secret,phone_number:'+12025550123'}}]}),{status:200});
  };
  try{
    for(const key of keys)delete process.env[key];
    Object.assign(process.env,{NODE_ENV:'development',APP_ENV:'test',TWILIO_ACCOUNT_SID:envAccount,TWILIO_AUTH_TOKEN:'SyntheticPrimarySigning123456',TWILIO_API_KEY_SID:envKey,TWILIO_API_KEY_SECRET:envSecret,TWILIO_FROM_NUMBER:'+12025550122',TWILIO_PHONE_NUMBER:'+12025550124',TWILIO_VERIFY_SERVICE_SID:verify,TWILIO_PUBLIC_BASE_URL:'https://synthetic.invalid',REPLIT_CONNECTORS_HOSTNAME:'synthetic.invalid',REPL_IDENTITY:'fixture'});
    clearTelephonyCache();
    const selected=await resolvePlatformTelephonyDiagnosticInputs();
    assert.equal(selected.callcommand.credentials?.accountSid,connectorAccount);
    assert.equal(selected.callcommand.credentials?.apiKeySid,connectorKey);
    assert.equal(selected.callcommand.sender,'+12025550123');
    assert.equal(selected.callcommand.signingConfigured,false);
    assert.equal(selected.outcall.credentials?.accountSid,envAccount);
    assert.equal(selected.outcall.credentials?.apiKeySid,envKey);
    assert.equal(selected.outcall.sender,'+12025550124');
    assert.equal(selected.outcall.signingConfigured,true);
    assert.equal(selected.callcommand.verifyServiceSid,verify);
    assert.equal(selected.outcall.verifyServiceSid,verify);
  }finally{
    globalThis.fetch=priorFetch;
    for(const [key,value] of previous)if(value===undefined)delete process.env[key];else process.env[key]=value;
    clearTelephonyCache();
  }
});
