import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';
const volunteerId='344c3742-f73c-4d33-82a5-1f317460da78';
const input={volunteerId,from:'2028-02-29',through:'2028-03-02'};
test('volunteer date block validates dates and records no sensitive reason',()=>{
  const contract=churchContract.volunteer_blackout;
  assert.equal(contract.managerWriteOnly,true);
  assert.deepEqual(contract.parent,{kind:'volunteer',field:'volunteerId'});
  assert.deepEqual(contract.parse(input),input);
  assert.throws(()=>contract.parse({...input,from:'2027-02-29'}));
  assert.throws(()=>contract.parse({...input,reason:'medical detail'}));
  assert.throws(()=>contract.validateState({status:'blocked',data:{...input,through:'2028-02-28'}},undefined),/before/);
  assert.throws(()=>contract.validateState({status:'blocked',data:{...input,through:'2029-04-30'}},undefined),/366/);
});
test('a withdrawn blackout remains immutable',()=>{
  const contract=churchContract.volunteer_blackout;
  assert.deepEqual(contract.transitions,{blocked:['withdrawn'],withdrawn:[]});
  contract.validateState({status:'withdrawn',data:input},{status:'blocked',data:input});
  assert.throws(()=>contract.validateState({status:'withdrawn',data:input},{status:'withdrawn',data:input}),/withdrawn/);
});
