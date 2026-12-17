import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseConsignmentCycleCount as parse} from '../src/lib/industry/consignment-cycle-count.js';

const first='10000000-0000-4000-8000-000000000001', second='10000000-0000-4000-8000-000000000002';
const seen=[first,3,'seen'], missing=[second,5,'missing'];
const request=(lines:unknown[],overrides:Record<string,unknown>={})=>({
  reference:'count-001',discrepancy:'',selection:JSON.stringify(lines),reviewed:true,...overrides,
});
test('count canonicalizes reference and line order without changing reviewed versions',()=>{
  const input=request([missing,seen],{discrepancy:'  Back counter not checked by morning shift  '});
  const parsed=parse(input);
  assert.equal(parsed.reference,'COUNT-001');
  assert.equal(parsed.discrepancy,'Back counter not checked by morning shift');
  assert.deepEqual(JSON.parse(parsed.selection),[
    {id:first,version:3,observation:'seen'},{id:second,version:5,observation:'missing'},
  ]);
  assert.deepEqual(parse({...input,reference:'COUNT-001',selection:JSON.stringify([seen,missing])}),parsed);
});
test('requires actual reviewed observations, and a discrepancy reason only if expected stock is missing',()=>{
  for(const invalid of [
    request([]),request([seen,seen]),request([[first,0,'seen']]),request([[first,3,'unchecked']]),
    request([[first,3,true]]),request([[first,3,'seen','unexpected']]),request([[first,3.2,'seen']]),
    request([seen],{selection:'{'}),request([seen],{selection:' '.repeat(2001)}),
    request([seen],{reviewed:false}),request([seen],{extra:true}),request([seen],{reference:'a'}),
    request([seen],{discrepancy:'not applicable'}),request([missing]),request([missing],{discrepancy:'no'}),
    request(Array.from({length:13},(_,i)=>['10000000-0000-4000-8000-'+String(i).padStart(12,'0'),1,'seen'])),
  ])assert.throws(()=>parse(invalid),/CONSIGNMENT_CYCLE_COUNT_INVALID/);
});
