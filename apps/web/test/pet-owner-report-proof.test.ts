import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiesPetOwnerReport} from '../src/components/industry/pet-owner-report-proof';
type Inputs=Parameters<typeof verifiesPetOwnerReport>;
type Row=Inputs[0]['visit'];
const row=(id:string,kind:string,status:string,data:Row['data']):Row=>({id,tenantId:'workspace',kind,title:id,status,version:1,data});
const visit=row('visit','service_booking','completed',{petId:'pet',ownerSummary:'Owner safe',careOutcome:'adapted',followUp:'Internal'});
const pet=row('pet','pet_profile','active',{householdId:'house'});
const household=row('house','household','active',{});
const scope={visit,pet,household,manager:true,tenantId:'workspace'};
const page=(records:Row[],nextCursor:string|null=null,manager=true)=>({records,nextCursor,capabilities:{manager}});
test('fresh read verifies exact three records across pages, without changing them',async()=>{
  const requested:(string|undefined)[]=[];
  assert.equal(await verifiesPetOwnerReport(scope,async after=>{
    requested.push(after);return after?page([pet,household]):page([visit],'next');
  },()=>true),true);
  assert.deepEqual(requested,[undefined,'next']);
  assert.equal(visit.data.followUp,'Internal');
});
test('fresh signed worker read permits the exact authorized completed appointment',async()=>{
  assert.equal(await verifiesPetOwnerReport({...scope,manager:false},async()=>page([household,visit,pet],null,false),()=>true),true);
});
test('missing/revoked visit, role change, wrong tenant, and duplicate fail closed',async()=>{
  for(const result of [page([pet,household]),page([visit,pet,household],null,false),
    page([visit,pet,{...household,tenantId:'other'}]),page([visit,pet,household,visit])]){
    assert.equal(await verifiesPetOwnerReport(scope,async()=>result,()=>true),false);
  }
});
test('changed visit, same-version substituted summary, and changed household association fail closed',async()=>{
  for(const records of [[{...visit,version:2},pet,household],
    [{...visit,data:{...visit.data,ownerSummary:'Unreviewed'}},pet,household],
    [visit,{...pet,data:{householdId:'another'}},household],
    [visit,{...pet,title:'Another pet'},household],
    [{...visit,status:'arrived'},pet,household]]){
    assert.equal(await verifiesPetOwnerReport(scope,async()=>page(records),()=>true),false);
  }
});
test('invalid local relationship and malformed or incomplete pagination do not verify',async()=>{
  let read=0;
  assert.equal(await verifiesPetOwnerReport({...scope,pet:{...pet,data:{householdId:'other'}}},async()=>{read++;return page([]);},()=>true),false);
  assert.equal(read,0);
  assert.equal(await verifiesPetOwnerReport(scope,async()=>page([visit,pet,household],'same'),()=>true),false);
  assert.equal(await verifiesPetOwnerReport(scope,async()=>({...page([visit,pet,household]),nextCursor:undefined}) as unknown as ReturnType<typeof page>,()=>true),false);
});
test('identity lost while signing read is in flight and unreadable server cannot verify',async()=>{
  let current=true;
  assert.equal(await verifiesPetOwnerReport(scope,async()=>{current=false;return page([visit,pet,household]);},()=>current),false);
  await assert.rejects(verifiesPetOwnerReport(scope,async()=>{throw Error('network');},()=>true),/network/);
});
