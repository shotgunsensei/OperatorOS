import assert from 'node:assert/strict';
import test from 'node:test';
import {propertyReviewRequiresManager} from '../src/lib/industry/property.js';
test('maintenance staff may submit their work but cannot rewrite or decide pending manager review',()=>{
 for(const status of ['reported','assigned','scheduled'])assert.equal(propertyReviewRequiresManager('maintenance',status),false);
 assert.equal(propertyReviewRequiresManager('maintenance','awaiting_acceptance'),true);
 assert.equal(propertyReviewRequiresManager('maintenance','accepted'),true);
 assert.equal(propertyReviewRequiresManager('unit','awaiting_acceptance'),false);
});
