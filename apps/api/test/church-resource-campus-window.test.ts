import assert from 'node:assert/strict';
import test from 'node:test';
import { churchResourceWindow,churchResourceWindowsOverlap } from '@operatoros/sdk/church-resource-window';
import { churchContract } from '../src/lib/industry/church.js';

const first='2027-12-05',next='2027-12-06';
const base={resourceId:'8824fc51-05ea-4ebf-82ec-cab0ef92b9bc',date:first,setupStart:'22:30',useStart:'23:00',
  useEnd:'00:30',resetEnd:'01:00',useEndDate:next,resetDate:next};
test('room occupies setup through overnight reset, and a touching boundary is allowed',()=>{
  const overnight=churchResourceWindow(base,'America/New_York');
  const conflict=churchResourceWindow({...base,date:next,setupStart:'00:45',useStart:'01:00',useEnd:'01:15',resetEnd:'01:30'},'America/New_York');
  const adjacent=churchResourceWindow({...base,date:next,setupStart:'01:00',useStart:'01:15',useEnd:'01:45',resetEnd:'02:00'},'America/New_York');
  assert.equal(churchResourceWindowsOverlap(overnight,conflict),true);
  assert.equal(churchResourceWindowsOverlap(overnight,adjacent),false);
  assert.throws(()=>churchResourceWindow(base),/legacy resources use one same-day window/i);
  assert.throws(()=>churchResourceWindow({...base,resetDate:'2027-12-07'},'America/New_York'),/following date/);
});
test('the campus clock rejects ambiguous and nonexistent phases; DST elapsed gaps do not extend a buffer',()=>{
  const ordinary={setupStart:'01:00',useStart:'01:30',useEnd:'03:30',resetEnd:'04:00'};
  const spring=churchResourceWindow({...ordinary,date:'2027-03-14'},'America/New_York');
  assert.equal((spring.useEnd-spring.useStart)/60000,60);
  assert.throws(()=>churchResourceWindow({...ordinary,date:'2027-03-14',useStart:'02:30'},'America/New_York'),/does not exist/);
  assert.throws(()=>churchResourceWindow({...ordinary,date:'2027-11-07'},'America/New_York'),/repeats/);
});
test('legacy reservations preserve data shape and a campus link is immutable',()=>{
  const resources=churchContract.church_resource;
  const room={code:'ROOM-A',category:'room',location:'Hall'};
  assert.deepEqual(resources.parse(room),room);
  const exact={status:'active',data:resources.parse({...room,campusId:base.resourceId,campusTimeZone:'America/New_York'})};
  assert.throws(()=>resources.validateState({...exact,data:{...exact.data,campusTimeZone:'America/Chicago'}},exact),/permanent/);
  const legacy={resourceId:base.resourceId,date:first,setupStart:'09:00',useStart:'09:30',useEnd:'10:00',resetEnd:'10:30'};
  assert.deepEqual(churchContract.resource_reservation.parse(legacy),legacy);
});
