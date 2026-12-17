import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

test('Church consent needs explicit attestation and preserves withdrawal',()=>{
  const consent=churchContract.volunteer_consent;
  const source={volunteerId:'8824fc51-05ea-4ebf-82ec-cab0ef92b9bc',channel:'email',attestation:'explicit'};
  assert.equal(consent.managerOnly,true);
  assert.throws(()=>consent.parse({...source,attestation:'inferred'}));
  assert.throws(()=>consent.parse({...source,phone:'555-0100'}));
  const current={status:'opted_in',data:consent.parse(source)};
  const next={...current,status:'withdrawn'};
  assert.doesNotThrow(()=>consent.validateState(next,current));
  assert.throws(()=>consent.validateState(current,next),/withdraw/i);
  assert.throws(()=>consent.validateState({...next,data:{...current.data,channel:'sms'}},current),/cannot be edited/);
});
test('communication locks evidence only on reviewed state and refuses review of changed copy',()=>{
  const draft=churchContract.communication_draft;
  const base={status:'draft',data:draft.parse({team:'AV',channel:'email',message:'Check the Sunday call time.',audienceCount:'',audienceDigest:''})};
  const reviewed={status:'reviewed',data:{...base.data,audienceDigest:'a'.repeat(64),audienceCount:'2'}};
  assert.equal(draft.managerOnly,true);
  assert.doesNotThrow(()=>draft.validateState(base));
  assert.throws(()=>draft.validateState({...base,data:reviewed.data},base),/review evidence/i);
  assert.throws(()=>draft.validateState({status:'reviewed',data:base.data},base),/review evidence/i);
  assert.throws(()=>draft.validateState({...reviewed,data:{...reviewed.data,message:'Changed after preview'}},base),/changed draft/i);
  assert.doesNotThrow(()=>draft.validateState(reviewed,base));
  assert.throws(()=>draft.validateState(reviewed,reviewed),/locked/i);
});
