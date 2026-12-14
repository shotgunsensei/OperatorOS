import assert from 'node:assert/strict';
import {test} from 'node:test';
import {normalizeConsignmentBin as bin,parseConsignmentBinTransfer as move,consignmentBinTransferIsCurrent as current} from '../src/lib/industry/consignment-bin-transfer.js';
const stockId='10000000-0000-4000-8000-000000000001';
const request={stockId,expectedVersion:2,expectedFrom:' shop/floor/a2 ',destination:'shop/back/a1',sku:'tag-001',reference:' bin-0001 ',reason:'Clear the display.',reviewed:true};
test('normalizes bin codes and canonical movement reference while preserving original SKU',()=>{
  assert.equal(bin(' north/aisle-2/slot_3 '),'NORTH/AISLE-2/SLOT_3');
  assert.deepEqual(move(request),{stockId,expectedVersion:2,expectedFrom:'SHOP/FLOOR/A2',destination:'SHOP/BACK/A1',sku:'tag-001',reference:'BIN-0001',reason:'Clear the display.'});
  assert.equal(move({...request,expectedFrom:null}).expectedFrom,null);
});
test('malformed paths, no-op moves, evidence and user-supplied linkage fail closed',()=>{
  for(const invalid of [{destination:'../B4'},{destination:'A//B'},{destination:'shop/FLOOR/a2'},{expectedVersion:0},
    {expectedVersion:2.4},{reference:'x'},{reason:'x'},{reviewed:false},{sku:''},{stockId:'other'}, {binTransferId:stockId}])
    assert.throws(()=>move({...request,...invalid}),/CONSIGNMENT_BIN_TRANSFER_INVALID/);
});
test('version, active location, observed source and exact tag are all required',()=>{
  const packet=move(request), stock={version:2,status:'on_floor',data:{sku:'TAG-001',binCode:'SHOP/FLOOR/A2'}};
  assert.equal(current(packet,stock),true);
  assert.equal(current(packet,{...stock,status:'received'}),true);
  for(const status of ['held','sold','settled','withdrawn','returned'])assert.equal(current(packet,{...stock,status}),false);
  assert.equal(current(packet,{...stock,version:3}),false);
  assert.equal(current(packet,{...stock,data:{...stock.data,binCode:'SHOP/FLOOR/B2'}}),false);
  assert.equal(current(packet,{...stock,data:{...stock.data,sku:'TAG-001-A'}}),false);
});
