'use client';
import Link from 'next/link';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';
type W=ReturnType<typeof useIndustryRecords>;
const base='/api/modules/church-ops/industry-operations/service-followups';
type Cue={id:string;status:string;time:string;version:number};
type Archive={id:string;title:string;serviceVersion:number;date:string;time:string;closedAt:string;cueArchiveTruncated:boolean;cues:Cue[]};
type Task={id:string;title:string;status:string;version:number;team:string;due:string;task:string;acknowledgedAt:string|null;completedAt:string|null};
async function api<T>(tenant:string,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const response=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before continuing.');
  const result=await response.json();
  if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
function RunSheet({archive}:{archive:Archive}) {
  return <section aria-label="Original run-sheet archive">
    <h4>{archive.title} · archived cue index</h4>
    <p>{archive.date} at {archive.time} · Service v{archive.serviceVersion} · Archive {archive.id}</p>
    <p>Recorded at service closure. This copy excludes notes, instructions, volunteer identities and attachments.</p>
    {archive.cueArchiveTruncated&&<p>The archive contains the first 1,000 timed cues; this run sheet exceeded the display limit.</p>}
    {archive.cues.length?<ol>{archive.cues.map(cue=><li key={cue.id}>Cue at {cue.time} · {cue.status} · v{cue.version}</li>)}</ol>:<p>No timed cues were recorded.</p>}
  </section>;
}
export function ChurchServiceFollowupCoordinator({tenantId,service,records,disabled,create,run}:{
  tenantId:string;service:IndustryRecord;records:IndustryRecord[];disabled:boolean;create:W['create'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
}) {
  const [archive,setArchive]=useState<Archive|null>(null),[working,setWorking]=useState(false);
  const busy=useRef(false);
  const rows=records.filter(row=>row.kind==='church_service_followup'&&row.data.serviceId===service.id);
  async function inspect(){
    if(busy.current||disabled)return;
    busy.current=true;setWorking(true);
    try{await run(async()=>setArchive((await api<{archive:Archive}>(tenantId,'/manager/'+service.id+'/archive')).archive));}
    finally{busy.current=false;setWorking(false);}
  }
  function assign(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!archive||disabled)return;
    const form=event.currentTarget,data=new FormData(form);
    void run(()=>create({kind:'church_service_followup',status:'assigned',title:String(data.get('title')),data:{
      serviceId:service.id,team:String(data.get('team')),due:String(data.get('due')),task:String(data.get('task')),ownerUserId:String(data.get('owner')).trim(),
    }}),()=>form.reset());
  }
  if(service.status!=='completed')return null;
  return <details>
    <summary>Team handoff and after-action tasks</summary>
    <p>Assign a named team and one exact accountable member. This does not send a notification or grant broader workspace access.</p>
    <Link href="/church-followups">My assigned service follow-ups</Link>
    <p><button type="button" disabled={disabled||working} onClick={()=>void inspect()}>Load original archived run sheet</button></p>
    {archive&&<><RunSheet archive={archive}/><form aria-label="Assign after-action task" onSubmit={assign}>
      <label>Task title <input name="title" required maxLength={160}/></label>
      <label>Responsible team <input name="team" required maxLength={90}/></label>
      <label>Verified owner account ID <input name="owner" required maxLength={36}/></label>
      <label>Due date <input name="due" type="date" required/></label>
      <label>Operational task only (no private or family details) <textarea name="task" required maxLength={450}/></label>
      <button type="submit" disabled={disabled}>Assign handoff task</button>
    </form></>}
    <ul aria-label="Assigned follow-ups">{rows.map(row=><li key={row.id}>{row.title} · {String(row.data.team)} · {row.status}
      {row.data.acknowledgedAt?' · Owner acknowledged':''}{row.data.completedAt?' · Owner completed':''}
    </li>)}</ul>
  </details>;
}
type QueueTask={
  id:string;version:number;title:string;team:string;task:string;status:'assigned'|'acknowledged';
  ownerUserId:string;ownerCurrentMember:boolean;assignedAt:string;acknowledgedAt:string|null;
  due:{state:'overdue'|'due-today'|'upcoming'|'clock-unverified'|'date-unverified';dueDate:string|null;localToday:string|null;timeZone:string|null};
  source:{serviceId:string;archiveId:string;title:string;serviceVersion:number;date:string;time:string;closedAt:string}|null;
};
const dueLabels:Record<QueueTask['due']['state'],string>={
  overdue:'Overdue','due-today':'Due today',upcoming:'Upcoming',
  'clock-unverified':'Campus clock not verified','date-unverified':'Due date not verified',
};
export function ChurchServiceFollowupQueue({tenantId,disabled}:{tenantId:string;disabled:boolean}){
  const [queue,setQueue]=useState<{tasks:QueueTask[];nextDueId:string|null}|null>(null);
  const [archive,setArchive]=useState<Archive|null>(null),[error,setError]=useState(''),[working,setWorking]=useState(false);
  const busy=useRef(false);
  async function load(action:()=>Promise<void>){
    if(busy.current||disabled)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify the manager handoff queue.');}
    finally{busy.current=false;setWorking(false);}
  }
  const next=queue?.tasks.find(row=>row.id===queue.nextDueId);
  return <details>
    <summary>Manager after-service handoff queue</summary>
    <p>Only recorded due dates are used. A task is overdue after its due date ends in the verified campus clock. No due time is assumed. Legacy services without a verified clock are listed separately.</p>
    <button type="button" disabled={disabled||working} onClick={()=>void load(async()=>{
      setQueue(null);setArchive(null);setQueue(await api(tenantId,'/manager/queue'));
    })}>Load manager handoff queue</button>
    {error&&<p role="alert">{error}</p>}
    {queue&&<section aria-label="Open after-service handoffs">
      <h3>Open after-service handoffs</h3>
      {queue.tasks.length===0?<p>No pending or acknowledged handoffs.</p>:<>
        <p>{queue.tasks.filter(row=>row.due.state==='overdue').length} overdue · {queue.tasks.filter(row=>row.due.state==='due-today').length} due today</p>
        {next?<p>Next recorded campus due: <strong>{next.title}</strong> · {String(next.due.dueDate)} ({String(next.due.timeZone)})</p>
          :<p>No verified upcoming campus due date in this queue.</p>}
        {queue.tasks.map(row=><article key={row.id} aria-label={row.title} style={{paddingBlock:'0.7rem',borderBottom:'1px solid currentColor',overflowWrap:'anywhere'}}>
          <h4>{row.title}</h4>
          <p>{dueLabels[row.due.state]} · {row.due.dueDate??'No verified recorded date'}{row.due.timeZone?' · '+row.due.timeZone:''}</p>
          <p>{row.team} · {row.status==='acknowledged'?'Owner acknowledged':'Awaiting owner acknowledgement'} · Task v{row.version}</p>
          <p>Exact owner account: {row.ownerUserId}{row.ownerCurrentMember?'':' · No current organization membership verified'}</p>
          <p>Assigned UTC: <time dateTime={row.assignedAt}>{row.assignedAt}</time>{row.acknowledgedAt&&<> · Acknowledged UTC: <time dateTime={row.acknowledgedAt}>{row.acknowledgedAt}</time></>}</p>
          <p>{row.task}</p>
          {row.source?<><p>Archived source: {row.source.title} · {row.source.date} at {row.source.time} · source v{row.source.serviceVersion}</p>
            <button type="button" disabled={disabled||working} onClick={()=>void load(async()=>{
              setArchive(null);
              const result=await api<{archive:Archive}>(tenantId,'/manager/'+row.source!.serviceId+'/archive');
              if(result.archive.id!==row.source!.archiveId)throw new Error('Source archive changed; reload the queue.');
              setArchive(result.archive);
            })}>Open original archive for {row.title}</button></>:<p>Original archive is unavailable for review.</p>}
        </article>)}
      </>}
    </section>}
    {archive&&<RunSheet archive={archive}/>}
  </details>;
}

export default function ChurchServiceFollowupOwner(){
  const [tenant,setTenant]=useState(''),[rows,setRows]=useState<Task[]|null>(null),[archive,setArchive]=useState<Archive|null>(null);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [review,setReview]=useState<{row:Task;action:'acknowledge'|'complete'}|null>(null);
  const busy=useRef(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setRows(null);setArchive(null);setReview(null);setMessage('');setError('Organization changed. Load your tasks again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[]);
  async function run(action:()=>Promise<void>){
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify this action.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function fetchMine(){
    const active=getActiveTenantId();
    setRows(null);setArchive(null);
    if(!active)throw new Error('Sign in and select your organization first.');
    const result=await api<{tasks:Task[]}>(active,'');
    setTenant(active);setRows(result.tasks);
  }
  return <main style={{maxWidth:'42rem',padding:'1rem',margin:'auto'}}>
    <h1>My assigned service follow-ups</h1>
    <button type="button" disabled={working||!!review} onClick={()=>void run(fetchMine)}>Load my follow-ups</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {rows?.length===0&&<p>No tasks are assigned to this account.</p>}
    {rows?.map(row=><article key={row.id} aria-label={row.title}>
      <h2>{row.title}</h2><p>{row.team} · due {row.due} · {row.status}</p><p>{row.task}</p>
      <button type="button" disabled={working||!!review} onClick={()=>void run(async()=>{
        setArchive(null);setArchive((await api<{archive:Archive}>(tenant,'/'+row.id+'/archive')).archive);
      })}>Open original run-sheet archive</button>
      {row.status!=='completed'&&<button type="button" disabled={working||!!review} onClick={()=>setReview({
        row,action:row.status==='assigned'?'acknowledge':'complete',
      })}>{row.status==='assigned'?'Review acknowledgement':'Review completion'}</button>}
    </article>)}
    {archive&&<RunSheet archive={archive}/>}
    {review&&<section aria-label="Confirm owner task action">
      <p>{review.action==='acknowledge'?'Acknowledge that you own this task. This does not complete it.':'Record that you completed this task.'}</p>
      <button type="button" disabled={working} onClick={()=>void run(async()=>{
        const result=await api<{task:Task}>(tenant,'/'+review.row.id+'/action',{action:review.action,expectedVersion:review.row.version});
        setRows(previous=>previous?.map(row=>row.id===result.task.id?result.task:row)??null);
        setMessage('Task '+result.task.status+'.');setReview(null);
      })}>Confirm {review.action}</button>
      <button type="button" disabled={working} onClick={()=>setReview(null)}>Go back</button>
    </section>}
  </main>;
}
