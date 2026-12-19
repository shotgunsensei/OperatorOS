import assert from 'node:assert/strict';
import test from 'node:test';
import {churchGivingCount} from '../src/components/industry/church-giving-deposit-count';

test('giving deposit counts cash by denomination and adds one independent check total in exact cents',()=>{
  assert.deepEqual(churchGivingCount({'2000':'2','25':'3','1':'4'},'5.21'),{cash:4079,checks:521,total:4600});
  assert.deepEqual(churchGivingCount({},'0'),{cash:0,checks:0,total:0});
  assert.deepEqual(churchGivingCount({},'15'),{cash:0,checks:1500,total:1500});
});

test('giving deposit requires an explicit check total and rejects doubtful counts and oversized deposits',()=>{
  assert.equal(churchGivingCount({'100':'2'},''),null);
  assert.equal(churchGivingCount({'10000':'99999'},'100'),null);
  for(const count of ['1.5','-1','1e2','100000',' 1','1\n'])
    assert.equal(churchGivingCount({'100':count},'0'),null);
  assert.equal(churchGivingCount({'37':'1'},'0'),null);
});
