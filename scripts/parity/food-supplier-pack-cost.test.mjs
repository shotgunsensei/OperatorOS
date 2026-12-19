import assert from 'node:assert/strict';
import test from 'node:test';
import {supplierPackSubtotalCents} from '../../apps/web/src/components/industry/food-supplier-pack-cost.ts';

test('estimates a subtotal for whole packs in exact USD cents',()=>{
  assert.equal(supplierPackSubtotalCents(3,'12.35'),3705);
  assert.equal(supplierPackSubtotalCents(2,'12.3'),2460);
  assert.equal(supplierPackSubtotalCents(4,'12'),4800);
  assert.equal(supplierPackSubtotalCents(3,'0'),0);
});
test('does not silently round, infer a missing quote, or accept unsafe totals',()=>{
  for(const price of ['','12.345','-1','1e2','1,000','12.',' 12',' 0.00 ','1000000','12\n'])
    assert.equal(supplierPackSubtotalCents(2,price),null);
  for(const packs of [0,1.5,Infinity,Number.MAX_SAFE_INTEGER])
    assert.equal(supplierPackSubtotalCents(packs,'1.01'),null);
  assert.equal(supplierPackSubtotalCents(1001,'999999.99'),null);
});
