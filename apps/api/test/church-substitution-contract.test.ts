import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

const request=()=>churchContract.coverage_substitution;
const fields={coverageId:'344c3742-f73c-4d33-82a5-1f317460da78',
  replacementVolunteerId:'d3f57418-dfb1-4167-8d59-5824fd095f53',coverageVersion:'2'};
test('substitute request is tied to one coverage row/version, not caller-supplied identity',()=>{
  const contract=request();
  assert.equal(contract.initial,'pending');
  assert.deepEqual(contract.parent,{kind:'coverage',field:'coverageId'});
  assert.deepEqual(contract.parse(fields),fields);
  assert.throws(()=>contract.parse({...fields,coverageVersion:'0'}));
  assert.throws(()=>contract.parse({...fields,coverageVersion:'02'}));
  assert.throws(()=>contract.parse({...fields,approverId:fields.coverageId}));
  assert.throws(()=>contract.parse({...fields,replacementVolunteerId:'Taylor'}));
});
test('pending terms cannot change; approval or rejection is terminal',()=>{
  const contract=request();
  const current={status:'pending',data:fields};
  assert.deepEqual(contract.transitions,{pending:['approved','rejected'],approved:[],rejected:[]});
  contract.validateState({status:'approved',data:fields},current);
  assert.throws(()=>contract.validateState({status:'approved',data:{...fields,coverageVersion:'3'}},current),/cannot be changed/i);
  assert.throws(()=>contract.validateState(current,current),/approve or reject/i);
  assert.throws(()=>contract.validateState({status:'approved',data:fields},{status:'approved',data:fields}),/already.*reviewed/i);
});
