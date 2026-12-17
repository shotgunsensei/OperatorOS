import assert from 'node:assert/strict';
import {test} from 'node:test';
import {normalizeConsignmentBin as bin,parseConsignmentBinTransfer as move,consignmentBinTransferIsCurrent as current,originalConsignmentBinCorrectionMatches as matches} from '../src/lib/industry/consignment-bin-transfer.js';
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
test('bin correction carries a named source receipt and rejects malformed links',()=>{
 const prior='10000000-0000-4000-8000-000000000011';
 const command=move({...request,correctsId:prior});
 assert.equal(command.correctsId,prior);
 assert.throws(()=>move({...request,correctsId:'not-a-receipt'}));
 assert.throws(()=>move({...request,expectedFrom:null,correctsId:prior}));
});
test('correction only reverses the latest exact original named-bin facts',()=>{
 const originalId='10000000-0000-4000-8000-000000000011';
 const command=move({...request,correctsId:originalId});
 const stock={id:stockId,version:2,status:'on_floor',data:{sku:'tag-001',binCode:'SHOP/FLOOR/A2',binTransferId:originalId}};
 const prior={id:originalId,status:'recorded',data:{stockId,sku:'tag-001',expectedFrom:'SHOP/BACK/A1',destination:'SHOP/FLOOR/A2',
   expectedVersion:1,newVersion:2,stageAtMove:'on_floor',reference:'ORIGINAL-001'}};
 assert.equal(matches(command,stock,prior),true);
 for(const data of [{expectedFrom:null},{expectedFrom:'OTHER/B1'},{stockId:'other'},{correctsId:originalId},{newVersion:1},
   {reference:command.reference},{stageAtMove:'received'}])assert.equal(matches(command,stock,{...prior,data:{...prior.data,...data}}),false);
 assert.equal(matches(command,{...stock,status:'held'},prior),false);
 assert.equal(matches(command,{...stock,data:{...stock.data,binTransferId:'newer'}},prior),false);
 assert.equal(matches({...command,destination:'OTHER/B2'},stock,prior),false);
});
