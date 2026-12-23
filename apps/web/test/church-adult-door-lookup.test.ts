import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {findDoorArrival,reviewDoorArrival} from '../src/components/industry/church-adult-door-lookup.ts';
const rows=[{rosterId:'aaaa1111-1111-4111-8111-111111111111',accountId:'a',name:'José Doe'},
 {rosterId:'bbbb2222-2222-4222-8222-222222222222',accountId:'b',name:'Jose Doe'},
 {rosterId:'cccc3333-3333-4333-8333-333333333333',accountId:'c',name:'Alex Ray'}];
test('unique normalized names and exact displayed ID resolve without guessing identical names',()=>{
 assert.equal(findDoorArrival(rows,'jose doe').length,2);
 assert.deepEqual(reviewDoorArrival(rows,[],'jose doe',false),{state:'ambiguous'});
 assert.equal(reviewDoorArrival(rows,[],'aaaa1111',false).row?.accountId,'a');
 assert.equal(reviewDoorArrival(rows,[],'Alex Ray',false).row?.accountId,'c');
 assert.equal(reviewDoorArrival(rows,[],'aaaa1111-1111-4111-8111-111111111111',false).state,'review');
 assert.equal(reviewDoorArrival(rows,[],'Alex',false).state,'choose');
});
test('already inside and full doors cannot advance to arrival review',()=>{
 assert.equal(reviewDoorArrival(rows,[rows[2].rosterId],'Alex Ray',false).state,'inside');
 assert.equal(reviewDoorArrival(rows,[],'Alex Ray',true).state,'full');
 assert.equal(reviewDoorArrival(rows,[],'',false).state,'choose');
});
