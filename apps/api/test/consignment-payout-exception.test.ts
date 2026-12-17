import test from 'node:test';
import assert from 'node:assert/strict';
import {payoutExceptionReasons,mayConfirmPayoutException} from '../src/lib/industry/consignment-payout-exception.js';
const exact=[{id:'stock',status:'sold',data:{saleCents:1000,consignorShareBps:6000}}];
test('eligible exact full worksheet is not a management exception, and large/malformed/corrected cases are exact',()=>{
 assert.deepEqual(payoutExceptionReasons({latest:true,closing:600,corrected:false,overflow:false,open:exact}),[]);
 assert.deepEqual(payoutExceptionReasons({latest:true,closing:601,corrected:true,overflow:false,open:exact}),['corrections_present','unpaid_history_mismatch']);
 assert.deepEqual(payoutExceptionReasons({latest:true,closing:600,corrected:false,overflow:true,open:exact}),['history_limit']);
 assert.deepEqual(payoutExceptionReasons({latest:true,closing:600,corrected:false,overflow:false,open:Array(25).fill(exact[0])}),['above_worksheet_limit']);
 assert.deepEqual(payoutExceptionReasons({latest:false,closing:600,corrected:false,overflow:false,open:exact}),['not_latest_statement']);
});
test('independent reviewer requires the same frozen source snapshot',()=>{
 assert(mayConfirmPayoutException('first','second','pinned','pinned'));
 assert(!mayConfirmPayoutException('first','first','pinned','pinned'));
 assert(!mayConfirmPayoutException('first','second','pinned','changed'));
});
