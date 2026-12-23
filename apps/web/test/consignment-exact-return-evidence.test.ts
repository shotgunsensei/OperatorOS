import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleReturnLines, returnEvidenceScope, exactSavedLineReturn } from '../src/components/industry/consignment-exact-return-evidence.ts';
const tenantId='tenant-a';
const receipt={id:'receipt',tenantId,kind:'recorded_cart',status:'recorded',version:1,data:{receiptLines:JSON.stringify([{id:'stock-a',sku:'A',title:'Jacket',proceedsCents:100},{id:'stock-b',sku:'B',title:'Boots',proceedsCents:200}])}};
const a={id:'stock-a',tenantId,kind:'stock_item',status:'sold',version:2,data:{checkoutReceiptId:'receipt'}};
const b={id:'stock-b',tenantId,kind:'stock_item',status:'sold',version:3,data:{checkoutReceiptId:'receipt'}};
test('eligible lines require unique well-formed receipt identities and exact tenant/sold receipt stock',()=>{
  assert.deepEqual(eligibleReturnLines(receipt,[a,b]).map(x=>x.id),['stock-a','stock-b']);
  assert.deepEqual(eligibleReturnLines(receipt,[a,{...b,tenantId:'other'}]).map(x=>x.id),['stock-a']);
  assert.deepEqual(eligibleReturnLines(receipt,[a,{...b,data:{checkoutReceiptId:'other'}}]).map(x=>x.id),['stock-a']);
  const duplicate={...receipt,data:{receiptLines:JSON.stringify([{id:'stock-a',title:'A',sku:'A',proceedsCents:100},{id:'stock-a',title:'B',sku:'B',proceedsCents:200}])}};
  assert.deepEqual(eligibleReturnLines(duplicate,[a,b]),[]);
});
test('form identity changes with exact item, stock revision, amount or tenant',()=>{
 const [lineA,lineB]=eligibleReturnLines(receipt,[a,b]);
 assert.notEqual(returnEvidenceScope(receipt,lineA,a),returnEvidenceScope(receipt,lineB,b));
 assert.notEqual(returnEvidenceScope(receipt,lineA,a),returnEvidenceScope(receipt,lineA,{...a,version:3}));
 assert.notEqual(returnEvidenceScope(receipt,lineA,a),returnEvidenceScope(receipt,{...lineA,proceedsCents:500},a));
 assert.notEqual(returnEvidenceScope(receipt,lineA,a),returnEvidenceScope({...receipt,tenantId:'other'},lineA,a));
});
test('both immediate and recovered return evidence must match one manager and exact command fields',()=>{
 const attempt={checkoutId:'receipt',stockId:'stock-a',expectedVersion:2,refundReference:'REF-A',refundedItemCents:100};
 const saved={id:'result',tenantId,kind:'checkout_line_return',status:'recorded',version:1,data:{...attempt,recordedByMe:true}};
 assert.equal(exactSavedLineReturn(tenantId,attempt,saved),true);
 assert.equal(exactSavedLineReturn(tenantId,attempt,{...saved,data:{...saved.data,recordedByMe:false}}),false);
 assert.equal(exactSavedLineReturn(tenantId,attempt,{...saved,tenantId:'other'}),false);
 assert.equal(exactSavedLineReturn(tenantId,attempt,{...saved,data:{...saved.data,stockId:'stock-b'}}),false);
});
