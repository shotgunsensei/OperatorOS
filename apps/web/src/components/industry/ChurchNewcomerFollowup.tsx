'use client';
import Link from 'next/link';
import { useEffect,useId,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

type W=ReturnType<typeof useIndustryRecords>;
const base='/api/modules/church-ops/industry-operations/newcomer-followups';
type Task={id:string;reference:string;alias:string|null;version:number;status:string;visitDate:string;due:string;contact:string};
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
export function ChurchNewcomerCoordinator({tenantId,records,disabled,create,update,run,receiptId,onReassigned}:{
  tenantId:string;records:IndustryRecord[];disabled:boolean;create:W['create'];update:W['update'];run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
  receiptId?:string;onReassigned:(id:string)=>void;
}){
  const [confirm,setConfirm]=useState('');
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
    {receiptId&&<p role="status">Internal owner reassigned. Receipt {receiptId}. Nothing was sent.</p>}
    <p>Adult internal review only. Use a random VC- reference rather than a name, birth date, address, phone number, family details or contact information. No outreach permission or messages are created.</p>
    <Link href="/church-newcomer-followups">My newcomer follow-ups</Link>
    <form aria-label="Verify internal follow-up owner" onSubmit={event=>void checkOwner(event)} style={{display:'grid',gap:8}}>
      <label>Known staff account email <input type="email" value={email} autoComplete="off" required maxLength={254}
        disabled={disabled||checking||!!transfer} onChange={event=>{setEmail(event.target.value);setOwner(null);setOwnerError('');}}/></label>
      <button type="submit" disabled={disabled||checking||!!transfer}>Check staff account</button>
      {ownerError&&<p role="alert">{ownerError}</p>}
    </form>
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
      {row.data.contact!=='opted-out'&&<button type="button" disabled={disabled} onClick={()=>setConfirm(row.id)}>Review explicit opt-out</button>}
      {confirm===row.id&&<button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{data:{contact:'opted-out'}}),()=>setConfirm(''))}>Record permanent opt-out</button>}
    </article>)}
  </details>;
}
export default function ChurchNewcomerOwner(){
  const [tenant,setTenant]=useState(''),[rows,setRows]=useState<Task[]|null>(null);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [review,setReview]=useState<Review|null>(null);
  const [recovery,setRecovery]=useState<'check'|'unchanged'|null>(null);
  const [filter,setFilter]=useState<DueFilter>('all'),[loadedOn,setLoadedOn]=useState('');
  const filterId=useId();
  const busy=useRef(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setRows(null);setReview(null);setRecovery(null);setFilter('all');setLoadedOn('');setMessage('');setError('Organization changed. Load follow-ups again.');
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
  const visibleRows=filter==='all'?rows:rows?.filter(row=>{
    if(!loadedOn||!['assigned','acknowledged'].includes(row.status)||!exactDate(row.due))return false;
    return filter==='overdue'?row.due<loadedOn:row.due===loadedOn;
  });
  return <main style={{maxWidth:'42rem',padding:'1rem',margin:'auto'}}>
    <h1>My newcomer follow-ups</h1>
    <p>These tasks are for internal review only. Do not contact anyone from this record.</p>
    <button type="button" disabled={working||!!review} onClick={()=>void run(load)}>Load my newcomer tasks</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {rows?.length===0&&<p>No newcomer tasks are assigned to this account.</p>}
    {!!rows?.length&&<div><label htmlFor={filterId}>Show follow-ups </label><select id={filterId} value={filter} disabled={working||!!review} onChange={event=>{
      const value=event.currentTarget.value;
      if(value==='all'||value==='overdue'||value==='today')setFilter(value);
    }}><option value="all">All loaded tasks</option><option value="overdue">Overdue and open</option><option value="today">Due today and open</option></select></div>}
    {!!rows?.length&&filter!=='all'&&<p>Using the UTC date when tasks were loaded: {loadedOn}.</p>}
    {!!rows?.length&&filter!=='all'&&visibleRows?.length===0&&<p>No loaded open tasks match this date filter.</p>}
    {visibleRows?.map(row=><article key={row.id} aria-label={row.reference}>
      <h2>{row.reference}{row.alias?' · '+row.alias:''}</h2>
      <p>Intake {row.visitDate} · Due {row.due} · {row.status}</p>
      <p>{row.contact==='opted-out'?'Explicit opt-out: do not contact.':'No outreach permission recorded.'}</p>
      {row.status!=='completed'&&<button type="button" disabled={working||!!review} onClick={()=>{setRecovery(null);setMessage('');setReview({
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
