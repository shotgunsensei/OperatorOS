import assert from 'node:assert/strict';
import {test} from 'node:test';
import {describePickupWindowItem as describe,matchesPickupWindowCase as matches,openPickupWindow as bounds,parsePickupWindowReview as parse} from '../src/lib/industry/consignment-pickup-window.js';
const id='10000000-0000-4000-8000-000000000001',termsId='10000000-0000-4000-8000-000000000002',reviewId='10000000-0000-4000-8000-000000000003';
const now=new Date('2026-12-13T23:59:00Z'),window=bounds('2026-12-20',now)!;
const stock={id,title:'Fixture only',version:4,status:'withdrawn',data:{sku:'PICKUP-FIXTURE',pickupDueOn:'2026-12-15',noticeSentOn:'2026-12-01',
  noticeReference:'NOTICE-091',custodyCause:'expiry_reviewed',custodyTermsId:termsId,custodyTermsSnapshot:JSON.stringify({
    intakeOn:'2026-10-01',expiresOn:'2026-11-15',minimumNoticeDays:7,donationAllowed:false,
  })}};
const review={id:reviewId,data:{nextCheckOn:'2026-12-14',outcome:'verify_documents'}};
const command={...window,cases:[[id,4,reviewId]],reference:'pickup-word-001',reason:'Reviewed the exact unresolved pickup dates.',reviewed:true};
test('bounded upcoming UTC window begins tomorrow, not today, and refuses invalid future ranges',()=>{
  assert.deepEqual(window,{start:'2026-12-14',through:'2026-12-20'});
  assert.equal(bounds('2026-12-13',now),null);
  assert.equal(bounds('2027-01-13',now),null);
  assert.equal(bounds('2026-12-32',now),null);
});
test('snapshot preserves native frozen notice and terms without implying disposition; missing terms are unresolved',()=>{
  const source=describe(stock,review,'2026-12-13');
  assert.equal(source.terms?.minimumNoticeDays,7);
  assert.equal(source.latest?.id,reviewId);
  assert.equal(source.caseState,'awaiting_handoff');
  assert(!Object.hasOwn(source.terms!,'donationAllowed'));
  const absent=describe({...stock,data:{...stock.data,custodyTermsSnapshot:'not-valid'}},review,'2026-12-13');
  assert.equal(absent.terms,null);
  assert.equal(absent.caseState,'frozen_terms_unavailable');
});
test('sealing requires one exact stock version and latest review per case, not completed or unknown coordinates',()=>{
  const parsed=parse(command)!;
  assert.equal(parsed.reference,'PICKUP-WORD-001');
  const source=describe(stock,review,'2026-12-13');
  assert(matches(parsed.cases[0],source,window));
  assert(!matches({...parsed.cases[0],previousReviewId:null},source,window));
  assert(!matches(parsed.cases[0],{...source,stage:'picked_up'},window));
  assert(!matches(parsed.cases[0],{...source,version:5},window));
  assert.equal(parse({...command,cases:[[id,4,reviewId],[id,4,reviewId]]}),null);
  assert.equal(parse({...command,action:'donate'}),null);
});
