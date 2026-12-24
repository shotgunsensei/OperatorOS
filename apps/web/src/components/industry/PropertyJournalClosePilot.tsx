'use client';
import {useEffect,useId,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {acceptedReceipt,cents,commandDigest,hash,markerKey,normalizeAdjustments,normalizeLines,normalizeOpening,parseMarker,parseReport,reviewedWorksheet,reviewedWorksheetCsv,draftWorksheetNotice,sameIdentity,validPilotIdentity,validScope,
 type ReviewedWorksheet,type AccountKind,type Adjustment,type Command,type Line,type Opening,type Pending,type PilotIdentity,type Report,type Scope,type Side} from './property-journal-close-client';

type Props={identity:PilotIdentity;currentIdentity:()=>PilotIdentity|null;initialFund?:Scope['fund'];initialPeriod?:string};
const endpoint='/api/modules/hoa-property-management/industry-operations/journal-close-preview';
const field='block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:ring-2 focus-visible:ring-sky-600 min-h-11';
const primary='rounded-lg bg-sky-700 px-4 py-3 text-white font-semibold min-h-11 hover:bg-sky-800 focus-visible:ring-2 focus-visible:ring-sky-600 disabled:opacity-50';
const secondary='rounded-lg border border-slate-400 px-4 py-2 font-semibold min-h-11 focus-visible:ring-2 focus-visible:ring-sky-600 disabled:opacity-50';
const box='rounded-xl border border-slate-300 bg-white p-4 text-slate-900 shadow-sm';
const grid={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,220px),1fr))',gap:12};
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const str=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const digestInput=(name:string,label:string)=><label className="block min-w-0">{label}
 <input className={field} name={name} pattern="[a-fA-F0-9]{64}" maxLength={64} required autoComplete="off" autoCapitalize="off" spellCheck={false}/></label>;
const confirm=<label className="flex items-start gap-2 my-3"><input type="checkbox" required className="mt-1 size-5"/>I reviewed the original evidence and confirm this exact action. This pilot does not post to live books.</label>;
const block=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();return new FormData(e.currentTarget);};
const caption=(status:string)=>status==='sealed-preview'?'Sealed preview':status==='ready-for-close-review'?'Ready for independent close':'Evidence still incomplete';
function Card({title,children}: {title:string;children:ReactNode}){return <section className={box}><h3 className="text-base font-semibold mb-2">{title}</h3>{children}</section>;}
function Metric({label,value}:{label:string;value:string}){return <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><p className="text-sm text-slate-600">{label}</p><p className="text-lg font-semibold break-words">{value}</p></div>;}
function current(props:Props){try{return validPilotIdentity(props.identity)&&getActiveTenantId()===props.identity.tenantId&&sameIdentity(props.currentIdentity(),props.identity);}catch{return false;}}

/** Only mount this component inside the separately authorized, signed synthetic
 * pilot host. It is not a live accounting module or a production route. */
export function PropertyJournalClosePilot(props:Props){
 const fundControlId=useId();
 const [fund,setFund]=useState<Scope['fund']>(props.initialFund??'operating'),[period,setPeriod]=useState(props.initialPeriod??'');
 if(!current(props))return null;
 const scope:Scope={tenantId:props.identity.tenantId,fund,period};
 return <div className="space-y-3 text-slate-900">
  <section className="rounded-xl bg-slate-900 text-white p-5">
   <p className="text-sm text-sky-200 font-semibold">HOA FINANCE · CONTROLLED PILOT</p>
   <h2 className="text-2xl font-semibold mt-1">Journal &amp; month-end review</h2>
   <p className="text-sm text-slate-200 mt-2">One fund, one period, traceable evidence, independent sign-off. This is an isolated accounting preview, not live books or a general-ledger replacement.</p>
  </section>
  <div className={box} style={grid}>
   <label htmlFor={fundControlId}>Fund<select id={fundControlId} aria-label="Fund" className={field} value={fund} onChange={e=>setFund(e.currentTarget.value==='reserve'?'reserve':'operating')}><option value="operating">Operating</option><option value="reserve">Reserve</option></select></label>
   <label>Accounting period<input className={field} type="month" value={period} onChange={e=>setPeriod(e.currentTarget.value)}/></label>
   <Metric label="Signed pilot role" value={props.identity.role==='preparer'?'Preparer':'Independent reviewer'}/>
  </div>
  {validScope(scope)?<Desk key={JSON.stringify([props.identity.tenantId,props.identity.identityBinding,props.identity.role,fund,period])} {...props} scope={scope}/>:<p className={box}>Select a valid fund and accounting month to open the signed review desk.</p>}
 </div>;
}
function Desk(props:Props&{scope:Scope}){
 const {identity,scope}=props;
 const [report,setReport]=useState<Report|null|undefined>(),[pending,setPending]=useState<Pending|null>(null);
 const [storageState,setStorageState]=useState<'loading'|'ready'|'blocked'>('loading'),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const [receipt,setReceipt]=useState<{id:string;sequence:number;digest:string}|null>(null);
 const abort=useRef<AbortController|null>(null);const title=useId();
 const path=endpoint+'/'+scope.fund+'/'+scope.period;
 const allowed=()=>current(props);
 useEffect(()=>{
  try{setPending(parseMarker(sessionStorage.getItem(markerKey(scope)),scope,identity));setStorageState('ready');}
  catch{setStorageState('blocked');setStatus('Cannot verify this tab’s original request or signed identity. Return to the original signed pilot session; no new commands are allowed.');}
  return ()=>abort.current?.abort();
 },[]);
 async function request(suffix:string,signal:AbortSignal,body?:unknown){
  if(!allowed()||signal.aborted)throw Error('Access changed');
  const response=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
   headers:{'X-Tenant-Id':identity.tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!allowed()||signal.aborted)throw Error('Access changed');
  const data:unknown=await response.json().catch(()=>null);
  if(!allowed()||signal.aborted)throw Error('Access changed');
  return {ok:response.ok,status:response.status,data};
 }
 async function run(task:(signal:AbortSignal)=>Promise<void>){
  if(abort.current||!allowed())return;
  const controller=new AbortController();abort.current=controller;setBusy(true);setStatus('');setReceipt(null);
  try{await task(controller.signal);}
  catch{if(allowed()&&!controller.signal.aborted){setStatus('Could not confirm the exact result. No command will be sent automatically.');}}
  finally{if(abort.current===controller){abort.current=null;if(!controller.signal.aborted)setBusy(false);}}
 }
 function refresh(){void run(async signal=>{
  let result:Awaited<ReturnType<typeof request>>;
  try{result=await request('',signal);}catch(error){if(!signal.aborted)setReport(undefined);throw error;}
  if(!result.ok||!result.data||typeof result.data!=='object'||!('role' in result.data)||result.data.role!==identity.role||!('report' in result.data)){
   setReport(undefined);setStatus('This signed period could not be verified. No edits are available.');return;
  }
  if(result.data.report===null){setReport(null);setStatus('No period exists in this authorized pilot scope.');return;}
  const verified=parseReport(result.data.report,scope);
  if(!verified){setReport(undefined);setStatus('The period read did not reconcile or match the selected scope. No edits are available.');return;}
  setReport(verified);setStatus('Current signed period loaded.');
 });}
 function readStored(){return parseMarker(sessionStorage.getItem(markerKey(scope)),scope,identity);}
 function clearMarker(expected:Pending){
  const stored=readStored();
  if(stored?.requestId!==expected.requestId||stored.commandDigest!==expected.commandDigest)throw Error('Original request marker changed');
  sessionStorage.removeItem(markerKey(scope));
  if(sessionStorage.getItem(markerKey(scope))!==null)throw Error('Original request marker not removed');
  setPending(null);
 }
 function finish(data:unknown,expected:Pending){
  const saved=acceptedReceipt(data,expected);
  if(!saved)throw Error('Original receipt not verified');
  clearMarker(expected);setReport(saved.report);setReceipt(saved.receipt);
  setStatus('Exact immutable request receipt verified. Current period reloaded; nothing posted to live books.');
 }
 function checkOriginal(){if(!pending||storageState!=='ready')return;
  const expected=pending;void run(async signal=>{
   const stored=readStored();if(stored?.requestId!==expected.requestId||stored.commandDigest!==expected.commandDigest)throw Error('Marker changed');
   const result=await request('/requests/'+encodeURIComponent(expected.requestId),signal);
   if(!result.ok){setStatus('No exact authorized receipt could be read. The original request remains pending; do not issue a new command.');return;}
   finish(result.data,expected);
  });}
 function submit(command:Command){
  if(report===undefined||storageState!=='ready'||!allowed()||report?.closed)return;
  void run(async signal=>{
   const digest=await commandDigest(command);
   if(!allowed()||signal.aborted)return;
   const stored=readStored();
   if(stored&&stored.commandDigest!==digest){setStatus('An earlier request is unresolved. Check its saved receipt or re-enter the exact original command; a changed command cannot reuse it.');return;}
   if(pending&&(!stored||stored.requestId!==pending.requestId)){setStorageState('blocked');throw Error('Original marker changed');}
   const original=stored??{requestId:crypto.randomUUID(),commandDigest:digest,identity,scope};
   // Only opaque identity binding, scope and request/content digest are stored.
   // Never persist chart codes, financial values or evidence input in the browser.
   sessionStorage.setItem(markerKey(scope),JSON.stringify(original));
   const checked=readStored();
   if(!checked||checked.requestId!==original.requestId||checked.commandDigest!==digest)throw Error('Cannot preserve original command');
   setPending(original);
   const response=await request('',signal,{requestId:original.requestId,command,confirmed:true});
   if(!response.ok){
    const failure=response.data;
    const message=failure&&typeof failure==='object'&&'error' in failure?failure.error:null;
    // Only a definitive, signed route refusal means its transaction rolled back.
    if((response.status===400&&message==='Confirm the exact immutable command.')||
       (response.status===404&&message==='Exact journal preview is unavailable or changed.')){
     clearMarker(original);setReport(undefined);setStatus('That command was rejected. Refresh the signed period before continuing.');return;
    }
    throw Error('Receipt not confirmed');
   }
   finish(response.data,original);
  });
 }
 function downloadWorksheet(){
  if(!report||busy||pending||storageState!=='ready'||!allowed())return;
  const reviewed=reviewedWorksheet(report,scope);if(!reviewed)return;
  void run(async signal=>{
   if(readStored()){setStatus('An original command remains unresolved. No download was created.');return;}
   let result:Awaited<ReturnType<typeof request>>;
   try{result=await request('',signal);}catch(error){if(!signal.aborted)setReport(undefined);throw error;}
   if(!result.ok||!result.data||typeof result.data!=='object'||!('role' in result.data)||result.data.role!==identity.role||!('report' in result.data)){
    setReport(undefined);setStatus('The signed worksheet could not be confirmed. No download was created.');return;
   }
   const latest=parseReport(result.data.report,scope);
   if(!latest){setReport(undefined);setStatus('The signed worksheet no longer matches the selected scope. No download was created.');return;}
   setReport(latest);
   const currentWorksheet=reviewedWorksheet(latest,scope);
   if(!currentWorksheet||currentWorksheet.exactReadKey!==reviewed.exactReadKey){
    setStatus('The source or review state changed. No download was created. Check the current reviewed worksheet before trying again.');return;
   }
   if(!allowed()||signal.aborted||readStored())throw Error('Access or request state changed');
   const blob=new Blob([reviewedWorksheetCsv(currentWorksheet)],{type:'text/csv;charset=utf-8'});
   const url=URL.createObjectURL(blob);
   try{
    const anchor=document.createElement('a');anchor.href=url;anchor.download='hoa-reviewed-draft-'+scope.fund+'-'+scope.period+'.csv';
    anchor.rel='noopener';document.body.appendChild(anchor);anchor.click();anchor.remove();
   }finally{window.setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setStatus('Exact reviewed draft worksheet downloaded locally. Nothing posted, reconciled or closed.');
  });
 }
 const worksheet=report&&!busy&&!pending&&storageState==='ready'?reviewedWorksheet(report,scope):null;
 const prep=identity.role==='preparer';
 if(!allowed())return null;
 return <section aria-labelledby={title} className="space-y-3">
  <h2 id={title} className="sr-only">Signed journal cockpit</h2>
  <div className={box}><div className="flex flex-wrap gap-2 items-center justify-between">
   <div><p className="text-sm text-slate-600">Selected evidence scope</p><strong>{scope.fund==='reserve'?'Reserve':'Operating'} · {scope.period}</strong></div>
   <button type="button" className={secondary} disabled={busy} onClick={refresh}>{busy?'Checking…':'Refresh signed period'}</button>
  </div>
  {status&&<p role="status" aria-live="polite" className="mt-2 break-words">{status}</p>}
  {receipt&&<p className="text-sm break-all">Original receipt {receipt.id} · sequence {receipt.sequence} · digest {receipt.digest}</p>}
  {pending&&storageState==='ready'&&<div className="rounded-lg border border-amber-400 bg-amber-50 p-3 mt-3">
   <strong>Original request requires confirmation</strong><p className="break-all text-sm">{pending.requestId}</p>
   <p className="text-sm">Check the saved status first. If nothing is confirmed, only the exact original command may be retried. No financial inputs are saved on this device.</p>
   <button type="button" className={secondary} disabled={busy} onClick={checkOriginal}>Check original request receipt</button>
  </div>}
  </div>
  {report===undefined?<p className={box}>Load the signed period to begin. A failed or denied result never creates an empty ledger.</p>:
   report===null?<div>{prep?<OpenPeriod disabled={busy||storageState!=='ready'} onSubmit={submit} onError={setStatus}/>:<p className={box}>The preparer must save the approved chart and opening evidence before independent review.</p>}</div>:
   <>
    <section className={box}><div className="flex flex-wrap gap-2 items-center justify-between">
     <div><p className="text-sm text-slate-600">Current period state</p><h3 className="text-xl font-semibold">{caption(report.status)}</h3></div>
     <span className="rounded-full bg-sky-100 px-3 py-1 text-sm font-semibold text-sky-900">Chart v{report.chartVersion}</span>
    </div><div style={grid} className="mt-3">
     <Metric label="Opening review" value={report.openingReviewed?'Independently reviewed':'Pending approval'}/>
     <Metric label="Approved / pending entries" value={report.reviewedEntries+' / '+report.pendingEntries}/>
     <Metric label="Current bank reconciliation" value={report.reconciliation.filter(x=>x.state==='balanced').length+' / '+report.reconciliation.length}/>
     <Metric label="Period surplus / deficit" value={money(report.netIncome)}/>
    </div>
    <details className="mt-3"><summary>Opening policy and evidence digests</summary>
     <p className="break-all text-sm">Approved policy reference: {report.policyDigest}</p><p className="break-all text-sm">Opening source: {report.openingSourceDigest}</p><p className="break-all text-sm">Exact opening: {report.openingDigest}</p>
    </details>
    {!report.openingReviewed&&!prep&&!report.closed&&<Action disabled={busy||storageState!=='ready'} title="Approve exact opening evidence" invoke={()=>submit({type:'review-opening',openingDigest:report.openingDigest})}/>}
    </section>
    <TrialBalance report={report}/>
    <ReviewedStatementWorksheet sheet={worksheet} busy={busy} onDownload={downloadWorksheet}/>
    <Card title="Journal and corrections">
      {report.entries.length===0?<p>No journal entries in this period.</p>:<ul className="space-y-2">{report.entries.map(e=><li key={e.id} className="rounded-lg border border-slate-300 p-3">
       <div className="flex flex-wrap justify-between gap-2"><strong>{e.reversesId?'Exact reversal':'Balanced journal entry'}</strong><span>{e.reviewed?'Independently reviewed':'Pending independent review'}</span></div>
       <p className="text-xs break-all">Receipt {e.id}{e.reversesId?' · reverses '+e.reversesId:''}</p>
       <ul className="mt-2 text-sm">{e.lines.map(l=><li key={l.accountId}>{l.accountId}: {l.side} {money(l.cents)}</li>)}</ul>
       <details><summary>Exact ledger and source digests</summary><p className="text-xs break-all">{e.digest}</p><p className="text-xs break-all">{e.sourceDigest}</p></details>
       {!prep&&!report.closed&&report.openingReviewed&&!e.reviewed&&<Action disabled={busy||storageState!=='ready'} title="Review this exact entry" invoke={()=>submit({type:'review-entry',entryId:e.id,entryDigest:e.digest})}/>}
      </li>)}</ul>}
      {prep&&!report.closed&&report.openingReviewed&&<><EntryComposer report={report} disabled={busy||storageState!=='ready'} onSubmit={submit} onError={setStatus}/><Reversal report={report} disabled={busy||storageState!=='ready'} onSubmit={submit} onError={setStatus}/></>}
    </Card>
    <Card title="Statement reconciliation">
      {report.reconciliation.map(row=><div key={row.accountId} className="rounded-lg border border-slate-300 p-3 mt-2">
       <div className="flex flex-wrap justify-between gap-2"><strong>{row.accountId}</strong><span>{row.state==='balanced'?'Current and balanced':row.state==='stale'?'Stale after ledger movement':'Missing statement'}</span></div>
       <div style={grid} className="mt-2"><Metric label="Reviewed book balance" value={money(row.bookCents)}/><Metric label="Statement ending" value={row.statementEndingCents===null?'Not supplied':money(row.statementEndingCents)}/><Metric label="Signed adjustments" value={row.adjustmentCents===null?'Not supplied':money(row.adjustmentCents)}/></div>
       {row.statementDigest&&<details className="mt-2"><summary>Statement and adjustment evidence</summary><p className="break-all text-xs">Statement: {row.statementDigest}</p>
        {row.adjustments.map(a=><p key={a.sourceDigest} className="break-all text-xs">{money(a.cents)} · {a.sourceDigest}</p>)}</details>}
      </div>)}
      {prep&&!report.closed&&report.openingReviewed&&!report.pendingEntries&&<Reconcile report={report} disabled={busy||storageState!=='ready'} onSubmit={submit} onError={setStatus}/>}
      {report.pendingEntries>0&&<p className="text-sm">Finish independent entry review before recording a statement reconciliation.</p>}
    </Card>
    <Card title="Month-end seal">
      <p>Close only after the chart and opening are reviewed, all entries are independently approved, the trial balance agrees, and each bank statement is current.</p>
      {report.closed?<p role="status" className="font-semibold mt-3">Sealed preview · receipt {report.closed.id}. Reopen for read-only review, not another edit.</p>:
       !report.snapshotDigest?<p className="mt-3">Evidence incomplete. Resolve pending reviews or stale/missing reconciliation first.</p>:
       <>
        <p className="text-xs break-all mt-2">Exact final snapshot {report.snapshotDigest}</p>
        {report.closeProposal&&<p>Previous close proposal: {report.closeProposal.snapshotDigest===report.snapshotDigest?'matches the current snapshot':'stale — prepare another exact snapshot'}</p>}
        {prep&&report.closeProposal?.snapshotDigest!==report.snapshotDigest&&<Action disabled={busy||storageState!=='ready'} title="Prepare exact close for independent review" invoke={()=>submit({type:'prepare-close',snapshotDigest:report.snapshotDigest!})}/>}
        {!prep&&report.closeProposal?.snapshotDigest===report.snapshotDigest&&<Action disabled={busy||storageState!=='ready'} title="Independently seal this exact month" invoke={()=>submit({type:'review-close',proposalId:report.closeProposal!.id,snapshotDigest:report.snapshotDigest!})}/>}
       </>}
    </Card>
   </>}
 </section>;
}
function Action({disabled,title,invoke}:{disabled:boolean;title:string;invoke:()=>void}){
 return <form onSubmit={e=>{e.preventDefault();invoke();}} className="my-2">{confirm}<button className={primary} disabled={disabled}>{title}</button></form>;
}
type Composer={disabled:boolean;onSubmit:(command:Command)=>void;onError:(message:string)=>void};
function OpenPeriod({disabled,onSubmit,onError}:Composer){
 const [count,setCount]=useState(2);
 function save(e:FormEvent<HTMLFormElement>){
  const form=block(e),version=Number(str(form,'chartVersion')),policyDigest=str(form,'policy').toLowerCase(),openingSourceDigest=str(form,'source').toLowerCase();
  const rows:Opening[]=[];
  for(let i=0;i<count;i++){
   const value=cents(str(form,'opening'+i),true);if(value===null){onError('Enter exact signed opening dollars for every chart account.');return;}
   rows.push({id:str(form,'account'+i),kind:str(form,'kind'+i) as AccountKind,bank:form.has('bank'+i),openingCents:value});
  }
  const accounts=normalizeOpening(rows);
  if(!Number.isSafeInteger(version)||version<1||version>2147483647||!hash(policyDigest)||!hash(openingSourceDigest)||!accounts){onError('Provide a valid approved chart, unique accounts, at least one bank asset, exact balanced opening cents and both evidence digests.');return;}
  onSubmit({type:'open',chartVersion:version,policyDigest,openingSourceDigest,accounts});
 }
 return <Card title="Open an approved period"><p>Use positive debits and negative credits. Income and expense accounts begin at zero for this period preview. No values are imported automatically.</p>
  <form onSubmit={save}><fieldset disabled={disabled} className="space-y-3">
   <div style={grid} className="mt-3"><label>Chart version<input className={field} name="chartVersion" type="number" min="1" max="2147483647" defaultValue="1" required/></label>
    {digestInput('policy','Approved accounting policy SHA-256')}{digestInput('source','Approved opening evidence SHA-256')}</div>
   {Array.from({length:count},(_,i)=><fieldset key={i} className="rounded-lg border p-3"><legend>Account {i+1}</legend><div style={grid}>
    <label>Account code<input name={'account'+i} className={field} required maxLength={80} pattern="[A-Za-z0-9_\-]{1,80}"/></label>
    <label>Classification<select className={field} name={'kind'+i} defaultValue={i===0?'asset':'equity'}><option value="asset">Asset</option><option value="liability">Liability</option><option value="equity">Equity</option><option value="income">Income</option><option value="expense">Expense</option></select></label>
    <label>Opening amount (USD)<input className={field} name={'opening'+i} inputMode="decimal" maxLength={12} required placeholder="0.00"/></label>
    <label className="flex items-center gap-2"><input type="checkbox" name={'bank'+i} className="size-5"/>Reconcile as bank account</label>
   </div></fieldset>)}
   <div className="flex flex-wrap gap-2"><button type="button" className={secondary} disabled={count>=100} onClick={()=>setCount(c=>c+1)}>Add account</button><button type="button" className={secondary} disabled={count<=2} onClick={()=>setCount(c=>c-1)}>Remove final account</button></div>
   {confirm}<button className={primary}>Save exact opening for review</button>
  </fieldset></form>
 </Card>;
}
function TrialBalance({report:r}:{report:Report}){
 return <Card title="Trial balance and period movement"><div style={grid}>
  <Metric label="Debit balance" value={money(r.totals.debits)}/><Metric label="Credit balance" value={money(r.totals.credits)}/>
  <Metric label="Assets" value={money(r.assets)}/><Metric label="Liabilities" value={money(r.liabilities)}/><Metric label="Opening and retained equity" value={money(r.equity)}/>
  <Metric label="Period income" value={money(r.movementIncome)}/><Metric label="Period expenses" value={money(r.movementExpense)}/><Metric label="Period net income" value={money(r.netIncome)}/>
 </div><p className="my-2 text-sm">Only independently reviewed movements are included. Not a complete general ledger, year-to-date report or statutory statement.</p>
 <div className="space-y-2">{r.accounts.map(a=><div key={a.id} className="rounded-lg border border-slate-300 p-3"><div className="flex flex-wrap justify-between gap-2"><strong>{a.id} · {a.kind}{a.bank?' · bank':''}</strong><span>{money(a.balanceCents)} signed balance</span></div>
  <div style={grid} className="text-sm mt-2"><span>Opening {money(a.openingCents)}</span><span>Debit movement {money(a.debitCents)}</span><span>Credit movement {money(a.creditCents)}</span></div>
 </div>)}</div></Card>;
}
function ReviewedStatementWorksheet({sheet,busy,onDownload}:{sheet:ReviewedWorksheet|null;busy:boolean;onDownload:()=>void}){
 const title=useId();
 const balanceColumns=(row:ReviewedWorksheet['totals'])=><div style={grid} className="text-sm mt-2">
  <div><strong>Opening</strong><p>Debit {money(row.openingDebitCents)}</p><p>Credit {money(row.openingCreditCents)}</p></div>
  <div><strong>Reviewed period movement</strong><p>Debit {money(row.movementDebitCents)}</p><p>Credit {money(row.movementCreditCents)}</p></div>
  <div><strong>Ending</strong><p>Debit {money(row.endingDebitCents)}</p><p>Credit {money(row.endingCreditCents)}</p></div>
 </div>;
 return <section className={box} aria-labelledby={title}>
  <h3 id={title} className="font-semibold text-lg">Reviewed draft statement worksheet</h3>
  <p className="mt-2 text-sm">{draftWorksheetNotice}</p>
  {!sheet?<p className="mt-3 font-semibold">{busy?'Checking current signed source; worksheet withheld.':'Worksheet withheld until the exact signed opening and every journal entry have been independently reviewed, with no unresolved request.'}</p>:
   <>
    <div className="flex flex-wrap items-start justify-between gap-2 mt-3">
     <div><strong>{sheet.scope.fund==='reserve'?'Reserve':'Operating'} · {sheet.scope.period} · chart v{sheet.chartVersion}</strong>
      <p className="text-sm">Reviewed entries: {sheet.entries.length} · current bank reconciliation: {sheet.reconciliationCurrent} / {sheet.reconciliationRequired}</p>
      <p className="text-sm">Reconciliation is reported for context only. This preview does not verify a bank statement or complete a month-end close.</p>
     </div>
     <button type="button" className={secondary} onClick={onDownload}>Download reviewed draft CSV</button>
    </div>
    <div className="space-y-2 mt-3">{sheet.rows.map(row=><section key={row.accountId} aria-label={'Draft account '+row.accountId} className="border border-slate-300 rounded-lg p-3">
      <strong className="break-words">{row.accountId}</strong> · {row.kind}
      {balanceColumns(row)}
     </section>)}</div>
    <section aria-label="Reviewed worksheet totals" className="border border-slate-400 rounded-lg p-3 mt-3 bg-slate-50">
     <strong>Exact debit and credit totals</strong>{balanceColumns(sheet.totals)}
     <p className="mt-2 text-sm">Period income {money(sheet.movementIncome)} · period expenses {money(sheet.movementExpense)} · net income {money(sheet.netIncome)}</p>
     <p className="text-sm">Assets {money(sheet.assets)} = liabilities {money(sheet.liabilities)} + equity {money(sheet.equity)} + period net income {money(sheet.netIncome)}</p>
    </section>
    <details className="mt-3"><summary>Exact reviewed source references</summary>
     <p className="text-xs break-all">Policy: {sheet.policyDigest}</p><p className="text-xs break-all">Opening evidence: {sheet.openingSourceDigest}</p>
     <p className="text-xs break-all">Opening digest: {sheet.openingDigest}</p>
     {sheet.entries.map(entry=><p key={entry.id} className="text-xs break-all">Entry {entry.id} · review digest {entry.digest} · source {entry.sourceDigest}</p>)}
    </details>
   </>}
 </section>;
}
function EntryComposer({report,disabled,onSubmit,onError}:Composer&{report:Report}){
 const [count,setCount]=useState(2);
 function save(e:FormEvent<HTMLFormElement>){
  const form=block(e),sourceDigest=str(form,'source').toLowerCase(),rows:Line[]=[];
  for(let i=0;i<count;i++){const value=cents(str(form,'amount'+i));if(value===null){onError('Enter exact positive USD account line amounts.');return;}
   rows.push({accountId:str(form,'account'+i),side:str(form,'side'+i) as Side,cents:value});}
  const lines=normalizeLines(rows,report.accounts);if(!lines||!hash(sourceDigest)){onError('The entry must balance under this chart, with unique accounts and valid source digest.');return;}
  onSubmit({type:'entry',sourceDigest,lines});
 }
 return <details className="border rounded-lg p-3 mt-3"><summary className="font-semibold">New balanced journal entry</summary><form onSubmit={save}><fieldset disabled={disabled} className="space-y-2 mt-2">
  {digestInput('source','Original transaction evidence SHA-256')}
  {Array.from({length:count},(_,i)=><div key={i} style={grid}><label>Line {i+1} account<select required className={field} name={'account'+i}><option value="">Choose account</option>{report.accounts.map(a=><option key={a.id} value={a.id}>{a.id} ({a.kind})</option>)}</select></label>
   <label>Side<select name={'side'+i} className={field} defaultValue={i===0?'debit':'credit'}><option value="debit">Debit</option><option value="credit">Credit</option></select></label>
   <label>Amount (USD)<input name={'amount'+i} className={field} inputMode="decimal" maxLength={10} required/></label></div>)}
  <button type="button" className={secondary} disabled={count>=8} onClick={()=>setCount(c=>c+1)}>Add line</button>{' '}
  <button type="button" className={secondary} disabled={count<=2} onClick={()=>setCount(c=>c-1)}>Remove final line</button>
  {confirm}<button className={primary}>Save balanced entry for review</button>
 </fieldset></form></details>;
}
function Reversal({report,disabled,onSubmit,onError}:Composer&{report:Report}){
 const options=report.entries.filter(e=>e.reviewed&&!e.reversesId&&!report.entries.some(x=>x.reversesId===e.id));
 if(!options.length)return <p className="text-sm mt-2">No eligible independently reviewed entry to reverse.</p>;
 function save(e:FormEvent<HTMLFormElement>){
  const form=block(e),original=options.find(x=>x.id===str(form,'original')),sourceDigest=str(form,'source').toLowerCase();
  if(!original||!hash(sourceDigest)){onError('Select an eligible exact original and supply the correction evidence digest.');return;}
  onSubmit({type:'reverse',originalId:original.id,entryDigest:original.digest,sourceDigest});
 }
 return <details className="border rounded-lg p-3 mt-3"><summary className="font-semibold">Record an immutable correction</summary>
  <p>Reversal duplicates the exact original amounts with opposite sides. Original history is retained. A replacement entry must be independently reviewed separately.</p>
  <form onSubmit={save}><fieldset disabled={disabled} className="space-y-2 mt-2">
   <label>Original reviewed receipt<select required name="original" className={field}><option value="">Choose original</option>{options.map(x=><option key={x.id} value={x.id}>{x.id} · {money(x.lines.filter(l=>l.side==='debit').reduce((s,l)=>s+l.cents,0))}</option>)}</select></label>
   {digestInput('source','Correction evidence SHA-256')}{confirm}<button className={primary}>Save exact reversal for review</button>
  </fieldset></form>
 </details>;
}
function Reconcile({report,disabled,onSubmit,onError}:Composer&{report:Report}){
 const [count,setCount]=useState(0);
 function save(e:FormEvent<HTMLFormElement>){
  const form=block(e),accountId=str(form,'bank'),bank=report.reconciliation.find(x=>x.accountId===accountId),statementDigest=str(form,'source').toLowerCase(),statementEndingCents=cents(str(form,'ending'),true),rows:Adjustment[]=[];
  for(let i=0;i<count;i++){const value=cents(str(form,'amount'+i),true);if(value===null){onError('Every adjustment needs exact signed dollars.');return;}
   rows.push({sourceDigest:str(form,'adjustment'+i).toLowerCase(),cents:value});}
  const adjustments=normalizeAdjustments(rows,statementDigest);
  if(!bank||statementEndingCents===null||!hash(statementDigest)||!adjustments||statementEndingCents+adjustments.reduce((s,a)=>s+a.cents,0)!==bank.bookCents){onError('Statement ending plus signed adjustments must equal the current reviewed book balance. Check each source digest.');return;}
  onSubmit({type:'reconcile',accountId,statementDigest,statementEndingCents,adjustments});
 }
 return <details className="border rounded-lg p-3 mt-3"><summary className="font-semibold">Record statement reconciliation</summary><p>Use a verified external statement and evidence for each signed adjustment. No bank is contacted.</p>
  <form onSubmit={save}><fieldset disabled={disabled} className="space-y-2 mt-2">
   <div style={grid}><label>Bank account<select className={field} required name="bank"><option value="">Choose account</option>{report.reconciliation.map(x=><option key={x.accountId} value={x.accountId}>{x.accountId} · book {money(x.bookCents)}</option>)}</select></label>
    <label>Statement ending (USD)<input name="ending" className={field} inputMode="decimal" required maxLength={12}/></label>
    {digestInput('source','Verified statement SHA-256')}</div>
   {Array.from({length:count},(_,i)=><div style={grid} key={i}>{digestInput('adjustment'+i,'Adjustment '+(i+1)+' evidence SHA-256')}<label>Signed adjustment (USD)<input name={'amount'+i} className={field} required inputMode="decimal" maxLength={12}/></label></div>)}
   <div className="flex flex-wrap gap-2"><button type="button" className={secondary} disabled={count>=30} onClick={()=>setCount(c=>c+1)}>Add adjustment</button><button type="button" className={secondary} disabled={count===0} onClick={()=>setCount(c=>c-1)}>Remove final adjustment</button></div>
   {confirm}<button className={primary}>Record exact statement reconciliation</button>
  </fieldset></form></details>;
}
