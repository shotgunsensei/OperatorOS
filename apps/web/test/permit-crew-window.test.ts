import assert from 'node:assert/strict';
import test from 'node:test';
import {clipCrewAppointment,crewHandoffTiming} from '../src/components/industry/permit-crew-window.ts';

const when=(time:string)=>Date.parse('2027-04-03T'+time+'.000Z');
const start=when('00:00:00'),end=when('06:00:00');
test('crew window clips overnight and carry-out work using half-open UTC edges',()=>{
 assert.equal(clipCrewAppointment('2027-04-02T20:00:00.000Z','2027-04-03T00:00:00.000Z',start,end),null);
 assert.equal(clipCrewAppointment('2027-04-03T06:00:00.000Z','2027-04-03T07:00:00.000Z',start,end),null);
 assert.deepEqual(clipCrewAppointment('2027-04-02T23:00:00.000Z','2027-04-03T01:30:00.000Z',start,end),
  {from:start,to:when('01:30:00'),offsetPercent:0,widthPercent:25,before:true,after:false});
 assert.deepEqual(clipCrewAppointment('2027-04-03T03:00:00.000Z','2027-04-03T08:00:00.000Z',start,end),
  {from:when('03:00:00'),to:end,offsetPercent:50,widthPercent:50,before:false,after:true});
 assert.equal(clipCrewAppointment('bad','2027-04-03T07:00:00.000Z',start,end),null);
 assert.equal(clipCrewAppointment('2027-04-03T01:00:00.000Z','2027-04-03T02:00:00.000Z',end,start),null);
});

test('crew handoff separates the recorded appointment from the hours in this shift',()=>{
 const startsAt='2027-04-02T23:15:00.000Z',endsAt='2027-04-03T06:20:00.000Z';
 const slice=clipCrewAppointment(startsAt,endsAt,start,end)!;
 assert.deepEqual(crewHandoffTiming(startsAt,endsAt,slice),[
  'Recorded appointment: 2027-04-02 23:15 to 2027-04-03 06:20 UTC',
  'Within this handoff window: 2027-04-03 00:00 to 2027-04-03 06:00 UTC · Starts before window · Continues after window',
 ]);
 const insideStart='2027-04-03T02:01:12.340Z',insideEnd='2027-04-03T05:04:00.000Z';
 assert.deepEqual(crewHandoffTiming(insideStart,insideEnd,clipCrewAppointment(insideStart,insideEnd,start,end)!),[
  'Recorded appointment: 2027-04-03 02:01:12.340 to 2027-04-03 05:04 UTC',
 ]);
});
