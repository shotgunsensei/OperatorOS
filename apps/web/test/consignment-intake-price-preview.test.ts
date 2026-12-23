import assert from 'node:assert/strict';
import test from 'node:test';
import {intakePricePreview} from '../src/components/industry/consignment-intake-price-preview.ts';

test('asking-price estimate uses exact integer cents and consistent half-cent rounding',()=>{
  assert.deepEqual(intakePricePreview('127.50',6250),{askingCents:12750,sellerCents:7969,storeCents:4781});
  assert.deepEqual(intakePricePreview('15',6000),{askingCents:1500,sellerCents:900,storeCents:600});
  assert.deepEqual(intakePricePreview('0.01',5000),{askingCents:1,sellerCents:1,storeCents:0});
  assert.deepEqual(intakePricePreview('999999.99',10000),{askingCents:99999999,sellerCents:99999999,storeCents:0});
});
test('invalid or absent exact prices and splits never show an estimate',()=>{
  for(const [price,share] of [['0',6000],['1.001',5000],['1000000',5000],['',5000],['15',null],['15',10001],['15',-1],['15','6000'],['15',20.5]] as const)
    assert.equal(intakePricePreview(price,share),null);
});
