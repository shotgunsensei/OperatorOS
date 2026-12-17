import assert from 'node:assert/strict';
import test from 'node:test';
import {posExceptionDispositions,parsePosDisposition} from '../src/lib/industry/consignment-pos-exception.js';
test('cannot promote a source row or acknowledge a financial or unresolved row',()=>{
 const can=(flag:'duplicate'|'conflict'|'invalid'|'unresolved'|'reviewed',basis=0)=>posExceptionDispositions({flag,basis});
 assert.deepEqual(can('duplicate'),['confirmed_duplicate','source_reexport_required']);
 assert.deepEqual(can('invalid'),['confirmed_nonposting','source_reexport_required']);
 assert.deepEqual(can('conflict'),can('invalid'));
 assert.deepEqual(can('unresolved'),[]);assert.deepEqual(can('reviewed',2003),[]);assert.deepEqual(can('conflict',2003),[]);
 const exact={expectedVersion:1,sourceSha256:'a'.repeat(64),sourceReason:'changed',reference:'00000000-0000-4000-8000-000000000001',
   disposition:'source_reexport_required',reviewed:true};
 assert.equal(parsePosDisposition(exact)?.reference,exact.reference);
 for(const changed of [{...exact,freeText:'unsafe'},{...exact,reference:'some-name@example.invalid'},{...exact,reviewed:false},{...exact,expectedVersion:0}])
   assert.equal(parsePosDisposition(changed),null);
});
