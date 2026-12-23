import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {callbackConsentKey,candidateConsentKey,confirmationFieldChanged} from '../src/components/industry/permit-duplicate-consent.ts';
const base={id:'callback',version:2,reported:'2026-12-22',previousEvidenceId:'prior',evidence:{id:'evidence',sha256:'a'.repeat(64),reference:'INTAKE-7'}};
test('a different revision or evidence basis invalidates exact callback and group consent',()=>{
 const key=callbackConsentKey(base);
 for(const row of [{...base,version:3},{...base,reported:'2026-12-23'},{...base,previousEvidenceId:'other'}, {...base,evidence:{...base.evidence,sha256:'b'.repeat(64)}}]){
  assert.notEqual(callbackConsentKey(row),key);
 }
 const group={id:'candidate',reference:'INTAKE-7',reported:'2026-12-22',callbacks:[base,{...base,id:'other'}]};
 assert.notEqual(candidateConsentKey({...group,callbacks:[{...base,version:3},group.callbacks[1]]}),candidateConsentKey(group));
 assert.equal(candidateConsentKey({...group,callbacks:[...group.callbacks].reverse()}),candidateConsentKey(group));
});
test('editing an intake reference, selected pair or reason requires renewed confirmation',()=>{
 for(const name of ['reference','canonical','duplicate','reason'])assert.equal(confirmationFieldChanged(name),true);
 assert.equal(confirmationFieldChanged('confirmed'),false);
});
