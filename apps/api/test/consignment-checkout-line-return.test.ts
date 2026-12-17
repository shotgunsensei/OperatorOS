import assert from 'node:assert/strict';
import {test} from 'node:test';
import {originalUntaxedReturnLine as line,returnStillMatchesStock as stock} from '../src/lib/industry/consignment-checkout-line-return.js';
const command={checkoutId:'first-receipt',stockId:'item-a',expectedVersion:2,originalReference:'SALE-001',refundedItemCents:1901};
const basket={itemCount:2,tenderReference:'SALE-001',externalTaxCents:0,proceedsCents:3901,recordedTenderCents:3901,recordedOn:'2026-12-12',
  receiptLines:JSON.stringify([{id:'item-a',sku:'TAG-A',proceedsCents:1901},{id:'item-b',sku:'TAG-B',proceedsCents:2000}])};
test('reads one exact original line from an internally conserved untaxed basket',()=>{
  assert.deepEqual(line(basket,command),{sku:'TAG-A',cents:1901,basketSize:2});
  assert.equal(line(basket,{...command,refundedItemCents:1900}),null);
  assert.equal(line(basket,{...command,stockId:'absent'}),null);
  assert.equal(line(basket,{...command,originalReference:'OTHER'}),null);
});
test('tax, shift attribution, duplicate line and incorrect total are not safe to allocate',()=>{
  for(const patch of [{externalTaxCents:125},{drawerShiftId:'shift'},{itemCount:1},{recordedTenderCents:3900},
    {receiptLines:JSON.stringify([{id:'item-a',sku:'TAG-A',proceedsCents:1901},{id:'item-a',sku:'TAG-B',proceedsCents:2000}])}])
    assert.equal(line({...basket,...patch},command),null);
});
test('rejects already settled or reversed stock, original receipt mismatch and stale versions',()=>{
  const item={status:'sold',version:2,data:{checkoutReceiptId:'first-receipt',checkoutTenderRef:'SALE-001',
    sku:'TAG-A',saleCents:1901,saleDate:'2026-12-12'}};
  const chosen=line(basket,command)!;
  assert(stock(command,basket,chosen,item));
  for(const status of ['settled','sale_returned','held'])assert(!stock(command,basket,chosen,{...item,status}));
  assert(!stock(command,basket,chosen,{...item,version:3}));
  assert(!stock(command,basket,chosen,{...item,data:{...item.data,checkoutReceiptId:'other-receipt'}}));
});
