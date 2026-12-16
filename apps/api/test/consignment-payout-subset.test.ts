import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewPayoutSubset} from '../src/lib/industry/consignment-payout-subset.js';
const through='2026-10-31',today='2026-12-13';
const row=(id:string,status:string,extra:Record<string,unknown>={})=>({id,status,version:2,title:id,
  data:{sku:id,saleDate:'2026-10-02',saleCents:1001,consignorShareBps:6000,...extra}});
test('selects exact unpaid shares and separates recorded, reversed and unexplained cents',()=>{
 const stock=[row('a','sold'),row('b','sold'),row('c','settled',{settledDate:'2026-11-02',settlementReference:'SYNTH-CHECK'}),
  row('d','sale_returned',{returnDate:'2026-11-03',refundedItemCents:1001,returnConsignorCents:601,
    saleReceiptReference:'SYNTH-SALE',refundReceiptReference:'SYNTH-REFUND'}),row('e','settled')];
 const got=reviewPayoutSubset(stock,through,today,2500,[{id:'a',version:2}]);
 assert(got);
 assert.deepEqual(got.totals,{closingCents:2500,openCents:1202,selectedCents:601,leftCents:601,
   recordedAfterCents:601,reversedAfterCents:601,unreconciledCents:96,unresolvedCount:1});
 assert.equal(reviewPayoutSubset(stock,through,today,2500,[{id:'a',version:1}]),null);
 assert.equal(reviewPayoutSubset(stock,through,today,2500,[{id:'c',version:2}]),null);
});
