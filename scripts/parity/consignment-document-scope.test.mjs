import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesConsignmentDocumentScope as matches} from '../../apps/web/src/components/industry/consignment-document-scope.ts';

const archive={month:'2026-11',periodStart:'2026-11-01',periodThrough:'2026-11-30',sourceDigest:'c'.repeat(64),
  openingCents:10,salePayableCents:20,recordedPaidCents:5,recordedReturnCents:0,adjustmentCents:0,closingCents:25};
const expected={statementId:'fixture-close',version:2,month:archive.month,offset:25,snapshot:'a'.repeat(64),archive};
const item={label:'Safe item',sku:'TAG-1',stage:'On floor',askingCents:100};
const response={scope:{statementId:expected.statementId,version:2,offset:25},statement:{...archive,name:'Fixture consignor'},
  archiveProof:{verified:true,sourceDigest:archive.sourceDigest,totalSources:2},
  inventory:{asOf:'2026-12-14',knownActive:26,omitted:0,snapshot:expected.snapshot,nextOffset:null,lines:[item]}};

test('never show a different statement, version, source, page, month, amount or inventory snapshot',()=>{
  for(const r of [
    {...response,scope:{...response.scope,statementId:'different-close'}},
    {...response,scope:{...response.scope,version:1}},
    {...response,scope:{...response.scope,offset:0}},
    {...response,statement:{...response.statement,month:'2026-10'}},
    {...response,statement:{...response.statement,salePayableCents:30,closingCents:35}},
    {...response,archiveProof:{...response.archiveProof,sourceDigest:'b'.repeat(64)}},
    {...response,archiveProof:{...response.archiveProof,verified:false}},
    {...response,inventory:{...response.inventory,snapshot:'b'.repeat(64)}},
    {...response,inventory:{...response.inventory,nextOffset:75}},
    {...response,inventory:{...response.inventory,lines:[]}},
    {...response,scope:undefined},
    null,
  ])assert.equal(matches(r,expected),false);
});

test('accept the exact scoped historical source and a valid initial stock snapshot',()=>{
  assert.equal(matches(response,expected),true);
  assert.equal(matches({...response,scope:{...response.scope,offset:0},inventory:{...response.inventory,nextOffset:25,lines:Array.from({length:25},()=>item)}},
    {...expected,offset:0,snapshot:undefined}),true);
});
