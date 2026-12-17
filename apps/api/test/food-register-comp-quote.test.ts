import assert from 'node:assert/strict';
import test from 'node:test';
import {frozenCompIndex,frozenRegisterComp,frozenRegisterCompLines,readDiscountableRegisterQuote} from '../src/lib/industry/food-register-discount-quote.js';
const initial={subtotalCents:2500,taxableCents:2500,taxBasisPoints:800,taxCents:200,discountCents:0,tipCents:0,totalCents:2700,
  lines:[{name:'Main',lineCents:2000,quantity:1},{name:'Tea',lineCents:500,quantity:1}]};
test('comp one exact frozen line and recalculate tax over remaining payables',()=>{
  const quote=readDiscountableRegisterQuote(initial)!;
  assert.deepEqual(frozenRegisterCompLines(quote).map(line=>line.amountCents),[2000,500]);
  const comp=frozenRegisterComp(quote,0)!;
  assert.equal(frozenCompIndex(comp),0);
  assert.equal(comp.taxCents,40);assert.equal(comp.totalCents,540);assert.equal(comp.discountCents,2000);
  assert.deepEqual(comp.lines,initial.lines);assert.equal(quote.totalCents,2700);
});
test('comp never wipes a ticket, never comps a multi-quantity line, and does not accept a missing index',()=>{
  const quote=readDiscountableRegisterQuote(initial)!;
  assert.equal(frozenRegisterComp(quote,42),null);
  assert.equal(frozenRegisterComp({...quote,subtotalCents:2000,lines:quote.lines.slice(0,1)},0),null);
  assert.equal(frozenRegisterComp({...quote,lines:[{...quote.lines[0],quantity:2},quote.lines[1]]},0),null);
  assert.equal(frozenRegisterComp({...quote,subtotalCents:7000,lines:[{...quote.lines[0],lineCents:6500},quote.lines[1]]},0),null);
});
