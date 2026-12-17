/**
 * Disposable HOA-19 arithmetic rehearsal. Test tooling only: never import
 * this fixture from application code or use it on real records. A synthetic
 * review declaration is not a signature, authorization, posting, or audit.
 */
type Fund='operating'|'reserve';
type AccountClass='asset'|'liability'|'equity'|'income'|'expense';
type Dict=Record<string,unknown>;
type Line={account:string;side:'debit'|'credit';cents:number};
type Entry={id:string;fund:Fund;kind:'normal'|'adjustment';date:string;lines:Line[]};
type Account={class:AccountClass;opening:number;debit:number;credit:number};
const funds=['operating','reserve'] as const;
const maxLineCents=100_000_000_000; // Largest accepted total remains a safe JS integer.
class Refused extends Error { readonly code:string; constructor(code:string){super(code);this.code=code;} }
function refuse(code:string):never { throw new Refused(code); }
function record(value:unknown,keys:string,code:string):Dict {
 const names=keys.split(' ');
 if(!value||typeof value!=='object'||Array.isArray(value))return refuse(code);
 const input=value as Dict;
 if(Object.keys(input).length!==names.length||names.some(k=>!Object.hasOwn(input,k)))return refuse(code);
 return input;
}
function list(value:unknown,max:number,code:string):unknown[] {
 if(!Array.isArray(value)||value.length>max)return refuse(code);
 return value;
}
function token(value:unknown,code:string):string {
 if(typeof value!=='string'||!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value))return refuse(code);
 return value;
}
function date(value:unknown,code:string):string {
 if(typeof value!=='string'||!/^(19|20|21)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value))return refuse(code);
 const instant=new Date(value+'T00:00:00.000Z');
 if(!Number.isFinite(+instant)||instant.toISOString().slice(0,10)!==value)return refuse(code);
 return value;
}
function month(value:unknown,code:string):string {
 if(typeof value!=='string'||!/^20\d\d-(0[1-9]|1[0-2])$/.test(value))return refuse(code);
 return value;
}
function monthOffset(period:string,delta:number) {
 const [year,month]=period.split('-').map(Number);
 return new Date(Date.UTC(year,month-1+delta,1)).toISOString().slice(0,7);
}
function fund(value:unknown,code:string):Fund {
 if(value==='operating'||value==='reserve')return value;
 return refuse(code);
}
function accountClass(value:unknown):AccountClass {
 if(value==='asset'||value==='liability'||value==='equity'||value==='income'||value==='expense')return value;
 return refuse('chart_class');
}
const temporary=(value:AccountClass)=>value==='income'||value==='expense';
function line(value:unknown):Line {
 const row=record(value,'account side cents','invalid_line');
 if((row.side!=='debit'&&row.side!=='credit')||typeof row.cents!=='number'||
   !Number.isSafeInteger(row.cents)||row.cents<=0||row.cents>maxLineCents)return refuse('invalid_line');
 return {account:token(row.account,'invalid_line'),side:row.side,cents:row.cents};
}
function entry(value:unknown,period:string):Entry {
 const row=record(value,'id fund kind date lines','invalid_journal');
 const id=token(row.id,'invalid_journal'),fundId=fund(row.fund,'invalid_journal');
 const postedOn=date(row.date,'journal_period');
 if(postedOn.slice(0,7)!==period)return refuse('journal_period');
 if(row.kind!=='normal'&&row.kind!=='adjustment')return refuse('journal_kind');
 const lines=list(row.lines,24,'invalid_journal').map(line);
 if(lines.length<2)return refuse('invalid_journal');
 return {id,fund:fundId,kind:row.kind,date:postedOn,lines};
}
function checkLines(lines:Line[],book:Map<string,Account>,phase:'opening'|'journal') {
 const used=new Set<string>(),classes=new Set<AccountClass>();
 let debit=0,credit=0;
 for(const line of lines){
  const account=book.get(line.account);
  if(!account)return refuse('unknown_fund_account');
  if(used.has(line.account))return refuse('account_duplicated_in_entry');
  used.add(line.account);classes.add(account.class);
  if(phase==='opening'&&temporary(account.class))return refuse('opening_temporary_account');
  if(line.side==='debit')debit+=line.cents;else credit+=line.cents;
 }
 if(debit!==credit)return refuse(phase==='opening'?'opening_unbalanced':'journal_unbalanced');
 // This is a pre-close report. Do not accept a result-to-equity closing entry,
 // even when it is mislabeled as a normal adjustment and appears balanced.
 if(phase==='journal'&&classes.has('equity')&&(classes.has('income')||classes.has('expense')))
  return refuse('journal_disguised_close');
}
const cents=(signed:number)=>({debit:Math.max(signed,0),credit:Math.max(-signed,0)});
function reconcile(book:Map<string,Account>) {
 const totals={openingDebit:0,openingCredit:0,periodDebit:0,periodCredit:0,endingDebit:0,endingCredit:0};
 let income=0,expense=0,assets=0,liabilities=0,openingEquity=0,equityMovements=0,bookedEquity=0;
 const rows=[...book].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([account,balances])=>{
  const {class:classification,opening,debit,credit}=balances,activity=debit-credit,closing=opening+activity;
  const start=cents(opening),end=cents(closing);
  totals.openingDebit+=start.debit;totals.openingCredit+=start.credit;
  totals.periodDebit+=debit;totals.periodCredit+=credit;
  totals.endingDebit+=end.debit;totals.endingCredit+=end.credit;
  switch(classification){
   case 'asset':assets+=closing;break;
   case 'liability':liabilities-=closing;break;
   case 'equity':openingEquity-=opening;equityMovements-=activity;bookedEquity-=closing;break;
   case 'income':income-=activity;break;
   case 'expense':expense+=activity;break;
  }
  return {account,class:classification,opening:start,period:{debit,credit},ending:end};
 });
 const result=income-expense,endingFundBalance=bookedEquity+result,variance=assets-liabilities-endingFundBalance;
 if(totals.openingDebit!==totals.openingCredit||totals.periodDebit!==totals.periodCredit||
   totals.endingDebit!==totals.endingCredit||bookedEquity!==openingEquity+equityMovements||variance!==0)
  return refuse('statement_reconciliation_failed');
 return {trialBalance:{rows,totals},income:{incomeCents:income,expenseCents:expense,netCents:result},
  balanceSheet:{assetsCents:assets,liabilitiesCents:liabilities,priorFundBalanceCents:openingEquity,
   equityMovementsCents:equityMovements,equityBeforeResultCents:bookedEquity,
   currentResultCents:result,endingFundBalanceCents:endingFundBalance,varianceCents:variance}};
}

export function rehearsePropertyStatements(value:unknown) {
 try{
  const input=record(value,'mode currency period cutoffOn chart opening journals packetReviews','invalid_rehearsal');
  if(input.mode!=='synthetic-only'||input.currency!=='USD')return refuse('unsupported_rehearsal');
  const period=month(input.period,'invalid_period'),cutoff=date(input.cutoffOn,'invalid_cutoff_date');
  if(cutoff<monthOffset(period,1)+'-01')return refuse('period_not_complete');
  const chart=record(input.chart,'id accounts','invalid_chart'),chartId=token(chart.id,'invalid_chart');
  const books={operating:new Map<string,Account>(),reserve:new Map<string,Account>()};
  for(const value of list(chart.accounts,200,'invalid_chart')){
   const row=record(value,'id fund class','invalid_chart');
   const id=token(row.id,'invalid_chart'),fundId=fund(row.fund,'invalid_chart'),classification=accountClass(row.class);
   if(books[fundId].has(id))return refuse('chart_duplicate');
   books[fundId].set(id,{class:classification,opening:0,debit:0,credit:0});
  }
  for(const name of funds){
   const classes=[...books[name].values()].map(account=>account.class);
   if(!classes.includes('asset')||!classes.includes('equity'))return refuse('chart_fund_coverage');
  }
  const opening=record(input.opening,'chartId priorPeriod funds','invalid_opening');
  if(opening.chartId!==chartId)return refuse('opening_chart');
  if(opening.priorPeriod!==monthOffset(period,-1))return refuse('opening_period');
  const opened=new Set<Fund>(),openingRefs=new Set<string>();
  for(const value of list(opening.funds,2,'opening_funds')){
   const data=record(value,'fund basis ref lines','opening_funds'),fundId=fund(data.fund,'opening_funds');
   const ref=token(data.ref,'opening_reference'),lines=list(data.lines,200,'invalid_opening').map(line),book=books[fundId];
   if(opened.has(fundId)||openingRefs.has(ref))return refuse('opening_funds');
   if(data.basis==='explicit-empty-fixture'?lines.length!==0:data.basis!=='prior-closed-fixture'||lines.length<2)
    return refuse('opening_basis');
   checkLines(lines,book,'opening');
   opened.add(fundId);openingRefs.add(ref);
   for(const row of lines)book.get(row.account)!.opening=row.side==='debit'?row.cents:-row.cents;
  }
  if(opened.size!==funds.length)return refuse('opening_funds');
  const packets=new Map<string,Entry>();
  for(const value of list(input.packetReviews,200,'invalid_packets')){
   const row=record(value,'id period chartId preparedBy reviewedBy reviewedOn frozen','invalid_packet');
   const id=token(row.id,'invalid_packet');
   if(packets.has(id))return refuse('packet_duplicate');
   if(row.period!==period||row.chartId!==chartId)return refuse('packet_scope');
   if(token(row.preparedBy,'packet_independence')===token(row.reviewedBy,'packet_independence'))
    return refuse('packet_independence');
   const frozen=entry(row.frozen,period),reviewedOn=date(row.reviewedOn,'packet_review_date');
   if(reviewedOn<frozen.date||reviewedOn>cutoff)return refuse('packet_review_date');
   packets.set(id,frozen);
  }
  const journalIds=new Set<string>(),usedPackets=new Set<string>();
  for(const value of list(input.journals,200,'invalid_journals')){
   const row=record(value,'packetId entry','invalid_journal'),id=token(row.packetId,'invalid_journal');
   const data=entry(row.entry,period),frozen=packets.get(id),book=books[data.fund];
   if(journalIds.has(data.id)||usedPackets.has(id))return refuse('journal_duplicate');
   if(!frozen||JSON.stringify(data)!==JSON.stringify(frozen))return refuse('packet_mismatch');
   checkLines(data.lines,book,'journal');
   journalIds.add(data.id);usedPackets.add(id);
   for(const item of data.lines)book.get(item.account)![item.side]+=item.cents;
  }
  if(usedPackets.size!==packets.size)return refuse('packet_unused');
  return {ok:true,mode:'synthetic-only',currency:'USD',status:'pre-close-rehearsal',period,cutoffOn:cutoff,chartId,
   funds:{operating:reconcile(books.operating),reserve:reconcile(books.reserve)}} as const;
 }catch(error){
  if(error instanceof Refused)return {ok:false,code:error.code} as const;
  throw error;
 }
}
