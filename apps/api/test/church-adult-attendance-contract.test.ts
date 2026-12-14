import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

test('adult volunteer attendance is manager-only, precisely matched and immutable',()=>{
  const contract=churchContract.volunteer_attendance;
  const source={serviceId:'b5648cb4-badd-4e41-9151-1a00868c2cc0',coverageId:'ac271208-0066-4e8f-97ee-2ef957bffe07',
    volunteerId:'c151bc1c-83f4-4cb4-aeb0-93b50c070718',serviceDate:'2027-12-05',serviceVersion:'2',coverageVersion:'3'};
  assert.equal(contract.managerOnly,true);
  assert.throws(()=>contract.parse({...source,serviceVersion:'2.1'}));
  assert.throws(()=>contract.parse({...source,serviceDate:'2027-02-29'}));
  assert.throws(()=>contract.parse({...source,childName:'Not accepted'}));
  const state={status:'checked_in',data:contract.parse(source)};
  assert.doesNotThrow(()=>contract.validateState(state));
  assert.throws(()=>contract.validateState(state,state),/locked/);
});
