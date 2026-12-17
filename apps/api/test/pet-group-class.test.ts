import assert from 'node:assert/strict';
import {test} from 'node:test';
import {petContract} from '../src/lib/industry/pet.js';

const id='77777777-7777-4777-8777-777777777777';
test('group class terms and attendance records are bounded and terminal',()=>{
  const cls=petContract.group_class;
  const data={classLabel:'  Beginner skills ',date:'2027-08-02',startTime:'09:00',duration:45,capacity:6};
  assert.equal(cls.parse(data).classLabel,'Beginner skills');
  assert.throws(()=>cls.parse({...data,capacity:21}),/PET_CLASS_CAPACITY_INVALID/);
  assert.throws(()=>cls.parse({...data,startTime:'23:30'}),/PET_CLASS_INTERVAL_INVALID/);
  const schedule=cls.parse(data);
  assert.throws(()=>cls.validateState({status:'open',data:schedule},{status:'open',data:schedule}),/cannot be edited/);
  assert.doesNotThrow(()=>cls.validateState({status:'completed',data:schedule},{status:'open',data:schedule}));
  const x=petContract.class_enrollment;
  const registration=x.parse({classId:id,petId:id});
  assert.deepEqual(x.transitions.reserved,['attended','no_show','cancelled']);
  assert.throws(()=>x.validateState({status:'attended',data:registration},{status:'attended',data:registration}),/can no longer change/);
});
