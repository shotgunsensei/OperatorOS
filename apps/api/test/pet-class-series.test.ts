import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isDefinitelyUpcomingPetClass,petClassAttendanceWindow,planPetClassSeries,resolvePetOccurrence} from '../src/lib/industry/pet-class-calendar.js';
import {petContract} from '../src/lib/industry/pet.js';

test('weekly civil times keep the same local start across daylight saving changes',()=>{
  assert.deepEqual(planPetClassSeries('2027-03-07','10:00','America/New_York',2),[
    {date:'2027-03-07',startsAtUtc:'2027-03-07T15:00:00.000Z'},
    {date:'2027-03-14',startsAtUtc:'2027-03-14T14:00:00.000Z'},
  ]);
  assert.deepEqual(planPetClassSeries('2027-01-03','10:00','Asia/Kathmandu',2)[0],
    {date:'2027-01-03',startsAtUtc:'2027-01-03T04:15:00.000Z'});
});

test('a series rejects missing and ambiguous wall times rather than shifting any occurrence',()=>{
  assert.throws(()=>planPetClassSeries('2027-03-07','02:30','America/New_York',2),/2027-03-14.*does not exist/);
  assert.throws(()=>planPetClassSeries('2027-10-31','01:30','America/New_York',2),/2027-11-07.*occurs twice/);
  assert.throws(()=>planPetClassSeries('2027-01-03','10:00','Not/AZone',2),/time zone/i);
});

test('attendance window uses the issued UTC occurrence across DST and rejects unverified timing',()=>{
  const seriesId='00000000-0000-0000-0000-000000000001';
  const terms={seriesId,timeZone:'America/New_York',startTime:'10:00',duration:45};
  const [before,after]=planPetClassSeries('2027-03-07','10:00',terms.timeZone,2,terms.duration);
  assert.deepEqual(petClassAttendanceWindow({...terms,...before}),{
    start:Date.parse('2027-03-07T15:00:00Z'),end:Date.parse('2027-03-07T15:45:00Z')});
  assert.deepEqual(petClassAttendanceWindow({...terms,...after}),{
    start:Date.parse('2027-03-14T14:00:00Z'),end:Date.parse('2027-03-14T14:45:00Z')});
  assert.equal(petClassAttendanceWindow({...terms,...after,startsAtUtc:'2027-03-14T15:00:00.000Z'}),null);
  assert.equal(petClassAttendanceWindow({...terms,...after,seriesId:undefined}),null);
  const standalone={timeZone:terms.timeZone,startTime:terms.startTime,duration:terms.duration};
  assert.deepEqual(petClassAttendanceWindow({...standalone,...after}),petClassAttendanceWindow({...terms,...after}));
  assert.equal(petClassAttendanceWindow({...terms,...after,duration:0}),null);
  assert.equal(petClassAttendanceWindow({date:'2027-03-14',startTime:'10:00',duration:45}),'legacy');
});

test('a makeup only issues before the exact zoned start or with conservative legacy headroom',()=>{
  const slot={seriesId:'00000000-0000-0000-0000-000000000001',date:'2027-03-14',timeZone:'America/New_York',
    startTime:'10:00',duration:45,startsAtUtc:'2027-03-14T14:00:00.000Z'};
  const start=Date.parse(slot.startsAtUtc);
  assert.equal(isDefinitelyUpcomingPetClass(slot,start-1),true);
  for(const now of [start,start+1,NaN])assert.equal(isDefinitelyUpcomingPetClass(slot,now),false);
  assert.equal(isDefinitelyUpcomingPetClass({...slot,startsAtUtc:'2027-03-14T15:00:00.000Z'},start-1),false);
  assert.equal(isDefinitelyUpcomingPetClass({...slot,startsAtUtc:null},start-1),false);
  assert.equal(isDefinitelyUpcomingPetClass({date:'2027-03-15'},start),false);
  assert.equal(isDefinitelyUpcomingPetClass({date:'2027-03-16'},start),true);
  assert.equal(isDefinitelyUpcomingPetClass({date:'2027-02-30'},Date.parse('2027-02-01T00:00:00Z')),false);
});

test('a single moved occurrence uses the same DST rules and can use the last supported date',()=>{
  assert.deepEqual(resolvePetOccurrence('2027-03-14','10:00','America/New_York',60),
    {date:'2027-03-14',startsAtUtc:'2027-03-14T14:00:00.000Z'});
  assert.throws(()=>resolvePetOccurrence('2027-03-14','02:30','America/New_York',30),/does not exist/);
  assert.throws(()=>resolvePetOccurrence('2027-11-07','01:30','America/New_York',30),/occurs twice/);
  assert.throws(()=>resolvePetOccurrence('2027-03-14','01:30','America/New_York',45),/crosses a daylight-saving/);
  assert.equal(resolvePetOccurrence('2100-12-31','10:00','UTC',60).startsAtUtc,'2100-12-31T10:00:00.000Z');
});

test('a draft is explicit and series settings freeze after preview',()=>{
  const contract=petContract.class_series;
  const input={classLabel:'Puppy basics',startsOn:'2027-03-07',startTime:'10:00',duration:45,capacity:6,sessions:4,timeZone:'America/New_York'};
  const data=contract.parse(input);
  assert.equal(contract.initial,'draft');
  assert.throws(()=>contract.parse({...input,sessions:13}),/PET_SERIES_COUNT_INVALID/);
  assert.throws(()=>contract.validateState({status:'published',data:{...data,sessions:5}},{status:'draft',data}),/cannot be edited/);
  assert.doesNotThrow(()=>contract.validateState({status:'published',data},{status:'draft',data}));
  assert.throws(()=>contract.validateState({status:'published',data},{status:'published',data}),/cannot be edited/);
});
