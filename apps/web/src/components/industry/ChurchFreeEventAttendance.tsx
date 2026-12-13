'use client';
import { useRef,useState } from 'react';
import { getActiveTenantId } from '@/lib/auth';

const base='/api/modules/church-ops/industry-operations/free-event-attendance';
type Candidate={registrationId:string;registrationVersion:number;rosterId:string;name:string;alreadyRecorded:boolean};
type Receipt={id:string;registrationId:string;registrationVersion:number;eventVersion:number;date:string;rosterId:string;
  outcome:'attended'|'no-show';recordedAt:string};
type View={event:{id:string;title:string;date:string;status:'open'|'closed';version:number};candidates:Candidate[];confirmedCount:number;receipts:Receipt[]};
type Pending={candidate:Candidate;outcome:Receipt['outcome'];eventVersion:number;requestId:string};
class Failure extends Error{constructor(readonly status:number,message:string){super(message);}}
async function api<T>(tenantId:string,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization again.');
  const response=await fetch(base+'/'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reload before continuing.');
  const result=await response.json();
  if(!response.ok)throw new Failure(response.status,typeof result.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
export default function ChurchFreeEventAttendance({tenantId,eventId,disabled}:{
  tenantId:string;eventId:string;disabled:boolean;
}){
  const [view,setView]=useState<View|null>(null),[pending,setPending]=useState<Pending|null>(null);
  const [adult,setAdult]=useState(false),[observed,setObserved]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const inFlight=useRef(false);
  async function run(action:()=>Promise<void>){
    if(disabled||inFlight.current)return;
    inFlight.current=true;setBusy(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify this action.');}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function refresh(){setView(await api<View>(tenantId,eventId));}
  function choose(candidate:Candidate,outcome:Receipt['outcome']){
    if(!view)return;
    setAdult(false);setObserved(false);setPending({candidate,outcome,eventVersion:view.event.version,requestId:crypto.randomUUID()});
  }
  async function send(){
    if(!pending||!adult||!observed)return;
    try{
      const outcome=await api<{receipt:Receipt}>(tenantId,eventId,{registrationId:pending.candidate.registrationId,
        registrationVersion:pending.candidate.registrationVersion,eventVersion:pending.eventVersion,rosterId:pending.candidate.rosterId,
        outcome:pending.outcome,adultVerified:true,observedVerified:true,requestId:pending.requestId});
      if(!outcome.receipt.id)throw new Error('Receipt was not confirmed.');
      setMessage('Receipt '+outcome.receipt.id+' · '+outcome.receipt.outcome);
      setPending(null);await refresh();
    }catch(e){
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setView(null);}
      throw e;
    }
  }
  return <details>
    <summary>Adult attendance and no-show receipts</summary>
    <p>Use only verified adults with a confirmed seat and an exact active roster link. Attendance does not release the seat or change the waitlist. It is not a child check-in or notification.</p>
    <button type="button" disabled={disabled||busy||!!pending} onClick={()=>void run(refresh)}>Load linked confirmed seats</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {view&&<>
      <p>{view.candidates.length} linked eligible roster entries of {view.confirmedCount} confirmed seats. Staff must still verify adult eligibility.</p>
      {view.event.status!=='closed'&&<p>Close registration before recording outcomes.</p>}
      {view.candidates.length>0&&<ul aria-label="Exact confirmed roster links">{view.candidates.map(row=><li key={row.registrationId}>
        <strong>{row.name}</strong> · Registration v{row.registrationVersion}
        {row.alreadyRecorded?<p>Attendance receipt already recorded.</p>:view.event.status==='closed'&&<>
          <button type="button" disabled={disabled||busy||!!pending} onClick={()=>choose(row,'attended')}>Review attended for {row.name}</button>
          <button type="button" disabled={disabled||busy||!!pending} onClick={()=>choose(row,'no-show')}>Review no-show for {row.name}</button>
        </>}
      </li>)}</ul>}
      {view.receipts.length>0&&<ul aria-label="Locked event attendance receipts">{view.receipts.map(row=><li key={row.id}>
        {row.date} · {row.outcome} · Registration v{row.registrationVersion} · Receipt {row.id}
      </li>)}</ul>}
    </>}
    {pending&&<section aria-label="Confirm adult attendance outcome">
      <p>{pending.candidate.name} · {pending.outcome}. This receipt is immutable; it does not book, cancel or send anything.</p>
      <label><input type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)}/> I verified the exact confirmed adult roster entry.</label>
      <label><input type="checkbox" checked={observed} onChange={e=>setObserved(e.target.checked)}/> I verified the attendance outcome for this actual event.</label>
      <button type="button" disabled={!adult||!observed||disabled||busy} onClick={()=>void run(send)}>
        {error?'Retry exact receipt':pending.outcome==='attended'?'Confirm attended':'Confirm no-show'}</button>
      <button type="button" disabled={busy} onClick={()=>setPending(null)}>Go back</button>
    </section>}
  </details>;
}
