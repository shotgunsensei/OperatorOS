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

test('exact modified receipt plan conserves costs; mismatched private evidence withholds allocation',()=>{
  const stationId='33333333-3333-4333-8333-333333333333',menuId='44444444-4444-4444-8444-444444444444',
    actorId='55555555-5555-4555-8555-555555555555',modifierId='66666666-6666-4666-8666-666666666666';
  const modified={...used,quantity:2},selected=['beans'];
  const source={id:modifierId,actorId,status:'published',version:1,data:{stationId,menuId,itemId:'a',variantId:'regular',
    modifierIds:selected,actorId,revision:1,baseRecipeId:null,publishedAt:'2026-12-27T10:00:00.000Z',ingredients:[modified]}};
  const expected={...plans[0].expected,recipeId:modifierId,modifierRecipeId:modifierId,modifierIds:selected};
  const mixed={...input,stationId,menuId,issuedAt:'2026-12-27T11:00:00.000Z',
    quote:{...quote,lines:[{...lines[0],modifiers:[{id:'beans',name:'Beans',cents:0}]},lines[1]]},
    plans:[{expected,ingredients:[modified],modifierSource:source},plans[1]],
    components:[{...components[0],quantity:3}]};
  const exact=traceReceiptItems(mixed)!;
  assert.deepEqual(exact.groups.map(g=>[g.itemId,g.cost]),[['a',3n],['b',2n]]);
  assert.equal(exact.groups.reduce((sum,g)=>sum+(g.cost??0n),0n),5n);
  const changed=[{...source,data:{...source.data,modifierIds:['rice']}},{...source,data:{...source.data,revision:2}},
    {...source,data:{...source.data,stationId:menuId}},{...source,data:{...source.data,publishedAt:'2026-12-27T12:00:00.000Z'}},
    {...source,data:{...source.data,ingredients:[{...modified,quantity:3}]}}];
  for(const modifierSource of changed)assert.ok(traceReceiptItems({...mixed,plans:[{expected,ingredients:[modified],modifierSource},plans[1]]})!.groups.every(g=>g.cost===null));
  assert.ok(traceReceiptItems({...mixed,plans:[{expected,ingredients:[modified]},plans[1]]})!.groups.every(g=>g.cost===null));
  assert.ok(traceReceiptItems({...mixed,components:[{...components[0],quantity:2}]})!.groups.every(g=>g.cost===null));
});
