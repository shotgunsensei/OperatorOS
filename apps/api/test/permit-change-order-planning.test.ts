import assert from 'node:assert/strict';
import test from 'node:test';
import {checkConstructionChangeOrderBaseline,constructionChangeOrder} from '../src/lib/industry/construction-change-order.js';
const baseline={status:'accepted',data:{laborCents:'10000',materialCents:'20000',allowanceCents:'5000'}};
const change={estimateId:'f3afb930-3390-45e4-84a3-cb57da25cc22',scope:'Remove spare closers',
  costDeltaCents:'-2500',scheduleDeltaDays:'-2',reason:'Existing hardware is reusable'};
const state=(status='draft',data=change)=>({status,data:constructionChangeOrder.parse(data)});
test('change proposals compare an exact signed delta to the accepted immutable estimate',()=>{
  assert.deepEqual(checkConstructionChangeOrderBaseline(baseline,state()),{baselineCents:35000,proposedCents:32500});
  assert.throws(()=>checkConstructionChangeOrderBaseline({...baseline,status:'presented'},state()),/accepted estimate/);
  assert.throws(()=>checkConstructionChangeOrderBaseline(baseline,state('draft',{...change,costDeltaCents:'-35000'})),/proposed total/);
  assert.throws(()=>checkConstructionChangeOrderBaseline(baseline,state('draft',{...change,costDeltaCents:'999999999'})),/proposed total/);
  assert.throws(()=>state('draft',{...change,scheduleDeltaDays:'731'}),/FIELDS_INVALID/);
  assert.throws(()=>state('draft',{...change,costDeltaCents:'-25.00'}),/FIELDS_INVALID/);
  assert.throws(()=>state('draft',{...change,baselineCents:'990'} as typeof change),/FIELDS_INVALID/);
});
test('submitted proposals are locked and withdrawals cannot edit or erase scope',()=>{
  const ready=state('ready_for_review');
  assert.doesNotThrow(()=>constructionChangeOrder.validateState(ready,state()));
  assert.doesNotThrow(()=>constructionChangeOrder.validateState(state('withdrawn'),ready));
  assert.throws(()=>constructionChangeOrder.validateState(state('ready_for_review'),ready),/locked/);
  assert.throws(()=>constructionChangeOrder.validateState(state('withdrawn',{...change,scope:'Overwritten scope'}),ready),/locked/);
  assert.throws(()=>constructionChangeOrder.validateState(state('draft'),state('withdrawn')),/cannot be overwritten/);
  assert.equal(constructionChangeOrder.managerOnly,true);
});
