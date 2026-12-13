import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseSyntheticReturnCredit as parse,exactSyntheticReturnCreditBoundary as exact,matchesVerifiedSyntheticReturnCredit as verified} from './fixtures/consignment-store-credit-return-entitlement.js';
const tenantId='10000000-0000-4000-8000-000000000001',returnId='10000000-0000-4000-8000-000000000002';
const stockId='10000000-0000-4000-8000-000000000003',checkoutId='10000000-0000-4000-8000-000000000004';
const raw={returnId,returnVersion:1,stockVersion:5,receiptVersion:1,externalReference:'SYNTH-CREDIT-001',cents:2001,reviewed:true};
const event={id:returnId,version:1,status:'recorded',data:{checkoutId,stockId,expectedVersion:4,
  refundReference:'SYNTH-CREDIT-001',originalReference:'SYNTH-SALE-001',refundedItemCents:2001,returnDate:'2026-12-12'}};
const stock={id:stockId,version:5,status:'sale_returned',data:{checkoutReceiptId:checkoutId,returnReceiptId:returnId,sku:'ITEM-A',
  checkoutTenderRef:'SYNTH-SALE-001',saleDate:'2026-12-12',returnDate:'2026-12-12',refundedItemCents:2001,
  refundReceiptReference:'SYNTH-CREDIT-001',saleCents:2001}};
const basket={id:checkoutId,version:1,status:'recorded',data:{recordedOn:'2026-12-12',externalTaxCents:0,tenderReference:'SYNTH-SALE-001',
  proceedsCents:2001,recordedTenderCents:2001,itemCount:1,receiptLines:JSON.stringify([{id:stockId,sku:'ITEM-A',proceedsCents:2001}])}};
test('native source must be exact immutable return, returned stock version, amount and original receipt',()=>{
  const command=parse(raw)!;
  assert(exact(command,event,stock,basket));
  assert(!exact({...command,cents:2000},event,stock,basket));
  assert(!exact(command,event,{...stock,version:6},basket));
  assert(!exact(command,event,{...stock,data:{...stock.data,returnReceiptId:checkoutId}},basket));
  assert(!exact(command,event,stock,{...basket,data:{...basket.data,externalTaxCents:1}}));
});
test('native record alone is not outside refund medium evidence; exact independent synthetic qualifier is mandatory',()=>{
  const command=parse(raw)!;
  const proof={tenantId,returnId,returnVersion:1,externalReference:raw.externalReference,cents:2001,verified:true as const,
    classification:'synthetic_credit_already_observed_in_lieu' as const,anyFundsMoved:false as const};
  assert(verified(command,proof,tenantId));
  assert(!verified(command,null,tenantId));
  assert(!verified(command,{...proof,cents:2000},tenantId));
  assert(!verified(command,{...proof,tenantId:stockId},tenantId));
  assert(!verified(command,{...proof,anyFundsMoved:true} as never,tenantId));
});
test('manager request cannot claim an external medium, install a buyer, or request redemption',()=>{
  for(const extra of [{classification:'synthetic_credit_already_observed_in_lieu'},{buyerId:stockId},{redeem:true},
    {externalReference:'LIVE-REFUND'},{cents:12.01},{reviewed:false}])assert.equal(parse({...raw,...extra}),null);
});
