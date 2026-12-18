'use client';
import ChurchFreeEventReadiness from './ChurchFreeEventReadiness';

import Link from 'next/link';
import ChurchFreeEventAttendance from './ChurchFreeEventAttendance';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/free-events';
type Event={id:string;title:string;date:string;time:string;location:string;version:number;status:'open'|'closed';
  registrationStatus:'confirmed'|'waitlisted'|null;registrationId:string|null};
type Registration={id:string;version:number;status:'confirmed'|'waitlisted';userId:string};
type Command={eventId:string;eventVersion:number;action:'register'|'cancel';requestId:string};
class Failure extends Error {constructor(readonly status:number,message:string){super(message);}}
async function request<T>(tenant:string,path:string,body?:unknown):Promise<T> {
  if(getActiveTenantId()!==tenant)throw new Error('Select this organization again.');
  const response=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before proceeding.');
  const content=await response.json();
  if(!response.ok)throw new Failure(response.status,typeof content.error==='string'?content.error:'Could not verify this request.');
  return content as T;
}
type Workflow=ReturnType<typeof useIndustryRecords>;
export type ChurchCapacityReceipt={eventId:string;receiptId:string;capacity:number;promotedCount:number};
export function ChurchFreeEventCoordinator({tenantId,records,disabled,create,update,run,reload,onCapacityReceipt}:{
  tenantId:string;records:IndustryRecord[];disabled:boolean;create:Workflow['create'];update:Workflow['update'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
  reload:()=>void;onCapacityReceipt:(receipt:ChurchCapacityReceipt)=>void;
}) {
  const [queue,setQueue]=useState<{eventId:string;eventVersion:number;rows:Registration[]}|null>(null);
  const [confirm,setConfirm]=useState('');
  const [capacityReview,setCapacityReview]=useState<{id:string;version:number;requestId:string}|null>(null);
  const [closeReview,setCloseReview]=useState<{tenantId:string;id:string;version:number;status:'draft'|'open'}|null>(null);
  const [queueWorking,setQueueWorking]=useState(false);
  const busy=useRef(false);
  const events=records.filter(row=>row.kind==='church_free_event');
  const refresh=async(eventId:string)=>{
    const result=await request<{eventId:string;eventVersion:number;registrations:Registration[]}>(tenantId,'/'+eventId+'/coordinator');
    if(result.eventId!==eventId||!Number.isSafeInteger(result.eventVersion)||result.eventVersion<1||!Array.isArray(result.registrations))throw new Error('Reload the exact event queue before reviewing a removal.');
    setQueue({eventId,eventVersion:result.eventVersion,rows:result.registrations});setConfirm('');
  };
  async function transact(action:()=>Promise<void>) {
    if(busy.current||disabled)return;
    busy.current=true;setQueueWorking(true);
    try{await run(action);}
    finally{busy.current=false;setQueueWorking(false);}
  }
  function raiseCapacity(event:FormEvent<HTMLFormElement>,row:IndustryRecord){
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    if(!capacityReview||row.id!==capacityReview.id||row.version!==capacityReview.version||fields.get('verified')!=='on')return;
    void transact(async()=>{
      const saved=await request<{receiptId:string;capacity:number;promotedCount:number}>(tenantId,'/'+row.id+'/coordinator/increase-capacity',{
        eventVersion:row.version,expectedCapacity:Number(row.data.capacity),capacity:Number(fields.get('capacity')),
        requestId:capacityReview.requestId,seatLimitVerified:true,confirmed:true,reason:String(fields.get('reason')),
      });
      onCapacityReceipt({eventId:row.id,...saved});setCapacityReview(null);reload();
    });
  }
  function createEvent(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget,values=new FormData(form);
    void run(()=>create({kind:'church_free_event',status:'draft',title:String(values.get('title')),data:{
      date:String(values.get('date')),time:String(values.get('time')),location:String(values.get('location')),capacity:String(values.get('capacity')),
    }}),()=>form.reset());
  }
  return <details>
    <summary>Free events and waitlists</summary>
    <p>Opening registration makes the date and location visible to signed-in members of this organization. No public admissions, payments or notifications.</p>
    <Link href="/church-events">My organization events</Link>
    <form aria-label="Draft free event" onSubmit={createEvent}>
      <label>Event title <input name="title" required maxLength={160}/></label>
      <label>Event date <input name="date" type="date" required/></label>
      <label>Local event time <input name="time" type="time" required/></label>
      <label>Event location <input name="location" required maxLength={120}/></label>
      <label>Seat capacity <input name="capacity" type="number" min={1} max={200} required/></label>
      <button type="submit" disabled={disabled}>Save private event draft</button>
    </form>
    {events.map(row=>{
      const reviewing=closeReview?.id===row.id&&closeReview.tenantId===tenantId;
      const closeCurrent=reviewing&&row.tenantId===tenantId&&row.version===closeReview.version&&row.status===closeReview.status;
      return <article key={row.id} aria-label={row.title}>
      <h4>{row.title}</h4><p>{String(row.data.date)} at {String(row.data.time)} · {String(row.data.location)} · {String(row.data.capacity)} seats · {row.status}</p>
      {row.status==='draft'&&<button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{status:'open'}))}>Open to signed-in organization members</button>}
      {row.status==='open'&&Number(row.data.capacity)<200&&capacityReview?.id!==row.id&&
        <button type="button" disabled={disabled||queueWorking} onClick={()=>setCapacityReview({
          id:row.id,version:row.version,requestId:crypto.randomUUID(),
        })}>Review higher registration limit</button>}
      {capacityReview?.id===row.id&&capacityReview.version!==row.version&&<p role="status">The event changed. Close this review and load the current version.</p>}
      {capacityReview?.id===row.id&&<form aria-label="Review exact registration limit increase" onSubmit={event=>raiseCapacity(event,row)}>
        <p>Existing confirmed registrations remain. The earliest eligible waitlist members fill newly available places.
          This changes the internal registration limit, not any room approval or prior attendance record. Nothing is sent.</p>
        <label>New registration limit <input type="number" name="capacity" min={Number(row.data.capacity)+1} max={200} required/></label>
        <label>Reason for increasing <select name="reason" defaultValue="" required>
          <option value="">Choose a reason</option><option value="more-staffed-seats">More staffed places available</option>
          <option value="seating-plan-reviewed">Seating plan reviewed</option><option value="operational-limit-raised">Staffing limit raised</option>
        </select></label>
        <label><input type="checkbox" name="verified" required/> I verified that the new internal registration limit is appropriate.</label>
        <button type="submit" disabled={disabled||queueWorking||capacityReview.version!==row.version}>Confirm registration limit increase</button>
        <button type="button" disabled={queueWorking} onClick={()=>setCapacityReview(null)}>Keep current limit</button>
      </form>}
      {(row.status==='draft'||row.status==='open')&&row.tenantId===tenantId&&!reviewing&&
        <button type="button" disabled={disabled||queueWorking} onClick={()=>{
          if(getActiveTenantId()!==tenantId||!Number.isSafeInteger(row.version)||row.version<1||
            (row.status!=='draft'&&row.status!=='open'))return;
          setCloseReview({tenantId,id:row.id,version:row.version,status:row.status});
        }}>Review registration close</button>}
      {reviewing&&<section aria-label="Review exact registration close">
        {closeCurrent?<p>Close {row.title} on {String(row.data.date)} at {String(row.data.time)} · {String(row.data.location)}?
          Registration cannot be reopened. Existing records are kept. No message is sent.</p>:
          <p role="status">This event changed. Cancel this review and review the current event before closing.</p>}
        <button type="button" disabled={disabled||queueWorking||!closeCurrent} onClick={()=>{
          if(disabled||busy.current||!closeCurrent)return;
          setCloseReview(null);
          if(getActiveTenantId()!==tenantId)return;
          void transact(async()=>{
            await update(row,{status:'closed'},saved=>saved.tenantId===tenantId&&saved.id===row.id&&
              saved.kind===row.kind&&saved.status==='closed'&&saved.version===row.version+1);
          });
        }}>Confirm registration close</button>
        <button type="button" disabled={queueWorking} onClick={()=>setCloseReview(null)}>Cancel close review</button>
      </section>}
      {row.status!=='draft'&&<button type="button" disabled={disabled||queueWorking} onClick={()=>void transact(()=>refresh(row.id))}>Load coordinator queue</button>}
      {row.status!=='draft'&&<ChurchFreeEventReadiness key={'readiness:'+tenantId+':'+row.id+':'+row.version}
        tenantId={tenantId} event={row} records={records} disabled={disabled}/>}
      {row.status!=='draft'&&<ChurchFreeEventAttendance key={tenantId+'-'+row.id} tenantId={tenantId} eventId={row.id} disabled={disabled}/>}
      {queue?.eventId===row.id&&<section aria-label="Coordinator queue">
        <p>{queue.rows.filter(r=>r.status==='confirmed').length} confirmed · {queue.rows.filter(r=>r.status==='waitlisted').length} waitlisted</p>
        <ul>{queue.rows.map(r=><li key={r.id}>Account {r.userId} · {r.status}
          <button type="button" disabled={disabled||queueWorking||queue.eventVersion!==row.version||!Number.isSafeInteger(r.version)||r.version<1} onClick={()=>setConfirm(r.id)}>Review removal</button>
          {confirm===r.id&&<section aria-label="Confirm exact registration removal">
            <p>{r.status==='confirmed'?'Remove this confirmed seat? If registration is still open, the next eligible waiting account can be promoted.':
              'Remove only this waitlist entry? This does not give up a confirmed seat.'}</p>
            <button type="button" disabled={disabled||queueWorking||queue.eventVersion!==row.version} onClick={()=>void transact(async()=>{
              try{
                await request(tenantId,'/'+row.id+'/coordinator/remove',{registrationId:r.id,eventVersion:queue.eventVersion,
                  registrationVersion:r.version,expectedStatus:r.status,confirmed:true});
              }catch(e){
                if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setQueue(null);setConfirm('');}
                throw e;
              }
              await refresh(row.id);
            })}>Remove this registration</button>
            <button type="button" disabled={queueWorking} onClick={()=>setConfirm('')}>Keep registration</button>
          </section>}
        </li>)}</ul>
      </section>}
    </article>;
    })}
  </details>;
}

export default function ChurchFreeEventMember() {
  const [events,setEvents]=useState<Event[]|null>(null),[tenant,setTenant]=useState('');
  const [pending,setPending]=useState<Command|null>(null),[result,setResult]=useState(''),[error,setError]=useState('');
  const [working,setWorking]=useState(false),busy=useRef(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setEvents(null);setTenant('');setPending(null);setResult('');setError('Organization changed. Load events again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[]);
  async function run(action:()=>Promise<void>) {
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify the request.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function refresh() {
    setEvents(null);
    const active=getActiveTenantId();
    if(!active)throw new Error('Sign in and select your organization first.');
    const result=await request<{events:Event[]}>(active,'');
    setTenant(active);setEvents(result.events);
  }
  async function send() {
    if(!pending)return;
    try {
      const receipt=await request<{receiptId:string;status:string}>(tenant,'/request',pending);
      if(!receipt.receiptId)throw new Error('The response was not confirmed.');
      setPending(null);
      setResult('Request recorded: '+receipt.status+'. Receipt '+receipt.receiptId);
      await refresh();
    } catch(e) {
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setEvents(null);throw e;}
      throw new Error('Could not confirm the result. Retry this same request before taking a different action.');
    }
  }
  return <main style={{maxWidth:'42rem',margin:'auto',padding:'1rem'}}>
    <h1>My organization events</h1>
    <p>Free attendance for signed-in organization members. If seats are full, your account can join the waitlist. Refresh this page to check status; no notice is sent.</p>
    <button type="button" disabled={working||!!pending} onClick={()=>void run(refresh)}>Load available events</button>
    {error&&<p role="alert">{error}</p>}{result&&<p role="status">{result}</p>}
    {events?.length===0&&<p>No organization events to show.</p>}
    {events?.map(row=><article key={row.id} aria-label={row.title}>
      <h2>{row.title}</h2><p>{row.date} at {row.time} · {row.location} · {row.status==='closed'?'Registration closed':'Registration open'}</p>
      {row.registrationStatus&&<p>Your registration: {row.registrationStatus}</p>}
      {(row.registrationStatus||row.status==='open')&&<button type="button" disabled={working||!!pending} onClick={()=>setPending({
        eventId:row.id,eventVersion:row.version,action:row.registrationStatus?'cancel':'register',requestId:crypto.randomUUID(),
      })}>{row.registrationStatus?'Review cancellation':'Request a free seat'}</button>}
    </article>)}
    {pending&&<section aria-label="Confirm event request">
      <p>{pending.action==='register'?'Request one seat for your account. You may be waitlisted.':'This cancels your seat or waitlist place.'}</p>
      <button type="button" disabled={working} onClick={()=>void run(send)}>{error?'Retry same request':pending.action==='register'?'Confirm request':'Confirm cancellation'}</button>
      {!error&&<button type="button" disabled={working} onClick={()=>setPending(null)}>Go back</button>}
    </section>}
  </main>;
}
