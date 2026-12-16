import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseDrawerDiscrepancyReview as parse,readDrawerDiscrepancy as read,matchesDrawerDiscrepancy as matches} from '../src/lib/industry/consignment-drawer-review.js';
const closeId='10000000-0000-4000-8000-000000000001',shiftId='10000000-0000-4000-8000-000000000002';
const cashierId='10000000-0000-4000-8000-000000000003',managerId='10000000-0000-4000-8000-000000000004';
const data={shiftId,openingCents:1000,recordedCashCents:3226,expectedCents:4226,countedCents:4220,varianceCents:-6,
  receiptDigest:'a'.repeat(64),shiftOn:'2026-12-12',closedOn:'2026-12-13',receiptCount:1,note:'Counted twice.'};
const row={id:closeId,version:1,createdByUserId:cashierId,data};
const form={closeId,expectedVersion:1,expectedCents:4226,countedCents:4220,varianceCents:-6,receiptDigest:data.receiptDigest,
  outcome:'unexplained',reference:' review-001 ',reason:'Independent review, no cause proven.',reviewed:true};
test('requires an independently attested exact nonzero counted-vs-expected variance',()=>{
  const review=parse(form)!;
  assert.equal(review.reference,'REVIEW-001');
  const source=read(row)!;
  assert(matches(review,source,managerId));
  assert(!matches(review,source,cashierId));
  assert(!matches({...review,expectedVersion:2},source,managerId));
  assert(!matches({...review,receiptDigest:'b'.repeat(64)},source,managerId));
});
test('does not convert malformed, changed or balanced counts into a verified discrepancy',()=>{
  assert.equal(read({...row,data:{...data,varianceCents:-5}}),null);
  assert.equal(read({...row,data:{...data,recordedCashCents:3111}}),null);
  assert.equal(read({...row,data:{...data,receiptDigest:'bad'}}),null);
  assert.equal(read({...row,data:{...data,countedCents:4226,varianceCents:0}}),null);
  assert.equal(parse({...form,countedCents:4226,varianceCents:0}),null);
  assert.equal(parse({...form,varianceCents:-5}),null);
});
test('strict classification and evidence never accept an adjustment or an unreviewed record',()=>{
  for(const invalid of [{reviewed:false},{outcome:'add_cash'},{refundedCents:6},{reason:'short'},
    {expectedVersion:1.1},{closeId:'invalid'},{reference:'x'}])assert.equal(parse({...form,...invalid}),null);
});
