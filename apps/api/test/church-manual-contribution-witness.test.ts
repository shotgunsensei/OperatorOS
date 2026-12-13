import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChurchContributionReversal,churchContributionReversalFunds,validateChurchContributionBatch } from '../src/lib/industry/church-manual-contribution.js';
const source={batchRef:'BATCH-FUND01',entries:[
  {entryRef:'ENTRY-FUND01',occurredOn:'2027-12-01',grossCents:1000,feeCents:25,netCents:975,
    allocations:[{code:'AID',cents:800},{code:'GENERAL',cents:200}]},
  {entryRef:'ENTRY-FUND02',occurredOn:'2027-12-02',grossCents:501,feeCents:1,netCents:500,
    allocations:[{code:'GENERAL',cents:300},{code:'OUTREACH',cents:201}]},
]};
test('exact witnessed reversal restores each fund without confusing fees or net deposit',()=>{
  const original=validateChurchContributionBatch(source,'2027-12-03');
  const originalBefore=JSON.stringify(original);
  const reversed=buildChurchContributionReversal(original);
  assert.deepEqual(churchContributionReversalFunds(original,reversed),[
    {code:'AID',originalCents:800,reversalCents:-800,netCents:0},
    {code:'GENERAL',originalCents:500,reversalCents:-500,netCents:0},
    {code:'OUTREACH',originalCents:201,reversalCents:-201,netCents:0},
  ]);
  assert.equal(reversed.totals.feeCents,-26);
  assert.equal(reversed.totals.netCents,-1475);
  assert.equal(JSON.stringify(original),originalBefore);
});
test('fund-only balancing does not accept a cross-entry swap, even with unchanged batch totals',()=>{
  const split={batchRef:'BATCH-FUND02',entries:[
    {entryRef:'ENTRY-FUND11',occurredOn:'2027-12-01',grossCents:100,feeCents:0,netCents:100,allocations:[{code:'AID',cents:100}]},
    {entryRef:'ENTRY-FUND12',occurredOn:'2027-12-02',grossCents:100,feeCents:0,netCents:100,allocations:[{code:'GENERAL',cents:100}]},
  ]};
  const exact=validateChurchContributionBatch(split,'2027-12-03');
  const altered=validateChurchContributionBatch({...split,entries:[
    {...split.entries[0],allocations:split.entries[1].allocations},{...split.entries[1],allocations:split.entries[0].allocations},
  ]},'2027-12-03');
  assert.deepEqual(exact.totals,altered.totals);
  assert.throws(()=>churchContributionReversalFunds(exact,buildChurchContributionReversal(altered)));
});
