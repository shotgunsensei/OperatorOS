import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesAdvisoryRead,matchesAdvisoryWrite,type AdvisoryProof} from '../src/components/industry/property-advisory-poll-proof';

const selected={id:'poll-a',question:'Which inspection window?',choices:[{id:'a',label:'Morning'},{id:'b',label:'Evening'}]};
const open={...selected,status:'open'};
const closed={...selected,status:'closed',result:{suppressed:true,counts:null}};
const proof=(kind:AdvisoryProof['kind']):AdvisoryProof=>({...selected,kind});

test('creation validates exact question and ordered choices as well as the poll ID',()=>{
  assert.equal(matchesAdvisoryWrite(proof('open'),open),true);
  assert.equal(matchesAdvisoryWrite(proof('open'),{...open,id:'another-poll'}),false);
  assert.equal(matchesAdvisoryWrite(proof('open'),{...open,question:'Different question'}),false);
  assert.equal(matchesAdvisoryWrite(proof('open'),{...open,choices:[...open.choices].reverse()}),false);
  assert.equal(matchesAdvisoryRead(proof('open'),{poll:{...open,choices:[{id:'a',label:'A changed label'},open.choices[1]]}}),false);
});

test('ballot confirmation protects individual choice and requires current exact submitted state',()=>{
  assert.equal(matchesAdvisoryWrite(proof('respond'),{pollId:selected.id,submitted:true}),true);
  assert.equal(matchesAdvisoryWrite(proof('respond'),{pollId:'other',submitted:true}),false);
  assert.equal(matchesAdvisoryRead(proof('respond'),{poll:open,submitted:false,canVote:true}),false);
  assert.equal(matchesAdvisoryRead(proof('respond'),{poll:open,submitted:true,canVote:true}),false);
  assert.equal(matchesAdvisoryRead(proof('respond'),{poll:closed,submitted:true,canVote:false}),true);
});

test('close will not confirm another poll, a still-open poll or ambiguous authority flags',()=>{
  assert.equal(matchesAdvisoryWrite(proof('close'),{...closed,id:'other'}),false);
  assert.equal(matchesAdvisoryWrite(proof('close'),closed),true);
  assert.equal(matchesAdvisoryRead(proof('close'),{poll:open,canClose:false}),false);
  assert.equal(matchesAdvisoryRead(proof('close'),{poll:closed,canClose:true}),false);
  assert.equal(matchesAdvisoryRead(proof('close'),{poll:closed,canClose:false}),true);
  assert.equal(matchesAdvisoryRead(proof('close'),{}),false);
});
