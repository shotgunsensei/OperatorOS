import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseConsignmentBatchIntake as parse} from '../src/lib/industry/consignment-batch-intake.js';
const consignorId='10000000-0000-4000-8000-000000000001';
const line=(sku:string)=>({title:'Store fixture',sku,askingCents:2001,condition:'good',category:'Home'});
const input=(a:unknown[],b:unknown[]=[])=>({consignorId,reference:' batch-001 ',consignorShareBps:6025,
  rowsA:JSON.stringify(a),rowsB:JSON.stringify(b),verified:true});
test('batch canonicalizes reviewed source and preserves exact ordered monetary terms',()=>{
  const saved=parse(input([line('tag-a')],[line(' tag-b ')]));
  assert.equal(saved.reference,'BATCH-001');
  assert.equal(saved.consignorShareBps,6025);
  assert.deepEqual(JSON.parse(String(saved.requestedRows)),[line('TAG-A'),line('TAG-B')]);
});
test('duplicate SKUs across or within chunks fail closed before any stock work',()=>{
  for(const raw of [input([line('TAG-A'),line('tag-a')]),input([line('TAG-A')],[line(' tag-a ')]),input([]),
    input([line('A'),line('B'),line('C'),line('D'),line('E')])])assert.throws(()=>parse(raw),/CONSIGNMENT_BATCH_INTAKE_INVALID/);
  const packet=input([line('A'),line('B'),line('C'),line('D')],[line('E'),line('F'),line('G'),line('H')]);
  assert.equal(JSON.parse(String(parse(packet).requestedRows)).length,8);
});
test('requires bounded typed intake evidence, integer cents, condition and manager attestation',()=>{
  for(const raw of [{...input([line('TAG-A')]),verified:false},{...input([line('TAG-A')]),consignorShareBps:6025.5},
    input([line('BAD\nSCAN')]),input([{...line('TAG-A'),askingCents:20.01}]),
    input([{...line('TAG-A'),askingCents:0}]),input([{...line('TAG-A'),condition:'unknown'}]),
    input([{...line('TAG-A'),category:'X'}]),input([{...line('TAG-A'),state:'sold'}])])
    assert.throws(()=>parse(raw),/CONSIGNMENT_BATCH_INTAKE_INVALID/);
});
