import assert from 'node:assert/strict';
import test from 'node:test';
import {exactHeldQuote,type HeldAttempt} from '../src/components/industry/food-exact-held-quote.ts';

const attempt:HeldAttempt={
  id:'original-order',order:{expectedMenuId:'menu-one',channel:'pickup',note:'  counter label  ',tipCents:25,
    lines:[{itemId:'tea',variantId:'large',quantity:2,modifierIds:['lemon']}]},
  quote:{subtotalCents:600,discountCents:0,taxableCents:600,taxBasisPoints:750,taxCents:45,tipCents:25,totalCents:670,
    lines:[{itemId:'tea',variantId:'large',name:'Tea',variantName:'Large',allergyNotes:'Citrus',prepLane:'cold',
      quantity:2,baseCents:250,unitCents:300,lineCents:600,modifiers:[{id:'lemon',name:'Lemon',cents:50}]}]},
};
const row={id:attempt.id,drawerId:'drawer',stationId:'station',menuId:'menu-one',channel:'pickup',note:'counter label',
  version:1,voidedAt:null as null|string,remainingCents:670,quote:attempt.quote};
const exact=(value:unknown)=>exactHeldQuote(value,attempt,'station','drawer');
test('exact held quote accepts only the original item/variant/modifier identity and cents',()=>{
  assert.equal(exact(row),true);
  for(const changed of [
    {...row,id:'other'},{...row,stationId:'other'},{...row,drawerId:'other'},{...row,menuId:'other'},
    {...row,note:'another label'},{...row,remainingCents:1},{...row,version:0},
    {...row,quote:{...row.quote,subtotalCents:601}},{...row,quote:{...row.quote,taxCents:46,totalCents:671}},
    {...row,quote:{...row.quote,lines:[{...row.quote.lines[0],itemId:'same-price-other-item'}]}},
    {...row,quote:{...row.quote,lines:[{...row.quote.lines[0],variantId:'same-price-other-size'}]}},
    {...row,quote:{...row.quote,lines:[{...row.quote.lines[0],allergyNotes:'different'}]}},
    {...row,quote:{...row.quote,lines:[{...row.quote.lines[0],modifiers:[{id:'different',name:'Lemon',cents:50}]}]}},
  ])assert.equal(exact(changed),false,JSON.stringify(changed));
});
test('later valid exact partial, paid, discounted or voided original is still identifiable',()=>{
  assert.equal(exact({...row,version:2,remainingCents:100}),true);
  assert.equal(exact({...row,version:2,remainingCents:0}),true);
  assert.equal(exact({...row,version:2,voidedAt:'2026-12-22T19:00:00Z',remainingCents:0}),true);
  const discounted={...row.quote,discountCents:100,taxableCents:500,taxCents:38,totalCents:563};
  assert.equal(exact({...row,version:2,quote:discounted,remainingCents:563}),true);
  assert.equal(exact({...row,version:2,quote:discounted,remainingCents:670}),false);
  assert.equal(exact({...row,version:1,quote:discounted,remainingCents:563}),false);
  assert.equal(exact({...row,version:2,quote:{...discounted,compLineIndex:0},remainingCents:563}),false);
});
test('a stop-bound held receipt must carry the original review revision and UTC window',()=>{
  const stopMenu={stopId:'stop-one',planRevision:2,windowStart:'2026-12-26T03:00:00.000Z',windowEnd:'2026-12-26T03:15:00.000Z'};
  const scoped={...attempt,order:{...attempt.order,stopMenu}};
  const check=(value:unknown)=>exactHeldQuote(value,scoped,'station','drawer');
  assert.equal(check({...row,stopMenu}),true);
  assert.equal(check({...row,version:2,remainingCents:0,stopMenu}),true);
  assert.equal(check(row),false);
  assert.equal(exact({...row,stopMenu}),false);
  for(const changed of [{...stopMenu,stopId:'other'},{...stopMenu,planRevision:3},{...stopMenu,windowEnd:'2026-12-26T03:16:00.000Z'},{...stopMenu,extra:true}])assert.equal(check({...row,stopMenu:changed}),false);
});
