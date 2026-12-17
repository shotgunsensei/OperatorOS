import assert from 'node:assert/strict';
import {test} from 'node:test';
import {computeConsignmentBlindClose as close,parseConsignmentCashOpen as open,parseConsignmentCashClose as counted} from '../src/lib/industry/consignment-cash-shift.js';
const shiftId='10000000-0000-4000-8000-000000000001';
test('cash observations require exact cent amounts and explicit independently counted confirmation',()=>{
  assert.deepEqual(open({shiftId,openingCents:1000,verified:true}),{shiftId,openingCents:1000});
  assert.deepEqual(counted({countedCents:4220,note:' Counted by hand. ',verified:true}),{countedCents:4220,note:'Counted by hand.'});
  assert.equal(open({shiftId,openingCents:1000.5,verified:true}),null);
  assert.equal(open({shiftId,openingCents:1000,verified:false}),null);
  assert.equal(counted({countedCents:0,note:'short',verified:false}),null);
  assert.equal(counted({countedCents:1,note:'Counted by hand',verified:true,expectedCents:1}),null);
});
test('float + only provided cash receipts = expected; independent entered count reveals variance',()=>{
  assert.deepEqual(close(1000,[3226],4220),{
    openingCents:1000,receiptCount:1,recordedCashCents:3226,expectedCents:4226,countedCents:4220,varianceCents:-6,
  });
  assert.equal(close(1000,[],1100)?.varianceCents,100);
});
test('invalid and excessive evidence does not yield a partial drawer seal',()=>{
  for(const evidence of [[0],[null],[1.01],[-1],Array(5001).fill(100)])assert.equal(close(1000,evidence,1000),null);
  assert.equal(close(-1,[1],1),null);
});
