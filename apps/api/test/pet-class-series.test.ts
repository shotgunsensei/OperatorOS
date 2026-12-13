import assert from 'node:assert/strict';
import {test} from 'node:test';
import {planPetClassSeries} from '../src/lib/industry/pet-class-calendar.js';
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
