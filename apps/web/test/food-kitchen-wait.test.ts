import assert from 'node:assert/strict';
import test from 'node:test';
import {prepWaitMinutes,prepWaitMatches,prepWaitSummary} from '../src/components/industry/food-kitchen-wait.ts';
const now=Date.parse('2027-06-10T12:20:00Z');
test('queue age is elapsed whole minutes from absolute recorded UTC, not local or future time',()=>{
 assert.equal(prepWaitMinutes('2027-06-10T12:04:59Z',now),15);
 assert.equal(prepWaitMinutes('2027-06-10T08:10:00-04:00',now),10);
 assert.equal(prepWaitMinutes('2027-06-10T12:19:59Z',now),0);
 for(const value of ['2027-06-10T12:20:01Z','2027-06-10T12:10:00','bad',null,'2027-02-30T12:00:00Z'])
   assert.equal(prepWaitMinutes(value,now),null);
});
test('wait bands count current loaded tickets without moving or ordering them, and unknown age stays unknown',()=>{
 const tickets=[{queuedAt:'2027-06-10T12:15:00Z'},{queuedAt:'2027-06-10T12:00:00Z'},{queuedAt:'bad'},{queuedAt:'2027-06-10T12:10:00Z'}];
 const summary=prepWaitSummary(tickets,now);
 assert.deepEqual(summary,{oldest:20,unknown:1,counts:{5:3,10:2,15:1}});
 assert.deepEqual(tickets.filter(ticket=>prepWaitMatches(ticket.queuedAt,now,10)),[tickets[1],tickets[3]]);
 assert.equal(prepWaitMatches('bad',now,0),true);
 assert.equal(prepWaitMatches('bad',now,5),false);
});
