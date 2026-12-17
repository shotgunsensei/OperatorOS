import assert from 'node:assert/strict';
import test from 'node:test';
import {cateringReadiness} from '../src/lib/industry/food-catering-readiness-shape.js';

test('only the three private prep actions are accepted; revisions must be whole',()=>{
  for(const action of [{state:'ready',revision:0},{state:'needs_review',revision:2},{state:'shortage',revision:4,shortfall:1}])
    assert.equal(cateringReadiness.safeParse(action).success,true);
  for(const action of [{state:'dispatch',revision:0},{state:'ready',revision:0.5},{state:'shortage',revision:0,shortfall:0},
    {state:'shortage',revision:0,shortfall:5001},{state:'ready',revision:0,shortfall:1},{state:'needs_review',revision:0,reason:'not needed'}])
    assert.equal(cateringReadiness.safeParse(action).success,false);
});
