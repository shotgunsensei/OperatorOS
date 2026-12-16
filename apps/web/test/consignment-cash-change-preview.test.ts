import assert from 'node:assert/strict';
import test from 'node:test';
import {cashChangePreview,cashPreviewCents,cashReviewExpiry} from '../src/components/industry/consignment-cash-change-preview.ts';
test('cash change only uses exact externally determined tax and exact unsigned cents',()=>{
 const estimate=(received:string)=>cashChangePreview(3101,'1.25',received);
 assert.deepEqual(estimate('50'),{total:3226,handed:5000,change:1774,short:0});
 assert.deepEqual(estimate('32.25'),{total:3226,handed:3225,change:0,short:1});
 assert.deepEqual(estimate('32.26'),{total:3226,handed:3226,change:0,short:0});
 for(const invalid of ['','32,26','-3.00','32.261','$32.26','1e2'])assert.equal(estimate(invalid)?.change,null);
 assert.equal(cashChangePreview(0,'0','50'),null);
 assert.equal(cashChangePreview(3101,'unknown','50'),null);
 assert.equal(cashPreviewCents('9999999.99'),null);
});
test('a missing hold proof withholds the estimate and earliest hold controls validity',()=>{
 assert.equal(cashReviewExpiry([]),null);
 assert.equal(cashReviewExpiry(['2026-12-12T00:01:00Z',undefined]),null);
 assert.equal(cashReviewExpiry(['2026-12-12T00:01:00Z','2026-12-12T00:00:59Z']),Date.parse('2026-12-12T00:00:59Z'));
});
