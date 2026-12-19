import assert from 'node:assert/strict';
import test from 'node:test';
import {previousReviewedReorderTarget} from '../src/components/industry/food-reorder-target-reuse.ts';
const stock={name:'Cups',unit:'each',onHand:3,lowStockAt:5};
const row=(overrides={})=>({status:'reviewed',ingredientLabel:'Cups',unit:'each',targetQuantity:20,reviewId:'review',reviewedAt:'2026-12-19T08:00:00Z',...overrides});
test('reuse considers only exact ingredient and unit at the current threshold',()=>{
  assert.equal(previousReviewedReorderTarget(stock,[row({unit:'case'}),row({status:'draft'}),row({ingredientLabel:'Other cups'}),row()]),20);
  assert.equal(previousReviewedReorderTarget({...stock,lowStockAt:20},[row()]),null);
  assert.equal(previousReviewedReorderTarget({...stock,onHand:6},[row()]),null);
});
test('latest eligible reviewed target wins; conflicting latest targets are not suggested',()=>{
  assert.equal(previousReviewedReorderTarget(stock,[row(),row({reviewedAt:'2026-12-19T09:00:00Z',targetQuantity:23})]),23);
  assert.equal(previousReviewedReorderTarget(stock,[row(),row({targetQuantity:23})]),null);
  assert.equal(previousReviewedReorderTarget(stock,[row({reviewId:null}),row({reviewedAt:'not-a-date'})]),null);
});
