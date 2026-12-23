import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bookingDayOffset,quickServiceTitle,plannedVisitEnd} from '../src/components/industry/pet-booking-quick-picks.ts';

test('quick picks preserve an operator-entered service name',()=>{
  assert.equal(quickServiceTitle('','Dog walk'),'Dog walk');
  assert.equal(quickServiceTitle('  ','Private training'),'Private training');
  assert.equal(quickServiceTitle('Puppy visit','Dog walk'),'Puppy visit');
});
test('date shortcuts advance calendar days, not elapsed local hours',()=>{
  assert.equal(bookingDayOffset('2027-03-13',1),'2027-03-14');
  assert.equal(bookingDayOffset('2027-12-28',7),'2028-01-04');
  assert.equal(bookingDayOffset('2027-02-30',1),null);
});
test('planned end is a local time label, including overnight visits',()=>{
  assert.deepEqual(plannedVisitEnd('23:30',90),{time:'01:00',nextDay:true});
  assert.deepEqual(plannedVisitEnd('09:10',45),{time:'09:55',nextDay:false});
  assert.equal(plannedVisitEnd('24:00',45),null);
  assert.equal(plannedVisitEnd('09:10',481),null);
});

import {bookingPetChoices,defaultBookingPet} from '../src/components/industry/pet-booking-quick-picks.ts';
const record=(id:string,title:string,kind:string,status='active',tenantId='t',data:Record<string,unknown>={})=>({id,title,kind,status,tenantId,data});
test('booking choices require an active exact household and pet in the current workspace',()=>{
  const rows=[record('h1','Jones','household'),record('h2','Jones','household'),record('h3','Closed','household','archived'),
    record('p1','Max','pet_profile','active','t',{householdId:'h1'}),record('p2','Max','pet_profile','active','t',{householdId:'h2'}),
    record('p3','Max','pet_profile','active','t',{householdId:'h3'}),record('p4','Max','pet_profile','active','other',{householdId:'h1'}),
    record('p5','Max','pet_profile','archived','t',{householdId:'h1'}),record('p6','Luna','pet_profile','active','t',{householdId:'missing'})];
  const choices=bookingPetChoices(rows,'t');
  assert.deepEqual(choices.map(x=>x.id),['p1','p2']);
  assert.notEqual(choices[0].label,choices[1].label);
  assert.equal(defaultBookingPet(choices,''),'');
  assert.equal(defaultBookingPet(choices,'p2'),'p2');
  assert.equal(defaultBookingPet(choices,'p4'),'');
  assert.equal(defaultBookingPet(choices.slice(0,1),''),'p1');
  assert.equal(defaultBookingPet(choices.slice(0,1),'p2'),'');
});

import {searchBookingPets} from '../src/components/industry/pet-booking-quick-picks.ts';
test('front desk search keeps the selected exact pet visible without silently changing it',()=>{
  const choices=[{id:'p1',label:'Max · Jones · Dog',householdId:'h1',household:'Jones',species:'Dog'},{id:'p2',label:'Max · Smith · Cat',householdId:'h2',household:'Smith',species:'Cat'}];
  assert.deepEqual(searchBookingPets(choices,'max smith','').map(x=>x.id),['p2']);
  assert.deepEqual(searchBookingPets(choices,'smith','p1').map(x=>x.id),['p1','p2']);
  assert.deepEqual(searchBookingPets(choices,'missing','').map(x=>x.id),[]);
});

import {exactBookingPet} from '../src/components/industry/pet-booking-quick-picks.ts';
test('a changed household requires explicit re-selection of the pet',()=>{
  const choices=[{id:'p1',label:'Max · Jones · Dog',householdId:'h2',household:'Jones',species:'Dog'}];
  assert.equal(exactBookingPet(choices,'p1','h1'),undefined);
  assert.equal(exactBookingPet(choices,'p1','h2')?.id,'p1');
});
