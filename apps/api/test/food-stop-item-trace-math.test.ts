import test from 'node:test';
import assert from 'node:assert/strict';
import {canShowItemContribution,traceReceiptItems} from '../src/lib/industry/food-stop-item-trace-math.js';
const ingredientId='22222222-2222-4222-8222-222222222222',recipeId='11111111-1111-4111-8111-111111111111';
const used={ingredientId,unit:'g',quantity:1};
const lines=[{itemId:'a',variantId:'regular',name:'Main',variantName:'Regular',quantity:1,lineCents:300},
  {itemId:'b',variantId:'regular',name:'Side',variantName:'Regular',quantity:1,lineCents:100}];
const quote={subtotalCents:400,taxableCents:400,discountCents:0,taxCents:32,tipCents:10,totalCents:442,lines};
const plans=lines.map(({itemId,variantId,quantity})=>({expected:{itemId,variantId,quantity,recipeId,recipeRevision:1},ingredients:[used]}));
const components=[{...used,quantity:2,evidence:{unit:'g',netCents:3,netQuantity:2,sourceDateOK:true}}];
const input={plans,quote,components,coverage:'deducted',paidCents:442};
test('two items conserve original rounded cents with deterministic fractional allocation',()=>{
  const out=traceReceiptItems(input)!;
  assert.deepEqual(out.groups.map(g=>[g.itemId,g.revenue,g.cost]),[['a',300n,2n],['b',100n,1n]]);
  assert.equal(out.tax,32);assert.equal(out.tip,10);
});
test('missing facts remain unknown, and ambiguous mixed discounts are not prorated',()=>{
  const out=traceReceiptItems({...input,components:[{...components[0],evidence:null}]})!;
  assert.deepEqual(out.groups.map(g=>[g.revenue,g.cost]),[[300n,null],[100n,null]]);
  const discounted={...quote,discountCents:50,taxableCents:350,taxCents:28,totalCents:388};
  assert.ok(traceReceiptItems({...input,quote:discounted,paidCents:388})!.groups.every(g=>g.revenue===null));
  const comp={...quote,compLineIndex:1,discountCents:100,taxableCents:300,taxCents:24,totalCents:334};
  assert.deepEqual(traceReceiptItems({...input,quote:comp,paidCents:334})!.groups.map(g=>g.revenue),[300n,0n]);
  assert.equal(traceReceiptItems({...input,paidCents:441}),null);
  assert.ok(traceReceiptItems({...input,components:[{...components[0],quantity:3}]})!.groups.every(g=>g.cost===null));
});

test('even a reviewed stop cannot show item contribution if refunds are nonzero or unknown',()=>{
  assert.equal(canShowItemContribution(true,0,0),true);
  assert.equal(canShowItemContribution(true,1,0),false);
  assert.equal(canShowItemContribution(true,null,0),false);
  assert.equal(canShowItemContribution(true,0,1),false);
  assert.equal(canShowItemContribution(false,0,0),false);
});
