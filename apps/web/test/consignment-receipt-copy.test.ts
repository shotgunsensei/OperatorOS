import {test} from 'node:test';
import assert from 'node:assert/strict';
import {consignmentReceiptCopy} from '../src/components/industry/consignment-receipt-copy';
test('immutable printable receipt copies preserve exact reviewed net cents and omit private split fields',()=>{
 const a='00000000-0000-0000-0000-000000000001',b='00000000-0000-0000-0000-000000000002';
 const receipt={id:'00000000-0000-0000-0000-000000000003',tenantId:'shop',kind:'recorded_cart',status:'recorded',version:1,data:{
 tenderReference:'REF<&>',recordedOn:'2026-12-29',tenderMethod:'external_card',itemCount:2,proceedsCents:1400,externalTaxCents:70,recordedTenderCents:1470,
 itemRefs:JSON.stringify([{id:a,version:3,askingCents:1000},{id:b,version:2,askingCents:500}]),
 receiptLines:JSON.stringify([{id:a,title:'Coat <script>',sku:'TAG-A',askingCents:1000,discountCents:100,proceedsCents:900,consignorShareBps:6000},{id:b,title:'Lamp',sku:'TAG-B',askingCents:500,discountCents:0,proceedsCents:500,consignorShareBps:5000}]),
 pricingReview:JSON.stringify({taxRateBps:500,reason:'agreed_discount',discounts:[{id:a,cents:100},{id:b,cents:0}]}),privateNote:'never export this'
 }};
 const out=consignmentReceiptCopy(receipt,'shop','thermal');assert.ok(out);assert.ok(out.includes('REF&lt;&amp;&gt;'));assert.ok(out.includes('Coat &lt;script&gt;'));assert.ok(out.includes('$14.70'));assert.ok(out.includes('$9.00'));assert.ok(out.includes('$1.00'));assert.ok(out.includes('Subsequent returns and corrections are separate records'));assert.ok(!out.includes('consignorShareBps'));assert.ok(!out.includes('never export this'));assert.ok(!out.includes('<script>'));
 assert.equal(consignmentReceiptCopy(receipt,'other','thermal'),null);assert.equal(consignmentReceiptCopy({...receipt,data:{...receipt.data,recordedTenderCents:1471}},'shop','standard'),null);assert.equal(consignmentReceiptCopy({...receipt,data:{...receipt.data,receiptLines:receipt.data.receiptLines.replace('"proceedsCents":900','"proceedsCents":901')}},'shop','standard'),null);
 const old={...receipt,data:{...receipt.data,pricingReview:undefined,proceedsCents:1500,externalTaxCents:75,recordedTenderCents:1575,receiptLines:JSON.stringify([{id:a,title:'Coat',sku:'TAG-A',proceedsCents:1000},{id:b,title:'Lamp',sku:'TAG-B',proceedsCents:500}])}};
 assert.ok(consignmentReceiptCopy(old,'shop','standard')?.includes('$15.75'));
});
