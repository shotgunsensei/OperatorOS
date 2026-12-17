import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyConsignmentDrawerSources} from '../src/lib/industry/consignment-drawer-source-review.js';
const actor='11111111-1111-4111-8111-111111111111',receipt='22222222-2222-4222-8222-222222222222',shift='33333333-3333-4333-8333-333333333333';
const date='2026-12-13';
const digest=createHash('sha256').update(JSON.stringify([[receipt,3226]])).digest('hex');
const close={createdByUserId:actor,data:{shiftId:shift,shiftOn:date,closedOn:date,receiptDigest:digest,openingCents:1000,recordedCashCents:3226,
 expectedCents:4226,countedCents:4220,varianceCents:-6,receiptCount:1}};
const original={id:shift,createdByUserId:actor,status:'closed',data:{shiftOn:date,openingCents:1000}};
const cash={id:receipt,createdByUserId:actor,status:'recorded',data:{drawerShiftId:shift,recordedOn:date,tenderMethod:'cash',
 recordedTenderCents:3226,tenderReference:'SYNTH-EXACT-CASH',privateAccount:'exclude'}};
test('sealed drawer can prove exact retained cash and original tender reference only',()=>{
 const verified=verifyConsignmentDrawerSources(close,original,[cash]);
 assert.equal(verified.status,'verified');
 assert.deepEqual(verified.lines,[{id:receipt,recordedOn:date,tenderReference:'SYNTH-EXACT-CASH',cents:3226}]);
 assert.equal(verifyConsignmentDrawerSources(close,original,[]).missingCount,1);
 for(const r of [{...cash,createdByUserId:receipt},{...cash,data:{...cash.data,recordedTenderCents:3225}},
   {...cash,data:{...cash.data,tenderMethod:'external_card'}}]){
   const mismatch=verifyConsignmentDrawerSources(close,original,[r]);
   assert.equal(mismatch.status,'source_mismatch');
   assert.deepEqual(mismatch.lines,[]);
 }
 assert.equal(verifyConsignmentDrawerSources(close,undefined,[cash]).status,'shift_unavailable');
 assert.equal(verifyConsignmentDrawerSources(close,original,[{...cash,data:{...cash.data,tenderReference:'private@example.test'}}]).lines[0]?.tenderReference,null);
});
