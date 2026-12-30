'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ChurchGivingAggregateClose from './ChurchGivingAggregateClose';
import {churchGivingCents} from './church-giving-deposit-count';
import {expectedGivingComparisonEvidence,givingEvidencePath,verifyGivingComparisonEvidence,type VerifiedGivingComparison} from './church-giving-comparison-evidence';

type Role='prepare'|'review'|'both'|'none';
type Access={admin:boolean;role:Role;fundCodes:string[];aggregateCloseEnabled?:true};
type Allocation={fundCode:string;cashCents:number;checkCents:number};
type Line={fundCode:string;cash:string;checks:string};
type Draft={date:string;source:'manual'|'aggregate-csv';allocations:Allocation[]};
type Review={eventId:string;reviewedByYou:boolean;at:string;counted:Allocation[];matches:boolean};
type Revision={eventId:string;version:number;preparedByYou:boolean;at:string;draft:Draft;
 totals:{cashCents:number;checkCents:number;totalCents:number};correctionReason?:string;review?:Review;
 reconciliation?:{eventId:string;at:string;depositDate:string;depositCents:number;varianceCents:number}};
type Batch={batchId:string;revisions:Revision[]};
type Summary={batchId:string;date:string;version:number;totalCents:number;state:string};
type Member={userId:string;name:string;role:string;financeRole:Role};
type Command={kind:string;batchId?:string;expectedVersion?:number;[key:string]:unknown};
type Pending={id:string;command:Command};
type Reference={id:string;kind:string;batchId:string|null;version:number|null};
const referenceOf=(p:Pending):Reference=>({id:p.id,kind:p.command.kind,batchId:p.command.batchId??null,
 version:p.command.kind==='create'?1:p.command.expectedVersion===undefined?null:
   p.command.expectedVersion+(p.command.kind==='correct'?1:0)});
const exactReceipt=(a:Reference,b:Reference&{commandId?:string})=>a.id===b.commandId&&a.kind===b.kind&&a.batchId===b.batchId&&a.version===b.version;
function readReference(key:string):Reference|null{
 const raw=sessionStorage.getItem(key);if(!raw)return null;const v=JSON.parse(raw) as Reference;
 const id=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
 if(!v||!id(v.id)||!['fund','grant','create','correct','review','reconcile'].includes(v.kind)||
    !(v.batchId===null||id(v.batchId))||!(v.version===null||(Number.isSafeInteger(v.version)&&v.version>=1)))throw new Error('The original giving command reference cannot be verified.');
 return {id:v.id,kind:v.kind,batchId:v.batchId,version:v.version};
}
const root='/api/modules/church-ops/giving-ledger';
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const usd=(n:number)=>(n/100).toFixed(2);
const blankLine=()=>({fundCode:'',cash:'',checks:''});
const primary={...buttonStyles.primary,minHeight:44};
const secondary={...buttonStyles.secondary,minHeight:44};
const field={display:'grid',gap:space.xs,minWidth:0,maxWidth:'24rem'};
const input={minHeight:44,minWidth:0,maxWidth:'100%',boxSizing:'border-box' as const};
function readLines(lines:Line[]):Allocation[]{
 return lines.map(line=>{
  const cash=churchGivingCents(line.cash),checks=churchGivingCents(line.checks);
  if(!line.fundCode||!line.cash.trim()||!line.checks.trim()||cash===null||checks===null)
   throw new Error('Enter an exact fund and both amounts; use 0 for no cash or checks.');
  return {fundCode:line.fundCode,cashCents:cash,checkCents:checks};
 });
}
function csvLines(csv:string,available:string[]):Line[]{
 if(csv.length>12000)throw new Error('Use at most 100 aggregate fund rows.');
 const lines=csv.trim().replace(/\r\n/g,'\n').split('\n');
 if(lines.shift()!=='fund_code,cash_cents,check_cents'||!lines.length||lines.length>100)
  throw new Error('Use exactly fund_code,cash_cents,check_cents, followed by whole integer cents. No names or account details.');
 const seen=new Set<string>();let total=0;
 return lines.map(line=>{
  const cells=line.split(',');
  if(cells.length!==3||!available.includes(cells[0])||seen.has(cells[0])||
   !cells.slice(1).every(c=>/^\d{1,9}$/.test(c)))throw new Error('Each exact fund must occur once, with two integer-cent amounts.');
  seen.add(cells[0]);total+=Number(cells[1])+Number(cells[2]);
  if(total>999_999_999)throw new Error('The aggregate total exceeds the giving limit.');
  return {fundCode:cells[0],cash:usd(Number(cells[1])),checks:usd(Number(cells[2]))};
 });
}
const labels:Record<string,string>={
 'awaiting-independent-count':'Awaiting separate count','count-matches':'Independent count matches','count-difference':'Count discrepancy',
 'deposit-matches':'Recorded deposit matches','deposit-difference':'Deposit discrepancy',
};
export default function ChurchGivingLedger({tenantId}:{tenantId:string}){
 const [access,setAccess]=useState<Access|null>(null),[available,setAvailable]=useState(true);
 const [batches,setBatches]=useState<Summary[]>([]),[next,setNext]=useState<string|null>(null),[batch,setBatch]=useState<Batch|null>(null);
 const [evidence,setEvidence]=useState<VerifiedGivingComparison|null>(null);
 const evidenceGeneration=useRef(0);
 const clearEvidence=()=>{evidenceGeneration.current++;setEvidence(null);};
 const evidenceVisible=()=>document.visibilityState!=='hidden';
 const [members,setMembers]=useState<Member[]>([]),[member,setMember]=useState(''),[grant,setGrant]=useState<Role>('prepare');
 const [fund,setFund]=useState(''),[date,setDate]=useState(''),[lines,setLines]=useState<Line[]>([blankLine()]);
 const [source,setSource]=useState<Draft['source']>('manual'),[csv,setCsv]=useState(''),[correction,setCorrection]=useState('');
 const [count,setCount]=useState<Line[]>([]),[depositDate,setDepositDate]=useState(''),[deposit,setDeposit]=useState('');
 const [busy,setBusy]=useState(false),[pending,setPending]=useState<Pending|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const activeRequest=useRef<AbortController|null>(null);
 const referenceKey='operatoros:church-giving-pending:'+tenantId;
 const [reference,setReference]=useState<Reference|null>(null),[referenceUnavailable,setReferenceUnavailable]=useState(false),[notRecorded,setNotRecorded]=useState(false);
 const clearReference=()=>{sessionStorage.removeItem(referenceKey);setReference(null);setReferenceUnavailable(false);setNotRecorded(false);setPending(null);};
 const currentScope=(signal:AbortSignal)=>!signal.aborted&&getActiveTenantId()===tenantId;
 const begin=()=>{if(activeRequest.current)return null;const ctl=new AbortController();activeRequest.current=ctl;setBusy(true);setError('');setNotice('');return ctl;};
 const end=(ctl:AbortController)=>{if(activeRequest.current===ctl){activeRequest.current=null;setBusy(false);}};
 const resetPrivate=()=>{clearEvidence();setAccess(null);setBatches([]);setMembers([]);setMember('');setNext(null);setBatch(null);setCount([]);setLines([blankLine()]);setCsv('');setDate('');setDeposit('');setDepositDate('');setPending(null);};
 async function req<T>(ctl:AbortController,path:string,command?:Command):Promise<T>{
  if(!currentScope(ctl.signal))throw 403;
  const res=await fetch(root+path,{method:command?'PUT':'GET',credentials:'same-origin',cache:'no-store',
   redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(command?{'Content-Type':'application/json'}:{})},
   ...(command?{body:JSON.stringify(command)}:{})});
  if(!currentScope(ctl.signal))throw 403;
  if(!res.ok)throw res.status;
  const result=await res.json() as T;
  if(!currentScope(ctl.signal))throw 403;
  return result;
 }
 function failed(e:unknown,ctl:AbortController){
  if(ctl.signal.aborted)return;
  clearEvidence();
  if(e===401||e===403){resetPrivate();setError('Your current finance access could not be verified. Refresh access.');}
  else if(e===409){setBatch(null);setError('The exact command conflicted. Check the original status before preparing another change.');}
  else {
   // Network/shape failure is not evidence of continuing finance authority.
   // Retain only the exact pending retry and clear displayed ledger records.
   setAccess(null);setBatches([]);setBatch(null);setMembers([]);setNext(null);
   setCount([]);setDeposit('');setDepositDate('');
   setError(e instanceof Error?e.message:'Could not confirm the exact operation. Your original pending command has not been changed.');
  }
 }
 async function list(ctl:AbortController,before?:string){
  const data=await req<{batches:Summary[];nextBefore:string|null}>(ctl,'/batches'+(before?'?before='+encodeURIComponent(before):''));
  if(!currentScope(ctl.signal)||!Array.isArray(data.batches))throw 403;
  setBatches(data.batches);setNext(data.nextBefore);
 }
 async function loadAccess(ctl:AbortController){
  const a=await req<Access>(ctl,'/access');
  if(!currentScope(ctl.signal)||typeof a.admin!=='boolean'||!['prepare','review','both','none'].includes(a.role)||!Array.isArray(a.fundCodes))throw 403;
  setAccess(a);setAvailable(true);
  if(a.role!=='none')await list(ctl);
  else {clearEvidence();setBatches([]);setBatch(null);setNext(null);setCount([]);setLines([blankLine()]);setCsv('');setDate('');setDeposit('');setDepositDate('');}
  if(!a.admin){setMembers([]);setMember('');}
 }
 useEffect(()=>{
  try{setReference(readReference(referenceKey));}catch{setReferenceUnavailable(true);}
  const ctl=begin();if(!ctl)return;
  loadAccess(ctl).catch(e=>{if(e===404){setAvailable(false);resetPrivate();}else failed(e,ctl);}).finally(()=>end(ctl));
  return ()=>{ctl.abort();if(activeRequest.current===ctl)activeRequest.current=null;};
  // The parent mounts this component with exact tenant key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[tenantId]);
 async function refresh(){clearEvidence();const ctl=begin();if(!ctl)return;try{await loadAccess(ctl);}catch(e){failed(e,ctl);}finally{end(ctl);}}
 async function pickBatch(id:string,ctl?:AbortController){
  const c=ctl??begin();if(!c)return;
  clearEvidence();
  try{
   const data=await req<Batch>(c,'/batches/'+encodeURIComponent(id));
   if(data.batchId!==id||!Array.isArray(data.revisions)||!data.revisions.length)throw new Error('The exact saved batch could not be verified.');
   setBatch(data);setCorrection('');setCount(data.revisions.at(-1)!.draft.allocations.map(a=>({fundCode:a.fundCode,cash:'',checks:''})));
   return data;
  }catch(e){if(ctl)throw e;setBatch(null);failed(e,c);}finally{if(!ctl)end(c);}
 }
 async function verifyOriginal(ctl:AbortController,original:Reference,response:Reference&{commandId?:string}){
   if(!exactReceipt(original,response))throw new Error('The exact command receipt could not be confirmed.');
   if(original.batchId){
    const reopened=await pickBatch(original.batchId,ctl);const rev=reopened?.revisions.find(r=>r.version===original.version);
    if(!rev||((original.kind==='review'?rev.review?.eventId:original.kind==='reconcile'?rev.reconciliation?.eventId:rev.eventId)!==original.id))
     throw new Error('The original command was acknowledged, but the exact saved revision could not be reopened.');
   }
   await loadAccess(ctl);
   if(!currentScope(ctl.signal))throw 403;
   if(original.kind==='grant'){setMembers([]);setMember('');}
   clearReference();setNotice('Original ledger command confirmed. Review the reopened saved history; no money was moved.');
 }
 async function execute(command:Command,retry?:Pending){
  clearEvidence();
  if(referenceUnavailable||(!retry&&reference))return;
  const ctl=begin();if(!ctl)return;
  const original=retry??{id:crypto.randomUUID(),command};
  const marker=referenceOf(original);
  try{
   const previous=readReference(referenceKey);
   if(previous&&JSON.stringify(previous)!==JSON.stringify(marker))throw new Error('Check the original command before starting another.');
   sessionStorage.setItem(referenceKey,JSON.stringify(marker));
   if(JSON.stringify(readReference(referenceKey))!==JSON.stringify(marker))throw new Error('Could not preserve the original request; no command was sent.');
   setPending(original);setReference(marker);setNotRecorded(false);
   const response=await req<Reference&{commandId:string}>(ctl,'/commands/'+original.id,original.command);
   await verifyOriginal(ctl,marker,response);
  }catch(e){failed(e,ctl);}finally{end(ctl);}
 }
 async function checkOriginal(){
  if(!reference)return;const ctl=begin();if(!ctl)return;
  try{
   const response=await req<Reference&{commandId:string}>(ctl,'/commands/'+reference.id);
   await verifyOriginal(ctl,reference,response);
  }catch(e){
   if(e===404){setNotRecorded(true);setError('No exact saved command was found for this account. Check current batches; do not assume the earlier request succeeded.');}
   else failed(e,ctl);
  }finally{end(ctl);}
 }
 async function loadMembers(){
  const ctl=begin();if(!ctl)return;
  try{const m=await req<{members:Member[]}>(ctl,'/members');setMembers(m.members);}catch(e){failed(e,ctl);}finally{end(ctl);}
 }
 // A private comparison is a short-lived checked snapshot. Clear it when
 // changing visibility or tenant, and re-read on the explicit download click.
 useEffect(()=>{
  const hidden=()=>{if(document.visibilityState==='hidden')clearEvidence();};
  const scope=()=>{if(getActiveTenantId()!==tenantId)clearEvidence();};
  document.addEventListener('visibilitychange',hidden);window.addEventListener('storage',scope);
  return()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('storage',scope);};
 },[tenantId]);
 async function reviewComparison(version:number,save=false){
  const previously=evidence;
  if(!batch||!access||access.role==='none'||!evidenceVisible()||save&&(!previously||previously.packet.revisionVersion!==version))return;
  const ctl=begin();if(!ctl)return;
  clearEvidence();const generation=evidenceGeneration.current;
  try{
   const expected=expectedGivingComparisonEvidence(tenantId,batch,version);
   const raw=await req<unknown>(ctl,givingEvidencePath(expected));
   const confirmed=await verifyGivingComparisonEvidence(raw,expected);
   if(!currentScope(ctl.signal)||!evidenceVisible()||evidenceGeneration.current!==generation)throw 403;
   if(save){
    if(previously?.sha256!==confirmed.sha256)throw Error('The saved comparison changed. Review again before downloading.');
    const url=URL.createObjectURL(new Blob([JSON.stringify(confirmed,null,2)+'\n'],{type:'application/json'}));
    try{const a=document.createElement('a');a.href=url;a.download='giving-comparison-'+confirmed.packet.batchId+'-v'+version+'.json';
      document.body.appendChild(a);a.click();a.remove();}
    finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    setNotice('Exact recorded comparison rechecked and downloaded. No ledger write or payment occurred.');
   }else setNotice('Exact recorded comparison verified. Review its standing and differences before downloading.');
   setEvidence(confirmed);
  }catch(e){
   if(ctl.signal.aborted)return;
   if(e===409){setBatch(null);setError('The saved comparison or current version changed. Reopen the batch and review again.');}
   else failed(e,ctl);
  }finally{end(ctl);}
 }
 const revision=batch?.revisions.at(-1);
 const prepare=access?.role==='prepare'||access?.role==='both',review=access?.role==='review'||access?.role==='both';
 const locked=busy||!!reference||referenceUnavailable;
 function submitDraft(e:FormEvent){
  e.preventDefault();try{
   const draft={date,source,allocations:readLines(lines)};
   if(correction&&batch&&revision)void execute({kind:'correct',batchId:batch.batchId,expectedVersion:revision.version,reason:correction,draft});
   else void execute({kind:'create',batchId:crypto.randomUUID(),draft});
  }catch(e){setError(e instanceof Error?e.message:'Check your aggregate amounts.');}
 }
 function changeLine(i:number,key:keyof Line,value:string){
  setLines(old=>old.map((line,n)=>n===i?{...line,[key]:value}:line));setSource('manual');
 }
 if(!available)return <p role="status">Private giving ledger is not enabled in this environment. Existing local giving-count tools are unchanged.</p>;
 return <section aria-label="Private aggregate giving ledger" style={{...cardStyle,padding:space.md,minWidth:0,overflowWrap:'anywhere',display:'grid',gap:space.md}}>
  <header><h3>Private aggregate giving ledger</h3>
   <p>Finance pilot only. Record aggregate cash and checks by stable fund code, have a different authorized account count, then compare the deposit. No donor details, bank credentials, money movement, general-ledger posting or tax statements.</p>
   <button type="button" disabled={busy} style={secondary} onClick={()=>void refresh()}>Refresh finance access</button>
  </header>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {referenceUnavailable&&<p role="alert">The stored original request reference is unreadable. Ask a finance administrator to review recorded batches before making another change in this tab.</p>}
  {reference&&<section aria-label="Unconfirmed giving command"><strong>Original command awaiting verification</strong>
   <p>Only the command reference is retained in this tab, not financial amounts. Check the recorded status before creating another entry.</p>
   <button type="button" disabled={busy} style={secondary} onClick={()=>void checkOriginal()}>Check original saved command</button>
   {pending&&<button type="button" disabled={busy} style={primary} onClick={()=>void execute(pending.command,pending)}>Retry exact original command</button>}
   {notRecorded&&<button type="button" disabled={busy} style={secondary} onClick={()=>{
    if(window.confirm('Have you checked the current ledger and confirmed the original request is not recorded? This only clears the local reference, never ledger history.'))clearReference();
   }}>Discard unrecorded local reference after checking</button>}
  </section>}
  {!access&&!error&&<p role="status">Checking finance access…</p>}
  {access?.admin&&<details><summary>Finance access and stable funds (tenant administrator)</summary>
   <button type="button" style={secondary} disabled={locked} onClick={()=>void loadMembers()}>Load current tenant members</button>
   {members.length>0&&<form onSubmit={e=>{e.preventDefault();void execute({kind:'grant',targetUserId:member,role:grant});}} style={{display:'grid',gap:space.sm}}>
    <label style={field}>Member<select style={input} required value={member} onChange={e=>setMember(e.target.value)} disabled={locked}>
      <option value="">Choose an active member</option>{members.map(m=><option key={m.userId} value={m.userId}>{m.name} ({m.financeRole})</option>)}</select></label>
    <label style={field}>Explicit finance grant<select style={input} value={grant} disabled={locked} onChange={e=>setGrant(e.target.value as Role)}>
      <option value="prepare">Prepare</option><option value="review">Independent review</option><option value="both">Both (still requires different actor)</option><option value="none">Revoke</option></select></label>
    <button type="submit" disabled={locked||!member} style={primary}>Update finance grant</button>
   </form>}
   <form onSubmit={e=>{e.preventDefault();void execute({kind:'fund',fundCode:fund});}} style={{display:'grid',gap:space.sm,marginTop:space.md}}>
    <label style={field}>Stable fund code (not a donor name)<input style={input} required pattern="[A-Z][A-Z0-9_-]{1,31}" maxLength={32} value={fund}
      onChange={e=>setFund(e.target.value.toUpperCase())} disabled={locked}/></label>
    <button style={primary} disabled={locked||!fund}>Add fund code</button>
   </form>
  </details>}
  {access&&access.role==='none'&&<p>An administrator must explicitly grant finance access. No giving batches are displayed.</p>}
  {(prepare||review)&&<>
   <section aria-label="Saved giving batches">
    <h4>Saved giving batches</h4>
    {batches.length===0&&<p>No saved batches in this view.</p>}
    {batches.map(b=><div key={b.batchId} style={{display:'flex',gap:space.sm,flexWrap:'wrap',alignItems:'center',paddingBlock:space.xs}}>
      <span>{b.date} · {money(b.totalCents)} · v{b.version} · {labels[b.state]??'Review needed'}</span>
      <button style={secondary} type="button" disabled={busy} onClick={()=>void pickBatch(b.batchId)}>Open batch</button>
    </div>)}
    {next&&<button style={secondary} type="button" disabled={busy} onClick={async()=>{const ctl=begin();if(!ctl)return;
      try{await list(ctl,next);}catch(e){failed(e,ctl);}finally{end(ctl);}}}>Older batches</button>}
   </section>
   {batch&&revision&&<section aria-label="Current giving batch" style={{display:'grid',gap:space.sm}}>
    <h4>Current batch · {revision.draft.date} · version {revision.version}</h4>
    <p>Source total: {money(revision.totals.totalCents)} ({money(revision.totals.cashCents)} cash, {money(revision.totals.checkCents)} checks)</p>
    {revision.review&&<p>Independent count: {revision.review.matches?'All exact fund and tender amounts match.':'Discrepancy in at least one fund or tender.'}</p>}
    {revision.reconciliation&&<p>Recorded deposit {money(revision.reconciliation.depositCents)} · difference {money(revision.reconciliation.varianceCents)}</p>}
    <details><summary>Immutable revision history ({batch.revisions.length})</summary>
     {batch.revisions.map(r=><article key={r.eventId} style={{borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
       <strong>Version {r.version} · {r.draft.date} · {r.preparedByYou?'Prepared by you':'Prepared by another account'}</strong>
       <p>{r.draft.source} · {money(r.totals.totalCents)}{r.correctionReason?' · Correction: '+r.correctionReason:''}</p>
       <ul>{r.draft.allocations.map(a=><li key={a.fundCode}>{a.fundCode}: {money(a.cashCents)} cash; {money(a.checkCents)} checks
        {r.review?.counted.find(c=>c.fundCode===a.fundCode)&&' · independently counted '+money(r.review.counted.find(c=>c.fundCode===a.fundCode)!.cashCents)+' cash, '+money(r.review.counted.find(c=>c.fundCode===a.fundCode)!.checkCents)+' checks'}</li>)}</ul>
       {r.review&&<p>{r.review.matches?'Matched independent count':'Count discrepancy'} · {r.review.at}</p>}
       {r.reconciliation&&<p>Recorded aggregate comparison · {r.reconciliation.depositDate} · variance {money(r.reconciliation.varianceCents)}</p>}
       {r.version!==revision.version&&r.review?.matches&&r.reconciliation&&<button type="button" style={secondary} disabled={busy} onClick={()=>void reviewComparison(r.version)}>Review historical comparison v{r.version}</button>}
     </article>)}
    </details>
    {revision.review?.matches&&revision.reconciliation&&<button type="button" style={secondary} disabled={busy} onClick={()=>void reviewComparison(revision.version)}>Review current comparison v{revision.version}</button>}
    {evidence&&<section aria-label="Exact aggregate comparison evidence" style={{...cardStyle,padding:space.sm,minWidth:0,display:'grid',gap:space.xs,overflowWrap:'anywhere'}}>
      <h5>Verified comparison · v{evidence.packet.revisionVersion}</h5>
      <p>{evidence.packet.standing==='superseded'?'Historical revision, superseded by v'+evidence.packet.latestVersion+'. Not the current figures.':'Current recorded revision at verification.'}</p>
      <p>Source {evidence.packet.source.date} ({evidence.packet.source.format}) · {money(evidence.packet.source.totals.totalCents)}.</p>
      <p>Independent count: all exact fund and tender amounts matched · {money(evidence.packet.independentCount.totals.totalCents)}.</p>
      <ul>{evidence.packet.source.allocations.map(a=><li key={a.fundCode}>{a.fundCode}: {money(a.cashCents)} cash; {money(a.checkCents)} checks</li>)}</ul>
      <p>Documented deposit {evidence.packet.depositComparison.date} · {money(evidence.packet.depositComparison.depositCents)} · recorded variance {money(evidence.packet.depositComparison.varianceCents)}.</p>
      {evidence.packet.correction&&<><p>Correction from v{evidence.packet.correction.priorVersion} · {evidence.packet.correction.reason} · total change {money(evidence.packet.correction.totalDeltaCents)}.</p>
        <ul>{evidence.packet.correction.fundDeltas.map(d=><li key={d.fundCode}>{d.fundCode}: cash change {money(d.cashDeltaCents)}; checks change {money(d.checkDeltaCents)}</li>)}</ul></>}
      <p>{evidence.packet.limitations}</p>
      <p style={{fontSize:'0.875rem'}}>Packet checksum (SHA-256, not a signature): {evidence.sha256}</p>
      <button type="button" style={primary} disabled={busy} onClick={()=>void reviewComparison(evidence.packet.revisionVersion,true)}>Recheck and download comparison JSON</button>
      <button type="button" style={secondary} disabled={busy} onClick={clearEvidence}>Hide comparison evidence</button>
    </section>}
    {review&&!revision.preparedByYou&&!revision.review&&<form onSubmit={e=>{e.preventDefault();try{void execute({kind:'review',batchId:batch.batchId,expectedVersion:revision.version,counted:readLines(count)});}catch(e){setError((e as Error).message);}}}
      style={{display:'grid',gap:space.sm}}>
     <h5>Independent count (enter separately counted amounts)</h5>
     {count.map((l,i)=><fieldset key={l.fundCode} style={{minWidth:0}}><legend>{l.fundCode}</legend>
       {(['cash','checks'] as const).map(k=><label key={k} style={field}>Counted {k} (USD)<input style={input} inputMode="decimal" maxLength={10} required disabled={locked}
         value={l[k]} onChange={e=>setCount(old=>old.map((x,n)=>n===i?{...x,[k]:e.target.value}:x))}/></label>)}</fieldset>)}
     <button style={primary} disabled={locked}>Record independent count</button>
    </form>}
    {review&&!revision.preparedByYou&&revision.review?.matches&&!revision.reconciliation&&<form onSubmit={e=>{
     e.preventDefault();const n=churchGivingCents(deposit);if(n===null||!deposit.trim()){setError('Enter a valid independently documented aggregate deposit amount.');return;}
     void execute({kind:'reconcile',batchId:batch.batchId,expectedVersion:revision.version,reviewEventId:revision.review!.eventId,depositDate,depositCents:n});
    }} style={{display:'grid',gap:space.sm}}>
     <h5>Compare documented deposit (not a bank transfer)</h5>
     <label style={field}>Deposit date<input type="date" style={input} required disabled={locked} value={depositDate} onChange={e=>setDepositDate(e.target.value)}/></label>
     <label style={field}>Deposit total (USD)<input inputMode="decimal" required style={input} maxLength={10} disabled={locked} value={deposit} onChange={e=>setDeposit(e.target.value)}/></label>
     <button style={primary} disabled={locked}>Record deposit comparison</button>
    </form>}
    {access?.aggregateCloseEnabled===true&&<ChurchGivingAggregateClose key={tenantId+':'+batch.batchId+':'+revision.version} tenantId={tenantId} batchId={batch.batchId} version={revision.version}
     basis={revision.review?.matches&&revision.reconciliation&&revision.reconciliation.varianceCents===0?{version:revision.version,sourceEventId:revision.eventId,reviewEventId:revision.review.eventId,reconciliationEventId:revision.reconciliation.eventId}:null}
     canClose={review&&!revision.preparedByYou} disabled={locked}/>}
    {prepare&&<button style={secondary} type="button" disabled={locked} onClick={()=>{
     setCorrection('allocation-error');setDate(revision.draft.date);setSource('manual');setLines(revision.draft.allocations.map(a=>({fundCode:a.fundCode,cash:usd(a.cashCents),checks:usd(a.checkCents)})));
    }}>Prepare immutable correction</button>}
   </section>}
   {prepare&&<form aria-label="Prepare aggregate giving batch" onSubmit={submitDraft} style={{display:'grid',gap:space.sm}}>
    <h4>{correction?'New version of exact selected batch':'New aggregate giving batch'}</h4>
    {correction&&<><label style={field}>Correction reason<select style={input} value={correction} disabled={locked} onChange={e=>setCorrection(e.target.value)}>
      <option value="count-error">Count error</option><option value="allocation-error">Allocation error</option><option value="date-error">Date error</option>
      <option value="source-revision">Source revision</option></select></label>
      <button type="button" style={secondary} disabled={locked} onClick={()=>{setCorrection('');setLines([blankLine()]);setDate('');}}>Cancel correction</button></>}
    <label style={field}>Giving date<input type="date" required style={input} value={date} onChange={e=>setDate(e.target.value)} disabled={locked}/></label>
    <details><summary>Import aggregate CSV (integer cents only)</summary>
     <p>Required header: fund_code,cash_cents,check_cents. Paste totals only. Do not enter donor names, individual checks or bank details.</p>
     <label style={field}>Aggregate CSV<textarea style={{...input,minHeight:110}} value={csv} maxLength={12000} disabled={locked} onChange={e=>setCsv(e.target.value)}/></label>
     <button type="button" style={secondary} disabled={locked} onClick={()=>{try{setLines(csvLines(csv,access?.fundCodes??[]));setSource('aggregate-csv');setCsv('');setError('');}catch(e){setError((e as Error).message);}}}>Review imported aggregate rows</button>
    </details>
    {lines.map((line,i)=><fieldset key={i} style={{minWidth:0,display:'grid',gap:space.xs}}><legend>Fund {i+1}</legend>
     <label style={field}>Fund code<select style={input} value={line.fundCode} required disabled={locked} onChange={e=>changeLine(i,'fundCode',e.target.value)}>
      <option value="">Choose a fund</option>{(access?.fundCodes??[]).map(f=><option key={f} value={f}>{f}</option>)}</select></label>
     {(['cash','checks'] as const).map(k=><label key={k} style={field}>Source {k} (USD)<input style={input} value={line[k]} required maxLength={10}
      inputMode="decimal" disabled={locked} onChange={e=>changeLine(i,k,e.target.value)}/></label>)}
     {lines.length>1&&<button type="button" style={secondary} disabled={locked} onClick={()=>{setLines(old=>old.filter((_,n)=>n!==i));setSource('manual');}}>Remove this line</button>}
    </fieldset>)}
    <button type="button" style={secondary} disabled={locked||lines.length>=100} onClick={()=>{setLines(old=>[...old,blankLine()]);setSource('manual');}}>Add fund line</button>
    <button style={primary} disabled={locked||!(access?.fundCodes.length)}>Save {correction?'new version':'aggregate batch'}</button>
   </form>}
  </>}
 </section>;
}

/** Lazy entry keeps disabled pilots and non-finance workspaces free of new reads. */
export function ChurchGivingLedgerEntry({tenantId}:{tenantId:string}){
 const [opened,setOpened]=useState(false);
 return <details style={{...cardStyle,padding:space.sm,minWidth:0}} onToggle={e=>setOpened(e.currentTarget.open)}>
  <summary>Private aggregate giving ledger (finance pilot)</summary>
  {opened&&<ChurchGivingLedger key={tenantId} tenantId={tenantId}/>}
 </details>;
}
