import test from 'node:test';
import assert from 'node:assert/strict';
import {floorPrintBatch,parseFloorPrintBatch} from '../src/lib/industry/consignment-tag-print-batch.js';
const id=(n:number)=>'11111111-1111-4111-8111-1111111111'+String(n).padStart(2,'0');
const request={selection:[{id:id(2),version:3,sku:'TAG-B'},{id:id(1),version:2,sku:'TAG-A'}],reviewed:true};
const stock=[{id:id(1),version:2,status:'on_floor',title:'Golden lamp',data:{sku:'TAG-A',askingPriceCents:1903,privateContact:'exclude'}},
  {id:id(2),version:3,status:'on_floor',title:'Muddy stool',data:{sku:'TAG-B',askingPriceCents:2301}}];
test('only one exact duplicate-free floor snapshot prints, in requested order',()=>{
 const parsed=parseFloorPrintBatch(request)!;
 assert.deepEqual(floorPrintBatch(parsed,stock)?.map(row=>[row.sku,row.askingCents]),[['TAG-B',2301],['TAG-A',1903]]);
 for(const invalid of [
  [stock[0]], [stock[0],{...stock[1],version:4}], [stock[0],{...stock[1],status:'received'}],
  [...stock,{...stock[1],id:id(3),status:'sold',data:{...stock[1].data,sku:'tag-b'}}],
 ])assert.equal(floorPrintBatch(parsed,invalid),null);
 assert.equal(parseFloorPrintBatch({...request,selection:[...request.selection,{...request.selection[0],id:id(5)}]}),null);
 assert.equal(parseFloorPrintBatch({...request,selection:request.selection.map(r=>({...r,sku:'_'}))}),null);
});
