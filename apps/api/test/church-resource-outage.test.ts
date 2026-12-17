import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';
import { churchEffectiveResourceOutage,churchResourceOutageOverlaps,churchResourceOutageWindow,churchResourceWindow } from '@operatoros/sdk/church-resource-window';

const id='8824fc51-05ea-4ebf-82ec-cab0ef92b9bc',zone='America/New_York';
const proposal={resourceId:id,startDate:'2027-12-05',startTime:'10:00',endDate:'2027-12-06',endTime:'12:00',reason:'maintenance'};
test('a temporary campus outage covers the setup/reset interval, not an exact boundary',()=>{
  const outage=churchResourceOutageWindow(proposal,zone);
  const booking=(setupStart:string,useStart:string,useEnd:string,resetEnd:string)=>
    churchResourceWindow({date:'2027-12-06',setupStart,useStart,useEnd,resetEnd},zone);
  assert.equal(churchResourceOutageOverlaps(outage,booking('11:45','12:00','12:30','12:45')),true);
  assert.equal(churchResourceOutageOverlaps(outage,booking('12:00','12:15','12:30','12:45')),false);
  assert.throws(()=>churchResourceOutageWindow({...proposal,endDate:'2027-12-15'},zone),/seven/);
  assert.throws(()=>churchResourceOutageWindow({...proposal,startDate:'2027-03-14',startTime:'02:30',endDate:'2027-03-14'},zone),/missing or repeated/);
});
test('early release clips future blocking only and does not change the original dates',()=>{
  const outage=churchResourceOutageWindow(proposal,zone),cutoff=outage.start+3_600_000;
  const row={...proposal,startEpoch:String(outage.start),endEpoch:String(outage.end),releasedEpoch:String(cutoff)};
  const actual=churchEffectiveResourceOutage(row);
  assert.deepEqual(actual,{start:outage.start,end:cutoff});
  assert.equal(row.endEpoch,String(outage.end));
  const future=churchResourceWindow({date:'2027-12-05',setupStart:'11:00',useStart:'11:15',useEnd:'12:00',resetEnd:'12:15'},zone);
  assert.equal(churchResourceOutageOverlaps(actual,future),false);
  assert.throws(()=>churchEffectiveResourceOutage({...row,endEpoch:'not-a-clock'}),/requires review/);
});
test('outage record protects derived audit fields, reason and original local dates',()=>{
  const contract=churchContract.church_resource_outage;
  assert.equal(contract.managerWriteOnly,true);
  const current={status:'active',data:contract.parse(proposal)};
  assert.doesNotThrow(()=>contract.validateState(current,undefined));
  assert.throws(()=>contract.validateState({...current,data:{...current.data,conflictsAtCreate:'4'}},undefined),/calculated/);
  assert.throws(()=>contract.validateState({...current,status:'released',data:{...current.data,endDate:'2027-12-07'}},current),/immutable/);
  assert.doesNotThrow(()=>contract.validateState({...current,status:'released'},current));
});
