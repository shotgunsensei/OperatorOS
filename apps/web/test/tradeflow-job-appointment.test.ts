import assert from 'node:assert/strict';
import test from 'node:test';
import { jobAppointmentLocal, jobAppointmentUpdate, exactJobAppointmentReceipt } from '../src/components/module-shells/tradeflow-job-appointment.ts';

process.env.TZ = 'America/New_York';
const original = {id:'job1',customerId:'customer1',version:4,scheduledStart:'2026-12-06T12:00:35.000Z',scheduledEnd:'2026-12-06T13:00:45.000Z'};
test('unchanged local labels retain exact instants, including sub-minute precision',()=>{
  const start=jobAppointmentLocal(original.scheduledStart),end=jobAppointmentLocal(original.scheduledEnd);
  assert.equal(start,'2026-12-06T07:00');
  assert.deepEqual(jobAppointmentUpdate(original,start,end),{scheduledStart:original.scheduledStart,scheduledEnd:original.scheduledEnd,changed:false});
});
test('invalid intervals, missing start and nonexistent local DST times are rejected; explicit clear is valid',()=>{
  assert.throws(()=>jobAppointmentUpdate(original,'2026-12-06T09:00','2026-12-06T08:00'));
  assert.throws(()=>jobAppointmentUpdate(original,'','2026-12-06T08:00'));
  assert.throws(()=>jobAppointmentUpdate(original,'2026-03-08T02:30',''));
  assert.deepEqual(jobAppointmentUpdate(original,'',''),{scheduledStart:null,scheduledEnd:null,changed:true});
});
test('only the exact saved version and appointment receipt is accepted',()=>{
  const update=jobAppointmentUpdate(original,'2026-12-06T09:00','2026-12-06T10:00');
  const receipt={...original,...update,version:5};
  assert.equal(exactJobAppointmentReceipt(original,update,receipt),true);
  assert.equal(exactJobAppointmentReceipt(original,update,{...receipt,id:'other'}),false);
  assert.equal(exactJobAppointmentReceipt(original,update,{...receipt,version:6}),false);
  assert.equal(exactJobAppointmentReceipt(original,update,{...receipt,customerId:'other'}),false);
  assert.equal(exactJobAppointmentReceipt(original,update,{...receipt,scheduledEnd:null}),false);
});
