import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previewSyntheticHoaJournal} from './fixtures/hoa-journal-import-preview.mjs';
import {reviewFixtureJournal} from './fixtures/hoa-journal-review.mjs';
const cfg={fixtureOnly:true,period:'2026-06',approvers:['FIX-OPERATOR','FIX-REVIEWER']};
const header='period,entry_ref,source_ref,actor,fund,account,side,cents,line';
const operating=[
 '2026-06,FIX-ENTRY-A,FIX-SOURCE-A,FIX-OPERATOR,operating,operating-cash,debit,10001,1',
 '2026-06,FIX-ENTRY-A,FIX-SOURCE-A,FIX-OPERATOR,operating,operating-income,credit,10001,2'];
const reserve=[
 '2026-06,FIX-ENTRY-B,FIX-SOURCE-B,FIX-OPERATOR,reserve,reserve-cash,debit,503,1',
 '2026-06,FIX-ENTRY-B,FIX-SOURCE-B,FIX-OPERATOR,reserve,reserve-contribution,credit,503,2'];
const csv=(rows,sep='\n')=>[header,...rows].join(sep)+sep;
test('Deterministic preview materializes no reviewed balance and separates exact per-fund cents',()=>{
 const raw=[...operating,...reserve],preview=previewSyntheticHoaJournal(cfg,csv(raw));
 assert.deepEqual(preview,previewSyntheticHoaJournal(cfg,csv([...raw].reverse(),'\r\n')));
 assert.deepEqual(preview.proposedFundTotals,[{fund:'operating',debitCents:10001,creditCents:10001},{fund:'reserve',debitCents:503,creditCents:503}]);
 assert.deepEqual(preview.reviewedTrialUnchangedByImport.map(row=>[row.debitCents,row.creditCents]),[[0,0],[0,0]]);
 assert.equal(preview.approval,'not recorded');
 assert.equal(preview.posting,'not available');
 assert.equal(preview.sourceAuthority,'unverified');
 assert.throws(()=>{preview.events[0].lines[0].cents=42;},TypeError);
 for(const event of preview.events)assert.equal(event.type,'propose');
 const witnessed=reviewFixtureJournal(cfg,[...preview.events,{type:'approve',entry:'FIX-ENTRY-A',reviewRef:'FIX-REVIEW-A',
   actor:'FIX-REVIEWER',expected:preview.proposalHashes[0].expected}]);
 assert.equal(witnessed.trials[0].debitCents,10001);
 assert.equal(witnessed.trials[1].debitCents,0);
});
test('Malformed, duplicated, out-of-scope and unbalanced evidence never yields a partial preview',()=>{
 const reject=(rows,re)=>assert.throws(()=>previewSyntheticHoaJournal(cfg,csv(rows)),re);
 reject([operating[0],operating[1].replace('10001','10000')],/balance/);
 reject([operating[0],operating[1].replace('operating-income','reserve-contribution')],/not allowed/);
 reject([operating[0],operating[1].replace('operating-income','operating-cash')],/Duplicate line ordinal or account/);
 reject([operating[0],operating[1].replace(/,2$/,',1')],/Duplicate line ordinal or account/);
 reject([operating[0],operating[1].replace(/,2$/,',3')],/contiguous/);
 reject([...operating,...reserve.map(line=>line.replace('FIX-SOURCE-B','FIX-SOURCE-A'))],/Duplicate synthetic source/);
 reject([operating[0],operating[1].replace('10001','1.01')],/strict unquoted/);
 reject([operating[0],operating[1].replace('2026-06','2026-05')],/Invalid fixture line fields/);
 assert.throws(()=>previewSyntheticHoaJournal({...cfg,fixtureOnly:false},csv(operating)),/Synthetic/);
 const existing=previewSyntheticHoaJournal(cfg,csv(operating));
 assert.throws(()=>previewSyntheticHoaJournal(cfg,csv(operating),existing.events),/duplicate synthetic reference/);
});
test('Fingerprint binds the existing reviewed trail and never turns a previously reviewed fund into a new proposed balance',()=>{
 const prior=previewSyntheticHoaJournal(cfg,csv(operating));
 const approved=[...prior.events,{type:'approve',entry:'FIX-ENTRY-A',reviewRef:'FIX-REVIEW-A',actor:'FIX-REVIEWER',expected:prior.proposalHashes[0].expected}];
 const withPrior=previewSyntheticHoaJournal(cfg,csv(reserve),approved);
 assert.notEqual(withPrior.fingerprint,previewSyntheticHoaJournal(cfg,csv(reserve)).fingerprint);
 assert.equal(withPrior.reviewedTrialUnchangedByImport[0].debitCents,10001);
 assert.equal(withPrior.reviewedTrialUnchangedByImport[1].debitCents,0);
 assert.equal(withPrior.proposedFundTotals[0].debitCents,0);
 assert.equal(withPrior.proposedFundTotals[1].debitCents,503);
});
