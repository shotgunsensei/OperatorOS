import assert from 'node:assert/strict';
import test from 'node:test';
import {readExactBoardCloseBundle} from '../src/components/industry/property-board-close-bundle';

const digest='a'.repeat(64),fixture={sourceDigest:digest,revision:2,bundleFingerprint:'b'.repeat(64),
 signedStatus:'historical-signed-version',internalAuditOnly:true,noCompletionOrLegalCertification:true,
 items:[{ordinal:1,decision:'recorded',followthrough:'acknowledged-not-verified-complete',dueOn:'2026-12-01',receiptId:'private-id'}]};
test('board audit accepts only the requested signed revision and returns only display fields',()=>{
 const exact=readExactBoardCloseBundle(fixture,2,digest);
 assert.equal(exact?.signedStatus,'historical-signed-version');
 assert.equal(exact?.items[0]?.followthrough,'acknowledged-not-verified-complete');
 assert.equal(Object.hasOwn(exact!.items[0],'receiptId'),false);
 for(const patch of [{revision:3},{sourceDigest:'c'.repeat(64)},{internalAuditOnly:false},{noCompletionOrLegalCertification:false},
   {bundleFingerprint:'not verified'},{signedStatus:'draft'},{items:[{...fixture.items[0],ordinal:2}]},
   {items:[{...fixture.items[0],followthrough:'marked-complete'}]}]){
  assert.equal(readExactBoardCloseBundle({...fixture,...patch},2,digest),null);
 }
 assert.equal(readExactBoardCloseBundle(null,2,digest),null);
});
test('board audit rejects impossible due days instead of displaying them as verified',()=>{
 for (const dueOn of ['2026-02-29','2026-02-30','2026-13-01','2026-12-00']){
  assert.equal(readExactBoardCloseBundle({...fixture,items:[{...fixture.items[0],dueOn}]},2,digest),null,dueOn);
 }
 const leap=readExactBoardCloseBundle({...fixture,items:[{...fixture.items[0],dueOn:'2028-02-29'}]},2,digest);
 assert.equal(leap?.items[0]?.dueOn,'2028-02-29');
 const undated=readExactBoardCloseBundle({...fixture,items:[{...fixture.items[0],dueOn:undefined}]},2,digest);
 assert.ok(undated);
 assert.equal(Object.hasOwn(undated.items[0],'dueOn'),false);
});
