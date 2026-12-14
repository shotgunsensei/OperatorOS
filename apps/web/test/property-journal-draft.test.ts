import assert from 'node:assert/strict';
import test from 'node:test';
import {checkJournalDraft as check} from '../src/components/industry/property-journal-draft.ts';
test('only exact positive cents in the same fund and distinct accounts balance',()=>{
 const a={fund:'operating',label:'Bank',amount:'20.01'},b={fund:'operating',label:'Expense',amount:'20.01'};
 assert.deepEqual(check(a,b),{ok:true,fund:'operating',amountCents:2001});
 for(const patch of [{fund:'reserve'},{amount:'20.00'},{amount:'20.001'},{amount:'0'},{amount:'-20.01'},{label:' bank '}])assert.equal(check(a,{...b,...patch}).ok,false);
});
