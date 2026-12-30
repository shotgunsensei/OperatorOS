import {test} from 'node:test';
import assert from 'node:assert/strict';
import {quoteRevisionTotals,matchesQuoteRevision} from '../src/components/module-shells/tradeflow-quote-revision';
test('reviewed quote revision uses exact native integer cents and verifies draft save',()=>{
 const items=[{description:'Labor',quantity:'2',unitPrice:'12.50'},{description:'Parts',quantity:'1',unitPrice:'4.50'}];
 const totals=quoteRevisionTotals(items,'5','1.50');assert.ok(totals);assert.equal(totals.subtotalCents,2950);assert.equal(totals.taxCents,148);assert.equal(totals.totalCents,2948);
 assert.equal(quoteRevisionTotals(items,'5.001','0'),null);assert.equal(quoteRevisionTotals(items,'5','100'),null);assert.equal(quoteRevisionTotals([{...items[0],unitPrice:'1.001'}],'0','0'),null);
 const original={id:'quote',number:1,status:'draft',version:2,customerId:'customer',jobId:'job',notes:null,expiresAt:null,...totals};
 const input={customerId:'customer',jobId:'job',lineItems:totals.lineItems,taxRateBps:500,discountCents:150};
 const saved={...original,tenantId:'shop',version:3};
 assert.equal(matchesQuoteRevision(saved,original,'shop',input),true);assert.equal(matchesQuoteRevision({...saved,totalCents:2949},original,'shop',input),false);assert.equal(matchesQuoteRevision({...saved,status:'sent'},original,'shop',input),false);assert.equal(matchesQuoteRevision({...saved,tenantId:'another'},original,'shop',input),false);
});
