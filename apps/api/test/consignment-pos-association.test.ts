import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {findPosPositiveBasis as basis,matchesExistingPosSale as sale,matchesExistingPosReceipt as receipt,parseConsignmentPosAssociation as parse} from '../src/lib/industry/consignment-pos-association.js';
const sourceId='10000000-0000-4000-8000-000000000001',stockId='10000000-0000-4000-8000-000000000002',checkoutId='10000000-0000-4000-8000-000000000003';
const raw={sourceId,sourceSha256:'a'.repeat(64),rowNumber:2,stockId,expectedVersion:2,sourceSku:'TAG-ABC',
  sourceSaleOn:'2026-12-11',externalReference:'ORIGINAL-451',reason:'Verified original export line and receipt.',reviewed:true};
const command=parse(raw);
test('only positive matched rows under the original saved fingerprint can be associated',()=>{
  const data={...encodeConsignmentPosEvidence([{line:2,reason:'matched',basis:9500},{line:3,reason:'matched',basis:-100},{line:4,reason:'ambiguous_sku',basis:0}]),
    sourceSha256:raw.sourceSha256};
  assert.equal(basis(data,command),9500);
  assert.equal(basis(data,{...command,rowNumber:3}),null);
  assert.equal(basis(data,{...command,rowNumber:4}),null);
  assert.equal(basis(data,{...command,sourceSha256:'f'.repeat(64)}),null);
  assert.throws(()=>parse({...raw,reviewed:false}),/CONSIGNMENT_POS_ASSOCIATION_INVALID/);
  assert.throws(()=>parse({...raw,amountCents:9500}),/CONSIGNMENT_POS_ASSOCIATION_INVALID/);
});
test('exact native recorded checkout version, SKU, signed original date, cents and external reference are necessary',()=>{
  const item={version:2,status:'sold',data:{saleCents:9500,saleDate:'2026-12-11',sku:'tag-abc',checkoutTenderRef:'ORIGINAL-451',checkoutReceiptId:checkoutId}};
  assert(sale(item,command,9500));
  assert(!sale({...item,status:'sale_returned'},command,9500));
  assert(!sale({...item,version:3},command,9500));
  assert(!sale(item,command,9501));
  assert(!sale(item,{...command,externalReference:'WRONG'},9500));
  assert(!sale(item,{...command,sourceSaleOn:'2026-12-10'},9500));
});
test('original immutable receipt must contain exactly the same stock line and exact proceeds',()=>{
  const line={id:stockId,sku:'tag-abc',proceedsCents:9500};
  const row={recordedOn:'2026-12-11',tenderReference:'ORIGINAL-451',receiptLines:JSON.stringify([line])};
  assert(receipt(row,command,9500));
  assert(!receipt({...row,receiptLines:JSON.stringify([line,line])},command,9500));
  assert(!receipt({...row,receiptLines:JSON.stringify([{...line,proceedsCents:9501}])},command,9500));
  assert(!receipt({...row,receiptLines:JSON.stringify([{...line,id:sourceId}])},command,9500));
});
