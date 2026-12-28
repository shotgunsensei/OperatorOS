import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {consignmentContract,snapshotConsignmentPeriod,validateRecordedConsignmentTender} from '../src/lib/industry/consignment.js';
import {consignmentCheckoutRecoveryReceipt,recordConsignmentCheckout} from '../src/lib/industry/consignment-checkout.js';
import {originalUntaxedReturnLine,returnStillMatchesStock} from '../src/lib/industry/consignment-checkout-line-return.js';
import {verifyConsignmentDrawerSources} from '../src/lib/industry/consignment-drawer-source-review.js';

// Synthetic receipt bytes match the reviewed-checkout format written by a7884e2; this
// rollback reader must never originate new reviewed records, even if the future flag is set.
test('v134 recognizes reviewed receipt, net payable and original return without enabling new pricing writes',async()=>{
  const actor='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',shift='33333333-3333-4333-8333-333333333333',item='44444444-4444-4444-8444-444444444444';
  const day='2026-12-13',refs=JSON.stringify([{id:item,version:3,askingCents:3500}]);
  const review=(taxRateBps:number)=>JSON.stringify({taxRateBps,reason:'approved_promotion',discounts:[{id:item,cents:500}]});
  const receiptLines=JSON.stringify([{id:item,title:'Synthetic',sku:'TAG-A',proceedsCents:3000,askingCents:3500,discountCents:500,consignorShareBps:6000}]);
  const data={itemRefs:refs,tenderReference:'EXACT-SYNTHETIC',tenderMethod:'cash',recordedOn:day,externalTaxCents:0,recordedTenderCents:3000,pricingReview:review(0)};
  const parsed=consignmentContract.recorded_cart.parse(data);assert.deepEqual(parsed,data);validateRecordedConsignmentTender(parsed,3000);
  assert.throws(()=>validateRecordedConsignmentTender({...parsed,externalTaxCents:1},3000));
  const receipt={id,status:'recorded',createdByUserId:actor,data:{...data,itemCount:1,receiptLines,proceedsCents:3000}};
  assert.deepEqual(consignmentCheckoutRecoveryReceipt([receipt],actor,parsed),{id,tenderReference:data.tenderReference});
  const {pricingReview:_,...legacy}=data;assert.equal(consignmentCheckoutRecoveryReceipt([receipt],actor,legacy),null);
  assert.equal(consignmentCheckoutRecoveryReceipt([receipt],'other',parsed),null);
  const command={stockId:item,checkoutId:id,originalReference:data.tenderReference,refundedItemCents:3000,expectedVersion:4};
  const line=originalUntaxedReturnLine(receipt.data,command)!;assert.deepEqual(line,{sku:'TAG-A',cents:3000,basketSize:1});
  assert.equal(originalUntaxedReturnLine(receipt.data,{...command,refundedItemCents:3500}),null);
  const stock={id:item,status:'sold',version:4,data:{sku:'TAG-A',saleCents:3000,consignorShareBps:6000,saleDate:day,checkoutReceiptId:id,checkoutTenderRef:data.tenderReference}};
  assert(returnStillMatchesStock(command,receipt.data,line,stock));
  assert.equal(snapshotConsignmentPeriod('2026-12',[stock]).totals.closingCents,1800);
  assert.equal(snapshotConsignmentPeriod('2026-12',[{...stock,status:'sale_returned',data:{...stock.data,returnDate:day,returnConsignorCents:1800}}]).totals.closingCents,0);
  const taxed={...receipt,data:{...receipt.data,pricingReview:review(750),externalTaxCents:225,recordedTenderCents:3225,drawerShiftId:shift}};
  const shiftRow={id:shift,status:'closed',createdByUserId:actor,data:{shiftOn:day,openingCents:1000}};
  const close={createdByUserId:actor,data:{shiftId:shift,shiftOn:day,closedOn:day,openingCents:1000,recordedCashCents:3225,expectedCents:4225,countedCents:4225,varianceCents:0,receiptCount:1,receiptDigest:createHash('sha256').update(JSON.stringify([[id,3225]])).digest('hex')}};
  assert.equal(verifyConsignmentDrawerSources(close,shiftRow,[taxed]).status,'verified');
  assert.equal(verifyConsignmentDrawerSources(close,shiftRow,[{...taxed,data:{...taxed.data,receiptLines:receiptLines.replace('500,','501,')}}]).status,'source_mismatch');
  const tx=(rows:object[])=>({select:()=>({from:()=>({where:()=>({limit:async()=>rows})})})}) as unknown as Parameters<typeof recordConsignmentCheckout>[0];
  const bad=(s:string)=>new Error(s),scope={tenantId:'synthetic',actorId:actor};
  const old=process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW='1';
  try{
    assert.equal((await recordConsignmentCheckout(tx([receipt]),scope,parsed,bad,()=>bad('missing'))).replay,true);
    await assert.rejects(recordConsignmentCheckout(tx([]),scope,parsed,bad,()=>bad('missing')),/New reviewed-pricing checkout is unavailable/);
  }finally{if(old===undefined)delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;else process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW=old;}
});
