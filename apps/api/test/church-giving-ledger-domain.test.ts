import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyGivingEvent,authorizeGivingCommand,canonicalGivingCommand,givingTotals,planGivingEvent,projectGivingEvents,
 normalizeAllocations,type GivingCommand,type Event} from '../src/lib/industry/church-giving-ledger-domain.js';
const funds=new Set(['GENERAL','MISSIONS']);
const prep={role:'prepare',admin:false} as const;
const reviewer={role:'review',admin:false} as const;
const both={role:'both',admin:false} as const;
const none={role:'none',admin:false} as const;
const a=[{fundCode:'GENERAL',cashCents:2000,checkCents:3000},{fundCode:'MISSIONS',cashCents:1000,checkCents:400}];
const event=(id:string,actorId:string,command:GivingCommand):Event=>({id,actorId,at:'2026-12-23T12:00:00.000Z',command});
const create=event('first','prepare-a',{kind:'create',batchId:'batch-a',draft:{date:'2026-12-20',source:'aggregate-csv',allocations:a}});
const review=(counted=a,by='review-b',expectedVersion=1)=>event('independent',by,{kind:'review',batchId:'batch-a',expectedVersion,counted});
const reconcile=event('deposit','review-b',{kind:'reconcile',batchId:'batch-a',expectedVersion:1,reviewEventId:'independent',depositDate:'2026-12-21',depositCents:6399});

test('fund allocations normalize stable codes and reject duplicate, missing, over-bound, fractional and donor-shaped input',()=>{
 assert.deepEqual(normalizeAllocations([...a].reverse(),funds),a);
 assert.deepEqual(givingTotals(a),{cashCents:3000,checkCents:3400,totalCents:6400});
 for(const lines of [[...a,a[0]],[{...a[0],fundCode:'PRIVATE-X'}],[{...a[0],cashCents:1.01}],
  [{...a[0],cashCents:999999999,checkCents:1}],[{...a[0],donor:'not allowed'}]])
  assert.throws(()=>normalizeAllocations(lines,funds),/aggregate giving fields/);
 assert.throws(()=>canonicalGivingCommand({...create.command,draft:{date:'2026-02-31',source:'manual',allocations:a}} as GivingCommand));
});
test('explicit finance grants are separate from administrator; no finance read/write is inferred by role',()=>{
 assert.throws(()=>authorizeGivingCommand(none,create.command),e=>e instanceof Error&&'status' in e&&e.status===403);
 assert.throws(()=>authorizeGivingCommand({role:'none',admin:true},create.command));
 assert.throws(()=>authorizeGivingCommand(prep,review().command));
 assert.throws(()=>authorizeGivingCommand(reviewer,create.command));
 assert.throws(()=>authorizeGivingCommand(both,{kind:'grant',targetUserId:'actor',role:'both'}));
 assert.doesNotThrow(()=>authorizeGivingCommand({role:'none',admin:true},{kind:'grant',targetUserId:'actor',role:'review'}));
});
test('recorded count needs another authorized actor and every exact fund/tender; equal total alone is not a match',()=>{
 const batch=planGivingEvent(prep,null,create,funds);
 assert.equal(batch.revisions[0].eventId,'first');
 assert.throws(()=>planGivingEvent(both,batch,review(a,'prepare-a'),funds),/different authorized finance account/);
 assert.throws(()=>planGivingEvent(reviewer,batch,review([a[0]]),funds),/every exact fund/);
 const swapped=[{...a[0],cashCents:1900,checkCents:3100},{...a[1],cashCents:1100,checkCents:300}];
 assert.equal(givingTotals(swapped).totalCents,6400);
 const mismatched=planGivingEvent(reviewer,batch,review(swapped),funds);
 assert.equal(mismatched.revisions[0].review?.matches,false);
 assert.throws(()=>planGivingEvent(reviewer,mismatched,reconcile,funds),/exact independently matched count/);
});
test('reconciliation records exact signed review reference and a one-cent difference without silently altering count',()=>{
 const reviewed=planGivingEvent(reviewer,planGivingEvent(prep,null,create,funds),review(),funds);
 assert.equal(reviewed.revisions[0].review?.matches,true);
 assert.throws(()=>planGivingEvent(reviewer,reviewed,{...reconcile,command:{...reconcile.command,reviewEventId:'different'}} as Event,funds));
 assert.throws(()=>planGivingEvent(both,reviewed,{...reconcile,actorId:'prepare-a'},funds));
 const reconciled=planGivingEvent(reviewer,reviewed,reconcile,funds);
 assert.equal(reconciled.revisions[0].reconciliation?.varianceCents,-1);
 assert.equal(reconciled.revisions[0].review?.eventId,'independent');
 assert.equal(reviewed.revisions[0].reconciliation,undefined);
 assert.throws(()=>planGivingEvent(reviewer,reconciled,reconcile,funds));
});
test('immutable correction preserves prior mismatch or reconciliation and requires fresh count at new version',()=>{
 const prior=projectGivingEvents([create,review(),reconcile])!;
 const correction=event('correction','prepare-a',{kind:'correct',batchId:'batch-a',expectedVersion:1,reason:'allocation-error',
  draft:{date:'2026-12-20',source:'manual',allocations:[a[0],{...a[1],checkCents:399}]}});
 const corrected=planGivingEvent(prep,prior,correction,funds);
 assert.equal(corrected.revisions.length,2);
 assert.deepEqual(corrected.revisions[0],prior.revisions[0]);
 assert.equal(corrected.revisions[1].review,undefined);
 assert.equal(corrected.revisions[1].reconciliation,undefined);
 assert.throws(()=>planGivingEvent(reviewer,corrected,review(),funds),/changed/);
 assert.throws(()=>planGivingEvent(prep,corrected,correction,funds),/changed/);
 const counted=review(corrected.revisions[1].draft.allocations,'review-b',2);
 const next={...counted,id:'new-count'};
 const reopened=projectGivingEvents([create,review(),reconcile,correction,next])!;
 assert.equal(reopened.revisions[1].review?.matches,true);
 assert.equal(reopened.revisions[0].reconciliation?.varianceCents,-1);
 assert.throws(()=>applyGivingEvent(corrected,event('other','review-b',{kind:'review',batchId:'other',expectedVersion:2,counted:a})));
});
