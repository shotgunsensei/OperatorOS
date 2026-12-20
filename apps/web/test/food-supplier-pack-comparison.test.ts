import assert from 'node:assert/strict';
import test from 'node:test';
import {supplierPackEstimate,compareSupplierPackEstimates} from '../src/components/industry/food-supplier-pack-cost';

test('compare whole packs for the same exact shortage even when cheaper means more surplus',()=>{
 const a=supplierPackEstimate(16,'6','12.35');
 const b=supplierPackEstimate(16,'8','20');
 assert.deepEqual(a,{needed:16,packs:3,units:18,surplus:2,subtotalCents:3705});
 assert.deepEqual(b,{needed:16,packs:2,units:16,surplus:0,subtotalCents:4000});
 assert.deepEqual(compareSupplierPackEstimates(a,b),{lower:'first',differenceCents:295});
 assert.deepEqual(compareSupplierPackEstimates(b,a),{lower:'second',differenceCents:295});
 assert.deepEqual(compareSupplierPackEstimates(a,supplierPackEstimate(16,'18','37.05')),{lower:'same',differenceCents:0});
});

test('missing, unsupported and unequal need must not produce a price comparison',()=>{
 assert.equal(supplierPackEstimate(16,'0','2.50'),null);
 assert.equal(supplierPackEstimate(0,'6','2.50'),null);
 assert.equal(supplierPackEstimate(1.5,'3','2.50'),null);
 assert.equal(supplierPackEstimate(16,'3.5','2.50'),null);
 const valid=supplierPackEstimate(16,'8','0');
 assert.equal(valid?.subtotalCents,0);
 for(const other of [null,supplierPackEstimate(16,'6',''),supplierPackEstimate(16,'6','12.345'),
  supplierPackEstimate(15,'6','12.35'),supplierPackEstimate(16,'6','-5')]){
  assert.equal(compareSupplierPackEstimates(valid,other),null);
 }
 assert.equal(supplierPackEstimate(999_999_999,'1','999999')?.subtotalCents,null);
});
