import test from 'node:test';
import assert from 'node:assert/strict';
import {currentBinMoveStock} from '../src/components/industry/consignment-bin-selection.ts';
const row={id:'stock-a',tenantId:'shop-a',status:'received',version:7,data:{sku:'TAG-A',binCode:'FLOOR/A'}};
const other={...row,id:'stock-b',data:{sku:'TAG-B',binCode:'FLOOR/B'}};
const pin={tag:'TAG-A',id:row.id,version:row.version,sku:'TAG-A',status:row.status,from:'FLOOR/A'};
test('bin move never follows a changed or ambiguous physical tag',()=>{
  assert.equal(currentBinMoveStock('shop-a','TAG-A',pin,[row,other]),row);
  assert.equal(currentBinMoveStock('shop-a','TAG-B',pin,[row,other]),null);
  assert.equal(currentBinMoveStock('shop-a','',pin,[row,other]),null);
  assert.equal(currentBinMoveStock('shop-b','TAG-A',pin,[row,other]),null);
  assert.equal(currentBinMoveStock('shop-a','TAG-A',pin,[row,{...row,id:'old',status:'sold',data:{...row.data,sku:' tag-a '}}]),null);
  assert.equal(currentBinMoveStock('shop-a','TAG-A',pin,[{...row,status:'held'},other]),null);
  assert.equal(currentBinMoveStock('shop-a','TAG-A',pin,[{...row,version:8},other]),null);
  assert.equal(currentBinMoveStock('shop-a','TAG-A',pin,[{...row,data:{...row.data,binCode:'FLOOR/C'}},other]),null);
  assert.equal(currentBinMoveStock('shop-a','TAG-A',pin,[{...row,data:{...row.data,sku:'tag-a'}},other]),null);
});
