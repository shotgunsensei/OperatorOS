import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

const volunteerId='8824fc51-05ea-4ebf-82ec-cab0ef92b9bc';
const proof={volunteerId,code:'AUDIO-DESK',from:'2027-12-05',through:'2027-12-06',proofRef:'QF-ABC123',adultAttestation:'verified'};
test('operational qualification stores limited opaque proof, then only exact revocation',()=>{
  const q=churchContract.volunteer_qualification;
  assert.equal(q.managerOnly,true);
  assert.throws(()=>q.parse({...proof,proofRef:'https://private.invalid/doc'}));
  assert.throws(()=>q.parse({...proof,adultAttestation:'inferred'}));
  assert.throws(()=>q.parse({...proof,certificate:'not accepted'}));
  const bound={status:'verified',data:q.parse(proof)};
  assert.doesNotThrow(()=>q.validateState(bound,undefined));
  assert.throws(()=>q.validateState({...bound,data:{...bound.data,through:'2029-01-05'}},undefined),/366/);
  const revoked={...bound,status:'revoked'};
  assert.doesNotThrow(()=>q.validateState(revoked,bound));
  assert.throws(()=>q.validateState(bound,revoked),/locked/);
});
test('unqualified legacy roles keep their exact shape and an assigned role cannot bypass its gate',()=>{
  const c=churchContract.coverage;
  const legacy={serviceId:'a2e04b8b-69d6-47b7-a37d-5ff9f65b7b8b',assignment:'',handoff:'',volunteerId:''};
  assert.deepEqual(c.parse(legacy),legacy);
  const assigned={status:'assigned',data:c.parse({...legacy,assignment:'Synthetic Adult',volunteerId,qualificationCode:proof.code})};
  assert.throws(()=>c.validateState({...assigned,data:{...assigned.data,qualificationCode:''}},assigned),/Open the role/);
  assert.doesNotThrow(()=>c.validateState({...assigned,status:'open',data:{...assigned.data,assignment:'',volunteerId:''}},assigned));
});
