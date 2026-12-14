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
test('an applied markdown permits a tag only for its exact current floor revision and cents',()=>{
  const applied={stockId:cmd.id,priorVersion:2,newVersion:3,oldCents:2000,newCents:1701};
  const floor={...row,status:'on_floor'};
  assert.equal(validateStockTagSnapshot(cmd,[floor],applied)?.askingCents,1701);
  for(const off of [{stockId:'another'},{priorVersion:1},{newVersion:2},{newCents:1601},{oldCents:1500}])
    assert.equal(validateStockTagSnapshot(cmd,[floor],{...applied,...off}),null);
  assert.equal(validateStockTagSnapshot(cmd,[row],applied),null);
  assert.equal(validateStockTagSnapshot(cmd,[floor,{...floor,id:'duplicate'}],applied),null);
});
