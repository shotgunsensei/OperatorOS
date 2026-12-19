import assert from 'node:assert/strict';
import test from 'node:test';
import {appointmentReminderPreview} from '../src/components/module-shells/outcall-business-reminder-preview.ts';

const appointment={sample:true,source:'pet-service-manager',reference:'demo-appointment-01',revision:1,state:'booked',
  startsAt:'2027-01-08T15:00:00.000Z',channel:'sms',contactLabel:'Demo contact ••42',permission:'allowed'} as const;
test('same fictional appointment creates the same masked, read-only preview',()=>{
 const first=appointmentReminderPreview(appointment,appointment);
 assert.equal(first.state,'preview');
 if(first.state!=='preview')throw Error('No exact preview');
 assert.equal(first.reference,appointment.reference);
 assert.equal(first.revision,1);
 assert.equal(first.contactLabel,'Demo contact ••42');
 assert.match(first.wording,/2027-01-08 at 15:00 UTC/);
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment}),first);
 assert.doesNotMatch(JSON.stringify(first),/\b(?:tel:|mailto:)|\d{9,}/);
});
test('changed source evidence, absent permission and non-booked examples withhold reminder wording',()=>{
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment,revision:2}),{state:'stale'});
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment,startsAt:'2027-01-08T16:00:00.000Z'}),{state:'stale'});
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment,permission:'denied'}),{state:'not-permitted'});
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment,permission:'unknown'}),{state:'not-permitted'});
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment,state:'canceled'}),{state:'unavailable'});
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment,sample:false}),{state:'unavailable'});
 assert.deepEqual(appointmentReminderPreview(appointment,{...appointment,contactLabel:'+15551234567'}),{state:'unavailable'});
});
