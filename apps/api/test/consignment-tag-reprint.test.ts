import test from 'node:test';
import assert from 'node:assert/strict';
import {validateStockTagSnapshot} from '../src/lib/industry/consignment-tag-reprint.js';
const cmd={id:'test',version:3,sku:'Blue-A'};
const row={id:'test',version:3,title:'Blue vase',status:'received',data:{sku:'Blue-A',askingPriceCents:1701,consignorId:'private'}};
test('only one exact current active tag has a minimal print projection',()=>{
  assert.deepEqual(validateStockTagSnapshot(cmd,[row]),{id:'test',version:3,sku:'Blue-A',title:'Blue vase',askingCents:1701});
  assert.equal(validateStockTagSnapshot(cmd,[row,{...row,id:'another',status:'sold'}]),null);
  for(const changed of [{version:4},{status:'held'},{status:'sold'},{id:'other'}, {data:{...row.data,sku:'BLUE-A'}}]) {
    assert.equal(validateStockTagSnapshot(cmd,[{...row,...changed}]),null);
  }
  assert.equal(validateStockTagSnapshot(cmd,[]),null);
});
