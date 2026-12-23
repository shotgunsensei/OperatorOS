import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFoodPrepTally } from '../src/components/industry/food-kitchen-prep-tally.ts';
const line=(name:string,variantName:string,quantity:number,allergyNotes='',modifiers:string[]=[])=>({name,variantName,quantity,allergyNotes,modifiers});
const a={drawerId:'drawer-a',orderId:'order-123456',revision:4,lines:[line('Bowl','Regular',2),line('Bowl','Large',1),line('Bowl','Regular',1,'Peanut note')]};
const b={drawerId:'drawer-b',orderId:'other-123456',revision:2,lines:[line('Bowl','Regular',3),line('Bowl','Regular',2,'',['No onions']),line('Bowl','regular',1)]};
test('groups only exact plain item/variant labels; special lines stay on exact ticket',()=>{
 const tally=buildFoodPrepTally([a,b]);
 assert.deepEqual(tally.plain,[{name:'Bowl',variantName:'Regular',quantity:5},{name:'Bowl',variantName:'Large',quantity:1},{name:'Bowl',variantName:'regular',quantity:1}]);
 assert.deepEqual(tally.special,[{drawerId:a.drawerId,orderId:a.orderId,revision:4,count:1},{drawerId:b.drawerId,orderId:b.orderId,revision:2,count:1}]);
 assert.equal(a.lines[2].allergyNotes,'Peanut note');
});
test('invalid quantities or missing modifier/allergy data are not counted',()=>{
 const bad={drawerId:'drawer',orderId:'bad',revision:1,lines:[line('Rice','Plain',0),line('Rice','Plain',1.5),{...line('Rice','Plain',2),modifiers:null},{...line('Rice','Plain',2),allergyNotes:null}]};
 assert.deepEqual(buildFoodPrepTally([bad]),{plain:[],special:[{drawerId:'drawer',orderId:'bad',revision:1,count:4}]});
});
