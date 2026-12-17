import assert from 'node:assert/strict';
import test from 'node:test';
import { churchVolunteerCalendarAttachment } from '../src/lib/industry/church-volunteer-calendar.js';

const source={tenantId:'8824fc51-05ea-4ebf-82ec-cab0ef92b9bc',coverageId:'393def0b-dc1b-426a-a2f6-de37a8f615b7',
  date:'2027-03-14',time:'01:30',durationMinutes:'120',timeZone:'America/New_York',serviceVersion:4,
  acceptedAt:new Date('2026-12-05T17:00:00Z')};
test('static UTC file records real elapsed duration across spring DST and only fixed safe fields',()=>{
  const file=churchVolunteerCalendarAttachment(source);
  assert.match(file,/(?:^|\r\n)DTSTART:20270314T063000Z\r\n/);
  assert.match(file,/DTEND:20270314T083000Z\r\n/);
  assert.match(file,/DTSTAMP:20261205T170000Z\r\n/);
  assert.match(file,/SUMMARY:Volunteer service\r\n/);
  assert.match(file,/UID:[a-f0-9]{40}@operatoros\.invalid\r\n/);
  assert.equal(file.includes(source.coverageId),false);
  assert.equal(file.includes(source.tenantId),false);
  for(const forbidden of ['DESCRIPTION','LOCATION','ATTENDEE','ORGANIZER','URL','VALARM','RRULE'])assert.equal(file.includes(forbidden),false);
  assert.ok(file.split('\r\n').every(line=>Buffer.byteLength(line)<76));
  assert.equal(file.endsWith('END:VCALENDAR\r\n'),true);
});
test('malformed data, unknown duration or ambiguous DST do not yield a calendar file',()=>{
  assert.throws(()=>churchVolunteerCalendarAttachment({...source,durationMinutes:''}));
  assert.throws(()=>churchVolunteerCalendarAttachment({...source,timeZone:''}));
  assert.throws(()=>churchVolunteerCalendarAttachment({...source,time:'02:30'}));
  assert.throws(()=>churchVolunteerCalendarAttachment({...source,date:'2027-11-07',time:'01:30'}));
  assert.throws(()=>churchVolunteerCalendarAttachment({...source,date:'2027-02-29'}));
  assert.throws(()=>churchVolunteerCalendarAttachment({...source,coverageId:'forged\r\nSUMMARY:not-sent'}));
});
test('same subject and occurrence keep a stable opaque UID while other assignments differ',()=>{
  const uid=(text:string)=>text.split('\r\n').find(line=>line.startsWith('UID:'));
  assert.equal(uid(churchVolunteerCalendarAttachment(source)),uid(churchVolunteerCalendarAttachment({...source,date:'2027-03-21',serviceVersion:5})));
  assert.notEqual(uid(churchVolunteerCalendarAttachment(source)),
    uid(churchVolunteerCalendarAttachment({...source,coverageId:'97e994c7-293e-40e9-b9d9-6d29c919a4fc'})));
});
