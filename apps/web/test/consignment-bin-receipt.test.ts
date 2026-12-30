import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesMovement,type ReviewedMove} from '../src/components/industry/consignment-bin-match.ts';
import type {IndustryRecord} from '../src/components/industry/useIndustryRecords.ts';
test('canonical native movement receipt omits input-only reviewed attestation and still verifies every stored field',()=>{
 const move:ReviewedMove={stockId:'stock-id',expectedVersion:2,expectedFrom:null,destination:'RECEIVING/A1',sku:'TAG-A',reference:'INTAKE-001',reason:'Receiving condition: good. Physically checked.',reviewed:true};
 const {reviewed,...stored}=move;assert.equal(reviewed,true);
 const row={id:'receipt-id',tenantId:'shop',kind:'bin_transfer',status:'recorded',version:1,title:'Stock bin movement',createdAt:'2026-12-29',updatedAt:'2026-12-29',data:{...stored,stageAtMove:'received',newVersion:3}} as IndustryRecord;
 assert.equal(matchesMovement(row,'shop',move,'received'),true);
 for(const data of [{reference:'OTHER'},{expectedFrom:'RACK'},{destination:'RACK'},{reason:'Changed'},{newVersion:4},{sku:'OTHER'},{stockId:'other'},{reviewed:false},{correctsId:'other'}])assert.equal(matchesMovement({...row,data:{...row.data,...data}},'shop',move,'received'),false);
 assert.equal(matchesMovement(row,'foreign',move,'received'),false);assert.equal(matchesMovement(row,'shop',move,'on_floor'),false);
});
