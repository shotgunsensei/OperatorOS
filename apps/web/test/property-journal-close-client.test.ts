import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptedReceipt,cents,commandDigest,markerKey,normalizeAdjustments,normalizeLines,normalizeOpening,parseMarker,parseReport,reviewedWorksheet,reviewedWorksheetCsv,type Pending,type PilotIdentity,type Report,type Scope} from '../src/components/industry/property-journal-close-client';

const tenant='00000000-0000-4000-8000-000000000001',request='00000000-0000-4000-8000-000000000002';
const scope:Scope={tenantId:tenant,fund:'reserve',period:'2026-12'};
const identity:PilotIdentity={tenantId:tenant,identityBinding:'opaque-pilot-identity',role:'preparer'};
const h=(x:string)=>x.repeat(64);
const report:Report={scope,chartVersion:3,policyDigest:h('a'),openingSourceDigest:h('b'),openingDigest:h('c'),openingReviewed:true,
 accounts:[{id:'bank',kind:'asset',bank:true,openingCents:10000,debitCents:0,creditCents:0,balanceCents:10000},
 {id:'equity',kind:'equity',bank:false,openingCents:-10000,debitCents:0,creditCents:0,balanceCents:-10000}],
 totals:{debits:10000,credits:10000},assets:10000,liabilities:0,equity:10000,movementIncome:0,movementExpense:0,netIncome:0,
 reviewedEntries:0,pendingEntries:0,entries:[],
 reconciliation:[{accountId:'bank',bookCents:10000,statementEndingCents:9800,adjustmentCents:200,statementDigest:h('d'),adjustments:[{sourceDigest:h('e'),cents:200}],state:'balanced',receiptId:request}],
 snapshotDigest:h('f'),closeProposal:null,closed:null,status:'ready-for-close-review',noPosting:true,noAccountingReplacement:true};
test('exact scope trial balance, source reconciliation and malformed response are verified before cockpit displays data',()=>{
 assert.deepEqual(parseReport(report,scope),report);
 assert.equal(parseReport(report,{...scope,fund:'operating'}),null);
 assert.equal(parseReport(report,{...scope,tenantId:'other'}),null);
 for(const item of [
  {...report,assets:10001},{...report,totals:{debits:10000,credits:9999}},
  {...report,accounts:[{...report.accounts[0],debitCents:1,balanceCents:10001},report.accounts[1]]},
  {...report,reconciliation:[{...report.reconciliation[0],adjustments:[{sourceDigest:h('e'),cents:201}]}]},
  {...report,reconciliation:[{...report.reconciliation[0],state:'stale'}]}, {...report,openingReviewed:false},
  {...report,closed:{id:request,snapshotDigest:h('a')},status:'sealed-preview'},
  {...report,noPosting:false},
  {...report,entries:[{id:request,digest:h('a'),sourceDigest:h('d'),reversesId:null,reviewed:false,lines:[null]}],pendingEntries:1}
 ])assert.equal(parseReport(item,scope),null);
});
test('opaque original-command markers and exact receipt do not expose values or authorize changed identities',async()=>{
 const command={type:'reconcile' as const,accountId:'bank',statementDigest:h('d'),statementEndingCents:9800,adjustments:[{sourceDigest:h('e'),cents:200}]};
 const digest=await commandDigest(command);
 const marker:Pending={requestId:request,commandDigest:digest,scope,identity};
 const raw=JSON.stringify(marker);assert.equal(raw.includes('9800'),false);assert.equal(raw.includes('statementDigest'),false);
 assert.deepEqual(parseMarker(raw,scope,identity),marker);
 assert.throws(()=>parseMarker(raw,{...scope,fund:'operating'},identity));
 assert.throws(()=>parseMarker(raw,scope,{...identity,identityBinding:'other'}));
 assert.throws(()=>parseMarker(raw,scope,{...identity,role:'reviewer'}));
 assert.notEqual(markerKey(scope),markerKey({...scope,period:'2026-11'}));
 assert.notEqual(digest,await commandDigest({...command,statementEndingCents:9801}));
 const response={receipt:{id:request,sequence:6,digest:h('f'),commandDigest:digest},report};
 assert.ok(acceptedReceipt(response,marker));
 assert.equal(acceptedReceipt({...response,receipt:{...response.receipt,commandDigest:h('a')}},marker),null);
 assert.equal(acceptedReceipt({...response,report:{...report,scope:{...scope,period:'2026-11'}}},marker),null);
});
test('chart and entry helpers maintain exact cents and unique accounts, and command digest is order-independent',async()=>{
 assert.equal(cents('0.10'),10);assert.equal(cents('-0.21',true),-21);assert.equal(cents('-0.21'),null);assert.equal(cents('1.001'),null);
 assert.equal(cents('10000000.00'),null);assert.equal(cents('1e3'),null);
 const accounts=report.accounts.map(({id,kind,bank,openingCents})=>({id,kind,bank,openingCents}));
 assert.ok(normalizeOpening(accounts));assert.equal(normalizeOpening([accounts[0],accounts[0]]),null);
 const lines=[{accountId:'bank',side:'debit' as const,cents:100},{accountId:'equity',side:'credit' as const,cents:100}];
 assert.ok(normalizeLines(lines,report.accounts));assert.equal(normalizeLines([{...lines[0],cents:101},lines[1]],report.accounts),null);
 assert.equal(normalizeAdjustments([{sourceDigest:h('d'),cents:1}],h('d')),null);
 assert.equal(await commandDigest({type:'entry',sourceDigest:h('b'),lines}),await commandDigest({type:'entry',sourceDigest:h('b'),lines:[...lines].reverse()}));
});

test('reviewed pre-close worksheet uses exact scoped columns and withholds unapplied review',()=>{
 const sheet=reviewedWorksheet(report,scope);assert.ok(sheet);
 assert.deepEqual(sheet.totals,{openingDebitCents:10000,openingCreditCents:10000,movementDebitCents:0,movementCreditCents:0,endingDebitCents:10000,endingCreditCents:10000});
 assert.equal(sheet.reconciliationCurrent,1);assert.equal(sheet.entries.length,0);
 assert.equal(reviewedWorksheet(report,{...scope,fund:'operating'}),null);
 const pending={...report,pendingEntries:1,snapshotDigest:null,status:'incomplete-preview',
  entries:[{id:request,digest:h('a'),sourceDigest:h('d'),reversesId:null,reviewed:false,lines:[
   {accountId:'bank',side:'debit',cents:1},{accountId:'equity',side:'credit',cents:1}]}]};
 assert.ok(parseReport(pending,scope));assert.equal(reviewedWorksheet(pending,scope),null);
 const csv=reviewedWorksheetCsv(sheet);
 assert.ok(csv.includes('"bank","asset",10000,0,0,0,10000,0'));
 assert.ok(csv.includes('Reviewed draft worksheet only'));
 assert.ok(!csv.includes('exactReadKey'));
});
