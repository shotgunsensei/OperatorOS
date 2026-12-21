import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nextActiveCrewDay,previousActiveCrewDay} from '../src/components/industry/permit-crew-next-active-day.ts';

process.env.TZ='America/New_York';
const item=(status:string,startsAt:string,endsAt:string)=>({status,data:{startsAt,endsAt}});
test('finds the next active local day without considering cancelled or malformed appointments',()=>{
  const rows=[
    item('acknowledged','2026-03-14T13:00:00.000Z','2026-03-14T15:00:00.000Z'),
    item('cancelled','2026-03-11T13:00:00.000Z','2026-03-11T14:00:00.000Z'),
    item('scheduled','invalid','2026-03-10T13:00:00.000Z'),
    item('scheduled','2026-03-16T11:00:00.000Z','2026-03-16T13:00:00.000Z'),
  ];
  assert.equal(nextActiveCrewDay(rows,'2026-03-10'),'2026-03-14');
  assert.equal(nextActiveCrewDay(rows,'2026-03-15'),'2026-03-16');
  assert.equal(nextActiveCrewDay(rows,'2026-03-17'),'');
  assert.equal(nextActiveCrewDay(rows,'2026-02-30'),'');
});
test('uses browser-local midnight and includes overnight work only when it overlaps',()=>{
  const startsAt='2026-03-08T03:00:00.000Z';
  const endsExactlyAtMidnight=item('scheduled',startsAt,'2026-03-08T05:00:00.000Z');
  const continues=item('scheduled',startsAt,'2026-03-08T05:01:00.000Z');
  assert.equal(nextActiveCrewDay([endsExactlyAtMidnight],'2026-03-08'),'');
  assert.equal(nextActiveCrewDay([continues],'2026-03-08'),'2026-03-08');
  assert.equal(nextActiveCrewDay([item('scheduled','2026-03-09T03:00:00.000Z','2026-03-09T04:00:00.000Z')],'2026-03-08'),'2026-03-08');
});

test('finds the nearest earlier loaded work day without using a cancellation or midnight end',()=>{
  const rows=[
    item('acknowledged','2026-03-08T03:00:00.000Z','2026-03-08T05:00:00.000Z'),
    item('scheduled','2026-03-08T05:00:00.000Z','2026-03-09T04:00:00.000Z'),
    item('cancelled','2026-03-11T13:00:00.000Z','2026-03-11T14:00:00.000Z'),
    item('scheduled','bad','2026-03-12T12:00:00.000Z'),
  ];
  assert.equal(previousActiveCrewDay(rows,'2026-03-13'),'2026-03-08');
  assert.equal(previousActiveCrewDay(rows,'2026-03-07'),'2026-03-07');
  assert.equal(previousActiveCrewDay(rows,'2026-03-06'),'');
  assert.equal(previousActiveCrewDay(rows,'2026-02-30'),'');
  assert.equal(previousActiveCrewDay([item('scheduled','2026-03-08T03:00:00.000Z','2026-03-10T05:00:00.000Z')],'2026-03-08'),'2026-03-08');
});
