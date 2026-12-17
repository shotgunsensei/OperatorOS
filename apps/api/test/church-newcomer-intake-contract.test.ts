import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

const ownerUserId='8824fc51-05ea-4ebf-82ec-cab0ef92b9bc';
const input={reference:' vc-abc133 ',alias:'Synthetic',visitDate:'2027-12-05',ownerUserId,due:'2027-12-06',contact:'not-recorded'};
test('adult newcomer intake canonicalizes reference but accepts no contacts or unauthorized consent state',()=>{
  const contract=churchContract.church_newcomer_intake;
  assert.equal(contract.managerOnly,true);
  assert.equal(contract.parse(input).reference,'VC-ABC133');
  assert.throws(()=>contract.parse({...input,alias:'example@invalid.test'}));
  assert.throws(()=>contract.parse({...input,phone:'not accepted'}));
  assert.throws(()=>contract.parse({...input,contact:'consented'}));
  const initial={status:'assigned',data:contract.parse(input)};
  assert.throws(()=>contract.validateState({...initial,data:{...initial.data,due:'2027-12-04'}}),/precede/);
  const after={...initial,data:{...initial.data,contact:'opted-out'}};
  assert.doesNotThrow(()=>contract.validateState(after,initial));
  assert.throws(()=>contract.validateState(initial,after),/one-way/);
  assert.throws(()=>contract.validateState({...after,data:{...after.data,alias:'Changed'}},initial),/locked/);
});
