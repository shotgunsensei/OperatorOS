import assert from 'node:assert/strict';
import {test} from 'node:test';
import {petContract} from '../src/lib/industry/pet.js';
import {isLivePetClassOffer} from '../src/lib/industry/pet-class-waitlist.js';

const id='77777777-7777-4777-8777-777777777777';
test('class waitlist has explicit lifecycle and no terminal transitions',()=>{
  const rule=petContract.class_waitlist;
  const data=rule.parse({classId:id,petId:id});
  assert.equal(rule.initial,'queued');
  assert.deepEqual(rule.transitions.queued,['offered','withdrawn','deferred']);
  assert.deepEqual(rule.transitions.offered,['accepted','withdrawn','expired','deferred']);
  for (const terminal of ['accepted','withdrawn','expired','deferred'] as const) {
    assert.deepEqual(rule.transitions[terminal],[]);
    assert.throws(()=>rule.validateState({status:'queued',data},{status:terminal,data}),/can no longer change/);
  }
  assert.throws(()=>rule.parse({classId:id,petId:'other'}),/PET_LINK_INVALID/);
  assert.throws(()=>rule.parse({classId:id,petId:id,queuePosition:0}),/PET_WAITLIST_POSITION_INVALID/);
  assert.throws(()=>rule.validateState({status:'accepted',data},{status:'accepted',data}),/can no longer change/);
});
test('only an offered and unexpired seat holds capacity; exact expiration releases it',()=>{
  const expiresAt='2027-08-02T10:15:00.000Z';
  const before=new Date('2027-08-02T10:14:59.999Z').getTime();
  assert.equal(isLivePetClassOffer('offered',expiresAt,before),true);
  assert.equal(isLivePetClassOffer('offered',expiresAt,before+1),false);
  assert.equal(isLivePetClassOffer('queued',expiresAt,before),false);
  assert.equal(isLivePetClassOffer('deferred',expiresAt,before),false);
  assert.equal(isLivePetClassOffer('offered','invalid',before),false);
});
