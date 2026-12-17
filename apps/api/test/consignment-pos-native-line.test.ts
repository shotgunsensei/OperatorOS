import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {buildPosNativeLine} from '../src/lib/industry/consignment-pos-native-line.js';
test('fresh original receipt line stays readable after return without providing tender or association notes',()=>{
 const reference='EXTERNAL-DO-NOT-SEND',sourceSha256='a'.repeat(64),on='2026-11-30';
 const source={id:'source',status:'recorded',version:1,data:{sourceSha256,totalRows:1,reviewed:1,duplicates:0,conflicts:0,
   invalid:0,unresolved:0,saleBasisCents:2003,refundBasisCents:0,mappingVersion:'normalized-pos-v1',
   ...encodeConsignmentPosEvidence([{line:2,reason:'matched',basis:2003}])}};
 const association={id:'link',status:'recorded',version:1,data:{sourceId:'source',sourceSha256,rowNumber:2,checkoutId:'receipt',
   stockId:'stock',expectedVersion:4,basisCents:2003,sourceSku:'SKU',sourceSaleOn:on,externalReference:reference,reason:'PRIVATE'}};
 const stock={id:'stock',status:'sale_returned',version:5,data:{sku:'SKU',saleCents:2003,saleDate:on,checkoutReceiptId:'receipt',checkoutTenderRef:reference}};
 const original={id:'receipt',status:'recorded',version:1,data:{tenderReference:reference,recordedOn:on,
   receiptLines:JSON.stringify([{id:'stock',sku:'SKU',proceedsCents:2003}])}};
 const view=buildPosNativeLine(source,association,stock,original);
 assert.deepEqual(view,{sourceLine:2,recordedOn:on,originalItemCents:2003,originalReceiptId:'receipt',stage:'sale_returned',sku:'SKU'});
 assert.doesNotMatch(JSON.stringify(view),/PRIVATE|EXTERNAL/);
 assert.equal(buildPosNativeLine(source,association,{...stock,version:3},original),null);
 assert.equal(buildPosNativeLine(source,association,stock,{...original,data:{...original.data,receiptLines:'[]'}}),null);
 assert.equal(buildPosNativeLine(source,{...association,data:{...association.data,rowNumber:3}},stock,original),null);
});
