import assert from 'node:assert/strict';
import test from 'node:test';
import {summarizeScriptRevision} from '../src/lib/ninjamation-revision-summary.ts';
test('exact script change locations distinguish additions, removals, replacements and line endings without source text',()=>{
 const exact=summarizeScriptRevision('first\nprivate old\nlast','first\ncurrent change\nlast');
 assert.deepEqual(exact.regions,[{previousStart:2,previousCount:1,currentStart:2,currentCount:1}]);assert.equal(exact.precision,'line_changes');assert.doesNotMatch(JSON.stringify(exact),/private old|current change/);
 assert.deepEqual(summarizeScriptRevision('first\nremoved\nlast','first\nlast').regions,[{previousStart:2,previousCount:1,currentStart:2,currentCount:0}]);
 assert.deepEqual(summarizeScriptRevision('first\nlast','first\nadded\nlast').regions,[{previousStart:2,previousCount:0,currentStart:2,currentCount:1}]);
 assert.equal(summarizeScriptRevision('same\n','same\n').identical,true);assert.equal(summarizeScriptRevision('first\r\nlast','first\nlast').identical,false);
});
test('large script comparisons conservatively report bounded changed regions without quadratic work',()=>{
 const a=Array.from({length:2000},(_,i)=>'old '+i).join('\n'),b=Array.from({length:2000},(_,i)=>'new '+i).join('\n');
 assert.deepEqual(summarizeScriptRevision('head\n'+a+'\ntail','head\n'+b+'\ntail'),{previousLines:2002,currentLines:2002,identical:false,precision:'bounded_region',regions:[{previousStart:2,previousCount:2000,currentStart:2,currentCount:2000}]});
});
