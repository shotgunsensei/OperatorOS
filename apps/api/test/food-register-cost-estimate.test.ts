import assert from 'node:assert/strict';
import test from 'node:test';
import {estimateComponentCost} from '../src/lib/industry/food-register-cost-estimate.js';

test('extended ingredient cost rounds half-up, not the supplier unit price',()=>{
  assert.equal(estimateComponentCost({quantity:200,netCents:3,netQuantity:400}),2n);
  assert.equal(estimateComponentCost({quantity:400,netCents:100,netQuantity:320}),125n);
  assert.equal(estimateComponentCost({quantity:1,netCents:1,netQuantity:3}),0n);
  assert.equal(estimateComponentCost({quantity:1,netCents:0,netQuantity:3}),0n);
});
test('exact arithmetic retains whole cents beyond JS safe multiplication',()=>{
  assert.equal(estimateComponentCost({quantity:999_999_999,netCents:999_999_999,netQuantity:1}),999_999_998_000_000_001n);
  assert.throws(()=>estimateComponentCost({quantity:2,netCents:1,netQuantity:0}));
  assert.throws(()=>estimateComponentCost({quantity:2.1,netCents:1,netQuantity:4}));
});
