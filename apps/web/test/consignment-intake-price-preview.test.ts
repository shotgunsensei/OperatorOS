import assert from 'node:assert/strict';
import test from 'node:test';
import {intakePricePreview,intakeBatchPreview,similarBatchDraft} from '../src/components/industry/consignment-intake-price-preview.ts';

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
test('batch preview totals per-tag rounding rather than incorrectly splitting the aggregate',()=>{
 assert.deepEqual(intakeBatchPreview(['0.01','0.01'],5000),{askingCents:2,sellerCents:2,storeCents:0});
 assert.deepEqual(intakeBatchPreview(['20.01','45.00'],6025),{askingCents:6501,sellerCents:3917,storeCents:2584});
 assert.equal(intakeBatchPreview(['20.01',''],6025),null);
 assert.equal(intakeBatchPreview([],6025),null);
 assert.equal(intakeBatchPreview(Array(9).fill('1'),6025),null);
});
test('similar intake copies only category and condition, never exact SKU/title/price',()=>{
 assert.deepEqual(similarBatchDraft({title:'Lamp',sku:'TAG-123',price:'20.01',category:'Home',condition:'excellent'}),
  {title:'',sku:'',price:'',category:'Home',condition:'excellent'});
 assert.deepEqual(similarBatchDraft({title:'Other',sku:'SKU',price:'99',category:'',condition:'invalid'}),
  {title:'',sku:'',price:'',category:'',condition:'good'});
});
