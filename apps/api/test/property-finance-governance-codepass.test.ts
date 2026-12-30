import assert from 'node:assert/strict';
import test from 'node:test';
import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';
import {applyFinanceEvent,replayFinance,financeReport,financeDigest,financeCarryForward,type FinanceEvent,type FinanceCommand,type FinanceSource,type Scope} from '../src/lib/industry/property-finance-core.js';
import {propertyFinanceLedger} from '../src/lib/industry/property-finance-ledger.js';
import {propertyFinanceSetup} from '../src/lib/industry/property-finance-setup.js';
import {propertyPrivateEvidence} from '../src/lib/industry/property-private-evidence.js';
import {propertyGovernanceReview} from '../src/lib/industry/property-governance-review.js';
import {mountPropertyFinanceLedgerIfEnabled} from '../src/lib/industry/property-finance-ledger-integration.js';
import {mountPropertyFinanceSetupIfEnabled} from '../src/routes/property-finance-setup-routes.js';
import {mountPropertyPrivateEvidenceIfEnabled} from '../src/routes/property-private-evidence-routes.js';
import {mountPropertyGovernanceReviewIfEnabled} from '../src/routes/property-governance-review-routes.js';

const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const scope:Scope={tenantId:id(900),fund:'operating',period:'2026-12'};
const prep=id(901),reviewer=id(902);
const account=(id:string,kind:'asset'|'liability'|'equity'|'income'|'expense',bank=false,openingCents=0)=>({id,kind,bank,openingCents});
const open:FinanceCommand={type:'open',chart:{
 policyRef:'REF-BOARD-POLICY',policyDigest:financeDigest('synthetic approved policy'),chartVersion:1,openingSourceDigest:financeDigest('synthetic opening statement'),
 graceDays:7,allowPaymentPlans:true,allowWaivers:true,accounts:[
 account('BANK','asset',true,10000),account('AR','asset'),account('UNDEPOSITED','asset'),account('AP','liability'),
 account('EQUITY','equity',false,-10000),account('ASSESSMENT','income'),account('VENDOR','expense'),account('WAIVER','expense')],
 receivableAccount:'AR',undepositedAccount:'UNDEPOSITED',assessmentIncomeAccount:'ASSESSMENT',payableAccount:'AP',vendorExpenseAccount:'VENDOR',waiverExpenseAccount:'WAIVER',retainedEarningsAccount:'EQUITY',
 openingLots:[],openingBills:[]}};
const event=(n:number,command:FinanceCommand,role:FinanceEvent['role']='preparer',actor=role==='preparer'?prep:reviewer,source:FinanceSource=null):FinanceEvent=>({id:id(n),actor,role,command,source});

test('HOA final finance contract: independent exact-cent posting, source-scoped replay, bank review and sealed close',()=>{
 const opening=event(1,open),events:FinanceEvent[]=[opening];
 let state=replayFinance(scope,events);assert.ok(state);
 const advance=(e:FinanceEvent)=>{const next=applyFinanceEvent(scope,state,e);assert.ok(next,e.command.type);events.push(e);state=next;return next;};
 const refuse=(e:FinanceEvent)=>assert.equal(applyFinanceEvent(scope,state,e),null,e.command.type);
 const openingDigest=state.openingDigest;
 refuse(event(2,{type:'review-open',openingDigest},'reviewer',prep));
 refuse(event(2,{type:'review-open',openingDigest:financeDigest('tampered')},'reviewer'));
 const reviewed=advance(event(2,{type:'review-open',openingDigest},'reviewer'));
 assert.equal(reviewed.openingReviewer,reviewer);
 const source={effectiveOn:'2026-12-02',reviewDigest:financeDigest('approved assessment'),sourceKey:'assessment:'+id(50),
  units:[{unitId:id(51),ownerReceiptId:id(53)},{unitId:id(52),ownerReceiptId:id(54)}],centsPerUnit:1001};
 const assessment:FinanceCommand={type:'assessment',reviewId:id(50),reviewDigest:source.reviewDigest,installments:[{dueOn:'2026-12-15',cents:501},{dueOn:'2026-12-30',cents:500}]};
 refuse(event(3,assessment));
 const proposed=advance(event(3,assessment,'preparer',prep,source)),entry=proposed.entries[0];
 const pendingReport=financeReport(scope,proposed,'2026-12-20');
 assert.ok('receivableCents'in pendingReport);
 assert.equal(pendingReport.receivableCents,0);
 refuse(event(4,{type:'review-entry',entryId:entry.id,entryDigest:entry.digest},'reviewer',prep));
 refuse(event(4,{type:'review-entry',entryId:entry.id,entryDigest:financeDigest('tampered')},'reviewer'));
 const posted=advance(event(4,{type:'review-entry',entryId:entry.id,entryDigest:entry.digest},'reviewer'));
 const postedReport=financeReport(scope,posted,'2026-12-20');assert.ok('receivableCents'in postedReport);
 assert.equal(postedReport.receivableCents,2002);assert.equal(postedReport.incomeCents,2002);
 assert.equal(postedReport.trialDebitCents,postedReport.trialCreditCents);
 assert.equal(postedReport.coherent,true);
 refuse(event(5,assessment,'preparer',prep,source));
 const lot=entry.addLots[0].id;
 refuse(event(5,{type:'receipt',method:'cash',reference:'REF-TOO-MUCH',recordedOn:'2026-12-20',allocations:[{lotId:lot,cents:502}]}));
 refuse(event(5,{type:'adjustment',recordedOn:'2026-12-20',reference:'REF-BAD-ADJUST',reason:'Synthetic invalid adjustment',
  lines:[{accountId:'BANK',side:'debit',cents:2},{accountId:'VENDOR',side:'credit',cents:1}]}));
 refuse(event(5,{type:'adjustment',recordedOn:'2026-12-20',reference:'REF-DECIMAL',reason:'Synthetic fractional amount',
  lines:[{accountId:'BANK',side:'debit',cents:1.5},{accountId:'VENDOR',side:'credit',cents:1.5}]}));
 const receipt=advance(event(5,{type:'receipt',method:'cash',reference:'REF-PARTIAL-CASH',recordedOn:'2026-12-20',allocations:[{lotId:lot,cents:201}]})).entries[1];
 const after=advance(event(6,{type:'review-entry',entryId:receipt.id,entryDigest:receipt.digest},'reviewer'));
 const report=financeReport(scope,after,'2026-12-29');assert.ok('accounts'in report);
 assert.equal(report.receivableCents,1801);assert.equal(report.accounts.find(a=>a.id==='UNDEPOSITED')?.balanceCents,201);
 assert.equal(report.accounts.find(a=>a.id==='BANK')?.balanceCents,10000);assert.equal(report.lots.find(l=>l.id===lot)?.balanceCents,300);
 assert.equal(report.trialDebitCents,report.trialCreditCents);assert.equal(report.coherent,true);
 // Cash is deliberately undeposited: no invented bank settlement or movement.
 const bank=advance(event(7,{type:'bank-import',accountId:'BANK',statementRef:'REF-DEC-STATEMENT',openingCents:10000,endingCents:10000,rows:[]}));
 const statement=financeReport(scope,bank,'2026-12-31');assert.ok('currentBankStatements'in statement);assert.equal(statement.currentBankStatements[0].complete,true);
 refuse(event(8,{type:'review-bank',importId:id(7),statementDigest:statement.currentBankStatements[0].digest},'reviewer',prep));
 const matched=advance(event(8,{type:'review-bank',importId:id(7),statementDigest:statement.currentBankStatements[0].digest},'reviewer'));
 const close=financeReport(scope,matched,'2026-12-31');assert.ok('closeSnapshot'in close);assert.ok(close.closeSnapshot);
 advance(event(9,{type:'prepare-close',snapshotDigest:close.closeSnapshot}));
 refuse(event(10,{type:'review-close',proposalId:id(9),snapshotDigest:close.closeSnapshot},'reviewer',prep));
 const closed=advance(event(10,{type:'review-close',proposalId:id(9),snapshotDigest:close.closeSnapshot},'reviewer'));
 assert.equal(closed.closed?.snapshotDigest,close.closeSnapshot);
 assert.deepEqual(replayFinance(scope,events),closed);
 assert.equal(replayFinance({...scope,fund:'reserve'},events),null);
 assert.equal(replayFinance({...scope,tenantId:id(999)},events),null);
 assert.equal(replayFinance(scope,[...events,events[0]]),null);
 const tampered=events.map(e=>e.id===id(4)?{...e,command:{type:'review-entry',entryId:entry.id,entryDigest:financeDigest('different entry')}}:e);
 assert.equal(replayFinance(scope,tampered as FinanceEvent[]),null);
 const carry=financeCarryForward(scope,closed);assert.ok(carry);assert.equal(carry.sourceDigest,close.closeSnapshot);
 assert.equal(carry.chart.accounts.find(a=>a.id==='EQUITY')?.openingCents,-12002);
 assert.equal(carry.chart.openingLots.reduce((n,l)=>n+l.cents,0),1801);
});

test('HOA final private/governance boundaries: default-off mount and no workflow/file query without current exact membership',async()=>{
 // No app registrations, database calls or actual scanner/provider activity may occur while defaults are off.
 const never=new Proxy({}, {get(){throw Error('Disabled mount touched Fastify');}}) as FastifyInstance;
 const flags=['OPERATOROS_HOA_FINANCE_SETUP_ENABLED','OPERATOROS_HOA_PRIVATE_EVIDENCE_ENABLED','OPERATOROS_HOA_GOVERNANCE_REVIEW_ENABLED'] as const;
 const prior=flags.map(k=>process.env[k]);
 try{
  for(const flag of flags)delete process.env[flag];
  assert.equal(await mountPropertyFinanceLedgerIfEnabled(never,{}),'disabled');
  assert.equal(await mountPropertyFinanceSetupIfEnabled(never),false);
  assert.equal(await mountPropertyPrivateEvidenceIfEnabled(never),false);
  assert.equal(await mountPropertyGovernanceReviewIfEnabled(never),false);
 }finally{flags.forEach((flag,i)=>{if(prior[i]===undefined)delete process.env[flag];else process.env[flag]=prior[i];});}
 const statements:{sql:string;params:unknown[]}[]=[];
 // Explicitly absent membership/grants: any query beyond auth or transaction control fails the test.
 const client={async query(sql:string,params:unknown[]=[]){
  statements.push({sql,params});
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.includes('pg_advisory_xact_lock')||sql.includes('hoa_case_portal_principals')&&!sql.includes('hoa_governance_review.')||sql.includes('FROM tenant_users m')&&!sql.includes('hoa_finance_ledger.grants')||sql.includes('FROM hoa_finance_ledger.grants g'))return {rows:[]};
  throw Error('Denied actor reached business data query: '+sql);
 },release(){}};
 const pool={connect:async()=>client} as unknown as Pick<Pool,'connect'>;
 const actor={tenantId:scope.tenantId,userId:prep,manager:true};
 const noGrant=await propertyFinanceLedger(pool).access(actor);assert.deepEqual(noGrant,{enabled:false,grants:[]});
 const denied=(e:unknown)=>!!e&&typeof e==='object'&&'code'in e&&e.code==='HOA_MANAGER_REQUIRED';
 await assert.rejects(propertyFinanceSetup(pool).overview(actor),denied);
 await assert.rejects(propertyPrivateEvidence(pool).download(actor,'repair_photo',id(30),id(31)),denied);
 await assert.rejects(propertyPrivateEvidence(pool).download(actor,'records_document',id(30),id(31)),denied);
 await assert.rejects(propertyGovernanceReview(pool).overview(actor,'hearing',id(30)),denied);
 await assert.rejects(propertyGovernanceReview(pool).overview({...actor,manager:false},'term',id(30)),denied);
 assert.equal(statements.some(x=>x.sql.includes('FROM hoa_private_evidence.files')||x.sql.includes('FROM hoa_governance_review.records')||x.sql.includes('FROM hoa_finance_ledger.events')),false);
 for(const stmt of statements.filter(x=>x.sql.includes('WHERE')&&x.params.length&&x.params[0]===scope.tenantId))assert.equal(stmt.params.includes(prep),true);
});
