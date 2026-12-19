import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesStopMenuCommand,matchesStopMenuReadback} from '../src/components/industry/food-stop-menu-confirmation';

const expected={planRevision:3,menuId:'summer',windowStart:'2090-06-01T12:00:00.000Z',windowEnd:'2090-06-01T13:00:00.000Z'};
const saved={...expected,status:'reviewed' as const,reviewedAt:'2090-06-01T11:00:00.000Z',
  menu:{id:expected.menuId,effectiveAt:expected.windowStart,items:[]}};

test('stop-menu confirmation requires exact write and current read of the original window',()=>{
  assert.equal(matchesStopMenuCommand(expected,expected),true);
  assert.equal(matchesStopMenuCommand({...expected,menuId:'different'},expected),false);
  assert.equal(matchesStopMenuCommand({...expected,planRevision:2},expected),false);
  assert.equal(matchesStopMenuReadback(saved,expected),true);
  assert.equal(matchesStopMenuReadback({...saved,status:'candidate'},expected),false);
  assert.equal(matchesStopMenuReadback({...saved,windowEnd:'2090-06-01T13:30:00.000Z'},expected),false);
  assert.equal(matchesStopMenuReadback({...saved,menu:{...saved.menu,id:'different'}},expected),false);
  assert.equal(matchesStopMenuReadback({...saved,reviewedAt:null},expected),false);
});
