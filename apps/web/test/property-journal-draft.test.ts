import assert from 'node:assert/strict';
import test from 'node:test';
import {checkJournalDraft as check,checkSplitJournalDraft as split,formatPropertyJournalHandoff as handoff,suggestJournalMissingAmount as suggest} from '../src/components/industry/property-journal-draft.ts';
test('suggests exactly one positive missing amount without editing the worksheet',()=>{
 const a={fund:'operating',label:'Bank',amount:'20.01'},b={fund:'operating',label:'Expense',amount:'15.00'};
 const blank={fund:'operating',label:'Permit',amount:''};
 assert.deepEqual(suggest([b,blank],[a]),{side:'Debit',line:2,amount:'5.01'});
 assert.deepEqual(suggest([a],[b,blank]),{side:'Credit',line:2,amount:'5.01'});
 assert.equal(blank.amount,'');
 for(const patch of [{fund:'reserve'},{label:' bank '},{amount:'0.00'}])
  assert.equal(suggest([b,{...blank,...patch}],[a]),null);
 assert.equal(suggest([a,blank],[b]),null);
 assert.equal(suggest([blank],[{...a,amount:''}]),null);
 assert.equal(suggest([b,blank],[{...a,amount:'10000000.00'}]),null);
});
test('only exact positive cents in the same fund and distinct accounts balance',()=>{
 const a={fund:'operating',label:'Bank',amount:'20.01'},b={fund:'operating',label:'Expense',amount:'20.01'};
 assert.deepEqual(check(a,b),{ok:true,fund:'operating',amountCents:2001});
 for(const patch of [{fund:'reserve'},{amount:'20.00'},{amount:'20.001'},{amount:'0'},{amount:'-20.01'},{label:' bank '}])assert.equal(check(a,{...b,...patch}).ok,false);
});

test('one payment can balance across several different accounts in one fund',()=>{
 const line=(label:string,amount:string,fund='reserve')=>({label,amount,fund});
 const cash=line('Reserve cash','125.01');
 const a=line('Roof repair','100.00'), b=line('Permit expense','25.01');
 assert.deepEqual(split([a,b],[cash]),{ok:true,fund:'reserve',amountCents:12501});
 assert.deepEqual(split([cash],[a,b]),{ok:true,fund:'reserve',amountCents:12501});
 assert.equal(split([a,b],[line('Cash','125.00')]).ok,false);
 assert.equal(split([a,b],[line('roof repair','125.01')]).ok,false);
 assert.equal(split([a,{...b,label:' ROOF repair '}],[cash]).ok,false);
 assert.equal(split([a,{...b,fund:'operating'}],[cash]).ok,false);
 assert.equal(split([a,{...b,amount:'25.001'}],[cash]).ok,false);
 assert.equal(split([a,{...b,label:''}],[cash]).ok,false);
 assert.equal(split([], [cash]).ok,false);
 assert.equal(split([a,a,a,a,a], [cash]).ok,false);
});

test('split drafts use the same per-entry ceiling as period movement',()=>{
 const line=(label:string,amount:string)=>({fund:'reserve',label,amount});
 const max=[line('Roof repair','6000000.00'),line('Inspection','3999999.99')];
 const cash=[line('Bank','5000000.00'),line('Escrow','4999999.99')];
 assert.deepEqual(split(max,cash),{ok:true,fund:'reserve',amountCents:999999999});
 assert.deepEqual(
  split([max[0],line('Inspection','4000000.00')],[cash[0],line('Escrow','5000000.00')]),
  {ok:false,error:'A single journal draft cannot exceed $9,999,999.99 on either side.'},
 );
});

test('internal worksheet handoff preserves account labels and exact cents, never an unbalanced draft',()=>{
 const expense={fund:'operating',label:'Roof expense',amount:'20.01'};
 const bank={fund:'operating',label:'Cash',amount:'20.01'};
 assert.match(handoff([expense],[bank])??'',/DEBIT \| Roof expense \| \$20\.01/);
 assert.match(handoff([expense],[bank])??'',/Not saved, posted, or bookkeeper-approved/);
 assert.match(handoff([expense],[bank])??'',/Total per side: \$20\.01/);
 assert.equal(handoff([{...expense,amount:'20.00'}],[bank]),null);
 assert.equal(handoff([{...expense,label:'Roof\u2028expense'}],[bank]),null);
});
