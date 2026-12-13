'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Hold={jobId:string;offerHash:string;holdHash:string;heldAt:string};
type Desk={jobs:{jobId:string;offerHash:string;missing:('verified-property-timezone'|'local-start-and-end')[];hold:Hold|null}[];history:Hold[]};
type Props={tenantId:string};
export default function PropertyVendorVisitHandoff(props:Props){
 return <DeskBody key={props.tenantId} {...props}/>;
}
function DeskBody({tenantId}:Props){
 const base='/api/modules/hoa-property-management/vendor-visit-handoff';
 const [desk,setDesk]=useState<Desk|null>(null);
 const [error,setError]=useState('');
 const [recorded,setRecorded]=useState<Hold|null>(null);
 const [busy,setBusy]=useState(false);
 const current=useRef<AbortController|null>(null);
 async function request<T>(signal:AbortSignal,path='',body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(base+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
   method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  return await response.json() as T;
 }
 function begin(){
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  setBusy(true);setError('');return controller;
 }
 function fail(status:unknown){
  if(status===401||status===403||status===404){setDesk(null);setRecorded(null);}
  setError(status===409?'The accepted offer changed. Refresh the queue.':
   status===401||status===403?'Current HOA manager access is required.':'Could not confirm the scheduling hold.');
 }
 async function refresh(){
  const c=begin();
  try{const data=await request<Desk>(c.signal);if(!c.signal.aborted)setDesk(data);}
  catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }

 useEffect(()=>{void refresh();return()=>current.current?.abort();},[tenantId]);
 async function submit(event:FormEvent<HTMLFormElement>,job:Desk['jobs'][number]){
  event.preventDefault();if(!desk||busy)return;
  const c=begin();
  try{
   const saved=await request<Hold>(c.signal,'/'+encodeURIComponent(job.jobId)+'/hold',{offerHash:job.offerHash,internalHoldConfirmed:true});
   if(c.signal.aborted)return;
   setRecorded(saved);
   setDesk({...desk,jobs:desk.jobs.map(item=>item.jobId===job.jobId?{...item,hold:saved}:item),
    history:[saved,...desk.history.filter(item=>item.holdHash!==saved.holdHash)]});
  }catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Vendor visit readiness" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Vendor visit readiness</h2>
  <p>These accepted assignments are not scheduled. A trusted property time zone and local start and end are required. Nothing is sent to the vendor.</p>
  <div><button type="button" disabled={busy} onClick={()=>void refresh()}>Refresh assignments</button></div>
  {error&&<p role="alert">{error}</p>}
  {recorded&&<p role="status">Internal hold recorded. No visit booked.</p>}
  {desk&&desk.jobs.length===0&&<p>No active accepted assignments need visit review.</p>}
  {desk?.jobs.map(job=><article key={job.jobId} aria-label={'Assignment '+job.jobId}>
    <h3>Assignment {job.jobId}</h3>
    <ul>{job.missing.map(field=><li key={field}>{field==='verified-property-timezone'?'Verified property time zone missing':'Local start and end missing'}</li>)}</ul>
    {job.hold?<p>Internal hold recorded for this offer.</p>:<form onSubmit={event=>void submit(event,job)}>
      <button type="submit" disabled={busy}>Record internal scheduling hold</button>
    </form>}
  </article>)}
  {desk&&desk.history.length>0&&<details><summary>Scheduling hold history</summary><ul>
   {desk.history.map(item=><li key={item.holdHash}>{item.jobId}: {item.heldAt}</li>)}
  </ul></details>}
 </section>;
}
