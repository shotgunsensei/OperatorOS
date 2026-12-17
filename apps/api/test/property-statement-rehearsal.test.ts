import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearsePropertyStatements } from './fixtures/property-statement-rehearsal.ts';

const debit=(account:string,cents:number)=>({account,side:'debit',cents});
const credit=(account:string,cents:number)=>({account,side:'credit',cents});
const journal=(id:string,fund:string,kind:string,...lines:ReturnType<typeof debit>[])=>({id,fund,kind,date:'2026-11-30',lines});
const fixture=()=>{
 const period='2026-11',chartId='chart-1';
 const raw=[
  journal('assess','operating','normal',debit('ar',5555),credit('fees',5555)),
  journal('service','operating','normal',debit('maintenance',1234),credit('ap',1234)),
  journal('correct','operating','adjustment',debit('ap',234),credit('maintenance',234)),
  journal('capital','operating','normal',debit('cash',2000),credit('fund-equity',2000)),
  journal('reserve-maint','reserve','normal',debit('maintenance',1001),credit('cash',1001)),
 ];
 return {mode:'synthetic-only',currency:'USD',period,cutoffOn:'2026-12-03',
  chart:{id:chartId,accounts:[
   {id:'cash',fund:'operating',class:'asset'},{id:'ar',fund:'operating',class:'asset'},
   {id:'ap',fund:'operating',class:'liability'},{id:'fund-equity',fund:'operating',class:'equity'},
   {id:'fees',fund:'operating',class:'income'},{id:'maintenance',fund:'operating',class:'expense'},
   {id:'cash',fund:'reserve',class:'asset'},{id:'fund-equity',fund:'reserve',class:'equity'},
   {id:'maintenance',fund:'reserve',class:'expense'},
  ]},opening:{chartId,priorPeriod:'2026-10',funds:[
   {fund:'operating',basis:'prior-closed-fixture',ref:'opening-1',
    lines:[debit('cash',100000),debit('ar',20000),credit('ap',30000),credit('fund-equity',90000)]},
   {fund:'reserve',basis:'prior-closed-fixture',ref:'opening-2',
    lines:[debit('cash',50000),credit('fund-equity',50000)]},
  ]},journals:raw.map((entry,i)=>({packetId:'packet-'+i,entry})),
  packetReviews:raw.map((entry,i)=>({id:'packet-'+i,period,chartId,preparedBy:'fictional-preparer',
    reviewedBy:'fictional-reviewer',reviewedOn:'2026-12-02',frozen:structuredClone(entry)}))};
};
const refuses=(change:(f:ReturnType<typeof fixture>)=>void,code:string)=>{
 const f=fixture();change(f);
 assert.deepEqual(rehearsePropertyStatements(f),{ok:false,code});
};
const both=(f:ReturnType<typeof fixture>,i:number,change:(j:ReturnType<typeof journal>)=>void)=>{
 change(f.journals[i].entry);change(f.packetReviews[i].frozen);
};
test('report ties both fund trial balances, net income, and equity without double counting',()=>{
 const input=fixture(),before=structuredClone(input),result=rehearsePropertyStatements(input);
 assert.ok(result.ok);
 assert.deepEqual(input,before,'rehearsal must not change the frozen source');
 const {operating,reserve}=result.funds;
 assert.deepEqual(operating.trialBalance.totals,{
  openingDebit:120000,openingCredit:120000,periodDebit:9023,periodCredit:9023,endingDebit:128555,endingCredit:128555});
 assert.deepEqual(operating.income,{incomeCents:5555,expenseCents:1000,netCents:4555});
 assert.deepEqual(operating.balanceSheet,{assetsCents:127555,liabilitiesCents:31000,
  priorFundBalanceCents:90000,equityMovementsCents:2000,equityBeforeResultCents:92000,
  currentResultCents:4555,endingFundBalanceCents:96555,varianceCents:0});
 assert.deepEqual(reserve.income,{incomeCents:0,expenseCents:1001,netCents:-1001});
 assert.equal(reserve.balanceSheet.assetsCents,48999);
 assert.equal(reserve.balanceSheet.endingFundBalanceCents,48999);
 assert.equal(reserve.trialBalance.totals.endingDebit,50000);
 assert.equal(reserve.trialBalance.totals.endingCredit,50000);
 assert.equal(result.mode,'synthetic-only');
});
test('requires explicit opening per fund; accepts explicit empty only without entries',()=>{
 refuses(f=>f.opening.funds.pop(),'opening_funds');
 refuses(f=>{f.opening.funds[1].basis='explicit-empty-fixture';},'opening_basis');
 const f=fixture();
 f.opening.funds[1].basis='explicit-empty-fixture';f.opening.funds[1].lines=[];
 f.journals.pop();f.packetReviews.pop();
 const report=rehearsePropertyStatements(f);
 assert.ok(report.ok);assert.equal(report.funds.reserve.balanceSheet.endingFundBalanceCents,0);
});
test('rejects cross-fund balancing, unclosed opening accounts, and unsupported opening basis',()=>{
 refuses(f=>{f.opening.funds[0].lines[0].cents++;f.opening.funds[1].lines[0].cents--;},'opening_unbalanced');
 refuses(f=>{f.opening.funds[0].lines[3].account='fees';},'opening_temporary_account');
 refuses(f=>{f.opening.funds[1].basis='inferred-from-evidence';},'opening_basis');
 refuses(f=>{f.opening.priorPeriod='2026-09';},'opening_period');
});
test('an exact separately reviewed packet is required; matching amounts alone are insufficient',()=>{
 refuses(f=>{f.packetReviews[0].reviewedBy=f.packetReviews[0].preparedBy;},'packet_independence');
 refuses(f=>{f.packetReviews[0].frozen.lines.reverse();},'packet_mismatch');
 refuses(f=>{f.packetReviews[0].frozen.lines[0].cents++;},'packet_mismatch');
 refuses(f=>{f.packetReviews[0].period='2026-10';},'packet_scope');
 refuses(f=>{f.packetReviews[0].chartId='stale-chart';},'packet_scope');
 refuses(f=>{f.packetReviews[0].reviewedOn='2026-12-04';},'packet_review_date');
 refuses(f=>{f.packetReviews.pop();},'packet_mismatch');
 refuses(f=>{f.journals.pop();},'packet_unused');
 refuses(f=>{f.journals.push(structuredClone(f.journals[0]));},'journal_duplicate');
});
test('refuses unclassified accounts, invalid cents, cross-fund lines and mixed months before rendering',()=>{
 refuses(f=>{f.chart.accounts[0].class='unknown';},'chart_class');
 refuses(f=>{f.chart.accounts.push(structuredClone(f.chart.accounts[0]));},'chart_duplicate');
 refuses(f=>both(f,4,j=>{j.lines[0].account='fees';}),'unknown_fund_account');
 refuses(f=>both(f,0,j=>{j.date='2026-12-01';}),'journal_period');
 refuses(f=>both(f,0,j=>{j.date='2026-11-31';}),'journal_period');
 refuses(f=>both(f,0,j=>{j.lines[0].cents=1.5;}),'invalid_line');
 refuses(f=>both(f,0,j=>{j.lines[0].cents=Number.MAX_SAFE_INTEGER;}),'invalid_line');
 refuses(f=>both(f,0,j=>{j.lines[0].cents++;}),'journal_unbalanced');
 refuses(f=>both(f,0,j=>{j.lines[0].account='fees';}),'account_duplicated_in_entry');
});
test('rejects explicit or disguised pre-close entries and non-disposable modes',()=>{
 refuses(f=>both(f,0,j=>{j.kind='close';}),'journal_kind');
 refuses(f=>both(f,0,j=>{j.lines[0].account='fund-equity';}),'journal_disguised_close');
 refuses(f=>{f.mode='live';},'unsupported_rehearsal');
 refuses(f=>{f.cutoffOn='2026-11-30';},'period_not_complete');
 assert.deepEqual(rehearsePropertyStatements(null),{ok:false,code:'invalid_rehearsal'});
});
