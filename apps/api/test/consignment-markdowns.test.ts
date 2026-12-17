import assert from 'node:assert/strict';
import {test} from 'node:test';
import {markdownStockStillExact,parseConsignmentMarkdownPlan as plan,parseConsignmentMarkdownApply as apply} from '../src/lib/industry/consignment-markdowns.js';
const stockId='10000000-0000-4000-8000-000000000001';
const request={stockId,expectedVersion:3,oldCents:1201,newCents:999,effectiveOn:'2028-02-29',reference:' md-101 ',reason:' seasonal discount ',reviewed:true};
test('markdown plan normalizes reference and preserves exact reviewed pricing and date',()=>{
  assert.deepEqual(plan(request),{stockId,expectedVersion:3,oldCents:1201,newCents:999,effectiveOn:'2028-02-29',reference:'MD-101',reason:'seasonal discount'});
  assert.deepEqual(apply({planId:stockId,reviewed:true}),{planId:stockId});
});
test('invalid amounts, dates, review and protocol attempts fail closed',()=>{
  for(const invalid of [{oldCents:100.50},{newCents:1201},{newCents:0},{effectiveOn:'2027-02-29'},{expectedVersion:0},{reference:'x'},
    {reviewed:false},{reason:'x'},{bogus:true},{stockId:'x'}])assert.throws(()=>plan({...request,...invalid}),/CONSIGNMENT_MARKDOWN_INVALID/);
  assert.throws(()=>apply({planId:stockId,reviewed:true,newCents:5}),/CONSIGNMENT_MARKDOWN_INVALID/);
});
test('only an exact on-floor version and original price can apply',()=>{
  const saved=plan(request), data={askingPriceCents:1201};
  assert.equal(markdownStockStillExact(saved,{status:'on_floor',version:3,data}),true);
  for(const status of ['received','held','sold','settled','withdrawn'])assert.equal(markdownStockStillExact(saved,{status,version:3,data}),false);
  assert.equal(markdownStockStillExact(saved,{status:'on_floor',version:4,data}),false);
  assert.equal(markdownStockStillExact(saved,{status:'on_floor',version:3,data:{askingPriceCents:1200}}),false);
});
