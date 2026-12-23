import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {copyFoodMenuItem} from '../src/components/industry/food-menu-copy.ts';
test('copy retains operational recipe choices but generates fresh item and nested identities',()=>{
 let next=0;const fresh=()=>String(++next);
 const original={id:'old-item',name:'Burrito',allergyNotes:'Wheat',prepLane:'hot' as const,badge:{kind:'number',value:2},
  stockId:'stock',recipeId:'recipe',variants:[{id:'old-var',name:'Regular',price:'8.50'}],
  groups:[{id:'old-group',name:'Sauce',minimum:1,maximum:1,options:[{id:'old-option',name:'Hot',price:'0.25'}]}]};
 const copy=copyFoodMenuItem(original,fresh);
 assert.equal(copy.name,'Burrito copy');assert.equal(copy.allergyNotes,'Wheat');assert.equal(copy.prepLane,'hot');
 assert.equal(copy.variants[0].price,'8.50');assert.equal(copy.groups[0].minimum,1);assert.equal(copy.groups[0].maximum,1);
 assert.equal(copy.groups[0].options[0].price,'0.25');
 assert.deepEqual([copy.id,copy.variants[0].id,copy.groups[0].id,copy.groups[0].options[0].id],['1','2','3','4']);
 for(const key of ['badge','stockId','recipeId'])assert.equal(Object.hasOwn(copy,key),false);
 copy.variants[0].price='9.25';copy.groups[0].options[0].name='Mild';
 assert.equal(original.variants[0].price,'8.50');assert.equal(original.groups[0].options[0].name,'Hot');
});
test('long name remains inside input limit; blank draft stays blank',()=>{
 const source={id:'old',name:'x'.repeat(100),allergyNotes:'',variants:[],groups:[]};
 assert.equal(copyFoodMenuItem(source,()=> 'new').name.length,100);
 assert.equal(copyFoodMenuItem({...source,name:''},()=> 'new').name,'');
});
