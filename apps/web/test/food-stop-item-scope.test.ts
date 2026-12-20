import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesFoodStopItemScope} from '../src/components/industry/food-stop-item-scope';

test('stop item readback requires the exact selected stop as well as a known evidence state',()=>{
  assert.equal(matchesFoodStopItemScope({stopId:'stop-a',state:'reviewed'},'stop-a'),true);
  assert.equal(matchesFoodStopItemScope({stopId:'stop-b',state:'reviewed'},'stop-a'),false);
  assert.equal(matchesFoodStopItemScope({state:'reviewed'},'stop-a'),false);
  assert.equal(matchesFoodStopItemScope({stopId:'stop-a',state:'unrecognized'},'stop-a'),false);
  assert.equal(matchesFoodStopItemScope({stopId:'stop-a',state:'refunds_unallocated'},'stop-a'),true);
  assert.equal(matchesFoodStopItemScope(null,'stop-a'),false);
});
