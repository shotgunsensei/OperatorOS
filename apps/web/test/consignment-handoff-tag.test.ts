import assert from 'node:assert/strict';
import test from 'node:test';
import {findHandoffTag} from '../src/components/industry/consignment-handoff-tag.ts';
test('matches only one exact original batch tag and does not guess prefixes or controls',()=>{
 const lines=[{id:'id-a',sku:'TAG-1'},{id:'id-b',sku:'TAG-10'}];
 assert.deepEqual(findHandoffTag(lines,' tag-1 '),{status:'unique',id:'id-a'});
 assert.deepEqual(findHandoffTag(lines,'TAG-'),{status:'missing'});
 assert.deepEqual(findHandoffTag(lines,'TAG-1\u0000'),{status:'missing'});
 assert.deepEqual(findHandoffTag([...lines,{id:'other',sku:'tag-1'}],'TAG-1'),{status:'ambiguous'});
});
