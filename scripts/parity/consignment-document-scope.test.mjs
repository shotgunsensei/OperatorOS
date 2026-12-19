import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesConsignmentDocumentScope as matches} from '../../apps/web/src/components/industry/consignment-document-scope.ts';

const expected={statementId:'fixture-close',version:2,month:'2026-11',offset:25,snapshot:'a'.repeat(64)};
const response={scope:{statementId:expected.statementId,version:2,offset:25},statement:{month:'2026-11'},
  inventory:{snapshot:expected.snapshot,nextOffset:null,lines:[]}};

test('never show a different statement, version, page, month, or inventory snapshot',()=>{
  for(const r of [
    {...response,scope:{...response.scope,statementId:'different-close'}},
    {...response,scope:{...response.scope,version:1}},
    {...response,scope:{...response.scope,offset:0}},
    {...response,statement:{month:'2026-10'}},
    {...response,inventory:{...response.inventory,snapshot:'b'.repeat(64)}},
    {...response,inventory:{...response.inventory,nextOffset:75}},
    {...response,scope:undefined},
    null,
  ])assert.equal(matches(r,expected),false);
});

test('accept the exact scoped page and a valid initial snapshot',()=>{
  assert.equal(matches(response,expected),true);
  assert.equal(matches({...response,scope:{...response.scope,offset:0},inventory:{...response.inventory,nextOffset:25}},
    {...expected,offset:0,snapshot:undefined}),true);
});
