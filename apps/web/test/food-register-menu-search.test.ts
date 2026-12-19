import assert from 'node:assert/strict';
import test from 'node:test';
import {foodRegisterMenuMatcher} from '../src/components/industry/food-register-menu-search';

const cafe={name:'Café frío',variants:[{name:'Small unsweetened'},{name:'Large vanilla'}]};
test('register finds an accented product and one matching size regardless of word order',()=>{
 assert.equal(foodRegisterMenuMatcher(' LARGE cafe ')(cafe),true);
 assert.equal(foodRegisterMenuMatcher('frio vanilla')(cafe),true);
 assert.equal(foodRegisterMenuMatcher('Cafe Large unsweetened')(cafe),false);
 assert.equal(foodRegisterMenuMatcher('none')(cafe),false);
 assert.equal(foodRegisterMenuMatcher('   ')(cafe),true);
});
test('register keeps an exact numeric mark separate from icon text, size and unrelated modifiers',()=>{
 const meal={name:'Tacos',variants:[{name:'Three tacos'}],modifierGroups:[{name:'Extra beans'}]};
 assert.equal(foodRegisterMenuMatcher('7')(meal,{kind:'number',label:'7'}),true);
 assert.equal(foodRegisterMenuMatcher('7')(meal,{kind:'number',label:'17'}),false);
 assert.equal(foodRegisterMenuMatcher('a')(meal,{kind:'letter',label:'A'}),true);
 assert.equal(foodRegisterMenuMatcher('three meal')(meal,{kind:'icon',label:'Meal'}),true);
 assert.equal(foodRegisterMenuMatcher('extra beans')(meal),false);
});
