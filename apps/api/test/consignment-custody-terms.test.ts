import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseConsignmentCustodyTerms as parse,freezeConsignmentCustodyTerms as freeze,readFrozenCustodyTerms as read,validateFrozenConsignmentCustody as check} from '../src/lib/industry/consignment-custody-terms.js';
const id='10000000-0000-4000-8000-000000000001';
const captured={consignorId:id,effectiveOn:'2026-12-13',saleWindowDays:30,minimumNoticeDays:7,donationAllowed:false,
  sourceReference:' approved-001 ',reviewed:true};
test('exact attested source, succession and UTC calculation without rewriting intake',()=>{
  const terms=parse(captured);
  assert.equal(terms.sourceReference,'APPROVED-001');
  const stored=freeze(id,terms,'2026-12-14');
  assert.deepEqual(read(id,stored),{intakeOn:'2026-12-14',expiresOn:'2027-01-13',minimumNoticeDays:7,donationAllowed:false});
  for(const invalid of [{verified:true},{reviewed:false},{saleWindowDays:0},{minimumNoticeDays:181},{donationAllowed:'false'},{effectiveOn:'2027-02-29'}])
    assert.throws(()=>parse({...captured,...invalid}),/CONSIGNMENT_CUSTODY_TERMS_INVALID/);
});
test('early expiry or shortened notice cannot alter the original dates; recall remains a separate policy basis',()=>{
  const stored={custodyTermsId:id,custodyTermsSnapshot:freeze(id,parse(captured),'2026-12-13')};
  assert.throws(()=>check('withdrawn',{...stored,custodyCause:'expiry_reviewed',noticeSentOn:'2027-01-11',pickupDueOn:'2027-02-10'}),/Frozen expiry terms/);
  assert.throws(()=>check('withdrawn',{...stored,custodyCause:'expiry_reviewed',noticeSentOn:'2027-01-12',pickupDueOn:'2027-01-18'}),/Frozen expiry terms/);
  assert.doesNotThrow(()=>check('withdrawn',{...stored,custodyCause:'expiry_reviewed',noticeSentOn:'2027-01-12',pickupDueOn:'2027-01-19'}));
  assert.doesNotThrow(()=>check('withdrawn',{...stored,custodyCause:'recall',noticeSentOn:'2027-01-01',pickupDueOn:'2027-01-01'}));
});
test('permission is not automatic: unavailable donation remains blocked and allowed terms do not waive the date',()=>{
  const data={custodyTermsId:id,custodyCause:'consignor_request',noticeSentOn:'2027-01-12',pickupDueOn:'2027-01-14',handoffOn:'2027-01-14'};
  assert.throws(()=>check('donated',{...data,custodyTermsSnapshot:freeze(id,parse(captured),'2026-12-13')}),/do not allow donation/);
  assert.throws(()=>check('donated',{...data,custodyTermsSnapshot:freeze(id,parse({...captured,donationAllowed:true}),'2026-12-13')}),/has not elapsed/);
  assert.doesNotThrow(()=>check('picked_up',{...data,custodyTermsSnapshot:freeze(id,parse(captured),'2026-12-13')}));
});
