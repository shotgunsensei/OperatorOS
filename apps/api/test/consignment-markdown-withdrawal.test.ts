import assert from 'node:assert/strict';
import {test} from 'node:test';
import {markdownStockStillExact as current,parseConsignmentMarkdownWithdrawal as parse,withdrawalStillMatchesMarkdown as original} from '../src/lib/industry/consignment-markdowns.js';
const planId='10000000-0000-4000-8000-000000000001',stockId='10000000-0000-4000-8000-000000000002';
const raw={planId,stockId,expectedVersion:2,oldCents:1000,newCents:799,effectiveOn:'2026-12-15',reference:' cancel-001 ',
  reason:'Manager stopped the future markdown.',reviewed:true};
const plan={stockId,expectedVersion:2,oldCents:1000,newCents:799,effectiveOn:'2026-12-15',reference:'PLAN-001'};
test('withdrawal records exact source date, version and integer cents',()=>{
  const data=parse(raw);
  assert.equal(data.reference,'CANCEL-001');
  assert(original(data,plan));
  assert(!original({...data,effectiveOn:'2026-12-16'},plan));
  assert(!original({...data,oldCents:1001},plan));
  assert(!original({...data,reference:'PLAN-001'},plan));
});
test('wrong values, reprice attempts, and unverifiable approvals fail closed',()=>{
  for(const edit of [{reviewed:false},{newCents:1000},{oldCents:1.25},{expectedVersion:0},
    {effectiveOn:'2026-12-32'},{reason:'no'},{stockId:'not-an-id'},{changeCurrentPrice:true}])
    assert.throws(()=>parse({...raw,...edit}),/CONSIGNMENT_MARKDOWN_INVALID/);
});
test('withdrawal cannot use held, sold, or repriced state as exact original stock',()=>{
  const item={status:'on_floor',version:2,data:{askingPriceCents:1000}};
  assert(current(plan,item));
  assert(!current(plan,{...item,status:'held'}));
  assert(!current(plan,{...item,status:'sold'}));
  assert(!current(plan,{...item,version:3}));
  assert(!current(plan,{...item,data:{askingPriceCents:799}}));
});
