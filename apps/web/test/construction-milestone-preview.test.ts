import assert from 'node:assert/strict';
import test from 'node:test';
import {constructionMilestonePreview} from '../src/components/industry/construction-milestone-preview';

test('progress planning subtracts prior invoiced cents only once and assigns rounding once to cumulative progress',()=>{
 assert.deepEqual(constructionMilestonePreview('1100.02','50','125.00'),{earned:55001,increment:42501,unearned:55001});
 assert.deepEqual(constructionMilestonePreview('100.01','50','0'),{earned:5001,increment:5001,unearned:5000});
 assert.deepEqual(constructionMilestonePreview('100.01','100.00','50.01'),{earned:10001,increment:5000,unearned:0});
 assert.deepEqual(constructionMilestonePreview('100','0','0'),{earned:0,increment:0,unearned:10000});
});

test('progress planning refuses prior overage and missing or contradictory source amounts',()=>{
 assert.throws(()=>constructionMilestonePreview('100','20.00','20.01'),/already invoiced amount exceeds/i);
 assert.throws(()=>constructionMilestonePreview('100','100.01','0'),/0 to 100/);
 assert.throws(()=>constructionMilestonePreview('100','33.001','0'),/0 to 100/);
 assert.throws(()=>constructionMilestonePreview('100','50',''),/dollars/);
 assert.throws(()=>constructionMilestonePreview('0','0','0'),/contract amount/);
});
