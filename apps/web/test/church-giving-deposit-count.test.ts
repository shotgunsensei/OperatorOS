import assert from 'node:assert/strict';
import test from 'node:test';
import {churchGivingCount,churchGivingTenderComparison,churchGivingFundComparison,churchGivingHandoff} from '../src/components/industry/church-giving-deposit-count';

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

test('tender comparison catches cash and checks offsetting even when the counted deposit total matches',()=>{
 const counted={cash:4079,checks:521};
 assert.deepEqual(churchGivingTenderComparison(4600,'40.78','5.22',counted),
   {status:'different',cashVariance:1,checkVariance:-1});
 assert.deepEqual(churchGivingTenderComparison(4600,'40.79','5.21',counted),
   {status:'matched',cashVariance:0,checkVariance:0});
 assert.deepEqual(churchGivingTenderComparison(4600,'40.79','5.22',counted),{status:'source-mismatch'});
 for(const bad of ['','1.001','-1','10000000'])
   assert.deepEqual(churchGivingTenderComparison(4600,bad,'0',counted),{status:'invalid'});
 assert.deepEqual(churchGivingTenderComparison(46,'0.46','0',{cash:46,checks:0}),
   {status:'matched',cashVariance:0,checkVariance:0});
});

test('numbered funds compare exact rows and catch offsetting differences without identifiers',()=>{
 const first=[{source:'0.09',reviewed:'0.10'},{source:'0.11',reviewed:'0.10'}];
 assert.deepEqual(churchGivingFundComparison(20,first),{status:'different',variance:[1,-1]});
 assert.deepEqual(churchGivingFundComparison(20,[{source:'0.20',reviewed:'0.20'}]),{status:'matched',variance:[0]});
 assert.deepEqual(churchGivingFundComparison(19,first),{status:'allocation-mismatch',variance:[1,-1],designated:19,sourceTotal:20,reviewedTotal:20});
 assert.deepEqual(churchGivingFundComparison(20,[{source:'0.20',reviewed:''}]),{status:'invalid'});
 assert.deepEqual(churchGivingFundComparison(0,Array(7).fill({source:'0',reviewed:'0'})),{status:'invalid'});
});


test('unofficial giving handoff distinguishes missing review and preserves offsetting shortages',()=>{
 const basic=churchGivingHandoff({allocated:2500,counted:2500});
 assert.match(basic,/not a ledger entry/i);
 assert.match(basic,/Cash\/check comparison: not performed/);
 assert.match(basic,/Numbered fund comparison: not performed/);
 assert.doesNotMatch(basic,/Open discrepancy/);
 const result=churchGivingHandoff({allocated:2500,counted:2500,parts:{cash:2000,checks:500},
  tender:{status:'different',cashVariance:1,checkVariance:-1},funds:{status:'different',variance:[-2,2]}});
 assert.match(result,/Combined total: matches source/);
 assert.match(result,/Cash comparison: \$0\.01 above source/);
 assert.match(result,/Fund 1: \$0\.02 below source/);
 assert.match(result,/Open discrepancy/);
});

test('valid but independently short fund allocations report exact row and subtotal discrepancies',()=>{
 const funds=churchGivingFundComparison(20,[{source:'0.09',reviewed:'0.10'},{source:'0.11',reviewed:'0.09'}]);
 assert.deepEqual(funds,{status:'allocation-mismatch',variance:[1,-2],designated:20,sourceTotal:20,reviewedTotal:19});
 if(funds.status!=='allocation-mismatch')throw new Error('expected present discrepancy');
 const handoff=churchGivingHandoff({allocated:30,counted:30,funds});
 assert.match(handoff,/Source fund subtotal: \$0\.20 \(matches designated total\)/);
 assert.match(handoff,/Independently reviewed fund subtotal: \$0\.19 \(\$0\.01 below designated total\)/);
 assert.match(handoff,/Fund 2: \$0\.02 below source/);
 assert.match(handoff,/Open discrepancy/);
 const sameWrong=churchGivingFundComparison(20,[{source:'0.19',reviewed:'0.19'}]);
 assert.deepEqual(sameWrong,{status:'allocation-mismatch',variance:[0],designated:20,sourceTotal:19,reviewedTotal:19});
 assert.equal(churchGivingFundComparison(0,Array(2).fill({source:'9999999.99',reviewed:'9999999.99'})).status,'invalid');
});
