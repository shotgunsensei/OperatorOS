'use client';
import Link from 'next/link';
import { useEffect,useId,useRef,useState,type FormEvent } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

type W=ReturnType<typeof useIndustryRecords>;
const base='/api/modules/church-ops/industry-operations/newcomer-followups';
const blockerLabels={'internal-material-unavailable':'Internal material unavailable','staff-coordination-needed':'Staff coordination needed','internal-record-clarification':'Internal record needs clarification'} as const;
const blockerResolution={'internal-material-unavailable':'internal-material-ready','staff-coordination-needed':'staff-coordination-complete','internal-record-clarification':'internal-record-clarified'} as const;
const resolutionLabels={'internal-material-ready':'Internal material verified ready','staff-coordination-complete':'Staff coordination verified complete','internal-record-clarified':'Internal record clarified'} as const;
type Blocker={id:string;state:'open'|'resolved';reason:keyof typeof blockerLabels;resolutionId:string|null;resolutionReason:keyof typeof resolutionLabels|null};
type Task={id:string;reference:string;alias:string|null;version:number;status:string;visitDate:string;due:string;contact:string;blockerEligible?:boolean;blocker?:Blocker};
type DueFilter='all'|'overdue'|'today';
type Review={row:Task;action:'acknowledge'|'complete'};
const nextStatus=(review:Review)=>review.action==='acknowledge'?'acknowledged':'completed';
const sameTask=(current:Task|undefined,before:Task)=>!!current&&
  (['id','reference','alias','visitDate','due','contact'] as const).every(key=>current[key]===before[key]);
function exactAction(current:Task|undefined,review:Review):boolean{
  return !!current&&sameTask(current,review.row)&&current.version===review.row.version+1&&current.status===nextStatus(review);
}
function exactDate(value:string):boolean{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}
async function api<T>(tenant:string,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const response=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before continuing.');
  const result=await response.json();
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before continuing.');
  if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
type OptOutReceipt={id:string;intakeId:string;requestId:string;fromVersion:number;resultVersion:number;actorRole:'coordinator'|'assigned-owner';recordedAt:string};
type OptOutResult={receipt:OptOutReceipt;currentVersion:number;task?:Task};
type OptOutCommand={requestId:string;expectedVersion:number;explicitRequestConfirmed:true};
const isId=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
function exactReceipt(result:OptOutResult,id:string,command?:OptOutCommand,manager=false){
 const r=result?.receipt;
 if(!r||!isId(r.id)||!isId(r.requestId)||r.intakeId!==id||!Number.isInteger(r.fromVersion)||r.resultVersion!==r.fromVersion+1||
  !Number.isInteger(result.currentVersion)||result.currentVersion<r.resultVersion||!['coordinator','assigned-owner'].includes(r.actorRole)||
  !Number.isFinite(Date.parse(r.recordedAt))||(command&&(r.requestId!==command.requestId||r.fromVersion!==command.expectedVersion||
   r.actorRole!==(manager?'coordinator':'assigned-owner'))))throw Error();
 return result;
}
async function optoutApi(tenant:string,id:string,manager:boolean,signal:AbortSignal,command?:OptOutCommand,requestId?:string){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const path=(manager?'/coordinator':'')+'/'+id+'/opt-out'+(requestId?'?requestId='+encodeURIComponent(requestId):'');
 const response=await fetch(base+path,{method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenant,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
 if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenant)throw Error();
 return await response.json() as OptOutResult;
}
function NewcomerOptOutAction({tenantId,id,version,contact,manager,disabled,onDone}:{tenantId:string;id:string;version:number;contact:string;manager:boolean;disabled:boolean;onDone:(result:OptOutResult)=>void}){
 const {user,captureIdentity}=useAuth(),running=useRef<AbortController|null>(null);
 const [command,setCommand]=useState<OptOutCommand|null>(null),[checked,setChecked]=useState(false);
 const [busy,setBusy]=useState(false),[sent,setSent]=useState(false),[message,setMessage]=useState(''),[result,setResult]=useState<OptOutResult|null>(null);
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setCommand(null);setChecked(false);setBusy(false);setSent(false);setMessage('');setResult(null);};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};
 },[tenantId,id,user]);
 if(!user||!isId(id))return null;
 async function perform(write:boolean,review:OptOutCommand|null){
  if(disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId||!user)return;
  if(write&&(!review||sent||!checked||review.expectedVersion!==version||contact!=='not-recorded'))return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  running.current=c;setBusy(true);setMessage('');
  try{
   if(write&&review){setSent(true);
    // One explicit write; never retry it automatically. Even a successful
    // response is checked against the exact stored evidence with a fresh GET.
    try{await optoutApi(tenantId,id,manager,c.signal,review);}catch{/* verify by exact read */}
   }
   const value=exactReceipt(await optoutApi(tenantId,id,manager,c.signal,undefined,review?.requestId),id,review??undefined,manager);
   if(current()){setResult(value);setCommand(null);setChecked(false);
    if(review)onDone(value);
    setMessage('Exact permanent opt-out recorded. No contact or message authorized.');
   }
  }catch{
   if(current())setMessage(review?'Exact receipt not verified. Check the recorded opt-out before another action.':'No scoped opt-out receipt could be verified. Existing suppression is unchanged.');
  }finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 return <div aria-label="Explicit newcomer opt-out" role="group" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  {contact==='not-recorded'&&!command&&!result&&<button type="button" disabled={disabled||busy} onClick={()=>{setSent(false);setChecked(false);setMessage('');setCommand({requestId:crypto.randomUUID(),expectedVersion:version,explicitRequestConfirmed:true});}}>Review explicit opt-out</button>}
  {command&&<>
   <p>This records only a permanent do-not-contact preference. It preserves the internal task, dates, and prior history. No outreach is authorized.</p>
   {!sent&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> This exact person explicitly requested no contact.</label>
    <button type="button" disabled={disabled||busy||!checked||command.expectedVersion!==version} onClick={()=>void perform(true,command)}>Record permanent opt-out</button></>}
   {sent&&<button type="button" disabled={disabled||busy} onClick={()=>void perform(false,command)}>Check recorded opt-out receipt</button>}
   <button type="button" disabled={busy} onClick={()=>{setCommand(null);setMessage('');setChecked(false);}}>Close opt-out review</button>
  </>}
  {contact==='opted-out'&&!command&&!result&&<button type="button" disabled={disabled||busy} onClick={()=>void perform(false,null)}>Review recorded opt-out receipt</button>}
  {message&&<p role="status">{message}</p>}
  {result&&<p>Receipt {result.receipt.id} · {result.receipt.actorRole==='assigned-owner'?'Assigned staff member':'Coordinator'} · {result.receipt.recordedAt}</p>}
 </div>;
}
type WorkloadTask={id:string;reference:string;version:number;status:'assigned'|'acknowledged';due:string;contact:string;ownerId:string;ownerAvailable:boolean;ownerName:string;handoffEligible:boolean;rescheduleEligible?:boolean;blocker?:Blocker};
type Workload={tasks:WorkloadTask[];asOf:string;truncated:boolean};
type HandoffCommand={expectedVersion:number;expectedOwnerUserId:string;nextOwnerUserId:string;requestId:string;reason:string;confirmed:true};
type DueCommand={expectedVersion:number;expectedOwnerUserId:string;expectedDue:string;due:string;requestId:string;reason:string;confirmed:true};
type DueReceipt={id:string;intakeId:string;requestId:string;fromVersion:number;resultVersion:number;ownerId:string;previousDue:string;due:string;reason:string;recordedAt:string};
type HandoffReceipt={id:string;intakeId:string;requestId:string;fromVersion:number;resultVersion:number;previousOwner:string;nextOwner:string;
 previousAcknowledgedAt:string;due:string;contact:string;reason:string;recordedAt:string};
export function ChurchNewcomerWorkload({tenantId,disabled,onReassigned,onDueChanged}:{tenantId:string;disabled:boolean;onReassigned:(id:string)=>void;onDueChanged?:()=>void}){
 const {user,captureIdentity}=useAuth(),gate=useRef(false);
 const [workload,setWorkload]=useState<Workload|null>(null),[selected,setSelected]=useState<WorkloadTask|null>(null);
 const [email,setEmail]=useState(''),[owner,setOwner]=useState<{id:string;name:string}|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[command,setCommand]=useState<HandoffCommand|null>(null);
 const [dueReview,setDueReview]=useState<WorkloadTask|null>(null),[dueCommand,setDueCommand]=useState<DueCommand|null>(null),[dueReceipt,setDueReceipt]=useState<DueReceipt|null>(null);
 const [blockReview,setBlockReview]=useState<{row:WorkloadTask;requestId:string}|null>(null),[blockNotice,setBlockNotice]=useState('');
 const [receipt,setReceipt]=useState<HandoffReceipt|null>(null),[confirmed,setConfirmed]=useState(false),[reason,setReason]=useState('');
 useEffect(()=>{
   const clear=()=>{setDueReview(null);setDueCommand(null);setDueReceipt(null);setBlockReview(null);setBlockNotice('');setWorkload(null);setSelected(null);setEmail('');setOwner(null);setCommand(null);setReceipt(null);setConfirmed(false);setReason('');setError('');};
   clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
   window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
   return()=>{window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};
 },[tenantId,user]);
 async function run(action:(current:()=>boolean)=>Promise<void>){
  if(gate.current||disabled||!user||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const identity=captureIdentity(user),current=()=>identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  gate.current=true;setBusy(true);setError('');
  try{await action(current);}catch(e){if(current())setError(e instanceof Error?e.message:'The exact internal handoff could not be verified.');}
  finally{gate.current=false;setBusy(false);}
 }
 async function load(current:()=>boolean){
   const result=await api<Workload>(tenantId,'/coordinator/workload');
   if(current()){setWorkload(result);setSelected(null);setOwner(null);setEmail('');setConfirmed(false);setReason('');setDueReview(null);setDueCommand(null);}
 }
 async function recover(row:WorkloadTask,attempt:HandoffCommand,current:()=>boolean){
   const result=await api<{receipt:HandoffReceipt}>(tenantId,'/coordinator/'+row.id+'/acknowledged-handoff?requestId='+encodeURIComponent(attempt.requestId));
   const saved=result.receipt;
   if(!saved||!isId(saved.id)||saved.intakeId!==row.id||saved.requestId!==attempt.requestId||
     saved.fromVersion!==attempt.expectedVersion||saved.resultVersion!==attempt.expectedVersion+1||
     saved.previousOwner!==attempt.expectedOwnerUserId||saved.nextOwner!==attempt.nextOwnerUserId||saved.due!==row.due||
     saved.contact!==row.contact||saved.reason!==attempt.reason||!Number.isFinite(Date.parse(saved.previousAcknowledgedAt)))throw Error('Exact saved handoff receipt was not verified.');
   if(current()){setReceipt(saved);setCommand(null);setSelected(null);setOwner(null);onReassigned(saved.id);await load(current);}
 }
 async function recoverDue(row:WorkloadTask,attempt:DueCommand,current:()=>boolean){
   const {receipt:saved}=await api<{receipt:DueReceipt}>(tenantId,'/coordinator/'+row.id+'/due-date?requestId='+encodeURIComponent(attempt.requestId));
   if(!saved||!isId(saved.id)||saved.intakeId!==row.id||saved.requestId!==attempt.requestId||saved.fromVersion!==row.version||
     saved.resultVersion!==row.version+1||saved.ownerId!==row.ownerId||saved.previousDue!==row.due||saved.due!==attempt.due||
     saved.reason!==attempt.reason||!Number.isFinite(Date.parse(saved.recordedAt)))throw Error('Exact revised due date receipt could not be verified.');
   if(current()){setDueReceipt(saved);setDueCommand(null);setDueReview(null);await load(current);onDueChanged?.();}
 }
 function changeDue(event:FormEvent<HTMLFormElement>){
   event.preventDefault();const row=dueReview;if(!row||dueCommand||disabled||busy||!workload)return;
   const fields=new FormData(event.currentTarget),due=String(fields.get('due')),reason=String(fields.get('reason'));
   if(!exactDate(due)||due===row.due||due<workload.asOf||!['staffing-capacity','internal-dependency','planning-correction'].includes(reason)||fields.get('reviewed')!=='on')return;
   const attempt:DueCommand={expectedVersion:row.version,expectedOwnerUserId:row.ownerId,expectedDue:row.due,due,requestId:crypto.randomUUID(),reason,confirmed:true};
   void run(async current=>{
     setDueCommand(attempt);
     try{await api(tenantId,'/coordinator/'+row.id+'/due-date',attempt);}catch{/* one write; recover the original receipt by GET */}
     if(current())await recoverDue(row,attempt,current);
   });
 }
 function clearDependency(event:FormEvent<HTMLFormElement>,row:WorkloadTask){
   event.preventDefault();if(!blockReview||blockReview.row.id!==row.id||blockReview.row.version!==row.version||!row.blocker||
     new FormData(event.currentTarget).get('verified')!=='on')return;
   const input={expectedVersion:row.version,requestId:blockReview.requestId,blockerId:row.blocker.id,ownerId:row.ownerId,
     reason:blockerResolution[row.blocker.reason],confirmed:true};
   void run(async current=>{
     const {receipt}=await api<{receipt:{id:string;taskId:string;requestId:string;action:string;reason:string;resultVersion:number;blockerId:string}}>(
       tenantId,'/coordinator/'+row.id+'/resolve-blocker',input);
     if(!receipt?.id||receipt.taskId!==row.id||receipt.requestId!==input.requestId||receipt.action!=='resolve'||
       receipt.reason!==input.reason||receipt.resultVersion!==row.version+1||receipt.blockerId!==input.blockerId)
       throw Error('Exact dependency clearance could not be verified. Retry the same review.');
     if(current()){setBlockNotice('Internal dependency cleared. Original owner continues this task. Receipt '+receipt.id);setBlockReview(null);await load(current);}
   });
 }
 if(!user)return null;
 const overdue=workload?.tasks.filter(row=>row.due<workload.asOf).length??0;
 const unavailable=workload?.tasks.filter(row=>!row.ownerAvailable).length??0;
 return <section aria-label="Coordinator newcomer workload" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4>Internal follow-up workload</h4>
  <p>Review contact-free due dates and internal ownership. A previously acknowledged anonymous task can be handed off, but the next owner must independently acknowledge it.</p>
  <button type="button" disabled={disabled||busy||!!command||!!blockReview||!!dueReview} onClick={()=>void run(load)}>Load current newcomer workload</button>
  {blockNotice&&<p role="status">{blockNotice}</p>}
  {workload&&<><p>{workload.tasks.length} open shown; {overdue} overdue; {unavailable} with an unavailable owner. As of {workload.asOf} (UTC).</p>
    {workload.truncated&&<p>Showing the first 200 due-date-sorted tasks; not the entire workload.</p>}
    {workload.tasks.map(row=><article key={row.id} aria-label={'Workload '+row.reference}>
      <h5>{row.reference}</h5><p>{row.status} | Due {row.due} | {row.ownerName} | {row.contact==='opted-out'?'Do not contact':'No contact permission'}</p>
      {row.blocker&&<p>{row.blocker.state==='open'?'Blocked: '+blockerLabels[row.blocker.reason]:'Dependency resolved: '+(row.blocker.resolutionReason?resolutionLabels[row.blocker.resolutionReason]:'Reviewed')}</p>}
      {row.blocker?.state==='open'&&user.id!==row.ownerId&&blockReview?.row.id!==row.id&&
        <button type="button" style={{minHeight:44}} disabled={disabled||busy||!!command||!!blockReview||!!selected||!!dueReview}
          onClick={()=>setBlockReview({row,requestId:crypto.randomUUID()})}>Review internal blocker resolution</button>}
      {row.blocker?.state==='open'&&blockReview?.row.id===row.id&&blockReview.row.version===row.version&&
        <form aria-label="Verify internal dependency resolution" onSubmit={e=>clearDependency(e,row)}>
          <p>{resolutionLabels[blockerResolution[row.blocker.reason]]}. The original owner must finish the task; no contact or notice is authorized.</p>
          <label><input name="verified" type="checkbox" required/> I independently verified that this exact internal dependency was resolved.</label>
          <button type="submit" disabled={disabled||busy}>Clear internal blocker</button>
          <button type="button" disabled={busy} onClick={()=>setBlockReview(null)}>Leave blocked</button>
        </form>}
      {row.rescheduleEligible&&<button type="button" disabled={disabled||busy||!!selected||!!command||!!blockReview||!!dueReview}
        onClick={()=>{setDueReview(row);setDueReceipt(null);}}>Review internal due date change</button>}
      {row.handoffEligible&&<button type="button" disabled={disabled||busy||!!command||!!blockReview||!!dueReview} onClick={()=>{setSelected(row);setEmail('');setOwner(null);setConfirmed(false);setReason('');setReceipt(null);}}>Review acknowledged handoff</button>}
    </article>)}</>}
  {dueReview&&<section aria-label="Review exact newcomer due date" style={{display:'grid',gap:8}}>
    <h5>{dueReview.reference}: revise internal deadline</h5><p>Current owner: {dueReview.ownerName}. Current due {dueReview.due}. The same task, owner, acknowledgement, contact preference and blocker remain unchanged. No contact is authorized.</p>
    {!dueCommand?<form onSubmit={changeDue} style={{display:'grid',gap:8}}>
      <label>New internal due date <input type="date" name="due" required min={workload?.asOf} max={workload?new Date(Date.parse(workload.asOf+'T00:00:00Z')+90*86400000).toISOString().slice(0,10):undefined} disabled={disabled||busy}/></label>
      <label>Due date change reason<select name="reason" required defaultValue="" disabled={disabled||busy}><option value="">Choose a reason</option><option value="staffing-capacity">Staffing capacity</option><option value="internal-dependency">Internal dependency</option><option value="planning-correction">Planning correction</option></select></label>
      <label><input type="checkbox" name="reviewed" required/> I reviewed this internal deadline; no contact or completion is implied.</label>
      <button type="submit" disabled={disabled||busy}>Save reviewed internal due date</button>
      <button type="button" disabled={busy} onClick={()=>setDueReview(null)}>Cancel due date review</button>
    </form>:<>
      <p>Original due date change is unconfirmed. Recover the exact saved receipt before considering another change.</p>
      <button type="button" disabled={disabled||busy} onClick={()=>void run(current=>recoverDue(dueReview,dueCommand,current))}>Check original due date receipt</button>
      <button type="button" disabled={busy} onClick={()=>{setDueReview(null);setDueCommand(null);setWorkload(null);}}>Close uncertain due date review and refresh workload</button>
    </>}
  </section>}
  {dueReceipt&&<p role="status">Exact due date changed from {dueReceipt.previousDue} to {dueReceipt.due}. Original owner and status remain. Receipt {dueReceipt.id}.</p>}
  {selected&&<section aria-label="Review acknowledged follow-up transfer">
    <h5>{selected.reference}: Transfer internal responsibility</h5><p>Current owner: {selected.ownerName}. Due {selected.due}. Original acknowledgement is retained in history; the next owner must acknowledge again. No contact or message authorized.</p>
    {!command&&<><form onSubmit={e=>{e.preventDefault();void run(async current=>{
      const verified=await api<{id:string;name:string}>(tenantId,'/owner-lookup',{email:email.trim()});
      if(!isId(verified.id)||verified.id===selected.ownerId)throw Error('Choose a different verified internal account.');
      if(current())setOwner(verified);
    });}}>
      <label>Replacement staff account email <input type="email" value={email} required autoComplete="off" disabled={busy||disabled} onChange={e=>{setEmail(e.target.value);setOwner(null);setConfirmed(false);}}/></label>
      <button type="submit" disabled={busy||disabled}>Verify replacement owner</button>
    </form>
    {owner&&<><p>Transfer to {owner.name}.</p><label>Handoff reason <select value={reason} onChange={e=>setReason(e.target.value)} disabled={busy||disabled}>
      <option value="">Choose a reason</option><option value="owner-unavailable">Owner unavailable</option><option value="staffing-change">Staffing changed</option></select></label>
      <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I verified this task and replacement account.</label>
      <button type="button" disabled={disabled||busy||!confirmed||!reason} onClick={()=>void run(async current=>{
        const attempt:HandoffCommand={expectedVersion:selected.version,expectedOwnerUserId:selected.ownerId,nextOwnerUserId:owner.id,requestId:crypto.randomUUID(),reason,confirmed:true};
        setCommand(attempt);
        try{await api(tenantId,'/coordinator/'+selected.id+'/acknowledged-handoff',attempt);}catch{/* only recover by read */}
        if(current())await recover(selected,attempt,current);
      })}>Transfer acknowledged follow-up</button></>}
      <button type="button" disabled={busy||disabled} onClick={()=>setSelected(null)}>Cancel handoff</button>
    </>}
    {command&&<><p>Do not repeat the transfer until its exact receipt is verified. Reference {command.requestId}.</p>
      <button type="button" disabled={disabled||busy} onClick={()=>void run(current=>recover(selected,command,current))}>Check original handoff receipt</button>
      <button type="button" disabled={busy||disabled} onClick={()=>{setCommand(null);setSelected(null);setWorkload(null);}}>Close uncertain review and refresh workload</button>
    </>}
  </section>}
  {error&&<p role="alert">{error}</p>}
  {receipt&&<section aria-label="Acknowledged handoff receipt"><p role="status">Exact handoff recorded. Replacement owner must acknowledge again.</p>
    <p>Receipt {receipt.id} | Prior acknowledgement {receipt.previousAcknowledgedAt} | Due {receipt.due} | {receipt.contact==='opted-out'?'Do not contact':'No contact permission'}.</p></section>}
 </section>;
}
export function ChurchNewcomerCoordinator({tenantId,records,disabled,create,run,receiptId,onReassigned,onOptOut,onDueChanged}:{
  tenantId:string;records:IndustryRecord[];disabled:boolean;create:W['create'];run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
  receiptId?:string;onReassigned:(id:string)=>void;onOptOut:(id:string)=>void;onDueChanged?:()=>void;
}){
  const [optoutReceipt,setOptoutReceipt]=useState('');
  const [transfer,setTransfer]=useState<{id:string;version:number;prior:string;next:string;name:string;requestId:string}|null>(null);
  const [email,setEmail]=useState('');
  const [owner,setOwner]=useState<{id:string;name:string}|null>(null);
  const [checking,setChecking]=useState(false),[ownerError,setOwnerError]=useState('');
  const resolving=useRef(false);
  async function checkOwner(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(disabled||resolving.current)return;
    resolving.current=true;setChecking(true);setOwner(null);setOwnerError('');
    try{
      const verified=await api<{id:string;name:string}>(tenantId,'/owner-lookup',{email:email.trim()});
      if(typeof verified.id!=='string'||!verified.id||typeof verified.name!=='string'||!verified.name)
        throw new Error('The staff account could not be verified.');
      setOwner(verified);
    }catch(error){setOwnerError(error instanceof Error?error.message:'The staff account could not be verified.');}
    finally{resolving.current=false;setChecking(false);}
  }

  const rows=records.filter(row=>row.kind==='church_newcomer_intake');
  function intake(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(disabled||!owner||resolving.current||getActiveTenantId()!==tenantId)return;
    const form=event.currentTarget,f=new FormData(form);
    void run(()=>create({kind:'church_newcomer_intake',status:'assigned',title:'Newcomer internal intake',data:{
      reference:String(f.get('reference')),alias:String(f.get('alias')),visitDate:String(f.get('visitDate')),
      ownerUserId:owner.id,due:String(f.get('due')),contact:String(f.get('contact')),
    }}),()=>{form.reset();setOwner(null);setEmail('');});
  }
  return <details>
    <summary>Newcomer internal intake</summary>
    {optoutReceipt&&<p role="status">Exact permanent opt-out recorded. Receipt {optoutReceipt}. Nothing was sent.</p>}
    {receiptId&&<p role="status">Internal owner reassigned. Receipt {receiptId}. Nothing was sent.</p>}
    <p>Adult internal review only. Use a random VC- reference rather than a name, birth date, address, phone number, family details or contact information. No outreach permission or messages are created.</p>
    <Link href="/church-newcomer-followups">My newcomer follow-ups</Link>
    <ChurchNewcomerWorkload tenantId={tenantId} disabled={disabled} onReassigned={onReassigned} onDueChanged={onDueChanged}/>
    <form aria-label="Verify internal follow-up owner" onSubmit={event=>void checkOwner(event)} style={{display:'grid',gap:8}}>
      <label>Known staff account email <input type="email" value={email} autoComplete="off" required maxLength={254}
        disabled={disabled||checking||!!transfer} onChange={event=>{setEmail(event.target.value);setOwner(null);setOwnerError('');}}/></label>
      <button type="submit" disabled={disabled||checking||!!transfer}>Check staff account</button>
      {ownerError&&<p role="alert">{ownerError}</p>}
    </form>
    {owner&&<AnonymousIntakeBatch key={tenantId+':'+owner.id} tenantId={tenantId} owner={owner} disabled={disabled||checking||!!transfer} onChanged={()=>onDueChanged?.()}/>}
    <form aria-label="Record newcomer intake" onSubmit={intake}>
      <label>Opaque intake reference <input name="reference" required maxLength={23} placeholder="VC-8D3PKQ"/></label>
      <label>Optional first-name alias <input name="alias" maxLength={40}/></label>
      <label>Intake date <input name="visitDate" type="date" required/></label>
      <p role="status">{owner?'Assign to '+owner.name+'. Email stays out of intake.':'Verify the internal owner before recording intake.'}</p>
      <label>Internal review due date <input name="due" type="date" required/></label>
      <label>Contact preference <select name="contact">
        <option value="not-recorded">Not recorded; do not contact</option>
        <option value="opted-out">Explicit opt-out</option>
      </select></label>
      <button type="submit" disabled={disabled||!owner||checking||!!transfer}>Record private intake</button>
    </form>
    {rows.map(row=><article key={row.id} aria-label={String(row.data.reference)}>
      <h4>{String(row.data.reference)}</h4>
      <p>Due {String(row.data.due)} · {row.status} · {row.data.contact==='opted-out'?'Explicit opt-out':'No outreach permission recorded'}</p>
      {row.status==='assigned'&&!row.data.alias&&typeof row.data.ownerUserId==='string'&&owner&&owner.id!==row.data.ownerUserId&&
        <button type="button" disabled={disabled||checking||!!transfer} onClick={()=>setTransfer({id:row.id,version:row.version,
          prior:String(row.data.ownerUserId),next:owner.id,name:owner.name,requestId:crypto.randomUUID()})}>Review reassigning this unopened task</button>}
      {transfer?.id===row.id&&<form aria-label="Review exact internal owner transfer" onSubmit={event=>{
        event.preventDefault();
        if(disabled||!owner||owner.id!==transfer.next||row.version!==transfer.version||row.data.ownerUserId!==transfer.prior)return;
        const values=new FormData(event.currentTarget);
        if(values.get('confirmed')!=='on')return;
        void run(async()=>{
          const result=await api<{receipt:{id:string;fromVersion:number;resultVersion:number}}>(tenantId,'/'+row.id+'/reassign',{
            expectedVersion:transfer.version,expectedOwnerUserId:transfer.prior,nextOwnerUserId:transfer.next,
            requestId:transfer.requestId,reason:String(values.get('reason')),confirmed:true,
          });
          if(!result.receipt?.id||result.receipt.fromVersion!==transfer.version||result.receipt.resultVersion!==transfer.version+1)
            throw new Error('Transfer receipt was not verified. Retry the same review.');
          setTransfer(null);setOwner(null);setEmail('');onReassigned(result.receipt.id);
        });
      }}>
        <p>Assign the same internal due date and contact preference to {transfer.name}. The former owner loses access. Nothing is sent.</p>
        <label>Reason <select name="reason" required defaultValue=""><option value="">Select a reason</option>
          <option value="owner-unavailable">Owner unavailable</option><option value="staffing-change">Staffing changed</option></select></label>
        <label><input type="checkbox" name="confirmed" required/> I verified this exact task and replacement account.</label>
        <button type="submit" disabled={disabled||checking||owner?.id!==transfer.next||row.version!==transfer.version}>Confirm internal owner transfer</button>
        <button type="button" disabled={disabled} onClick={()=>setTransfer(null)}>Keep existing owner</button>
      </form>}
      <NewcomerOptOutAction tenantId={tenantId} id={row.id} version={row.version} contact={String(row.data.contact)} manager disabled={disabled||!!transfer}
        onDone={result=>{setOptoutReceipt(result.receipt.id);onOptOut(result.receipt.id);}}/>
    </article>)}
  </details>;
}
export default function ChurchNewcomerOwner(){
  const [tenant,setTenant]=useState(''),[rows,setRows]=useState<Task[]|null>(null);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [review,setReview]=useState<Review|null>(null);
  const [blockReview,setBlockReview]=useState<{row:Task;requestId:string}|null>(null);
  const [recovery,setRecovery]=useState<'check'|'unchanged'|null>(null);
  const [filter,setFilter]=useState<DueFilter>('all'),[loadedOn,setLoadedOn]=useState('');
  const filterId=useId();
  const busy=useRef(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setRows(null);setBlockReview(null);setReview(null);setRecovery(null);setFilter('all');setLoadedOn('');setMessage('');setError('Organization changed. Load follow-ups again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[]);
  async function run(task:()=>Promise<void>){
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await task();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify this action.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function load(){
    const active=getActiveTenantId();setRows(null);
    if(!active)throw new Error('Sign in and select your organization first.');
    const result=await api<{tasks:Task[]}>(active,'');
    if(active!==tenant)setFilter('all');
    setLoadedOn(new Date().toISOString().slice(0,10));
    setTenant(active);setRows(result.tasks);
  }
  function confirmSaved(saved:Task,attempt:Review){
    setRows(previous=>previous?.map(row=>row.id===attempt.row.id?saved:row)??null);
    setMessage('Internal task '+nextStatus(attempt)+'.');setReview(null);setRecovery(null);
  }
  async function submit(attempt:Review){
    setMessage('');
    try{
      const result=await api<{task:Task}>(tenant,'/'+attempt.row.id+'/action',{action:attempt.action,expectedVersion:attempt.row.version});
      if(!exactAction(result.task,attempt))throw new Error();
      confirmSaved(result.task,attempt);
    }catch{
      if(getActiveTenantId()===tenant){
        setRecovery('check');
        throw new Error('Could not confirm this exact follow-up action. Check the saved follow-up before trying again.');
      }
    }
  }
  async function checkSaved(attempt:Review){
    setMessage('');setRows(null);
    const result=await api<{tasks:Task[]}>(tenant,'');
    if(!Array.isArray(result.tasks))throw new Error('Could not check the saved follow-up.');
    const matches=result.tasks.filter(row=>row.id===attempt.row.id);
    const current=matches.length===1?matches[0]:undefined;
    setRows(result.tasks);
    setLoadedOn(new Date().toISOString().slice(0,10));
    if(exactAction(current,attempt)){
      setMessage('Internal task '+nextStatus(attempt)+'.');setReview(null);setRecovery(null);
    }else if(current&&sameTask(current,attempt.row)&&current.version===attempt.row.version&&current.status===attempt.row.status){
      setRecovery('unchanged');
    }else{
      setReview(null);setRecovery(null);
      throw new Error('This follow-up changed or is no longer assigned to you. No action was repeated.');
    }
  }
  function reportDependency(event:FormEvent<HTMLFormElement>,row:Task){
    event.preventDefault();const fields=new FormData(event.currentTarget);
    if(!blockReview||blockReview.row.id!==row.id||blockReview.row.version!==row.version||fields.get('confirmed')!=='on')return;
    const reason=String(fields.get('reason'));
    if(!Object.hasOwn(blockerLabels,reason))return;
    const input={expectedVersion:row.version,requestId:blockReview.requestId,reason,confirmed:true};
    void run(async()=>{
      const {receipt,task:saved}=await api<{receipt:{id:string;taskId:string;requestId:string;action:string;reason:string;resultVersion:number};task:Task}>(
        tenant,'/'+row.id+'/blocker',input);
      if(!receipt?.id||receipt.taskId!==row.id||receipt.requestId!==input.requestId||receipt.action!=='open'||receipt.reason!==reason||
        receipt.resultVersion!==row.version+1||!saved||saved.id!==row.id||saved.version!==receipt.resultVersion||saved.status!=='acknowledged'||
        saved.blocker?.id!==receipt.id||saved.blocker?.state!=='open'||!sameTask(saved,row))throw Error('Exact blocker was not confirmed. Retry the same review.');
      setRows(old=>old?.map(item=>item.id===row.id?saved:item)??null);
      setBlockReview(null);setMessage('Internal dependency recorded. Coordinator verification is required before task completion.');
    });
  }
  const visibleRows=filter==='all'?rows:rows?.filter(row=>{
    if(!loadedOn||!['assigned','acknowledged'].includes(row.status)||!exactDate(row.due))return false;
    return filter==='overdue'?row.due<loadedOn:row.due===loadedOn;
  });
  return <main style={{maxWidth:'42rem',padding:'1rem',margin:'auto'}}>
    <h1>My newcomer follow-ups</h1>
    <p>These tasks are for internal review only. Do not contact anyone from this record.</p>
    <button type="button" disabled={working||!!review||!!blockReview} onClick={()=>void run(load)}>Load my newcomer tasks</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {rows?.length===0&&<p>No newcomer tasks are assigned to this account.</p>}
    {!!rows?.length&&<div><label htmlFor={filterId}>Show follow-ups </label><select id={filterId} value={filter} disabled={working||!!review||!!blockReview} onChange={event=>{
      const value=event.currentTarget.value;
      if(value==='all'||value==='overdue'||value==='today')setFilter(value);
    }}><option value="all">All loaded tasks</option><option value="overdue">Overdue and open</option><option value="today">Due today and open</option></select></div>}
    {!!rows?.length&&filter!=='all'&&<p>Using the UTC date when tasks were loaded: {loadedOn}.</p>}
    {!!rows?.length&&filter!=='all'&&visibleRows?.length===0&&<p>No loaded open tasks match this date filter.</p>}
    {visibleRows?.map(row=><article key={row.id} aria-label={row.reference}>
      <h2>{row.reference}{row.alias?' · '+row.alias:''}</h2>
      <p>Intake {row.visitDate} · Due {row.due} · {row.status}</p>
      <p>{row.contact==='opted-out'?'Explicit opt-out: do not contact.':'No outreach permission recorded.'}</p>
      <NewcomerOptOutAction tenantId={tenant} id={row.id} version={row.version} contact={row.contact} manager={false} disabled={working||!!review||!!blockReview}
        onDone={result=>{
          const saved=result.task;
          if(!saved||saved.id!==row.id||saved.reference!==row.reference||saved.visitDate!==row.visitDate||saved.due!==row.due||
            saved.contact!=='opted-out'||saved.alias!==null||saved.version!==result.currentVersion||!['assigned','acknowledged','completed'].includes(saved.status)){
            setRows(null);setError('Opt-out receipt exists but the current task could not be verified. Reload follow-ups.');return;
          }
          setRows(previous=>previous?.map(task=>task.id===saved.id?saved:task)??null);
        }}/>
      {row.blocker?.state==='open'&&<p>Blocked: {blockerLabels[row.blocker.reason]}. Waiting for independent coordinator verification.</p>}
      {row.blocker?.state==='resolved'&&<p>Dependency resolved: {row.blocker.resolutionReason?resolutionLabels[row.blocker.resolutionReason]:'Reviewed'}. Continue internal work.</p>}
      {row.blockerEligible&&row.blocker?.state!=='open'&&blockReview?.row.id!==row.id&&<button type="button" disabled={working||!!review||!!blockReview}
        onClick={()=>setBlockReview({row,requestId:crypto.randomUUID()})}>Report internal work blocker</button>}
      {blockReview?.row.id===row.id&&blockReview.row.version===row.version&&<form aria-label="Report exact internal dependency" onSubmit={e=>reportDependency(e,row)}>
        <label>Internal blocker reason <select name="reason" defaultValue="" required><option value="">Choose reason</option>
          {Object.entries(blockerLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label><input name="confirmed" type="checkbox" required/> Confirm this internal work is blocked. No contact or personal details.</label>
        <button type="submit" disabled={working}>Record internal blocker</button><button type="button" disabled={working} onClick={()=>setBlockReview(null)}>Cancel blocker report</button>
      </form>}
      {row.status!=='completed'&&row.blocker?.state!=='open'&&<button type="button" disabled={working||!!review||!!blockReview} onClick={()=>{setRecovery(null);setMessage('');setReview({
        row,action:row.status==='assigned'?'acknowledge':'complete',
      });}}>{row.status==='assigned'?'Review task acknowledgement':'Review internal task completion'}</button>}
    </article>)}
    {review&&<section aria-label="Confirm internal follow-up action">
      <p>This records an internal workflow step only. No message is sent.</p>
      {recovery==='unchanged'&&<p>The follow-up is unchanged. You can retry the original action.</p>}
      {recovery==='check'?<button type="button" disabled={working} onClick={()=>void run(()=>checkSaved(review))}>Check saved follow-up</button>:
        <button type="button" disabled={working} onClick={()=>void run(()=>submit(review))}>Confirm {review.action}</button>}
      <button type="button" disabled={working} onClick={()=>{if(recovery==='check')setRows(null);setReview(null);setRecovery(null);setError('');}}>Go back</button>
    </section>}
  </main>;
}

type IntakeBatchPlan={ownerUserId:string;visitDate:string;due:string;references:string[];adultReferencesReviewed:true};
type IntakeBatchReview={facts:{ownerUserId:string;ownerName:string;visitDate:string;due:string;references:string[]};digest:string};
type IntakeBatchCommand={plan:IntakeBatchPlan;digest:string;requestId:string;confirmed:true};
function AnonymousIntakeBatch({tenantId,owner,disabled,onChanged}:{tenantId:string;owner:{id:string;name:string};disabled:boolean;onChanged:()=>void}){
 const [refs,setRefs]=useState(''),[visit,setVisit]=useState(''),[due,setDue]=useState(''),[reviewed,setReviewed]=useState(false),[review,setReview]=useState<IntakeBatchReview|null>(null),[plan,setPlan]=useState<IntakeBatchPlan|null>(null),[pending,setPending]=useState<IntakeBatchCommand|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const gate=useRef(false);
 const references=refs.split(/\s+/).filter(Boolean).map(r=>r.toUpperCase()),valid=references.length>=2&&references.length<=12&&new Set(references).size===references.length&&references.every(r=>/^VC-[A-Z0-9]{6,20}$/.test(r))&&exactDate(visit)&&exactDate(due)&&due>=visit;
 const clear=()=>{setPlan(null);setReview(null);setReviewed(false);};
 async function run(fn:()=>Promise<void>){if(gate.current||disabled)return;gate.current=true;setBusy(true);setNote('');try{await fn();}catch(e){setNote(e instanceof Error?e.message:'Exact intake batch unconfirmed.');}finally{gate.current=false;setBusy(false);}}
 async function preview(){const p={ownerUserId:owner.id,visitDate:visit,due,references,adultReferencesReviewed:true as const};setReview(null);setPlan(null);
   const v=await api<IntakeBatchReview>(tenantId,'/coordinator/intake-batch/review',p);
   if(v.facts?.ownerUserId!==owner.id||v.facts.visitDate!==visit||v.facts.due!==due||JSON.stringify(v.facts.references)!==JSON.stringify(references)||!/^[0-9a-f]{64}$/.test(v.digest))throw Error('Exact intake review unavailable.');setReview(v);setPlan(p);}
 async function confirm(c:IntakeBatchCommand){const v=await api<{requestId:string;ownerUserId:string;visitDate:string;due:string;intakes:{id:string;version:number;reference:string}[]}>(tenantId,'/coordinator/intake-batch/confirm',c);
   if(v.requestId!==c.requestId||v.ownerUserId!==c.plan.ownerUserId||v.visitDate!==c.plan.visitDate||v.due!==c.plan.due||!Array.isArray(v.intakes)||v.intakes.length!==c.plan.references.length||
      new Set(v.intakes.map(r=>r.id)).size!==c.plan.references.length||c.plan.references.some(ref=>!v.intakes.some(r=>r.reference===ref&&isId(r.id)&&r.version===1)))throw Error('Original intake batch unconfirmed. Retry the same request only.');
   setPending(null);clear();setRefs('');setNote('Created '+v.intakes.length+' separate anonymous adult follow-ups for the reviewed owner. No contact permission, outreach or message was created.');onChanged();
 }
 return <details style={{minWidth:0,overflowWrap:'anywhere'}}><summary>Record several anonymous adult intakes together</summary><p>Use existing random VC- references, not names or contact information. Each reference must represent a separate reviewed adult intake. Follow-up owner: {owner.name}.</p>
 {!pending&&<><label>Adult opaque intake references (one per line)<textarea value={refs} rows={4} maxLength={300} disabled={busy||disabled} onChange={e=>{setRefs(e.target.value);clear();}}/></label>
 <label>Common visit date<input type="date" value={visit} disabled={busy||disabled} onChange={e=>{setVisit(e.target.value);clear();}}/></label>
 <label>Internal follow-up due<input type="date" value={due} disabled={busy||disabled} onChange={e=>{setDue(e.target.value);clear();}}/></label>
 <label><input type="checkbox" checked={reviewed} disabled={busy||disabled} onChange={e=>{setReviewed(e.target.checked);setReview(null);setPlan(null);}}/> I reviewed each adult intake reference and the common internal owner/date. No contact preference is inferred.</label>
 <button type="button" disabled={busy||disabled||!valid||!reviewed} onClick={()=>void run(preview)}>Review anonymous adult intake batch</button></>}
 {review&&plan&&<section aria-label="Review anonymous adult intakes"><p>{review.facts.ownerName} - {review.facts.visitDate} / due {review.facts.due}</p><ul>{review.facts.references.map(r=><li key={r}>{r}</li>)}</ul>
 {!pending&&<button type="button" disabled={busy||disabled} onClick={()=>{const c={plan,digest:review.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(c);void run(()=>confirm(c));}}>Create reviewed internal follow-ups</button>}</section>}
 {pending&&<><button type="button" disabled={busy||disabled} onClick={()=>void run(()=>confirm(pending))}>Retry exact anonymous intake batch</button><button type="button" disabled={busy} onClick={()=>{setPending(null);clear();onChanged();}}>Close uncertain request and refresh</button></>}
 {note&&<p role="status">{note}</p>}</details>;
}
