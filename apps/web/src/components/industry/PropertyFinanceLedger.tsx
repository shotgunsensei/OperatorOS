'use client';
import {useEffect,useRef,useState,useCallback,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Fund='operating'|'reserve';
export type FinanceGrant={fund:Fund;role:'preparer'|'reviewer';policyRef:string;policyDigest:string;chartVersion:number;chartDigest:string};
type Account={id:string;kind:string;bank:boolean;openingCents:number;debitCents:number;creditCents:number;balanceCents:number};
type Lot={id:string;unitId:string;ownerReceiptId:string;dueOn:string;cents:number;balanceCents:number;daysSinceDue?:number;beyondGrace?:boolean;paymentPlans?:{id:string;promisedDates:{dueOn:string;cents:number}[]}[]};
type Bill={id:string;reference:string;balanceCents:number};
type Entry={id:string;kind:string;recordedOn:string;reference:string;digest:string;reviewed:boolean;rejected:boolean;rejectionReason?:string|null;
 lines:{accountId:string;side:string;cents:number}[];addLots:{id:string;unitId:string;ownerReceiptId:string;dueOn:string;cents:number}[];
 allocations:{lotId:string;cents:number}[];reversesId:string|null};
type Plan={id:string;lotId:string;reference:string;due:{dueOn:string;cents:number}[];digest:string;reviewed:boolean;rejected:boolean};
type Bank={id:string;accountId:string;statementRef:string;digest:string;complete:boolean;reviewed:boolean;
 rows:{date:string;reference:string;cents:number;matchedEntryId:string|null}[];
 unmatchedEntries:{entryId:string;entryDigest:string;date:string;cents:number}[]};
type Report={state:string;openingDigest?:string;openingReviewed?:boolean;accounts?:Account[];lots?:Lot[];bills?:Bill[];entries?:Entry[];plans?:Plan[];aging?:Lot[];
 currentBankStatements?:Bank[];closeSnapshot?:string|null;closeProposal?:{id:string;snapshotDigest:string}|null;closed?:{id:string;snapshotDigest:string}|null;
 trialDebitCents?:number;trialCreditCents?:number;assetCents?:number;liabilityCents?:number;equityCents?:number;incomeCents?:number;expenseCents?:number;
 netIncomeCents?:number;receivableCents?:number;payableCents?:number;coherent?:boolean;agingAsOf?:string};
type Period={head:string|null;role:'preparer'|'reviewer';sequence:number;report:Report;periods:string[];carryForward:unknown|null};
type Options={assessments:{reviewId:string;reviewDigest:string;label:string;effectiveOn:string;centsPerUnit:number;unitCount:number}[];
 vendorAllocations:{evidenceId:string;allocationDigest:string;amountCents:number}[]};
type Pending={requestId:string;expectedHead:string|null;asOf:string;confirmed:true;command:Record<string,unknown>};
const panel:CSSProperties={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md};
const grid:CSSProperties={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,18rem),1fr))',gap:space.sm,minWidth:0};
const rowStyle:CSSProperties={display:'flex',gap:space.sm,alignItems:'center',flexWrap:'wrap',minWidth:0};
const field:CSSProperties={display:'grid',gap:4,minWidth:0};
const tableWrap:CSSProperties={overflowX:'auto',maxWidth:'100%'};
const date=()=>new Date().toISOString().slice(0,10);
const dollars=(c:number|undefined)=>c===undefined?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
const val=(f:FormData,k:string)=>String(f.get(k)??'').trim();
function cents(s:string,allowNegative=false){
 if(!/^-?(0|[1-9]\d{0,8})$/.test(s)||!Number.isSafeInteger(Number(s))||(!allowNegative&&Number(s)<=0))throw Error('Enter exact integer cents, not decimals.');
 return Number(s);
}
function csv(text:string,width:number){
 const lines=text.trim().split(/\r?\n/).filter(Boolean);
 if(!lines.length)throw Error('Enter one or more rows.');
 return lines.map(l=>{const cells=l.split(',').map(x=>x.trim());if(cells.length!==width||cells.some(c=>!c))throw Error('Check the exact CSV columns; quotes and embedded commas are not accepted.');return cells;});
}
function installment(text:string){return csv(text,2).map(([dueOn,c])=>({dueOn,cents:cents(c)}));}
function download(name:string,contents:string,type='application/json'){
 const url=URL.createObjectURL(new Blob([contents],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const escape=(v:unknown)=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]??x));
class ApiError extends Error{constructor(message:string,readonly status:number){super(message);}}
async function call<T>(tenant:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
 if(getActiveTenantId()!==tenant)throw Error('Tenant changed.');
 const response=await fetch('/api/modules/hoa-property-management/finance-ledger'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
 headers:{'X-Tenant-Id':tenant,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(!response.ok){const message=await response.json().catch(()=>null) as {error?:string}|null;throw new ApiError(message?.error??'Finance operation unavailable.',response.status);}
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error('Tenant or request changed.');
 return await response.json() as T;
}
export default function PropertyFinanceLedger({tenantId,grants}:{tenantId:string;grants:FinanceGrant[]}){
 const [fund,setFund]=useState<Fund>(grants[0].fund),[period,setPeriod]=useState(date().slice(0,7));
 const grant=grants.find(g=>g.fund===fund);
 return <div style={{display:'grid',gap:space.sm,minWidth:0}}>
  <div style={rowStyle}><label style={field}>Separate fund<select value={fund} onChange={e=>setFund(e.target.value as Fund)}>{grants.map(g=><option key={g.fund} value={g.fund}>{g.fund}</option>)}</select></label>
   <label style={field}>Exact month<input type="month" value={period} max={date().slice(0,7)} onChange={e=>setPeriod(e.target.value)}/></label></div>
  {grant&&/^\d{4}-\d{2}$/.test(period)&&<PeriodDesk key={tenantId+fund+period} tenantId={tenantId} grant={grant} period={period}/>}
 </div>;
}
function PeriodDesk({tenantId,grant,period}:{tenantId:string;grant:FinanceGrant;period:string}){
 const path='/'+grant.fund+'/'+period;
 const [current,setCurrent]=useState<Period|null>(null),[options,setOptions]=useState<Options|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[pending,setPending]=useState<Pending|null>(null);
 const [mode,setMode]=useState('assessment'),[assessment,setAssessment]=useState(''),[lot,setLot]=useState(''),[selectedStatement,setSelectedStatement]=useState(''),[budget,setBudget]=useState<{rows:{accountId:string;plannedCents:number|null;actualCents:number;varianceCents:number|null}[];exactPeriod:boolean;unmatchedCategories:number}|null>(null);
 const inFlight=useRef<AbortController|null>(null),pendingRef=useRef<Pending|null>(null);
 const read=useCallback(async(signal:AbortSignal)=>call<Period>(tenantId,path+'?asOf='+date(),signal),[tenantId,path]);
 const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
  if(inFlight.current)return;const controller=new AbortController();inFlight.current=controller;setBusy(true);setError('');setNotice('');
  try{await fn(controller.signal);}catch(cause){if(!controller.signal.aborted){if(cause instanceof ApiError&&[401,403].includes(cause.status)){setCurrent(null);setOptions(null);setBudget(null);pendingRef.current=null;setPending(null);}
   setError(cause instanceof Error?cause.message:'Unable to confirm finance operation.');}}
  finally{if(inFlight.current===controller){inFlight.current=null;if(!controller.signal.aborted)setBusy(false);}}
 },[]);
 const refresh=useCallback(()=>void run(async signal=>{
  const next=await read(signal);if(signal.aborted)return;setCurrent(next);setBudget(null);
  if(next.role==='preparer'){try{const choices=await call<Options>(tenantId,path+'/options',signal);if(!signal.aborted)setOptions(choices);}catch{setOptions(null);}}
 }),[run,read,path,tenantId]);
 useEffect(()=>{refresh();return()=>{inFlight.current?.abort();inFlight.current=null;pendingRef.current=null;};},[refresh]);
 function confirm(command:Record<string,unknown>){
  if(!current||pendingRef.current||busy)return;
  const request={requestId:crypto.randomUUID(),expectedHead:current.head,asOf:date(),confirmed:true as const,command};
  pendingRef.current=request;setPending(request);
  void run(async signal=>{
   try{const receipt=await call<{requestId:string;eventDigest:string;head:string;report:Report}>(tenantId,path,signal,request);
    if(receipt.requestId!==request.requestId||!receipt.eventDigest)throw Error('Exact receipt not confirmed.');
    const next=await read(signal);if(signal.aborted)return;if(next.head!==receipt.head)throw Error('Receipt saved; current period changed. Recover exact original request.');
    setCurrent(next);setBudget(null);pendingRef.current=null;setPending(null);setNotice('Exact internal receipt recorded. No provider action performed.');
   }catch(cause){if(!signal.aborted&&cause instanceof ApiError&&[400,401,403,404,409].includes(cause.status)){pendingRef.current=null;setPending(null);}
    throw cause;}
  });
 }
 function recover(){
  const request=pendingRef.current;if(!request)return;
  void run(async signal=>{
   try{
    const receipt=await call<{requestId:string;eventDigest:string}>(tenantId,path+'/requests/'+request.requestId,signal);
    if(receipt.requestId!==request.requestId||!receipt.eventDigest)throw Error('Original receipt is not confirmed.');
    const next=await read(signal);if(signal.aborted)return;setCurrent(next);setBudget(null);pendingRef.current=null;setPending(null);setNotice('Original exact receipt recovered without repeating the write.');
   }catch(cause){
    if(cause instanceof ApiError&&cause.status===404){
     const next=await read(signal);setCurrent(next);
     if(next.head===request.expectedHead){setNotice('No saved receipt found. You may retry the exact unchanged command.');return;}
     pendingRef.current=null;setPending(null);throw Error('Original receipt unavailable and ledger changed. Start a fresh reviewed command.');
    }
    throw cause;
   }
  });
 }
 function retry(){
  const request=pendingRef.current;if(!request||current?.head!==request.expectedHead)return;
  void run(async signal=>{
   const receipt=await call<{requestId:string;eventDigest:string}>(tenantId,path,signal,request);
   if(receipt.requestId!==request.requestId||!receipt.eventDigest)throw Error('Receipt not confirmed.');
   const next=await read(signal);if(signal.aborted)return;setCurrent(next);pendingRef.current=null;setPending(null);setBudget(null);setNotice('Exact original command confirmed.');
  });
 }
 function form(event:FormEvent<HTMLFormElement>,build:(f:FormData)=>Record<string,unknown>){
  event.preventDefault();try{const data=new FormData(event.currentTarget);if(data.get('internal')!=='on')throw Error('Confirm the exact internal action.');confirm(build(data));}catch(cause){setError(cause instanceof Error?cause.message:'Check exact inputs.');}
 }
 const report=current?.report;
 const blocked=busy||!!pending;
 const preparer=current?.role==='preparer';
 const reviewer=current?.role==='reviewer';
 const selected=report?.lots?.find(l=>l.id===lot);
 const selectedAssessment=options?.assessments.find(a=>a.reviewId===assessment);
 const statement=report?.currentBankStatements?.find(x=>x.id===selectedStatement);
 const reviewedEntries=(report?.entries??[]).filter(e=>e.reviewed&&!e.reversesId&&!(report?.entries??[]).some(x=>x.reversesId===e.id&&!x.rejected));
 const moneyInput=(name:string,caption:string,positive=true)=><label style={field}>{caption}<input name={name} inputMode="numeric" pattern={positive?'[0-9]+':'-?[0-9]+'} required/></label>;
 const confirmation=<label style={rowStyle}><input name="internal" type="checkbox" required/>Confirm this is an internal record only, not payment, bank settlement, notice or legal authority.</label>;
 const submit=(label:string)=><button type="submit" style={buttonStyles.primary} disabled={blocked}>{label}</button>;
 const reference=<label style={field}>Opaque evidence reference <input name="reference" placeholder="REF-…" pattern="REF-[A-Z0-9][A-Z0-9_.-]{3,55}" required/></label>;
 const when=<label style={field}>Recorded date<input name="recordedOn" type="date" defaultValue={period+'-01'} min={period+'-01'} max={date()} required/></label>;
 const chooseLot=<label style={field}>Exact outstanding unit installment<select required value={lot} onChange={e=>setLot(e.target.value)}><option value="">Choose installment</option>{report?.lots?.filter(l=>l.balanceCents>0).map(l=><option key={l.id} value={l.id}>{l.unitId} · {l.dueOn} · {dollars(l.balanceCents)}</option>)}</select></label>;
 const chooseBank=<label style={field}>Exact bank account<select name="bankAccount" required><option value="">Choose account</option>{report?.accounts?.filter(a=>a.bank).map(a=><option key={a.id}>{a.id}</option>)}</select></label>;
 function exportStatement(unitId:string,ownerReceiptId:string){
  if(!current)return;
  void run(async signal=>{
   const fresh=await read(signal);if(fresh.head!==current.head||!fresh.report.openingReviewed)throw Error('Statement evidence changed. Refresh before exporting.');
   const lots=(fresh.report.lots??[]).filter(l=>l.unitId===unitId&&l.ownerReceiptId===ownerReceiptId);
   if(!lots.length)throw Error('Exact owner receipt has no current installment.');
   const ids=new Set(lots.map(l=>l.id));
   const activity=(fresh.report.entries??[]).filter(e=>e.reviewed).flatMap(e=>{
    const amounts=[...e.addLots.filter(l=>ids.has(l.id)).map(l=>l.cents),...e.allocations.filter(a=>ids.has(a.lotId)).map(a=>-a.cents)];
    if(e.reversesId){const prior=fresh.report.entries?.find(x=>x.id===e.reversesId);if(prior)amounts.push(...prior.addLots.filter(l=>ids.has(l.id)).map(l=>-l.cents));}
    return amounts.length?[{date:e.recordedOn,kind:e.kind,internalCents:amounts.reduce((a,b)=>a+b,0)}]:[];
   });
   download('hoa-internal-statement-'+ownerReceiptId+'.html','<!doctype html><html><meta charset="utf-8"><title>Internal unit statement</title><style>body{font:16px system-ui;max-width:760px;margin:40px auto;padding:12px}td,th{padding:7px;border-bottom:1px solid #aaa;text-align:left}table{border-collapse:collapse;width:100%}</style><h1>Internal unit statement</h1><p>Fund '+escape(grant.fund)+' · '+escape(period)+' · exact ownership receipt '+escape(ownerReceiptId)+'</p><p>Internal ledger only. Does not certify bank settlement, collections or legal account notice.</p><table><thead><tr><th>Due date</th><th>Original cents</th><th>Remaining cents</th></tr></thead><tbody>'+lots.map(l=>'<tr><td>'+escape(l.dueOn)+'</td><td>'+l.cents+'</td><td>'+l.balanceCents+'</td></tr>').join('')+'</tbody></table><h2>Reviewed internal movement</h2><table><thead><tr><th>Date</th><th>Kind</th><th>Cents</th></tr></thead><tbody>'+activity.map(a=>'<tr><td>'+escape(a.date)+'</td><td>'+escape(a.kind)+'</td><td>'+a.internalCents+'</td></tr>').join('')+'</tbody></table><p>Exact ledger head '+escape(fresh.head)+'</p></html>','text/html');
  });
 }
 function exportBoard(){
  if(!current)return;void run(async signal=>{
   const fresh=await read(signal);if(fresh.head!==current.head||!fresh.report.openingReviewed)throw Error('Current ledger changed; refresh.');
   const r=fresh.report;
   // Redact unit, ownership, transaction-reference and actor identifiers from board packet.
   const data={fund:grant.fund,period,head:fresh.head,state:r.state,accounts:r.accounts,trialDebitCents:r.trialDebitCents,trialCreditCents:r.trialCreditCents,
    assetCents:r.assetCents,liabilityCents:r.liabilityCents,equityCents:r.equityCents,incomeCents:r.incomeCents,expenseCents:r.expenseCents,
    receivableCents:r.receivableCents,payableCents:r.payableCents,closed:r.closed,internalOnly:true,noProviderSettlement:true};
   download('hoa-internal-board-packet-'+grant.fund+'-'+period+'.json',JSON.stringify(data,null,2)+'\n');
  });
 }
 if(!current||!report)return <div style={panel}><p role={error?'alert':'status'}>{error||'Loading exact private fund period…'}</p><button type="button" style={buttonStyles.secondary} onClick={refresh} disabled={busy}>Retry read</button></div>;
 return <section style={{display:'grid',gap:space.md,minWidth:0}}>
  <div style={panel}><h3>{grant.fund} · {period}</h3><p>Explicit {current.role} authority · {report.state.replaceAll('-',' ')} · policy {grant.policyRef}. Internal balances only; no merchant, bank payment, automated collection, notice or accounting certification.</p>
   <button type="button" style={buttonStyles.secondary} disabled={blocked} onClick={refresh}>Refresh exact period</button>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   {pending&&<div style={rowStyle}><span>Original request pending confirmation.</span><button type="button" style={buttonStyles.secondary} onClick={recover} disabled={busy}>Read original receipt</button><button type="button" style={buttonStyles.secondary} onClick={retry} disabled={busy||current.head!==pending.expectedHead}>Retry exact original</button></div>}
  </div>
  {report.state==='unopened'&&preparer&&<form style={panel} onSubmit={e=>form(e,f=>{
   if(current.carryForward)return {type:'open',chart:current.carryForward};
   const accounts=csv(val(f,'accounts'),4).map(([id,kind,bank,openingCents])=>({id,kind,bank:bank==='bank',openingCents:cents(openingCents,true)}));
   const openingLots=val(f,'openingLots')?csv(val(f,'openingLots'),5).map(([id,unitId,ownerReceiptId,dueOn,c])=>({id,unitId,ownerReceiptId,dueOn,cents:cents(c)})):[];
   const openingBills=val(f,'openingBills')?csv(val(f,'openingBills'),3).map(([id,reference,c])=>({id,reference,cents:cents(c)})):[];
   return {type:'open',chart:{policyRef:grant.policyRef,policyDigest:grant.policyDigest,chartVersion:grant.chartVersion,openingSourceDigest:val(f,'openingSourceDigest'),
    graceDays:Number(val(f,'graceDays')),allowPaymentPlans:f.get('plans')==='on',allowWaivers:f.get('waivers')==='on',accounts,openingLots,openingBills,
    ...Object.fromEntries(['receivableAccount','undepositedAccount','assessmentIncomeAccount','payableAccount','vendorExpenseAccount','waiverExpenseAccount','retainedEarningsAccount'].map(k=>[k,val(f,k)]))}};
  })}>
   <h3>Prepare exact opening</h3>{current.carryForward?<p>Open the next month only from the retained sealed prior period, including exact carried receivables and payables.</p>:<>
    <label style={field}>Reviewed opening record SHA-256<input name="openingSourceDigest" pattern="[a-f0-9]{64}" required/></label>
    <label style={field}>Approved chart rows (ID, kind, bank/nonbank, signed opening cents)<textarea name="accounts" rows={7} placeholder="CASH,asset,bank,0" required/></label>
    <div style={grid}>{['receivableAccount','undepositedAccount','assessmentIncomeAccount','payableAccount','vendorExpenseAccount','waiverExpenseAccount','retainedEarningsAccount'].map(k=><label key={k} style={field}>{k.replace(/([A-Z])/g,' $1')}<input name={k} required/></label>)}</div>
    <label style={field}>Grace days<input name="graceDays" type="number" min={0} max={365} defaultValue={0} required/></label>
    <label><input type="checkbox" name="plans"/>Approved policy supports internal payment plans</label><label><input type="checkbox" name="waivers"/>Approved policy supports reviewed waivers</label>
    <label style={field}>Opening lot rows (lot ID, unit ID, ownership receipt ID, due date, cents)<textarea name="openingLots" rows={3}/></label>
    <label style={field}>Opening payable rows (bill UUID, opaque reference, cents)<textarea name="openingBills" rows={3}/></label>
   </>}{confirmation}{submit('Prepare opening for independent review')}
  </form>}
  {report.openingDigest&&!report.openingReviewed&&reviewer&&<form style={panel} onSubmit={e=>form(e,()=>({type:'review-open',openingDigest:report.openingDigest}))}><h3>Review exact prepared opening</h3><p>Verify the approved chart, documentary opening source, and independently reviewed owner/payable balances before accepting.</p>{confirmation}{submit('Independently review opening')}</form>}
  {report.accounts&&<div style={panel}><h3>Trial balance and financial position</h3>
   <div style={grid}>{[['Assets',report.assetCents],['Liabilities',report.liabilityCents],['Equity',report.equityCents],['Internal income',report.incomeCents],['Expenses',report.expenseCents],['Net income',report.netIncomeCents],['Receivables',report.receivableCents],['Payables',report.payableCents]].map(([caption,amount])=><div key={caption} style={cardStyle}><small>{caption}</small><p>{dollars(amount as number|undefined)}</p></div>)}</div>
   <p>{report.coherent?'Balanced internal records':'Internal source or balance mismatch'} · debits {dollars(report.trialDebitCents)} / credits {dollars(report.trialCreditCents)}</p>
   <div style={tableWrap}><table><caption>Exact account movements (reviewed entries only)</caption><thead><tr><th>Account</th><th>Opening</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead><tbody>{report.accounts.map(a=><tr key={a.id}><th scope="row">{a.id} {a.kind}</th><td>{dollars(a.openingCents)}</td><td>{dollars(a.debitCents)}</td><td>{dollars(a.creditCents)}</td><td>{dollars(a.balanceCents)}</td></tr>)}</tbody></table></div>
   <button type="button" style={buttonStyles.secondary} disabled={blocked||!report.openingReviewed} onClick={exportBoard}>Download redacted board finance packet</button>
  </div>}
  {report.openingReviewed&&<div style={panel}><h3>Owner installments and delinquency worksheet</h3><p>Recorded contractual due dates and approved internal grace policy as of {report.agingAsOf}; plans do not change the original legal due date or send notices.</p>
   {(report.lots??[]).map(l=>{const age=report.aging?.find(a=>a.id===l.id);return <article key={l.id} style={cardStyle}><p>Unit {l.unitId} · {l.dueOn} · remaining {dollars(l.balanceCents)}</p><small>{age?.beyondGrace?'Beyond configured grace — private review only':'No overdue assertion'} {age?.paymentPlans?.length?' · internal plan recorded':''}</small><div><button type="button" style={buttonStyles.secondary} onClick={()=>exportStatement(l.unitId,l.ownerReceiptId)} disabled={blocked}>Download exact printable statement</button></div></article>})}
   {!report.lots?.length&&<p>No posted installments in the current ledger.</p>}
  </div>}
  {report.openingReviewed&&preparer&&!report.closed&&<div style={panel}><h3>Prepare internal posting</h3>
   <label style={field}>Workflow<select value={mode} onChange={e=>setMode(e.target.value)}><option value="assessment">Approved assessment / installments</option><option value="receipt">Recorded partial cash/check</option><option value="waiver">Reviewed waiver/credit</option><option value="plan">Payment plan proposal</option><option value="vendor-bill">Reviewed vendor fund allocation</option><option value="vendor-paid">Observed external vendor payment</option><option value="adjustment">Balanced adjusting entry / deposit or fee</option><option value="reverse">Exact reversal / returned receipt</option></select></label>
   {mode==='assessment'&&<form key="assessment" style={panel} onSubmit={e=>form(e,f=>{if(!selectedAssessment)throw Error('Choose exact approved source.');return {type:'assessment',reviewId:selectedAssessment.reviewId,reviewDigest:selectedAssessment.reviewDigest,installments:installment(val(f,'installments'))};})}>
    <label style={field}>Approved native source<select value={assessment} onChange={e=>setAssessment(e.target.value)} required><option value="">Choose exact assessment</option>{options?.assessments.map(a=><option key={a.reviewId} value={a.reviewId}>{a.label} · {a.effectiveOn} · {dollars(a.centsPerUnit)} × {a.unitCount}</option>)}</select></label>
    {selectedAssessment&&<label key={selectedAssessment.reviewId} style={field}>Due rows (date,cents per unit; sum must equal source)<textarea name="installments" defaultValue={selectedAssessment.effectiveOn+','+selectedAssessment.centsPerUnit} required rows={3}/></label>}{confirmation}{submit('Prepare assessment posting')}
   </form>}
   {(mode==='receipt'||mode==='waiver'||mode==='plan')&&<form key={mode} style={panel} onSubmit={e=>form(e,f=>{
    if(!selected)throw Error('Choose an exact outstanding installment.');
    if(mode==='plan')return {type:'plan',lotId:selected.id,reference:val(f,'reference'),due:installment(val(f,'installments'))};
    const base={recordedOn:val(f,'recordedOn'),reference:val(f,'reference'),allocations:[{lotId:selected.id,cents:cents(val(f,'amount'))}]};
    return mode==='receipt'?{type:'receipt',method:val(f,'method'),...base}:{type:'waiver',reason:val(f,'reason'),...base};
   })}>{chooseLot}{reference}
    {mode==='plan'?<label style={field}>Promised date,cents rows<textarea key={lot} name="installments" defaultValue={selected?selected.dueOn+','+selected.balanceCents:''} required/></label>:<>{when}{moneyInput('amount','Exact cents')}
     {mode==='receipt'?<label style={field}>Observed method<select name="method"><option value="cash">Cash</option><option value="check">Check</option></select></label>:<label style={field}>Documented waiver reason<input name="reason" minLength={8} required/></label>}</>}{confirmation}{submit('Prepare for independent review')}
   </form>}
   {mode==='vendor-bill'&&<form style={panel} onSubmit={e=>form(e,f=>{const source=options?.vendorAllocations.find(s=>s.evidenceId===val(f,'vendor'));if(!source)throw Error('Choose exact reviewed allocation.');return {type:'vendor-bill',evidenceId:source.evidenceId,allocationDigest:source.allocationDigest,recordedOn:val(f,'recordedOn')};})}>
    <label style={field}>Reviewed exact fund allocation<select name="vendor" required><option value="">Choose evidence</option>{options?.vendorAllocations.map(v=><option key={v.evidenceId} value={v.evidenceId}>{v.evidenceId} · {dollars(v.amountCents)}</option>)}</select></label>{when}{confirmation}{submit('Prepare vendor bill')}
   </form>}
   {mode==='vendor-paid'&&<form style={panel} onSubmit={e=>form(e,f=>({type:'vendor-paid-observation',recordedOn:val(f,'recordedOn'),reference:val(f,'reference'),billId:val(f,'billId'),cents:cents(val(f,'amount')),bankAccount:val(f,'bankAccount')}))}>
    <label style={field}>Exact open payable<select name="billId" required><option value="">Choose bill</option>{report.bills?.filter(b=>b.balanceCents>0).map(b=><option key={b.id} value={b.id}>{b.reference} · {dollars(b.balanceCents)}</option>)}</select></label>{chooseBank}{when}{reference}{moneyInput('amount','Observed external amount in cents')}{confirmation}{submit('Prepare externally observed payment record')}
   </form>}
   {mode==='adjustment'&&<form style={panel} onSubmit={e=>form(e,f=>({type:'adjustment',recordedOn:val(f,'recordedOn'),reference:val(f,'reference'),reason:val(f,'reason'),lines:csv(val(f,'lines'),3).map(([accountId,side,c])=>({accountId,side,cents:cents(c)}))}))}>
    {when}{reference}<label style={field}>Adjustment / observed deposit reason<input name="reason" required minLength={8}/></label><label style={field}>Account, debit/credit, cents rows<textarea name="lines" rows={4} required/></label>{confirmation}{submit('Prepare balanced adjustment')}
   </form>}
   {mode==='reverse'&&<form style={panel} onSubmit={e=>form(e,f=>{const entry=reviewedEntries.find(x=>x.id===val(f,'entry'));if(!entry)throw Error('Choose exact reviewed entry.');return {type:'reverse',recordedOn:val(f,'recordedOn'),reference:val(f,'reference'),entryId:entry.id,entryDigest:entry.digest,reason:val(f,'reason')};})}>
    <label style={field}>Exact reviewed entry<select name="entry" required><option value="">Choose</option>{reviewedEntries.map(e=><option key={e.id} value={e.id}>{e.kind} · {e.recordedOn} · {e.reference}</option>)}</select></label>{when}{reference}<label style={field}>Reversal reason<input name="reason" minLength={8} required/></label>{confirmation}{submit('Prepare exact reversal')}
   </form>}
  </div>}
  {report.openingReviewed&&<div style={panel}><h3>Internal posting history and independent review</h3>
   {(report.entries??[]).map(e=><article key={e.id} style={cardStyle}><h4>{e.kind} · {e.recordedOn}</h4><p>{e.reviewed?'Posted internally':e.rejected?'Returned / rejected':'Awaiting independent review'} · {e.reference}</p><p>{e.lines.map(l=>l.accountId+' '+l.side+' '+dollars(l.cents)).join(' · ')}</p>
    {e.rejectionReason&&<p>{e.rejectionReason}</p>}
    {reviewer&&!report.closed&&!e.reviewed&&!e.rejected&&<><form onSubmit={event=>form(event,()=>({type:'review-entry',entryId:e.id,entryDigest:e.digest}))}>{confirmation}{submit('Approve exact posting')}</form>
     <form onSubmit={event=>form(event,f=>({type:'reject-entry',entryId:e.id,entryDigest:e.digest,reason:val(f,'reason')}))}><label style={field}>Return reason<input name="reason" minLength={8} required/></label>{confirmation}{submit('Reject without posting')}</form></>}
   </article>)}
   {(report.plans??[]).map(p=><article key={p.id} style={cardStyle}><p>Plan {p.reference} · {p.reviewed?'Reviewed':p.rejected?'Rejected':'Awaiting review'} · {p.due.map(d=>d.dueOn+' '+dollars(d.cents)).join(', ')}</p>
    {reviewer&&!report.closed&&!p.reviewed&&!p.rejected&&<><form onSubmit={e=>form(e,()=>({type:'review-plan',planId:p.id,planDigest:p.digest}))}>{confirmation}{submit('Review exact payment plan')}</form><form onSubmit={e=>form(e,f=>({type:'reject-plan',planId:p.id,planDigest:p.digest,reason:val(f,'reason')}))}><label>Return reason<input name="reason" minLength={8} required/></label>{confirmation}{submit('Reject plan')}</form></>}
   </article>)}
  </div>}
  {report.openingReviewed&&<div style={panel}><h3>Bank statement import and exceptions</h3><p>Import only sanitized rows with an opaque per-row reference; no account numbers, names or protected bank data. Explicit matching does not assert bank settlement.</p>
   {preparer&&!report.closed&&<form style={panel} onSubmit={e=>form(e,f=>{
    const bankAccount=val(f,'bankAccount'),old=report.currentBankStatements?.find(b=>b.accountId===bankAccount);
    const raw=val(f,'rows').replace(/^date,reference,cents\r?\n/i,'');
    const next={type:'bank-import',accountId:bankAccount,statementRef:val(f,'reference'),openingCents:cents(val(f,'opening'),true),endingCents:cents(val(f,'ending'),true),
     rows:raw?csv(raw,3).map(([date,reference,c])=>({date,reference,cents:cents(c,true)})):[]};
    return old?{type:'replace-bank-import',importId:old.id,priorDigest:old.digest,statement:next}:next;
   })}>{chooseBank}{reference}{moneyInput('opening','Statement opening cents',false)}{moneyInput('ending','Statement ending cents',false)}
    <label style={field}>date,reference,signed integer cents<textarea name="rows" rows={5} placeholder="date,reference,cents"/></label>{confirmation}{submit('Prepare or replace unreviewed statement')}
   </form>}
   <label style={field}>Exact imported statement<select value={selectedStatement} onChange={e=>setSelectedStatement(e.target.value)}><option value="">Choose statement</option>{report.currentBankStatements?.map(s=><option key={s.id} value={s.id}>{s.accountId} · {s.statementRef}</option>)}</select></label>
   {statement&&<article style={panel}><p>{statement.reviewed?'Independently reconciled':statement.complete?'Exact matches ready for review':'Unresolved exceptions remain'}</p>
    {statement.rows.map(row=><div key={row.reference} style={cardStyle}><p>{row.date} · {row.reference} · {dollars(row.cents)} · {row.matchedEntryId?'Matched':'Unmatched'}</p>
     {preparer&&!report.closed&&!statement.reviewed&&!row.matchedEntryId&&<form onSubmit={e=>form(e,f=>{const m=statement.unmatchedEntries.find(m=>m.entryId===val(f,'entryId'));if(!m)throw Error('Choose exact ledger movement.');return {type:'bank-match',importId:statement.id,rowReference:row.reference,entryId:m.entryId,entryDigest:m.entryDigest};})}>
      <label style={field}>Exact equal-date and amount movement<select name="entryId" required><option value="">Choose</option>{statement.unmatchedEntries.filter(m=>m.date===row.date&&m.cents===row.cents).map(m=><option key={m.entryId} value={m.entryId}>{m.entryId} · {dollars(m.cents)}</option>)}</select></label>{confirmation}{submit('Match this exact row')}</form>}
    </div>)}
    {reviewer&&!report.closed&&statement.complete&&!statement.reviewed&&<form onSubmit={e=>form(e,()=>({type:'review-bank',importId:statement.id,statementDigest:statement.digest}))}>{confirmation}{submit('Independently review exact reconciliation')}</form>}
   </article>}
  </div>}
  {report.openingReviewed&&<div style={panel}><h3>Budget comparison and controlled close</h3>
   <form onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget),plan=val(data,'plan'),revision=val(data,'revision');void run(async signal=>{
    const result=await call<typeof budget>(tenantId,path+'/budget/'+encodeURIComponent(plan)+'/'+encodeURIComponent(revision)+'?asOf='+date(),signal);if(!signal.aborted)setBudget(result);
   });}}><label style={field}>Exact approved native budget plan UUID<input name="plan" required/></label><label style={field}>Approved revision<input name="revision" type="number" min={1} required/></label><button type="submit" style={buttonStyles.secondary} disabled={blocked}>Compare exact budget and actual</button></form>
   {budget&&<><p>{budget.exactPeriod?'Exact monthly range':'Different range; variance withheld without proration'} · unmatched categories {budget.unmatchedCategories}</p><div style={tableWrap}><table><thead><tr><th>Account</th><th>Planned</th><th>Actual</th><th>Variance</th></tr></thead><tbody>{budget.rows.map(r=><tr key={r.accountId}><th>{r.accountId}</th><td>{dollars(r.plannedCents??undefined)}</td><td>{dollars(r.actualCents)}</td><td>{dollars(r.varianceCents??undefined)}</td></tr>)}</tbody></table></div></>}
   {!report.closed&&<p>{report.closeSnapshot?'Internal balances, source reviews and bank matches appear ready for independent close. Month must have ended.':'Close withheld until opening, entries, plans, trial balance, subledgers and bank statements reconcile.'}</p>}
   {!report.closed&&preparer&&report.closeSnapshot&&period<date().slice(0,7)&&<form onSubmit={e=>form(e,()=>({type:'prepare-close',snapshotDigest:report.closeSnapshot}))}>{confirmation}{submit('Prepare exact month close')}</form>}
   {!report.closed&&reviewer&&report.closeProposal&&report.closeSnapshot===report.closeProposal.snapshotDigest&&<form onSubmit={e=>form(e,()=>({type:'review-close',proposalId:report.closeProposal?.id,snapshotDigest:report.closeProposal?.snapshotDigest}))}>{confirmation}{submit('Independently seal internal month')}</form>}
   {report.closed&&<p>Internal period sealed. Next month carries forward only this exact close. No accounting replacement or external legal certification.</p>}
  </div>}
 </section>;
}
