import assert from 'node:assert/strict';
import test from 'node:test';
import {propertyReferenceChecklist,validPropertyReferencePreview} from '../src/components/industry/property-reference-checklist';

const shape={comparisonScope:'one-internal-assessment-unit',referenceOnly:true,noVerifiedBankTransaction:true,noPostingApplied:true};
const base={ordinal:1,occurredOn:'2025-12-01',cents:7368,direction:'debit',reason:'unmatched-in-selected-review'};
test('HOA reference checklist contains only input order and fixed reasons for review rows',()=>{
 const preview={...shape,reviewId:'private-review-label',rows:[base,{...base,ordinal:2,reason:'known-internal-reference-only'},
  {...base,ordinal:3,reason:'known-reference-different-date-or-cents',referenceToken:'private-reference-token'}]};
 assert.ok(validPropertyReferencePreview(preview));
 const csv=propertyReferenceChecklist(preview);
 assert.equal(csv,'input_row,review_reason\r\n1,"Unmatched in this selected assessment"\r\n3,"Known reference; date or cents differ"\r\n');
 assert.doesNotMatch(csv!,/2025-12-01|7368|private-|debit/);
 const known={...shape,rows:[{...base,reason:'known-internal-reference-only'}]};
 assert.ok(validPropertyReferencePreview(known));
 assert.equal(propertyReferenceChecklist(known),null);
});

test('HOA reference checklist blocks broader scope, malformed sequences and unrecognized reason strings',()=>{
 for(const invalid of [{...shape,comparisonScope:'all-units',rows:[base]},
  {...shape,rows:[{...base,ordinal:2}]},{...shape,rows:[{...base,reason:'=untrusted-input'}]},
  {...shape,rows:[{...base,occurredOn:'2025-02-29'}]}]) assert.equal(validPropertyReferencePreview(invalid),false);
});
