import assert from 'node:assert/strict';
import test from 'node:test';
import {discrepancyReview,exactShiftBasis} from '../src/lib/industry/food-shift-discrepancy-basis.js';
const closeAt='2026-12-13T10:00:00.000Z';
const source={closeAt,drawerClosedAt:closeAt,cashierId:'cashier',openingFloatCents:5000,appliedCashCents:'567',
  movementNetCents:'-2000',refundedCashCents:'0',expectedCents:'3567',countedCents:3550,varianceCents:'-17'};
test('immutable whole-cent basis includes exact cashier, station and all cash components',()=>{
  const a=exactShiftBasis('t','s','d',source)!;
  assert.equal(a.details.varianceCents,'-17');assert.equal(a.nonzero,true);
  assert.equal(exactShiftBasis('t','s','d',source)?.digest,a.digest);
  assert.notEqual(exactShiftBasis('t','not-s','d',source)?.digest,a.digest);
  assert.notEqual(exactShiftBasis('t','s','d',{...source,cashierId:'not-cashier'})?.digest,a.digest);
  assert.equal(exactShiftBasis('t','s','d',{...source,expectedCents:'3566'}),null);
  assert.equal(exactShiftBasis('t','s','d',{...source,drawerClosedAt:'2026-12-13T10:00:00.001Z'}),null);
  assert.equal(exactShiftBasis('t','s','d',{...source,countedCents:3567,varianceCents:'0'})?.nonzero,false);
});
test('review only allows private explanation text and exact immutable digest',()=>{
  const action={revision:0,basisDigest:'a'.repeat(64),outcome:'explained',reason:'Manager checked count',sourceRef:null,reviewed:true};
  assert.equal(discrepancyReview.safeParse(action).success,true);
  assert.equal(discrepancyReview.safeParse({...action,varianceCents:0}).success,false);
  assert.equal(discrepancyReview.safeParse({...action,reason:'Write to user@example.invalid'}).success,false);
  assert.equal(discrepancyReview.safeParse({...action,reviewed:false}).success,false);
});
