import assert from 'node:assert/strict';
import test from 'node:test';
import { discountLimit,frozenRegisterDiscount,readDiscountableRegisterQuote } from '../src/lib/industry/food-register-discount-quote.js';
const original={subtotalCents:2000,discountCents:0,taxableCents:2000,taxBasisPoints:800,taxCents:160,tipCents:100,
  totalCents:2260,lines:[{lineCents:2000,name:'Synthetic item',modifiers:['synthetic']}]};
test('frozen discount keeps accepted item and tip while recalculating only taxable cents and original-rate tax',()=>{
  const quote=readDiscountableRegisterQuote(original);
  assert.ok(quote);
  assert.deepEqual(frozenRegisterDiscount(quote,500),{...original,discountCents:500,taxableCents:1500,taxCents:120,totalCents:1720});
  assert.equal(original.totalCents,2260);
  assert.equal(frozenRegisterDiscount(quote,1001),null);
  assert.equal(discountLimit(250000),5000);
});
test('exact half-up rounding and malformed or previously discounted snapshots fail closed',()=>{
  const source={subtotalCents:107,discountCents:0,taxableCents:107,taxBasisPoints:625,taxCents:7,tipCents:0,totalCents:114,
    lines:[{lineCents:107}]};
  const quote=readDiscountableRegisterQuote(source);
  assert.ok(quote);
  assert.equal(frozenRegisterDiscount(quote,3)?.taxCents,7);
  assert.equal(frozenRegisterDiscount(quote,4)?.taxCents,6);
  assert.equal(readDiscountableRegisterQuote({...source,taxCents:6}),null);
  assert.equal(readDiscountableRegisterQuote({...source,discountCents:1}),null);
});
