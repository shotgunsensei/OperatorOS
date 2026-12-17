import assert from 'node:assert/strict';
import test from 'node:test';
import { churchVolunteerWindow,churchVolunteerWindowsOverlap } from '@operatoros/sdk/church-volunteer-window';
import { churchContract } from '../src/lib/industry/church.js';
import { isChurchServiceReschedule } from '../src/lib/industry/church-scheduling-policy.js';

const day='2027-12-05';
test('volunteer elapsed staffing spans compare in UTC across known campuses with exact handoff allowed',()=>{
  const ny=churchVolunteerWindow({date:day,time:'10:00',durationMinutes:'60'},'America/New_York')!;
  const chicago=churchVolunteerWindow({date:day,time:'09:30',durationMinutes:'30'},'America/Chicago')!;
  const adjacent=churchVolunteerWindow({date:day,time:'10:00',durationMinutes:'30'},'America/Chicago')!;
  assert.equal(churchVolunteerWindowsOverlap(ny,chicago),true);
  assert.equal(churchVolunteerWindowsOverlap(ny,adjacent),false);
  assert.equal(churchVolunteerWindowsOverlap(ny,churchVolunteerWindow({date:day,time:'09:59'},'America/Chicago')!),true);
  assert.equal(churchVolunteerWindowsOverlap(ny,churchVolunteerWindow({date:day,time:'10:00'},'America/Chicago')!),false);
});
test('staff windows handle overnight blackouts and missing or repeated campus clocks',()=>{
  const overnight=churchVolunteerWindow({date:day,time:'23:30',durationMinutes:'90'},'America/New_York')!;
  assert.equal(overnight.through,'2027-12-06');
  assert.equal(churchVolunteerWindow({date:'2027-11-07',time:'01:30',durationMinutes:'60'},'America/New_York'),null);
  const dayA=churchVolunteerWindow({date:day,time:'08:00'})!,dayB=churchVolunteerWindow({date:day,time:'08:30'})!;
  assert.equal(churchVolunteerWindowsOverlap(dayA,dayB),false);
  assert.equal(churchVolunteerWindowsOverlap(dayA,dayA),true);
});
test('duration is bounded, unset legacy remains unset, and extension triggers recheck',()=>{
  const manual={date:day,time:'10:00',location:'Hall',handoff:''};
  assert.deepEqual(churchContract.service.parse(manual),manual);
  assert.throws(()=>churchContract.service.parse({...manual,durationMinutes:'0'}));
  assert.throws(()=>churchContract.service.parse({...manual,durationMinutes:'721'}));
  const current={status:'planned',data:manual};
  assert.equal(isChurchServiceReschedule({...current,data:{...manual,durationMinutes:'120'}},current),true);
  assert.equal(isChurchServiceReschedule({...current,data:{...manual,location:'Other'}},current),false);
});
