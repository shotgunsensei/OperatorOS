import {createHash} from 'node:crypto';
import {z} from 'zod';

export const financeFund=z.enum(['operating','reserve']);
export const financePeriod=z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
export const financeId=z.string().uuid().transform(s=>s.toLowerCase());
export const financeSeal=z.string().regex(/^[a-f0-9]{64}$/);
export const financeDate=z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(d=>{
 const t=new Date(d+'T00:00:00Z');return Number.isFinite(+t)&&t.toISOString().slice(0,10)===d;
});
const cap=100_000_000;
const money=z.number().int().min(1).max(cap);
const signed=z.number().int().min(-cap).max(cap);
const accountId=z.string().regex(/^[A-Z0-9][A-Z0-9_.-]{0,29}$/);
const opaqueRef=z.string().regex(/^REF-[A-Z0-9][A-Z0-9_.-]{3,55}$/);
const note=z.string().trim().min(8).max(200);
const kind=z.enum(['asset','liability','equity','income','expense']);
const account=z.object({id:accountId,kind,openingCents:signed,bank:z.boolean()}).strict();
const line=z.object({accountId,side:z.enum(['debit','credit']),cents:money}).strict();
const due=z.object({dueOn:financeDate,cents:money}).strict();
const lot=z.object({id:z.string().min(4).max(160),unitId:financeId,ownerReceiptId:financeId,dueOn:financeDate,cents:money}).strict();
const target=z.object({lotId:z.string().min(4).max(160),cents:money}).strict();
const openingBill=z.object({id:financeId,reference:opaqueRef,cents:money}).strict();
const targets=z.array(target).min(1).max(100).refine(rows=>new Set(rows.map(r=>r.lotId)).size===rows.length);
export const financeChart=z.object({
 policyRef:opaqueRef,policyDigest:financeSeal,chartVersion:z.number().int().positive(),
 openingSourceDigest:financeSeal,graceDays:z.number().int().min(0).max(365),
 allowPaymentPlans:z.boolean(),allowWaivers:z.boolean(),
 accounts:z.array(account).min(6).max(80),
 receivableAccount:accountId,undepositedAccount:accountId,assessmentIncomeAccount:accountId,
 payableAccount:accountId,vendorExpenseAccount:accountId,waiverExpenseAccount:accountId,retainedEarningsAccount:accountId,
 openingLots:z.array(lot).max(1200),openingBills:z.array(openingBill).max(500)
}).strict();
const bankRow=z.object({date:financeDate,reference:opaqueRef,cents:signed.refine(n=>n!==0)}).strict();
const bankImport=z.object({type:z.literal('bank-import'),accountId,statementRef:opaqueRef,openingCents:signed,endingCents:signed,
 rows:z.array(bankRow).max(500)}).strict();
export const financeCommand=z.discriminatedUnion('type',[
 z.object({type:z.literal('open'),chart:financeChart}).strict(),
 z.object({type:z.literal('review-open'),openingDigest:financeSeal}).strict(),
 z.object({type:z.literal('assessment'),reviewId:financeId,reviewDigest:financeSeal,installments:z.array(due).min(1).max(12)}).strict(),
 z.object({type:z.literal('receipt'),recordedOn:financeDate,method:z.enum(['cash','check']),reference:opaqueRef,allocations:targets}).strict(),
 z.object({type:z.literal('waiver'),recordedOn:financeDate,reference:opaqueRef,reason:note,allocations:targets}).strict(),
 z.object({type:z.literal('adjustment'),recordedOn:financeDate,reference:opaqueRef,reason:note,lines:z.array(line).min(2).max(12)}).strict(),
 z.object({type:z.literal('vendor-bill'),evidenceId:financeId,allocationDigest:financeSeal,recordedOn:financeDate}).strict(),
 z.object({type:z.literal('vendor-paid-observation'),recordedOn:financeDate,reference:opaqueRef,billId:financeId,cents:money,bankAccount:accountId}).strict(),
 z.object({type:z.literal('reverse'),recordedOn:financeDate,reference:opaqueRef,entryId:financeId,entryDigest:financeSeal,reason:note}).strict(),
 z.object({type:z.literal('review-entry'),entryId:financeId,entryDigest:financeSeal}).strict(),
 z.object({type:z.literal('reject-entry'),entryId:financeId,entryDigest:financeSeal,reason:note}).strict(),
 z.object({type:z.literal('plan'),lotId:z.string().min(4).max(160),reference:opaqueRef,due:z.array(due).min(1).max(12)}).strict(),
 z.object({type:z.literal('review-plan'),planId:financeId,planDigest:financeSeal}).strict(),
 z.object({type:z.literal('reject-plan'),planId:financeId,planDigest:financeSeal,reason:note}).strict(),
 bankImport,
 z.object({type:z.literal('replace-bank-import'),importId:financeId,priorDigest:financeSeal,statement:bankImport}).strict(),
 z.object({type:z.literal('bank-match'),importId:financeId,rowReference:opaqueRef,entryId:financeId,entryDigest:financeSeal}).strict(),
 z.object({type:z.literal('review-bank'),importId:financeId,statementDigest:financeSeal}).strict(),
 z.object({type:z.literal('prepare-close'),snapshotDigest:financeSeal}).strict(),
 z.object({type:z.literal('review-close'),proposalId:financeId,snapshotDigest:financeSeal}).strict(),
]);
export type FinanceCommand=z.infer<typeof financeCommand>;
export type Scope={tenantId:string;fund:z.infer<typeof financeFund>;period:string};
export type FinanceRole='preparer'|'reviewer';
type Line=z.infer<typeof line>;
type Lot=z.infer<typeof lot>;
type Chart=z.infer<typeof financeChart>;
type BankImport=z.infer<typeof bankImport>;
export type AssessmentSource={effectiveOn:string;reviewDigest:string;sourceKey:string;units:{unitId:string;ownerReceiptId:string}[];centsPerUnit:number};
export type VendorSource={amountCents:number;sourceDigest:string;sourceKey:string};
export type FinanceSource=AssessmentSource|VendorSource|null;
export type FinanceEvent={id:string;actor:string;role:FinanceRole;command:FinanceCommand;source:FinanceSource};
type Entry={
 id:string;actor:string;recordedOn:string;reference:string;kind:'assessment'|'receipt'|'waiver'|'adjustment'|'vendor-bill'|'vendor-paid-observation'|'reversal';
 lines:Line[];addLots:Lot[];allocations:{lotId:string;cents:number}[];billId:string|null;billCents:number;
 reversesId:string|null;sourceKey:string;digest:string;reviewedBy:string|null;rejectedBy:string|null;rejectionReason:string|null;
};
type Plan={id:string;actor:string;lotId:string;reference:string;due:{dueOn:string;cents:number}[];atBalance:number;digest:string;reviewedBy:string|null;rejectedBy:string|null;rejectionReason:string|null};
type Statement={id:string;actor:string;data:BankImport;matches:Record<string,string>;matchActors:Record<string,string>;digest:string;reviewedBy:string|null};
type State={chart:Chart;openingActor:string;openingDigest:string;openingReviewer:string|null;
 entries:Entry[];plans:Plan[];statements:Statement[];closeProposal:{id:string;actor:string;snapshotDigest:string}|null;closed:{id:string;actor:string;snapshotDigest:string}|null};
const canonical=(x:unknown):string=>{
 if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
 if(x!==null&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical((x as Record<string,unknown>)[k])).join(',')+'}';
 const v=JSON.stringify(x);if(v===undefined)throw Error('Unsupported ledger value');return v;
};
export const financeDigest=(x:unknown)=>createHash('sha256').update(canonical(x)).digest('hex');
const add=(values:number[])=>values.reduce((a,b)=>a+b,0);
const inPeriod=(scope:Scope,date:string)=>date.slice(0,7)===scope.period;
const maxLedger=2000;
const isCurrent=(e:Entry)=>!!e.reviewedBy;
const isPending=(e:Entry)=>!e.reviewedBy&&!e.rejectedBy;
const side=(s:Scope)=>[s.tenantId,s.fund,s.period];
const pair=(a:string,b:string,cents:number):Line[]=>[{accountId:a,side:'debit',cents},{accountId:b,side:'credit',cents}];
function validChart(c:Chart){
 const ids=[c.receivableAccount,c.undepositedAccount,c.assessmentIncomeAccount,c.payableAccount,c.vendorExpenseAccount,c.waiverExpenseAccount,c.retainedEarningsAccount];
 const map=new Map(c.accounts.map(a=>[a.id,a]));if(map.size!==c.accounts.length||new Set(ids).size!==ids.length||ids.some(id=>!map.has(id)))return false;
 if(map.get(c.receivableAccount)?.kind!=='asset'||map.get(c.receivableAccount)?.bank||
 map.get(c.undepositedAccount)?.kind!=='asset'||map.get(c.undepositedAccount)?.bank||
 map.get(c.assessmentIncomeAccount)?.kind!=='income'||map.get(c.payableAccount)?.kind!=='liability'||
 map.get(c.vendorExpenseAccount)?.kind!=='expense'||map.get(c.waiverExpenseAccount)?.kind!=='expense'||map.get(c.retainedEarningsAccount)?.kind!=='equity'||
 !c.accounts.some(a=>a.bank)||c.accounts.some(a=>a.bank&&a.kind!=='asset'||['income','expense'].includes(a.kind)&&a.openingCents!==0)||
 add(c.accounts.map(a=>a.openingCents))!==0||
 new Set(c.openingLots.map(l=>l.id)).size!==c.openingLots.length||
 add(c.openingLots.map(l=>l.cents))!==map.get(c.receivableAccount)?.openingCents)return false;
 return new Set(c.openingBills.map(b=>b.id)).size===c.openingBills.length&&add(c.openingBills.map(b=>b.cents))===-(map.get(c.payableAccount)?.openingCents??NaN);
}
function balanced(lines:Line[],c:Chart){
 return lines.length>=2&&lines.length<=12&&new Set(lines.map(l=>l.accountId)).size===lines.length&&
  lines.every(l=>c.accounts.some(a=>a.id===l.accountId)&&Number.isSafeInteger(l.cents)&&l.cents>0&&l.cents<=cap)&&
  add(lines.filter(l=>l.side==='debit').map(l=>l.cents))===add(lines.filter(l=>l.side==='credit').map(l=>l.cents))&&
  add(lines.filter(l=>l.side==='debit').map(l=>l.cents))<=cap;
}
function lotBalances(state:State){
 const lots=new Map(state.chart.openingLots.map(l=>[l.id,{...l,balanceCents:l.cents}]));
 for(const e of state.entries.filter(isCurrent)){
  for(const l of e.addLots){if(lots.has(l.id))throw Error('Duplicated internal receivable');lots.set(l.id,{...l,balanceCents:l.cents});}
  if(e.reversesId){const old=state.entries.find(x=>x.id===e.reversesId);if(old?.addLots.length)for(const l of old.addLots){const found=lots.get(l.id);if(!found)throw Error('Missing reversed lot');found.balanceCents-=l.cents;}}
  for(const a of e.allocations){const l=lots.get(a.lotId);if(!l)throw Error('Missing receivable allocation');l.balanceCents-=a.cents;}
 }
 return [...lots.values()].sort((a,b)=>a.dueOn.localeCompare(b.dueOn)||a.id.localeCompare(b.id));
}
function vendorBalances(state:State){
 const bills=new Map(state.chart.openingBills.map(b=>[b.id,{id:b.id,reference:b.reference,balanceCents:b.cents}]));
 for(const e of state.entries.filter(isCurrent)){
  if(e.kind==='vendor-bill')bills.set(e.id,{id:e.id,reference:e.reference,balanceCents:e.billCents});
  else if(e.billId){const b=bills.get(e.billId);if(!b)throw Error('Missing payable allocation');b.balanceCents-=e.billCents;}
 }
 return [...bills.values()];
}
function ledger(scope:Scope,state:State){
 const posted=state.entries.filter(isCurrent);
 const accounts=state.chart.accounts.map(a=>{
  const debitCents=add(posted.flatMap(e=>e.lines.filter(l=>l.accountId===a.id&&l.side==='debit').map(l=>l.cents)));
  const creditCents=add(posted.flatMap(e=>e.lines.filter(l=>l.accountId===a.id&&l.side==='credit').map(l=>l.cents)));
  return {...a,debitCents,creditCents,balanceCents:a.openingCents+debitCents-creditCents};
 });
 const total=(k:z.infer<typeof kind>)=>add(accounts.filter(a=>a.kind===k).map(a=>a.balanceCents));
 const lots=lotBalances(state),bills=vendorBalances(state);
 const trialDebitCents=add(accounts.map(a=>Math.max(a.balanceCents,0))),trialCreditCents=add(accounts.map(a=>Math.max(-a.balanceCents,0)));
 const receivableCents=add(lots.map(l=>l.balanceCents)),payableCents=add(bills.map(b=>b.balanceCents));
 const coherent=trialDebitCents===trialCreditCents&&receivableCents===accounts.find(a=>a.id===state.chart.receivableAccount)?.balanceCents&&
  payableCents===-(accounts.find(a=>a.id===state.chart.payableAccount)?.balanceCents??NaN)&&lots.every(l=>l.balanceCents>=0)&&bills.every(b=>b.balanceCents>=0);
 return {scope,accounts,lots,bills,trialDebitCents,trialCreditCents,assetCents:total('asset'),liabilityCents:-total('liability'),
 equityCents:-total('equity'),incomeCents:-total('income'),expenseCents:total('expense'),netIncomeCents:-total('income')-total('expense'),receivableCents,payableCents,coherent};
}
const bankMovement=(state:State,account:string)=>state.entries.filter(isCurrent).flatMap(e=>e.lines.filter(l=>l.accountId===account).map(l=>({entryId:e.id,entryDigest:e.digest,date:e.recordedOn,cents:l.side==='debit'?l.cents:-l.cents})));
function bankState(scope:Scope,state:State,s:Statement){
 const movement=bankMovement(state,s.data.accountId),account=ledger(scope,state).accounts.find(a=>a.id===s.data.accountId&&a.bank);
 const used=Object.values(s.matches);
 const complete=s.data.rows.every(r=>movement.some(m=>m.entryId===s.matches[r.reference]&&m.date===r.date&&m.cents===r.cents))&&
  used.length===s.data.rows.length&&new Set(used).size===used.length&&movement.length===used.length&&
  account?.openingCents===s.data.openingCents&&account.balanceCents===s.data.endingCents;
 return {id:s.id,accountId:s.data.accountId,statementRef:s.data.statementRef,digest:financeDigest([s.digest,s.matches,s.matchActors,movement]),
  complete,reviewed:!!s.reviewedBy,rows:s.data.rows.map(r=>({...r,matchedEntryId:s.matches[r.reference]??null})),unmatchedEntries:movement.filter(m=>!used.includes(m.entryId))};
}
function snapshot(scope:Scope,s:State){
 const report=ledger(scope,s),banks=s.chart.accounts.filter(a=>a.bank).map(a=>s.statements.find(st=>st.data.accountId===a.id));
 const complete=s.openingReviewer&&!s.entries.some(isPending)&&s.plans.every(p=>p.reviewedBy||p.rejectedBy)&&report.coherent&&
  banks.every(b=>b&&b.reviewedBy&&bankState(scope,s,b).complete)&&
  report.assetCents===report.liabilityCents+report.equityCents+report.netIncomeCents;
 return complete?financeDigest([side(scope),s.openingDigest,report,s.entries.map(e=>[e.id,e.digest,e.reviewedBy]),s.plans,
  banks.map(b=>b&&bankState(scope,s,b))]):null;
}
export function financeReport(scope:Scope,s:State|null,asOf:string){
 if(!s)return {scope,state:'unopened' as const};
 const report=ledger(scope,s);
 const grace=s.chart.graceDays*86_400_000;
 const aging=report.lots.filter(l=>l.balanceCents>0).map(l=>({
  ...l,daysSinceDue:Math.max(0,Math.floor((Date.parse(asOf+'T00:00:00Z')-Date.parse(l.dueOn+'T00:00:00Z'))/86_400_000)),
  beyondGrace:Date.parse(asOf+'T00:00:00Z')-Date.parse(l.dueOn+'T00:00:00Z')>grace,
  paymentPlans:s.plans.filter(p=>p.lotId===l.id&&p.reviewedBy).map(p=>({id:p.id,promisedDates:p.due,recordedAtBalanceCents:p.atBalance}))
 }));
 return {...report,state:s.closed?'closed-internal-period':s.openingReviewer?'internal-open':'awaiting-opening-review',
  openingDigest:s.openingDigest,openingReviewed:!!s.openingReviewer,policyRef:s.chart.policyRef,policyDigest:s.chart.policyDigest,chartVersion:s.chart.chartVersion,
  entries:s.entries.map(e=>({id:e.id,kind:e.kind,recordedOn:e.recordedOn,reference:e.reference,digest:e.digest,reviewed:!!e.reviewedBy,rejected:!!e.rejectedBy,rejectionReason:e.rejectionReason,lines:e.lines,
   addLots:e.addLots,allocations:e.allocations,billId:e.billId,billCents:e.billCents,reversesId:e.reversesId})),
  plans:s.plans.map(p=>({id:p.id,lotId:p.lotId,reference:p.reference,due:p.due,digest:p.digest,reviewed:!!p.reviewedBy,rejected:!!p.rejectedBy,rejectionReason:p.rejectionReason})),
  aging,currentBankStatements:s.statements.map(st=>bankState(scope,s,st)),closeProposal:s.closeProposal?{id:s.closeProposal.id,snapshotDigest:s.closeProposal.snapshotDigest}:null,
  closeSnapshot:snapshot(scope,s),closed:s.closed?{id:s.closed.id,snapshotDigest:s.closed.snapshotDigest}:null,
  agingAsOf:asOf,internalLedgerOnly:true,noProviderSettlement:true,noExternalNotice:true,noAccountingReplacement:true};
}
function canPost(scope:Scope,state:State,entry:Entry){
 const next={...state,entries:state.entries.map(e=>e.id===entry.id?{...entry,reviewedBy:'reviewed'}:e)};
 try{return ledger(scope,next).coherent;}catch{return false;}
}
export function applyFinanceEvent(scope:Scope,state:State|null,e:FinanceEvent):State|null{
 const parsed=financeCommand.safeParse(e.command);if(!parsed.success)return null;
 const cmd=parsed.data,actor=e.actor;
 if(cmd.type==='open'){
  if(state||e.role!=='preparer'||!validChart(cmd.chart))return null;
  return {chart:cmd.chart,openingActor:actor,openingDigest:financeDigest([side(scope),cmd.chart,actor]),openingReviewer:null,
   entries:[],plans:[],statements:[],closeProposal:null,closed:null};
 }
 if(!state||state.closed)return null;
 if(cmd.type==='review-open'){
  if(e.role!=='reviewer'||actor===state.openingActor||state.openingReviewer||cmd.openingDigest!==state.openingDigest)return null;
  return {...state,openingReviewer:actor};
 }
 if(!state.openingReviewer)return null;
 const c=state.chart;
 if(cmd.type==='review-entry'){
  const entry=state.entries.find(x=>x.id===cmd.entryId);
  if(e.role!=='reviewer'||!entry||entry.actor===actor||!isPending(entry)||entry.digest!==cmd.entryDigest||!canPost(scope,state,entry))return null;
  // An independently approved bank statement is never silently invalidated.
  if(entry.lines.some(l=>state.statements.some(s=>s.reviewedBy&&s.data.accountId===l.accountId)))return null;
  return {...state,entries:state.entries.map(x=>x.id===entry.id?{...x,reviewedBy:actor}:x)};
 }
 if(cmd.type==='reject-entry'){
  const entry=state.entries.find(x=>x.id===cmd.entryId);
  if(e.role!=='reviewer'||!entry||entry.actor===actor||!isPending(entry)||entry.digest!==cmd.entryDigest)return null;
  return {...state,entries:state.entries.map(x=>x.id===entry.id?{...x,rejectedBy:actor,rejectionReason:cmd.reason}:x)};
 }
 if(cmd.type==='plan'){
  const l=lotBalances(state).find(l=>l.id===cmd.lotId);
  if(e.role!=='preparer'||!c.allowPaymentPlans||!l||l.balanceCents<=0||new Set(cmd.due.map(d=>d.dueOn)).size!==cmd.due.length||
   add(cmd.due.map(d=>d.cents))!==l.balanceCents||cmd.due.some(d=>d.dueOn<l.dueOn)||
   state.plans.some(p=>p.lotId===l.id&&!p.reviewedBy&&!p.rejectedBy)||state.plans.some(p=>p.reference===cmd.reference))return null;
  const draft={id:e.id,actor,lotId:l.id,reference:cmd.reference,due:cmd.due,atBalance:l.balanceCents};
  return {...state,plans:[...state.plans,{...draft,digest:financeDigest([side(scope),draft]),reviewedBy:null,rejectedBy:null,rejectionReason:null}]};
 }
 if(cmd.type==='review-plan'){
  const p=state.plans.find(p=>p.id===cmd.planId),l=lotBalances(state).find(l=>l.id===p?.lotId);
  if(e.role!=='reviewer'||!p||p.actor===actor||p.reviewedBy||p.rejectedBy||p.digest!==cmd.planDigest||l?.balanceCents!==p.atBalance)return null;
  return {...state,plans:state.plans.map(x=>x.id===p.id?{...x,reviewedBy:actor}:x)};
 }
 if(cmd.type==='reject-plan'){
  const p=state.plans.find(p=>p.id===cmd.planId);
  if(e.role!=='reviewer'||!p||p.actor===actor||p.reviewedBy||p.rejectedBy||p.digest!==cmd.planDigest)return null;
  return {...state,plans:state.plans.map(x=>x.id===p.id?{...x,rejectedBy:actor,rejectionReason:cmd.reason}:x)};
 }
 if(cmd.type==='bank-import'){
  if(e.role!=='preparer'||!c.accounts.some(a=>a.id===cmd.accountId&&a.bank)||
   state.statements.some(s=>s.data.accountId===cmd.accountId||s.data.statementRef===cmd.statementRef)||
   cmd.rows.some(r=>!inPeriod(scope,r.date))||new Set(cmd.rows.map(r=>r.reference)).size!==cmd.rows.length||
   cmd.openingCents+add(cmd.rows.map(r=>r.cents))!==cmd.endingCents)return null;
  return {...state,statements:[...state.statements,{id:e.id,actor,data:cmd,matches:{},matchActors:{},digest:financeDigest([side(scope),cmd]),reviewedBy:null}]};
 }
 if(cmd.type==='replace-bank-import'){
  const previous=state.statements.find(x=>x.id===cmd.importId),next=cmd.statement;
  if(e.role!=='preparer'||!previous||previous.actor!==actor||previous.reviewedBy||bankState(scope,state,previous).digest!==cmd.priorDigest||
   next.accountId!==previous.data.accountId||state.statements.some(x=>x.id!==previous.id&&x.data.statementRef===next.statementRef)||
   next.rows.some(r=>!inPeriod(scope,r.date))||new Set(next.rows.map(r=>r.reference)).size!==next.rows.length||
   next.openingCents+add(next.rows.map(r=>r.cents))!==next.endingCents)return null;
  return {...state,statements:state.statements.map(x=>x.id===previous.id?{id:e.id,actor,data:next,matches:{},matchActors:{},digest:financeDigest([side(scope),next,previous.id,previous.digest]),reviewedBy:null}:x)};
 }
 if(cmd.type==='bank-match'){
  const s=state.statements.find(s=>s.id===cmd.importId),row=s?.data.rows.find(r=>r.reference===cmd.rowReference);
  const m=s&&bankMovement(state,s.data.accountId).find(m=>m.entryId===cmd.entryId);
  if(e.role!=='preparer'||!s||s.reviewedBy||!row||!m||m.entryDigest!==cmd.entryDigest||m.date!==row.date||m.cents!==row.cents||
   Object.entries(s.matches).some(([ref,id])=>ref!==row.reference&&id===m.entryId))return null;
  return {...state,statements:state.statements.map(x=>x.id===s.id?{...s,matches:{...s.matches,[row.reference]:m.entryId},matchActors:{...s.matchActors,[row.reference]:actor}}:x)};
 }
 if(cmd.type==='review-bank'){
  const s=state.statements.find(s=>s.id===cmd.importId);
  if(e.role!=='reviewer'||!s||s.actor===actor||Object.values(s.matchActors).includes(actor)||s.reviewedBy||state.entries.some(isPending)||
   !bankState(scope,state,s).complete||bankState(scope,state,s).digest!==cmd.statementDigest)return null;
  return {...state,statements:state.statements.map(x=>x.id===s.id?{...s,reviewedBy:actor}:x)};
 }
 if(cmd.type==='prepare-close'){
  const digest=snapshot(scope,state);
  if(e.role!=='preparer'||!digest||digest!==cmd.snapshotDigest||state.closeProposal?.snapshotDigest===digest)return null;
  return {...state,closeProposal:{id:e.id,actor,snapshotDigest:digest}};
 }
 if(cmd.type==='review-close'){
  const digest=snapshot(scope,state),p=state.closeProposal;
  if(e.role!=='reviewer'||!digest||!p||p.actor===actor||state.openingActor===actor||state.entries.some(x=>x.actor===actor)||state.plans.some(x=>x.actor===actor)||state.statements.some(x=>x.actor===actor||Object.values(x.matchActors).includes(actor))||p.id!==cmd.proposalId||p.snapshotDigest!==digest||cmd.snapshotDigest!==digest)return null;
  return {...state,closed:{id:e.id,actor,snapshotDigest:digest}};
 }
 if(e.role!=='preparer'||state.entries.length>=maxLedger)return null;
 let recordedOn='';let reference='';let sourceKey='';let entryKind:Entry['kind'];let lines:Line[]=[];let addLots:Lot[]=[];let allocations:Entry['allocations']=[];let billId:string|null=null;let billCents=0;let reversesId:string|null=null;
 if(cmd.type==='assessment'){
  const src=e.source;if(!src||!('units'in src)||src.reviewDigest!==cmd.reviewDigest||!src.units.length||!inPeriod(scope,src.effectiveOn)||
   add(cmd.installments.map(d=>d.cents))!==src.centsPerUnit||new Set(cmd.installments.map(d=>d.dueOn)).size!==cmd.installments.length||
   cmd.installments.some(d=>d.dueOn<src.effectiveOn||Date.parse(d.dueOn)-Date.parse(src.effectiveOn)>366*86_400_000))return null;
  recordedOn=src.effectiveOn;reference=cmd.reviewId;sourceKey=src.sourceKey;entryKind='assessment';
  lines=pair(c.receivableAccount,c.assessmentIncomeAccount,src.centsPerUnit*src.units.length);
  addLots=src.units.flatMap(u=>cmd.installments.map((d,i)=>({id:e.id+':'+u.unitId+':'+i,unitId:u.unitId,ownerReceiptId:u.ownerReceiptId,...d})));
  if(state.chart.openingLots.length+state.entries.filter(x=>!x.rejectedBy).reduce((sum,x)=>sum+x.addLots.length,0)+addLots.length>1200)return null;
 }else if(cmd.type==='receipt'||cmd.type==='waiver'){
  if(cmd.type==='waiver'&&!c.allowWaivers)return null;
  recordedOn=cmd.recordedOn;reference=cmd.reference;sourceKey='manual:'+reference;entryKind=cmd.type;allocations=cmd.allocations;
  lines=pair(cmd.type==='receipt'?c.undepositedAccount:c.waiverExpenseAccount,c.receivableAccount,add(allocations.map(a=>a.cents)));
 }else if(cmd.type==='adjustment'){
  if(cmd.lines.some(l=>[c.receivableAccount,c.payableAccount].includes(l.accountId)))return null;
  recordedOn=cmd.recordedOn;reference=cmd.reference;sourceKey='manual:'+reference;entryKind='adjustment';lines=cmd.lines;
 }else if(cmd.type==='vendor-bill'){
  const src=e.source;if(!src||!('amountCents'in src)||src.sourceDigest!==cmd.allocationDigest)return null;
  recordedOn=cmd.recordedOn;reference=cmd.evidenceId;sourceKey=src.sourceKey;entryKind='vendor-bill';billCents=src.amountCents;
  lines=pair(c.vendorExpenseAccount,c.payableAccount,billCents);
 }else if(cmd.type==='vendor-paid-observation'){
  if(!c.accounts.some(a=>a.id===cmd.bankAccount&&a.bank))return null;
  recordedOn=cmd.recordedOn;reference=cmd.reference;sourceKey='manual:'+reference;entryKind=cmd.type;
  billId=cmd.billId;billCents=cmd.cents;lines=pair(c.payableAccount,cmd.bankAccount,billCents);
 }else if(cmd.type==='reverse'){
  const original=state.entries.find(x=>x.id===cmd.entryId);
  if(!original?.reviewedBy||original.digest!==cmd.entryDigest||original.reversesId||state.entries.some(x=>!x.rejectedBy&&x.reversesId===original.id))return null;
  recordedOn=cmd.recordedOn;reference=cmd.reference;sourceKey='manual:'+reference;entryKind='reversal';reversesId=original.id;
  lines=original.lines.map(l=>({...l,side:l.side==='debit'?'credit':'debit'}));allocations=original.allocations.map(a=>({...a,cents:-a.cents}));
  billId=original.kind==='vendor-bill'?original.id:original.billId;billCents=original.kind==='vendor-bill'?original.billCents:-original.billCents;
 }else return null;
 if(!inPeriod(scope,recordedOn)||!sourceKey||state.entries.some(x=>!x.rejectedBy&&x.sourceKey===sourceKey)||!balanced(lines,c)||
  lines.some(l=>state.statements.some(s=>s.reviewedBy&&s.data.accountId===l.accountId)))return null;
 const draft={id:e.id,actor,recordedOn,reference,kind:entryKind,lines,addLots,allocations,billId,billCents,reversesId,sourceKey};
 const entry={...draft,digest:financeDigest([side(scope),draft]),reviewedBy:null,rejectedBy:null,rejectionReason:null};
 const next={...state,entries:[...state.entries,entry]};
 // Validate projected exact subledger coherence now; independently recheck at review.
 if(!canPost(scope,next,entry))return null;
 return next;
}
export function replayFinance(scope:Scope,events:readonly FinanceEvent[]):State|null{
 let state:State|null=null;const seen=new Set<string>();if(events.length>5000)return null;
 for(const e of events){if(seen.has(e.id))return null;seen.add(e.id);state=applyFinanceEvent(scope,state,e);if(!state)return null;}
 return state;
}

export function financeCarryForward(scope:Scope,state:State|null){
 if(!state?.closed)return null;
 const report=ledger(scope,state);
 if(!report.coherent)return null;
 const accounts=report.accounts.map(a=>({id:a.id,kind:a.kind,bank:a.bank,
  openingCents:['income','expense'].includes(a.kind)?0:a.balanceCents-(a.id===state.chart.retainedEarningsAccount?report.netIncomeCents:0)}));
 const lots=report.lots.filter(l=>l.balanceCents>0).map(l=>({id:l.id,unitId:l.unitId,ownerReceiptId:l.ownerReceiptId,dueOn:l.dueOn,cents:l.balanceCents}));
 const bills=report.bills.filter(b=>b.balanceCents>0).map(b=>({id:b.id,reference:b.reference,cents:b.balanceCents}));
 return {sourceDigest:state.closed.snapshotDigest,chart:{...state.chart,openingSourceDigest:state.closed.snapshotDigest,accounts,openingLots:lots,openingBills:bills}};
}
