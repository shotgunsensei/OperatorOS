import assert from 'node:assert/strict';
import test from 'node:test';
import { churchFollowupDue,compareChurchFollowupDue } from '../src/lib/industry/church-followup-due.js';

test('one recorded due date becomes overdue only after each exact campus midnight',()=>{
  const now=Date.parse('2027-12-06T06:00:00Z');
  assert.deepEqual(churchFollowupDue('2027-12-05','America/New_York',now),{
    state:'overdue',dueDate:'2027-12-05',localToday:'2027-12-06',timeZone:'America/New_York',
  });
  assert.equal(churchFollowupDue('2027-12-05','America/Los_Angeles',now).state,'due-today');
  assert.equal(churchFollowupDue('2027-12-06','America/Los_Angeles',now).state,'upcoming');
});
test('unverified date or campus timezone is not assigned a deadline or marked overdue',()=>{
  const now=Date.parse('2027-12-06T06:00:00Z');
  assert.deepEqual(churchFollowupDue('2027-02-29','America/New_York',now),{
    state:'date-unverified',dueDate:null,localToday:null,timeZone:null,
  });
  for(const clock of [null,'Mars/Olympus'])assert.deepEqual(churchFollowupDue('2027-12-01',clock,now),{
    state:'clock-unverified',dueDate:'2027-12-01',localToday:null,timeZone:null,
  });
});
test('queue orders overdue, due today, then upcoming without inventing a universal local-day time',()=>{
  const now=Date.parse('2027-12-06T06:00:00Z');
  const due=(date:string,clock:string|null)=>churchFollowupDue(date,clock,now);
  const queue=[{id:'unknown',due:due('2027-01-01',null)},{id:'later',due:due('2027-12-10','America/New_York')},
    {id:'today',due:due('2027-12-05','America/Los_Angeles')},{id:'old',due:due('2027-12-05','America/New_York')}].sort(compareChurchFollowupDue);
  assert.deepEqual(queue.map(row=>row.id),['old','today','later','unknown']);
});
