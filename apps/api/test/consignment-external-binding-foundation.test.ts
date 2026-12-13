import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseUnexposedConsignorBinding as parse,isExactExternalClaim as claim,externalConsignorBlocksStaff as blocked} from '../src/lib/industry/consignment-external-binding-foundation.js';
const tenantId='10000000-0000-4000-8000-000000000001',userId='10000000-0000-4000-8000-000000000002';
const consignorId='10000000-0000-4000-8000-000000000003',bindingId='10000000-0000-4000-8000-000000000004';
const command={action:'activate',userId,consignorId,expectedVersion:0,bindingId:null,reference:' review-010 ',reviewed:true};
test('manager JSON cannot set a subject claim, email or grant and has exact create/revoke versions',()=>{
  assert.equal(parse(command)?.reference,'REVIEW-010');
  assert.equal(parse({...command,external:true}),null);
  assert.equal(parse({...command,email:'not-supported'}),null);
  assert.equal(parse({...command,expectedVersion:1}),null);
  assert.equal(parse({...command,reviewed:false}),null);
  assert.equal(parse({...command,action:'revoke',bindingId,expectedVersion:1})?.bindingId,bindingId);
  assert.equal(parse({...command,action:'revoke',bindingId,expectedVersion:0}),null);
});
test('external claim is exact subject, tenant, source version and scope',()=>{
  const evidence={tenantId,userId,kind:'consignment_external' as const,active:true,sourceVersion:5};
  assert(claim(evidence,tenantId,userId));
  assert(!claim({...evidence,tenantId:bindingId},tenantId,userId));
  assert(!claim({...evidence,userId:consignorId},tenantId,userId));
  assert(!claim({...evidence,sourceVersion:0},tenantId,userId));
  assert(!claim(null,tenantId,userId));
});
test('sticky active or revoked external evidence never falls through, ordinary staff still require normal auth',()=>{
  assert(blocked(true,null,tenantId,userId));
  assert(blocked(false,{tenantId,userId,kind:'consignment_external',active:false,sourceVersion:5},tenantId,userId));
  assert(!blocked(false,null,tenantId,userId));
  assert(!blocked(false,{tenantId:bindingId,userId,kind:'consignment_external',active:true,sourceVersion:5},tenantId,userId));
});
