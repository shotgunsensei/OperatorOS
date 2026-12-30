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
test('a price-reviewed batch cannot silently print different server cents even at the same versions',()=>{
 const reviewed={...request,selection:request.selection.map((line,i)=>({...line,askingCents:i?1903:2301}))};
 const pinned=parseFloorPrintBatch(reviewed);
 assert.ok(pinned);
 assert.deepEqual(floorPrintBatch(pinned,stock)?.map(row=>row.askingCents),[2301,1903]);
 assert.equal(floorPrintBatch(pinned,[stock[0],{...stock[1],data:{...stock[1].data,askingPriceCents:2302}}]),null);
 assert.equal(parseFloorPrintBatch({...reviewed,selection:[reviewed.selection[0],request.selection[1]]}),null);
 for(const askingCents of [0,2301.01,100_000_000,'2301'])assert.equal(parseFloorPrintBatch({
   ...reviewed,selection:[{...reviewed.selection[0],askingCents},reviewed.selection[1]],
 }),null);
});

test('standard batch supports exact longer Code 39 tags while retaining thermal and stale price safeguards',()=>{
 const long='LONG-CODE39-TAG-123456789012',priced={...request,format:'standard',selection:[{...request.selection[0],sku:long,askingCents:2301},{...request.selection[1],askingCents:1903}]};
 const parsed=parseFloorPrintBatch(priced);assert.ok(parsed);const current=[stock[0],{...stock[1],data:{...stock[1].data,sku:long}}];
 assert.deepEqual(floorPrintBatch(parsed,current)?.map(x=>x.sku),[long,'TAG-A']);assert.equal(parseFloorPrintBatch({...priced,format:'thermal'}),null);assert.equal(parseFloorPrintBatch({selection:priced.selection,reviewed:true}),null);
 assert.equal(parseFloorPrintBatch({...priced,selection:[{...priced.selection[0],sku:'A'.repeat(33)},priced.selection[1]]}),null);assert.equal(floorPrintBatch(parsed,[current[0],{...current[1],data:{...current[1].data,askingPriceCents:2302}}]),null);
});

test('explicit Letter cut-sheet allows twelve distinct priced floor tags without expanding legacy sizes',()=>{
 const selection=Array.from({length:12},(_,i)=>({id:id(i+1),version:2,sku:'TAG-'+i,askingCents:1000+i}));
 const letter={selection,reviewed:true,format:'letter'},parsed=parseFloorPrintBatch(letter);
 assert.equal(parsed?.length,12);
 const current=selection.map(row=>({id:row.id,version:row.version,status:'on_floor',title:row.sku,data:{sku:row.sku,askingPriceCents:row.askingCents}}));
 assert.deepEqual(floorPrintBatch(parsed!,current)?.map(x=>x.sku),selection.map(x=>x.sku));
 assert.equal(parseFloorPrintBatch({...letter,format:'standard'}),null);
 assert.equal(parseFloorPrintBatch({selection,reviewed:true}),null);
 assert.equal(parseFloorPrintBatch({...letter,selection:[...selection,{...selection[0],id:id(13),sku:'TAG-13'}]}),null);
 assert.equal(parseFloorPrintBatch({...letter,selection:selection.map(({askingCents,...r})=>r)}),null);
 assert.equal(floorPrintBatch(parsed!,[...current.slice(0,11),{...current[11],version:3}]),null);
});
