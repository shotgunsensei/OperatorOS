import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {FoodQuickPickBadge} from '../src/lib/auth';
type Item={id:string;name:string;badge?:FoodQuickPickBadge;price:number};
const items:Item[]=[{id:'a',name:'Taco',badge:{kind:'letter',value:'T'},price:500},{id:'b',name:'Tea',badge:{kind:'number',value:7},price:200},{id:'c',name:'Biscuit',price:100}];
test('quick pick layout atomically swaps occupied marks and preserves all other draft fields',async()=>{
 const {applyFoodQuickPick}=await import('../src/components/industry/food-quick-pick-layout.ts');
 const result=applyFoodQuickPick(items,'a','letter:T',{kind:'number',value:7},'b');
 assert.deepEqual(result,[{...items[0],badge:{kind:'number',value:7}},{...items[1],badge:{kind:'letter',value:'T'}},items[2]]);
 assert.strictEqual(result[2],items[2]);assert.strictEqual(applyFoodQuickPick(result,'a','letter:T',{kind:'number',value:7},'b'),result);
 const move=applyFoodQuickPick(items,'c','',{kind:'letter',value:'T'},'a');assert.equal(move[0].badge,undefined);assert.deepEqual(move[2].badge,items[0].badge);
 const icon=applyFoodQuickPick(items,'c','',{kind:'icon',value:'meal'},null);assert.deepEqual(icon[2].badge,{kind:'icon',value:'meal'});
 assert.strictEqual(applyFoodQuickPick(items,'a','letter:T',{kind:'number',value:7},null),items);
});
