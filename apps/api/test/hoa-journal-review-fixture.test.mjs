import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewFixtureJournal} from './fixtures/hoa-journal-review.mjs';
const config={fixtureOnly:true,period:'2026-06',approvers:['FIX-STAFF-A','FIX-STAFF-B']};
const entry={type:'propose',ref:'FIX-ENTRY-A',actor:'FIX-STAFF-A',source:'FIX-SOURCE-A',fund:'operating',
  lines:[{account:'operating-cash',side:'debit',cents:503},{account:'operating-income',side:'credit',cents:503}]};
const reserve={...entry,ref:'FIX-ENTRY-B',source:'FIX-SOURCE-B',fund:'reserve',lines:[
  {account:'reserve-cash',side:'debit',cents:101},{account:'reserve-contribution',side:'credit',cents:101}]};
const approval=(events,ref,reviewRef,actor='FIX-STAFF-B')=>({type:'approve',entry:ref,reviewRef,actor,expected:
  reviewFixtureJournal(config,events).entries.find(e=>e.ref===ref).entryHash});
test('Only exact, independently approved synthetic entries contribute to separate per-fund trial reviews',()=>{
  const draft=reviewFixtureJournal(config,[entry,reserve]);
  assert.deepEqual(draft.trials.map(t=>[t.debitCents,t.creditCents]),[[0,0],[0,0]]);
  const a=approval([entry],entry.ref,'FIX-APPROVAL-A');
  const b=approval([entry,a,reserve],reserve.ref,'FIX-APPROVAL-B');
  const review=reviewFixtureJournal(config,[entry,a,reserve,b,b]);
  assert.deepEqual(review.trials.map(t=>[t.fund,t.debitCents,t.creditCents]),[['operating',503,503],['reserve',101,101]]);
  assert.equal(review.trailHash,reviewFixtureJournal(config,[entry,a,reserve,b]).trailHash);
  assert.equal(review.bookkeeperApproval,'not provided');
  assert.equal(review.sourceVerification,'unverified');
  assert.equal(review.closePolicy,'unverified');
  assert.equal(review.openingBalances,'not provided');
  assert.throws(()=>{review.entries[0].lines[0].cents=42;},TypeError);
});
test('Reversal exactly offsets one approved original without deleting or replacing its receipt',()=>{
  const a=approval([entry],entry.ref,'FIX-APPROVAL-A');
  const reversal={type:'reverse',ref:'FIX-REVERSAL-A',actor:'FIX-STAFF-B',source:'FIX-REVERSAL-SOURCE-A',original:entry.ref};
  assert.throws(()=>reviewFixtureJournal(config,[entry,reversal]),/approved unreversed/);
  const events=[entry,a,reversal];
  const old=reviewFixtureJournal(config,events);
  assert.equal(old.trials[0].debitCents,503);
  const approved=approval(events,reversal.ref,'FIX-APPROVAL-REV','FIX-STAFF-A');
  const corrected=reviewFixtureJournal(config,[...events,approved]);
  assert.deepEqual(corrected.trials.map(t=>[t.debitCents,t.creditCents]),[[0,0],[0,0]]);
  assert.equal(corrected.entries[0].review.receiptHash,old.entries[0].review.receiptHash);
  assert.equal(corrected.entries[1].original,entry.ref);
  assert.throws(()=>reviewFixtureJournal(config,[...events,approved,{...reversal,ref:'FIX-REVERSAL-B',source:'FIX-REVERSAL-SOURCE-B'}]),/approved unreversed/);
  const other={...reversal,ref:'FIX-REVERSAL-B',source:'FIX-REVERSAL-SOURCE-B'};
  const race=[...events,other];
  const otherApproval=approval(race,other.ref,'FIX-APPROVAL-RACE','FIX-STAFF-A');
  assert.throws(()=>reviewFixtureJournal(config,[...race,approved,otherApproval]),/already reviewed/);
});
test('Reject unbalanced, cross-fund, fractional and out-of-fixture inputs and stale or same-person approval',()=>{
  assert.throws(()=>reviewFixtureJournal({...config,fixtureOnly:false},[entry]),/Synthetic/);
  assert.throws(()=>reviewFixtureJournal(config,[{...entry,source:'unprefixed'}]),/synthetic reference/);
  assert.throws(()=>reviewFixtureJournal(config,[{...entry,fund:'reserve'}]),/Account not allowed/);
  assert.throws(()=>reviewFixtureJournal(config,[{...entry,lines:[entry.lines[0],{...entry.lines[1],cents:504}]}]),/to the cent/);
  assert.throws(()=>reviewFixtureJournal(config,[{...entry,lines:[entry.lines[0],{...entry.lines[1],cents:503.1}]}]),/Invalid side/);
  assert.throws(()=>reviewFixtureJournal(config,[entry,{...reserve,source:entry.source}]),/duplicate/);
  const a=approval([entry],entry.ref,'FIX-APPROVAL-A');
  assert.throws(()=>reviewFixtureJournal(config,[entry,{...a,actor:entry.actor}]),/Independent exact/);
  assert.throws(()=>reviewFixtureJournal(config,[entry,{...a,actor:'FIX-UNAUTHORIZED'}]),/Independent exact/);
  assert.throws(()=>reviewFixtureJournal(config,[reserve,entry,a]),/Independent exact/);
});
