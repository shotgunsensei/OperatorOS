import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exactOpenedDocument,replaceRequestedDocument,readClientDirectory} from '../src/components/module-shells/techdeck-exact-document.ts';
const doc={id:'runbook',title:'Reviewed runbook',pageType:'runbook',content:'Fictional procedure',version:2,status:'draft',tags:['ninjamation','imported-reference']};
test('unavailable, malformed or unrelated exact detail must not open stale workspace document',()=>{
  const list=[{...doc,version:1},{...doc,id:'other'}];
  for(const value of [null,{...doc,id:'wrong'},{...doc,pageType:'documentation'},{...doc,tags:null},{...doc,version:0}]){
    assert.equal(exactOpenedDocument('runbooks','runbook',value),false);
    assert.deepEqual(replaceRequestedDocument(list,'runbook',null),[list[1]]);
  }
  assert.equal(exactOpenedDocument('runbooks','runbook',doc),true);
  assert.deepEqual(replaceRequestedDocument(list,'runbook',doc),[doc,list[1]]);
});
test('directory outage is not an exact document denial; directory selector stays unavailable',async()=>{
  assert.deepEqual(await readClientDirectory(async()=>{throw Error('503')}),{organizations:[],ready:false});
  assert.deepEqual(await readClientDirectory(async()=>({organizations:[{id:'x'}]})),{organizations:[{id:'x'}],ready:true});
});
