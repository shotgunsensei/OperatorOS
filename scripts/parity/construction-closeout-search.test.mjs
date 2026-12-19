import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesCloseoutSearch as matches} from '../../apps/web/src/components/industry/construction-closeout-search.ts';

test('find checklist records using case, accents, and multiple title or category terms',()=>{
  assert.equal(matches('PUNCH entree','Répair entrée bracket','Punch item'),true);
  assert.equal(matches('entrÉe west','Répair entrée bracket','Punch item'),false);
  assert.equal(matches('bracket permit','Répair entrée bracket','Punch item'),false);
});
test('blank and whitespace-only search preserves the whole checklist',()=>{
  assert.equal(matches('','Building permit','Permit record'),true);
  assert.equal(matches('  \t','Building permit','Permit record'),true);
});
