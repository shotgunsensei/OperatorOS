import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

test('new handoff tasks require exact owner, named team, real due date and no prefilled owner evidence',()=>{
  const contract=churchContract.church_service_followup;
  const source={serviceId:'8824fc51-05ea-4ebf-82ec-cab0ef92b9bc',ownerUserId:'393def0b-dc1b-426a-a2f6-de37a8f615b7',
    team:'Audio',due:'2027-12-06',task:'Check the cue timing'};
  const initial={status:'assigned',data:contract.parse(source)};
  assert.equal(contract.managerOnly,true);
  assert.throws(()=>contract.parse({...source,due:'2027-02-29'}));
  assert.throws(()=>contract.parse({...source,team:''}));
  assert.doesNotThrow(()=>contract.validateState(initial));
  assert.throws(()=>contract.validateState({status:'assigned',data:contract.parse({...source,acknowledgedAt:'2027-12-06T10:00:00.000Z'})}),/exact owner/);
  assert.throws(()=>contract.validateState(initial,initial),/preserved/);
});
