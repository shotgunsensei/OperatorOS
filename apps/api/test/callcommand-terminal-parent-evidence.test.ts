import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCallCommandTerminalParentEvidence } from '../src/lib/callcommand-terminal-parent-evidence.js';

const accountSid=`AC${'1'.repeat(32)}`;
const parentSid=`CA${'2'.repeat(32)}`;
const startedAt=new Date('2026-12-27T19:28:24.654Z');
const now=new Date('2026-12-28T16:13:20Z');
const expected={accountSid,parentSid,to:'+15550101234',startedAt,now};
const terminal={sid:parentSid,account_sid:accountSid,parent_call_sid:null,direction:'inbound',to:expected.to,status:'completed',start_time:'Sun, 27 Dec 2026 19:28:24 +0000',end_time:'Sun, 27 Dec 2026 19:28:55 +0000',duration:'30',price:'-0.01',price_unit:'USD'};

test('only an exact terminal parent provider resource is accepted for a failed pre-connect recovery',()=>{
  const result=parseCallCommandTerminalParentEvidence(terminal,expected);
  assert.equal(result?.providerOutcome,'completed');
  assert.equal(result?.providerCostMinor,1);
  assert.equal(result?.billableSeconds,30);
  assert.equal(result?.endedAt.toISOString(),'2026-12-27T19:28:55.000Z');
  for (const status of ['queued','ringing','in-progress','unknown']) assert.equal(parseCallCommandTerminalParentEvidence({...terminal,status},expected),null);
  for(const override of [{sid:`CA${'3'.repeat(32)}`},{account_sid:`AC${'4'.repeat(32)}`},{parent_call_sid:`CA${'5'.repeat(32)}`},{direction:'outbound-dial'},{to:'+15550199999'},{end_time:null},{end_time:'Sun, 01 Jan 2027 19:28:55 +0000'},{duration:'bad'},{price_unit:null},{start_time:'Sun, 27 Dec 2026 02:00:00 +0000'}]) assert.equal(parseCallCommandTerminalParentEvidence({...terminal,...override},expected),null);
  assert.equal(parseCallCommandTerminalParentEvidence({...terminal,status:'no-answer'},expected)?.providerOutcome,'no_answer');
});
