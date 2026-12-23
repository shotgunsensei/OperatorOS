import {test} from 'node:test';
import assert from 'node:assert/strict';
import {quickCashTenders,cashTenderEstimate} from '../src/components/industry/food-quick-cash-tender.ts';
test('one-tap exact and bills remain integer cents and do not duplicate exact tender',()=>{
  assert.deepEqual(quickCashTenders(567,false).map(option=>option.cents),[567,100,500,1000,2000,5000,10000]);
  assert.deepEqual(quickCashTenders(500,false).map(option=>option.cents),[500,100,1000,2000,5000,10000]);
  assert.deepEqual(quickCashTenders(367,false).slice(0,1),[{cents:367,kind:'exact'}]);
  assert.deepEqual(quickCashTenders(567,true).map(option=>option.cents),[567,1000,2000,5000,10000]);
  assert.deepEqual(quickCashTenders(0,false),[]);
  assert.deepEqual(quickCashTenders(10.5,false),[]);
});
test('preview distinguishes change, partial and invalid discount tender without recording anything',()=>{
  assert.deepEqual(cashTenderEstimate(567,200,false),{kind:'remaining',cents:367});
  assert.deepEqual(cashTenderEstimate(367,500,false),{kind:'change',cents:133});
  assert.deepEqual(cashTenderEstimate(367,367,false),{kind:'exact',cents:0});
  assert.equal(cashTenderEstimate(567,500,true),null);
  assert.equal(cashTenderEstimate(567,0,false),null);
  assert.equal(cashTenderEstimate(567,null,false),null);
  assert.equal(cashTenderEstimate(567,1.5,false),null);
});
