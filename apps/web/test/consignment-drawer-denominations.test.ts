import assert from 'node:assert/strict';
import test from 'node:test';
import {countedDenominations} from '../src/components/industry/consignment-drawer-denominations.ts';
test('totals physical denominations in exact cents and permits a deliberately counted zero',()=>{
 assert.deepEqual(countedDenominations({}),{entered:false,total:0});
 assert.deepEqual(countedDenominations({'coin-1c':'0'}),{entered:true,total:0});
 assert.deepEqual(countedDenominations({'bill-20':'2','bill-1':'1','coin-1':'1','coin-25':'1','coin-1c':'1'}),{entered:true,total:4226});
 assert.deepEqual(countedDenominations({'coin-1c':'99','coin-10':'1'}),{entered:true,total:109});
 for(const value of ['-1','1.5','1e2','1,000','100000000'])
  assert.deepEqual(countedDenominations({'bill-1':value}),{entered:true,total:null});
});
