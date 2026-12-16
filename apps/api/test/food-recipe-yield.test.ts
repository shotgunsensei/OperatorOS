import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFoodRecipeBatch} from '../src/lib/industry/food-recipe-yield.js';

test('only whole base units per output normalize, without rounding or changing the source input',()=>{
  const input=[{ingredientId:'a',quantity:800},{ingredientId:'b',quantity:400}];
  assert.deepEqual(normalizeFoodRecipeBatch(input,4),[{ingredientId:'a',quantity:200},{ingredientId:'b',quantity:100}]);
  assert.deepEqual(normalizeFoodRecipeBatch(input,1),input);
  assert.deepEqual(input,[{ingredientId:'a',quantity:800},{ingredientId:'b',quantity:400}]);
  assert.equal(normalizeFoodRecipeBatch([{ingredientId:'a',quantity:801}],4),null);
  assert.equal(normalizeFoodRecipeBatch([{ingredientId:'a',quantity:1}],2),null);
  assert.equal(normalizeFoodRecipeBatch(input,0),null);
  assert.equal(normalizeFoodRecipeBatch(input,1001),null);
  assert.equal(normalizeFoodRecipeBatch([{ingredientId:'a',quantity:1.4}],1),null);
});
