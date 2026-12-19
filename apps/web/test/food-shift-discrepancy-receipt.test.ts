import assert from 'node:assert/strict';
import test from 'node:test';
import {exactShiftDiscrepancyReceipt} from '../src/components/industry/food-shift-discrepancy-receipt.ts';

const close={closeAt:'2027-01-02T10:00:00.000Z',openingFloatCents:1000,appliedCashCents:'500',
  movementNetCents:'-100',refundedCashCents:'50',expectedCents:'1350',countedCents:1300,varianceCents:'-50'};
const input={revision:1,basisDigest:'a'.repeat(64),outcome:'explained',reason:'Count sheet matches',sourceRef:null,reviewed:true} as const;
const saved={drawerId:'drawer-a',stationId:'station-a',basisDigest:input.basisDigest,revision:2,outcome:input.outcome,
  reason:input.reason,sourceRef:null,reviewedAt:'2027-01-02T10:20:00.000Z',reviewedBy:'manager-a',frozenClose:close};
test('cash discrepancy acknowledgement is tied to the exact sealed basis and intended action',()=>{
 assert.equal(exactShiftDiscrepancyReceipt(saved,'station-a','drawer-a',input,close),true);
 for(const wrong of [null,{...saved,drawerId:'drawer-b'},{...saved,stationId:'station-b'},
  {...saved,basisDigest:'b'.repeat(64)},{...saved,revision:1},{...saved,outcome:'followup_required' as const},
  {...saved,reason:'Other reviewed note'},{...saved,sourceRef:'OTHER'},
  {...saved,frozenClose:{...close,countedCents:1400}},{...saved,frozenClose:{...close,closeAt:'2027-01-02T11:00:00.000Z'}},
  {...saved,reviewedAt:'not recorded'}]){
  assert.equal(exactShiftDiscrepancyReceipt(wrong,'station-a','drawer-a',input,close),false);
 }
});
