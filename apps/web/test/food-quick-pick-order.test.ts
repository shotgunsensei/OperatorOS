import assert from 'node:assert/strict';
import test from 'node:test';
import {orderedFoodQuickPicks} from '../src/components/industry/food-quick-pick-order';

test('touch register orders programmed keys by number, letter and then icon, not by the menu editor order',()=>{
 const picks=[
  {id:'milk',badge:{kind:'icon',value:'drink'}},
  {id:'ten',badge:{kind:'number',value:10}},
  {id:'zed',badge:{kind:'letter',value:'Z'}},
  {id:'meal',badge:{kind:'icon',value:'meal'}},
  {id:'two',badge:{kind:'number',value:2}},
  {id:'aye',badge:{kind:'letter',value:'A'}},
  {id:'milk-2',badge:{kind:'icon',value:'drink'}},
 ] as const;
 assert.deepEqual(orderedFoodQuickPicks(picks).map(p=>p.id),['two','ten','aye','zed','meal','milk','milk-2']);
 assert.equal(picks[0].id,'milk');
});
