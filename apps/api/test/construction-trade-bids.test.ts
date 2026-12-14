import test from 'node:test';
import assert from 'node:assert/strict';
import {compareTradeBids} from '../src/lib/industry/construction-trade-bids.js';
const a={reference:'QUOTE-A',amountCents:102_020,scope:'Install per drawing',exclusions:'Disposal'};
const b={...a,reference:'QUOTE-B',amountCents:100_010,exclusions:'Cleanup'};
test('trade bid comparison retains scope and computes exact spreads without choosing a winner',()=>{
  assert.deepEqual(compareTradeBids([a,b]),[{...a,spreadCents:2010},{...b,spreadCents:0}]);
});
test('duplicate quote references and fractional cents cannot be sealed',()=>{
  assert.throws(()=>compareTradeBids([a,{...b,reference:'quote-a'}]));
  assert.throws(()=>compareTradeBids([a,{...b,amountCents:100.5}]));
});
