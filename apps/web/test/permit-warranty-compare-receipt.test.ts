import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesWarrantyComparison} from '../src/components/industry/construction-warranty-compare-receipt';

const source={
 projectId:'job-a',sha256:'a'.repeat(64),legalCoverageDetermined:false,
 claim:{id:'claim-a',version:4,reported:'2026-11-12'},
 asset:{id:'asset-a',assetTag:'PUMP-A',name:'Pump',edition:2,startsOn:'2026-01-01',endsOn:'2026-12-31',writtenReference:'WRITTEN-A',sha256:'b'.repeat(64)},
 installation:{packetId:'packet-a',packetVersion:1,packetSha256:'c'.repeat(64),entryId:'install-a',entrySha256:'d'.repeat(64),title:'Pump signoff',reference:'INSTALL-A'},
 dateFinding:'within_recorded_dates',
};
test('only an exact retained callback comparison can confirm the review receipt',()=>{
 assert.equal(matchesWarrantyComparison(structuredClone(source),source),true);
 for(const patch of [
  {claim:{...source.claim,reported:'2026-11-13'}},
  {asset:{...source.asset,edition:3}},
  {asset:{...source.asset,endsOn:'2027-12-31'}},
  {installation:{...source.installation,entrySha256:'e'.repeat(64)}},
  {installation:{...source.installation,reference:'OTHER-INSTALL'}},
  {installation:{...source.installation,packetVersion:2}},
  {dateFinding:'after_recorded_end'},
  {legalCoverageDetermined:true},
 ]) assert.equal(matchesWarrantyComparison({...source,...patch},source),false);
 assert.equal(matchesWarrantyComparison({sha256:source.sha256},source),false);
});
