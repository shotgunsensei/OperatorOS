import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';
import { churchCivilClock,churchCivilWeekday,countChurchCivilInstants } from '../src/lib/industry/church-campus-civil.js';

test('legacy manual service parsing stays unchanged while recurring provenance is all-or-nothing',()=>{
  const manual={date:'2027-12-05',time:'09:00',location:'Main Hall',handoff:''};
  const service=churchContract.service;
  assert.deepEqual(service.parse(manual),manual);
  assert.throws(()=>service.parse({...manual,recurringDate:'2027-12-05'}));
  assert.equal(churchContract.church_campus.managerOnly,true);
  assert.throws(()=>churchContract.church_campus.parse({code:'MAIN',timeZone:'Mars/Olympus'}));
});
test('campus weekly planning rejects nonexistent and ambiguous civil time explicitly',()=>{
  assert.equal(countChurchCivilInstants('2027-03-14','02:30','America/New_York'),0);
  assert.equal(countChurchCivilInstants('2027-11-07','01:30','America/New_York'),2);
  assert.equal(countChurchCivilInstants('2027-11-07','02:30','America/New_York'),1);
  assert.equal(countChurchCivilInstants('2027-03-14','02:30','America/Phoenix'),1);
  assert.equal(churchCivilWeekday('2027-03-14'),0);
  assert.deepEqual(churchCivilClock(Date.parse('2027-03-14T03:30:00Z'),'America/New_York'),{date:'2027-03-13',time:'22:30'});
});
test('immutable series versions and single-date exceptions validate distinct intents',()=>{
  const seriesId='97e994c7-293e-40e9-b9d9-6d29c919a4fc';
  const version=churchContract.church_series_version;
  const active={status:'recorded',data:version.parse({seriesId,effectiveFrom:'2027-12-05',weeklyDay:'0',time:'09:00',location:'Hall',serviceName:'Sunday'})};
  assert.doesNotThrow(()=>version.validateState(active,undefined));
  assert.throws(()=>version.validateState(active,active),/locked/);
  const exception=churchContract.church_series_exception;
  const skip={status:'recorded',data:exception.parse({seriesId,date:'2027-12-05',mode:'skip',time:'',location:''})};
  assert.doesNotThrow(()=>exception.validateState(skip,undefined));
  assert.throws(()=>exception.validateState({...skip,data:{...skip.data,time:'10:00'}},undefined),/Skip/);
  assert.throws(()=>exception.validateState({...skip,data:{...skip.data,mode:'override'}},undefined),/override/);
  assert.doesNotThrow(()=>exception.validateState({...skip,status:'withdrawn'},skip));
});
