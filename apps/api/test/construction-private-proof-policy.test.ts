import assert from 'node:assert/strict';
import test from 'node:test';
import {configuredPrivateProofPolicy,privateProofPolicyForTenant,validPrivateProofRetention} from '../src/lib/industry/construction-private-proof-policy.js';
const tenant='11111111-1111-4111-8111-111111111111',neighbor='22222222-2222-4222-8222-222222222222';
const env={NODE_ENV:'production',APP_ENV:'production',PERMIT_PRIVATE_PROOF_ENABLED:'1',PERMIT_PRIVATE_PROOF_TENANT_IDS:tenant,PERMIT_PRIVATE_PROOF_RETENTION_DAYS:'90'};
const services={storage:{adapter:'postgres',configured:true},scanner:{name:'clamav',configured:true},maxBytes:2*1024*1024};
test('private proof is disabled by default and accepts only an explicit approved tenant and retention',()=>{
  assert.equal(configuredPrivateProofPolicy({},services),null);
  assert.equal(configuredPrivateProofPolicy({...env,PERMIT_PRIVATE_PROOF_ENABLED:'0'},services),null);
  const policy=configuredPrivateProofPolicy(env,services);
  assert.equal(privateProofPolicyForTenant(policy,tenant),90);
  assert.equal(privateProofPolicyForTenant(policy,neighbor),null);
  const two=configuredPrivateProofPolicy({...env,PERMIT_PRIVATE_PROOF_TENANT_IDS:tenant+','+neighbor},services);
  assert.equal(privateProofPolicyForTenant(two,neighbor),90);
  assert.equal(privateProofPolicyForTenant(configuredPrivateProofPolicy({...env,PERMIT_PRIVATE_PROOF_TENANT_IDS:neighbor},services),tenant),null);
});
test('malformed/wildcard allowlists and missing or unsafe retention fail closed',()=>{
  for(const invalid of ['', '*', tenant+',', tenant+','+tenant.toUpperCase(), tenant+',not-a-tenant']){
    assert.equal(configuredPrivateProofPolicy({...env,PERMIT_PRIVATE_PROOF_TENANT_IDS:invalid},services),null);
  }
  for(const invalid of ['', '0','-1','1.5','3651','1e2','Infinity',' 90 ','00090']){
    assert.equal(configuredPrivateProofPolicy({...env,PERMIT_PRIVATE_PROOF_RETENTION_DAYS:invalid},services),null);
  }
  for(const bad of [0,1.5,3651,NaN,Infinity])assert.equal(validPrivateProofRetention(bad),false);
  assert.equal(validPrivateProofRetention(1),true);assert.equal(validPrivateProofRetention(3650),true);
});
test('private proof cannot use an unavailable or fake scanner, unsupported storage, or an inherited test opt-in',()=>{
  for(const status of [
    {...services,storage:{adapter:'public',configured:true}},
    {...services,storage:{adapter:'postgres',configured:false}},
    {...services,scanner:{name:'synthetic',configured:true}},
    {...services,scanner:{name:'clamav',configured:false}},
    {...services,maxBytes:1024},
  ])assert.equal(configuredPrivateProofPolicy(env,status),null);
  assert.equal(configuredPrivateProofPolicy({...env,NODE_ENV:'test'},services),null);
  assert.equal(configuredPrivateProofPolicy({...env,APP_ENV:'test'},services),null);
});
