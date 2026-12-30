'use client';
import ChurchPublicDirectoryReview from './ChurchPublicDirectoryReview';
import ChurchFreeEventReadiness from './ChurchFreeEventReadiness';
import ChurchEventCapacityReduction from './ChurchEventCapacityReduction';

import Link from 'next/link';
import ChurchFreeEventAttendance from './ChurchFreeEventAttendance';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/free-events';
type Event={id:string;title:string;date:string;time:string;location:string;version:number;status:'open'|'closed';
  registrationStatus:'confirmed'|'waitlisted'|null;registrationId:string|null;registrationVersion?:number|null;seatCount?:number|null;capacity?:number;household?:boolean};
type Registration={id:string;version:number;status:'confirmed'|'waitlisted';userId:string;seatCount?:number};
type Command={eventId:string;eventVersion:number;requestId:string}&({action:'register'|'cancel'}|{action:'register-cohort';seatCount:number;adultLeadAttested:true;confirmed:true}|{action:'cancel-cohort';registrationId:string;registrationVersion:number;expectedStatus:'confirmed'|'waitlisted';seatCount:number;confirmed:true}|{action:'reduce-cohort'|'increase-cohort';registrationId:string;registrationVersion:number;expectedStatus:'confirmed'|'waitlisted';seatCount:number;newSeatCount:number;adultLeadAttested:true;confirmed:true});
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
type RepeatOccurrence={date:string;time:string;location:string;capacity:string};
type RepeatInput={sourceVersion:number;title:string;dates:string[];time:string;location:string;capacity:string};
type RepeatReview={sourceId:string;sourceVersion:number;title:string;occurrences:RepeatOccurrence[];digest:string};
type RepeatCommand=RepeatInput&{digest:string;requestId:string;confirmed:true};
function RecurringPrivateEventDrafts({tenantId,sources,disabled,reload}:{tenantId:string;sources:IndustryRecord[];disabled:boolean;reload:()=>void}){
  const [selected,setSelected]=useState(''),[first,setFirst]=useState(''),[count,setCount]=useState(4),[interval,setInterval]=useState(7);
  const [review,setReview]=useState<RepeatReview|null>(null),[input,setInput]=useState<RepeatInput|null>(null),[pending,setPending]=useState<RepeatCommand|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const active=useRef(false),source=sources.find(r=>r.id===selected);
  const reset=()=>{setReview(null);setInput(null);setMessage('');};
  async function act(command?:RepeatCommand){
    if(active.current||disabled||!source||getActiveTenantId()!==tenantId)return;
    active.current=true;setBusy(true);setMessage('');
    const path='/'+source.id+'/coordinator/repeat-drafts';
    try{
      if(command){
        const result=await request<{sourceId:string;sourceVersion:number;requestId:string;drafts:{id:string;version:number;title:string;status:string;data:RepeatOccurrence}[]}>(tenantId,path+'/confirm',command);
        if(result.sourceId!==source.id||result.sourceVersion!==command.sourceVersion||result.requestId!==command.requestId||!Array.isArray(result.drafts)||result.drafts.length!==command.dates.length||new Set(result.drafts.map(d=>d.id)).size!==command.dates.length||
           !command.dates.every(date=>result.drafts.some(d=>d.id!==source.id&&d.version===1&&d.status==='draft'&&d.title===command.title&&d.data.date===date&&d.data.time===command.time&&d.data.location===command.location&&d.data.capacity===command.capacity)))throw Error('Exact private drafts could not be verified. Retry the same request, not a new batch.');
        setPending(null);setReview(null);setInput(null);setMessage('Created '+result.drafts.length+' private event drafts. Review and open each separately.');reload();
      }else{
        if(!first||count<2||count>12||![7,14,28].includes(interval)||!Number.isInteger(count)||first<=String(source.data.date))throw Error('Choose a first date after the source and 2 to 12 occurrences.');
        const start=Date.parse(first+'T00:00:00Z');if(!Number.isFinite(start))throw Error('Choose a valid date.');
        const dates=Array.from({length:count},(_,i)=>new Date(start+i*interval*86400000).toISOString().slice(0,10));
        const next={sourceVersion:source.version,title:source.title,time:String(source.data.time),location:String(source.data.location),capacity:String(source.data.capacity),dates};
        const result=await request<RepeatReview>(tenantId,path+'/review',next);
        if(result.sourceId!==source.id||result.sourceVersion!==source.version||result.title!==next.title||!Array.isArray(result.occurrences)||result.occurrences.length!==dates.length||!dates.every((date,i)=>{const d=result.occurrences[i];return d.date===date&&d.time===next.time&&d.location===next.location&&d.capacity===next.capacity;})||!/^[a-f0-9]{64}$/.test(result.digest))throw Error('Exact repeat event review unavailable.');
        setInput(next);setReview(result);
      }
    }catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setInput(null);setReview(null);}setMessage(e instanceof Error?e.message:'Repeat event request unconfirmed.');}
    finally{active.current=false;setBusy(false);}
  }
  return <details><summary>Plan multiple private repeat events</summary><section aria-label="Plan recurring private free events" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <p>Reuse one closed event's time, location and seat limit for several dates. Review the actual schedule; each saved draft remains private until separately opened. No registration, approval, or notice is copied.</p>
    <label>Repeat event source<select value={selected} disabled={disabled||busy||!!pending} onChange={e=>{setSelected(e.target.value);reset();}}><option value="">Choose a closed event</option>{sources.map(s=><option key={s.id} value={s.id}>{s.title} - {String(s.data.date)}</option>)}</select></label>
    <label>First repeat date<input type="date" value={first} disabled={disabled||busy||!!pending} onChange={e=>{setFirst(e.target.value);reset();}}/></label>
    <label>Number of event drafts<input type="number" min={2} max={12} value={count} disabled={disabled||busy||!!pending} onChange={e=>{setCount(Number(e.target.value));reset();}}/></label>
    <label>Repeat interval<select value={interval} disabled={disabled||busy||!!pending} onChange={e=>{setInterval(Number(e.target.value));reset();}}><option value={7}>Every week</option><option value={14}>Every two weeks</option><option value={28}>Every four weeks</option></select></label>
    <button type="button" disabled={!source||!first||disabled||busy||!!pending} onClick={()=>void act()}>Review all repeat event dates</button>
    {review&&input&&<div><strong>{review.title} - {input.time}, {input.location}, {input.capacity} seats per draft</strong><ul>{review.occurrences.map(d=><li key={d.date}>{d.date}</li>)}</ul>
      <button type="button" disabled={disabled||busy||!!pending} onClick={()=>{const cmd={...input,digest:review.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(cmd);void act(cmd);}}>Create all reviewed private drafts</button></div>}
    {pending&&<button type="button" disabled={disabled||busy} onClick={()=>void act(pending)}>Retry exact recurring draft request</button>}
    {message&&<p role="status">{message}</p>}
  </section></details>;
}
export type ChurchCapacityReceipt={eventId:string;receiptId:string;capacity:number;promotedCount:number};
export function ChurchFreeEventCoordinator({tenantId,records,disabled,create,update,run,reload,onCapacityReceipt}:{
  tenantId:string;records:IndustryRecord[];disabled:boolean;create:Workflow['create'];update:Workflow['update'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
  reload:()=>void;onCapacityReceipt:(receipt:ChurchCapacityReceipt)=>void;
}) {
  const [queue,setQueue]=useState<{eventId:string;eventVersion:number;rows:Registration[]}|null>(null);
  const [confirm,setConfirm]=useState('');
  const [capacityReview,setCapacityReview]=useState<{id:string;version:number;requestId:string}|null>(null);
  const [draftReview,setDraftReview]=useState<{id:string;version:number;tenantId:string;action:'edit'|'open'}|null>(null);
  const [closeReview,setCloseReview]=useState<{tenantId:string;id:string;version:number;status:'draft'|'open'}|null>(null);
  const [queueWorking,setQueueWorking]=useState(false);
  const [templateId,setTemplateId]=useState('');
  const [templateDraft,setTemplateDraft]=useState<{sourceId:string;sourceVersion:number;tenantId:string;title:string;date:string;time:string;location:string;capacity:string}|null>(null);
  const [templateError,setTemplateError]=useState('');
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
  function saveDraft(event:FormEvent<HTMLFormElement>,row:IndustryRecord) {
    event.preventDefault();
    if(draftReview?.action!=='edit'||draftReview.id!==row.id||draftReview.version!==row.version||
      draftReview.tenantId!==tenantId||row.tenantId!==tenantId||row.status!=='draft'||getActiveTenantId()!==tenantId)return;
    const fields=new FormData(event.currentTarget),title=String(fields.get('title')).trim(),data={
      date:String(fields.get('date')),time:String(fields.get('time')),location:String(fields.get('location')).trim(),capacity:String(fields.get('capacity')),
    };
    void transact(async()=>{
      await update(row,{title,data},saved=>saved.id===row.id&&saved.tenantId===tenantId&&saved.kind===row.kind&&
        saved.version===row.version+1&&saved.status==='draft'&&saved.title===title&&Object.entries(data).every(([key,value])=>String(saved.data[key])===value));
      setDraftReview(null);
    });
  }
  const closedTemplates=events.filter(row=>row.tenantId===tenantId&&row.status==='closed').sort((a,b)=>String(b.data.date).localeCompare(String(a.data.date)));
  function prepareTemplate() {
    if(disabled||queueWorking||getActiveTenantId()!==tenantId)return;
    const source=closedTemplates.find(row=>row.id===templateId);
    if(!source)return;
    setTemplateError('');
    setTemplateDraft({sourceId:source.id,sourceVersion:source.version,tenantId,title:source.title,date:'',
      time:String(source.data.time),location:String(source.data.location),capacity:String(source.data.capacity)});
  }
  function saveTemplate(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft=templateDraft;
    if(!draft||disabled||queueWorking||draft.tenantId!==tenantId||getActiveTenantId()!==tenantId)return;
    const source=closedTemplates.find(row=>row.id===draft.sourceId&&row.version===draft.sourceVersion);
    if(!source){setTemplateError('The source event changed. Choose the current closed event again.');return;}
    const title=draft.title.trim(),data={date:draft.date,time:draft.time,location:draft.location.trim(),capacity:draft.capacity};
    if(data.date<=String(source.data.date)){setTemplateError('Choose a new date after the original event.');return;}
    if(events.some(row=>row.tenantId===tenantId&&row.status!=='closed'&&row.title.trim().toLowerCase()===title.toLowerCase()&&
      String(row.data.date)===data.date&&String(row.data.time)===data.time&&String(row.data.location).trim().toLowerCase()===data.location.toLowerCase())){
      setTemplateError('A matching current event is already in this workspace. Review it instead of creating another draft.');return;
    }
    setTemplateError('');
    void transact(async()=>{
      await create({kind:'church_free_event',status:'draft',title,data},saved=>saved.tenantId===tenantId&&saved.id!==source.id&&
        saved.kind==='church_free_event'&&saved.status==='draft'&&saved.title===title&&Object.entries(data).every(([key,value])=>String(saved.data[key])===value));
      setTemplateDraft(null);setTemplateId('');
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
    {closedTemplates.length>0&&<section aria-label="Prepare a repeat free event" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
      <h4>Plan the next repeat event</h4>
      <p>Reuse a previous event's title, time, location and seat limit as editable starting points. Registrations, waitlists, attendance, readiness records and approvals do not carry forward.</p>
      {!templateDraft?<><label>Previous closed event <select value={templateId} disabled={disabled||queueWorking} onChange={event=>setTemplateId(event.target.value)}>
        <option value="">Choose a closed event</option>
        {closedTemplates.map(row=><option key={row.id} value={row.id}>{row.title} — {String(row.data.date)} — {String(row.data.location)}</option>)}
      </select></label><button type="button" disabled={disabled||queueWorking||!templateId} onClick={prepareTemplate}>Prepare next event draft</button></>:
      <form aria-label="Review new repeat event draft" onSubmit={saveTemplate} style={{display:'grid',gap:8,minWidth:0}}>
        <p>Confirm the new date, available location and appropriate seat limit. This creates only a new private draft; opening registration remains separate.</p>
        <label>Repeat event title <input required maxLength={160} value={templateDraft.title} onChange={event=>setTemplateDraft({...templateDraft,title:event.target.value})}/></label>
        <label>New event date <input type="date" required value={templateDraft.date} onChange={event=>setTemplateDraft({...templateDraft,date:event.target.value})}/></label>
        <label>Repeat event local time <input type="time" required value={templateDraft.time} onChange={event=>setTemplateDraft({...templateDraft,time:event.target.value})}/></label>
        <label>Repeat event location <input required maxLength={120} value={templateDraft.location} onChange={event=>setTemplateDraft({...templateDraft,location:event.target.value})}/></label>
        <label>Reviewed seat limit <input type="number" required min={1} max={200} value={templateDraft.capacity} onChange={event=>setTemplateDraft({...templateDraft,capacity:event.target.value})}/></label>
        <label><input type="checkbox" required/> I reviewed the new schedule and seat limit.</label>
        <button type="submit" disabled={disabled||queueWorking}>Create reviewed private repeat draft</button>
        <button type="button" disabled={queueWorking} onClick={()=>{setTemplateDraft(null);setTemplateError('');}}>Cancel repeat event draft</button>
      </form>}
      {templateError&&<p role="alert">{templateError}</p>}
    </section>}
    {closedTemplates.length>0&&<RecurringPrivateEventDrafts key={tenantId+':repeat-drafts'} tenantId={tenantId} sources={closedTemplates} disabled={disabled||queueWorking} reload={reload}/>}
    {events.map(row=>{
      const reviewing=closeReview?.id===row.id&&closeReview.tenantId===tenantId;
      const closeCurrent=reviewing&&row.tenantId===tenantId&&row.version===closeReview.version&&row.status===closeReview.status;
      return <article key={row.id} aria-label={row.title}>
      <h4>{row.title}</h4><p>{String(row.data.date)} at {String(row.data.time)} · {String(row.data.location)} · {String(row.data.capacity)} seats · {row.status}</p>
      {row.status==='draft'&&draftReview?.id!==row.id&&<div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        <button type="button" disabled={disabled||queueWorking||!!draftReview||!!closeReview} onClick={()=>setDraftReview({id:row.id,version:row.version,tenantId,action:'edit'})}>Edit private event draft</button>
        <button type="button" disabled={disabled||queueWorking||!!draftReview||!!closeReview} onClick={()=>setDraftReview({id:row.id,version:row.version,tenantId,action:'open'})}>Open to signed-in organization members</button>
      </div>}
      {draftReview?.id===row.id&&<section aria-label="Prepare private event" style={{display:'grid',gap:8,overflowWrap:'anywhere',minWidth:0}}>
        {draftReview.version!==row.version||draftReview.tenantId!==tenantId||row.status!=='draft'?
          <p role="status">This draft changed. Cancel and review the current event before making changes.</p>:
          draftReview.action==='edit'?<form aria-label="Edit private event schedule" onSubmit={event=>saveDraft(event,row)} style={{display:'grid',gap:8}}>
            <p>Correct the schedule and seat limit before sharing the event. This draft stays private.</p>
            <label>Event title <input name="title" required maxLength={160} defaultValue={row.title}/></label>
            <label>Event date <input name="date" type="date" required defaultValue={String(row.data.date)}/></label>
            <label>Local event time <input name="time" type="time" required defaultValue={String(row.data.time)}/></label>
            <label>Event location <input name="location" required maxLength={120} defaultValue={String(row.data.location)}/></label>
            <label>Seat capacity <input name="capacity" type="number" min={1} max={200} required defaultValue={String(row.data.capacity)}/></label>
            <button type="submit" disabled={disabled||queueWorking}>Save current private draft</button>
          </form>:<div aria-label="Review exact event publication" role="group">
            <p>Open {row.title} on {String(row.data.date)} at {String(row.data.time)}, {String(row.data.location)}, with {String(row.data.capacity)} seats?</p>
            <p>Signed-in members of this organization will be able to register. The schedule will be locked. Nothing is sent.</p>
            <button type="button" disabled={disabled||queueWorking} onClick={()=>void transact(async()=>{
              if(getActiveTenantId()!==tenantId||row.tenantId!==tenantId)return;
              await update(row,{status:'open'},saved=>saved.id===row.id&&saved.tenantId===tenantId&&saved.kind===row.kind&&
                saved.version===row.version+1&&saved.status==='open'&&saved.title===row.title&&
                Object.entries(row.data).every(([key,value])=>String(saved.data[key])===String(value)));
              setDraftReview(null);
            })}>Confirm open registration</button>
          </div>}
        <button type="button" disabled={queueWorking} onClick={()=>setDraftReview(null)}>Cancel draft review</button>
      </section>}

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
      {row.status==='open'&&<ChurchQueueReconciliation key={'fifo:'+tenantId+':'+row.id+':'+row.version} tenantId={tenantId} event={row} disabled={disabled||queueWorking} onChanged={()=>{setQueue(null);reload();}}/>}
      {row.status!=='draft'&&<ChurchEventCapacityReduction key={'reduce:'+tenantId+':'+row.id} tenantId={tenantId} event={row} disabled={disabled||queueWorking} reload={reload}/>}
      {(row.status==='draft'||row.status==='open')&&row.tenantId===tenantId&&!reviewing&&
        <button type="button" disabled={disabled||queueWorking||!!draftReview} onClick={()=>{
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
      <ChurchPublicDirectoryReview key={row.id+':'+row.version+':public-review'} source={row} disabled={disabled||queueWorking}/>
      {row.status!=='draft'&&<button type="button" disabled={disabled||queueWorking} onClick={()=>void transact(()=>refresh(row.id))}>Load coordinator queue</button>}
      {row.status!=='draft'&&<ChurchFreeEventReadiness key={'readiness:'+tenantId+':'+row.id+':'+row.version}
        tenantId={tenantId} event={row} records={records} disabled={disabled}/>}
      {row.status!=='draft'&&<ChurchFreeEventAttendance key={tenantId+'-'+row.id} tenantId={tenantId} eventId={row.id} disabled={disabled}/>}
      {queue?.eventId===row.id&&<section aria-label="Coordinator queue">
        <p>{queue.rows.filter(r=>r.status==='confirmed').length} confirmed · {queue.rows.filter(r=>r.status==='waitlisted').length} waitlisted</p>
        {queue.rows.some(r=>(r.seatCount??1)>1)&&<p>{queue.rows.filter(r=>r.status==='confirmed').reduce((n,r)=>n+(r.seatCount??1),0)} reserved seats · {queue.rows.filter(r=>r.status==='waitlisted').reduce((n,r)=>n+(r.seatCount??1),0)} waiting seats. Whole households are promoted together in FIFO order.</p>}
        <ul>{queue.rows.map(r=><li key={r.id}>Account {r.userId} · {r.status}{(r.seatCount??1)>1&&` - Household ${r.seatCount} seats`}
          <button type="button" disabled={disabled||queueWorking||queue.eventVersion!==row.version||!Number.isSafeInteger(r.version)||r.version<1} onClick={()=>setConfirm(r.id)}>Review removal</button>
          {confirm===r.id&&<section aria-label="Confirm exact registration removal">
            <p>{(r.seatCount??1)>1?`Remove the entire ${r.seatCount}-seat household reservation? No partial seat or attendance claim is made.`:r.status==='confirmed'?'Remove this confirmed seat? If registration is still open, the next eligible waiting account can be promoted.':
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
  const [cohortAvailable,setCohortAvailable]=useState(false),[cohort,setCohort]=useState<Event|null>(null),[partySize,setPartySize]=useState(2),[adult,setAdult]=useState(false);
  const [resize,setResize]=useState<Event|null>(null),[newSize,setNewSize]=useState(1),[increaseSeats,setIncreaseSeats]=useState(false);
  const [pending,setPending]=useState<Command|null>(null),[result,setResult]=useState(''),[error,setError]=useState('');
  const [working,setWorking]=useState(false),busy=useRef(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setEvents(null);setTenant('');setPending(null);setCohort(null);setResize(null);setCohortAvailable(false);setAdult(false);setResult('');setError('Organization changed. Load events again.');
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
    const result=await request<{events:Event[];cohortAvailable?:boolean}>(active,'');
    setTenant(active);setEvents(result.events);setCohortAvailable(result.cohortAvailable===true);
  }
  async function send() {
    if(!pending)return;
    try {
      let receipt:{receiptId:string;status:string;seatCount?:number};
      const household=pending.action==='register-cohort'||pending.action==='cancel-cohort'||(pending.action==='reduce-cohort'||pending.action==='increase-cohort');
      const expectedSeats=(pending.action==='reduce-cohort'||pending.action==='increase-cohort')?pending.newSeatCount:household?pending.seatCount:undefined;
      try{receipt=await request(tenant,'/request',pending);}catch(e){if(!household||e instanceof Failure&&[400,403,404,409].includes(e.status))throw e;
       const saved=await request<{receiptId:string;status:string;requestId:string;eventId:string;eventVersion:number;action:string;seatCount:number;previousSeatCount?:number;registrationId?:string;registrationVersion?:number;expectedStatus?:string;resultRegistrationVersion?:number}>(tenant,'/household-receipt/'+pending.requestId);
       if(saved.requestId!==pending.requestId||saved.eventId!==pending.eventId||saved.eventVersion!==pending.eventVersion||saved.action!==pending.action||saved.seatCount!==expectedSeats||(pending.action==='reduce-cohort'||pending.action==='increase-cohort')&&(saved.previousSeatCount!==pending.seatCount||saved.registrationId!==pending.registrationId||saved.registrationVersion!==pending.registrationVersion||saved.expectedStatus!==pending.expectedStatus||![pending.registrationVersion+1,pending.registrationVersion+2].includes(saved.resultRegistrationVersion??0)))throw Error('Original reservation receipt not confirmed.');receipt=saved;
      }
      if(household&&receipt.seatCount!==expectedSeats)throw Error('Exact household seat count was not verified.');
      if(!receipt.receiptId)throw new Error('The response was not confirmed.');
      setPending(null);setCohort(null);setResize(null);setAdult(false);
      setResult('Request recorded: '+receipt.status+(receipt.seatCount?'; '+receipt.seatCount+' seats':'')+'. Receipt '+receipt.receiptId);
      await refresh();
    } catch(e) {
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setEvents(null);setCohort(null);setResize(null);setAdult(false);throw e;}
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
      {row.registrationStatus&&<p>Your registration: {row.registrationStatus}{(row.household||(row.seatCount??1)>1)?` · Household ${row.seatCount} seats`:''}</p>}
      {(row.registrationStatus||row.status==='open')&&<button type="button" disabled={working||!!pending||!!cohort||!!resize} onClick={()=>{
        const exact={eventId:row.id,eventVersion:row.version,requestId:crypto.randomUUID()};
        if(row.registrationStatus&&(row.household||(row.seatCount??1)>1)){if(!row.registrationId||!row.registrationVersion||!row.seatCount)return;setPending({...exact,action:'cancel-cohort',registrationId:row.registrationId,registrationVersion:row.registrationVersion,expectedStatus:row.registrationStatus,seatCount:row.seatCount,confirmed:true});}
        else setPending({...exact,action:row.registrationStatus?'cancel':'register'});
      }}>{row.registrationStatus?'Review cancellation':'Request a free seat'}</button>}
      {cohortAvailable&&row.status==='open'&&!row.registrationStatus&&(row.capacity??1)>=2&&<button type="button" disabled={working||!!pending||!!cohort||!!resize} onClick={()=>{setCohort(row);setPartySize(2);setAdult(false);}}>Request household seats</button>}
      {cohortAvailable&&row.status==='open'&&row.registrationStatus&&(row.seatCount??1)>1&&row.registrationId&&row.registrationVersion&&
      <button type="button" disabled={working||!!pending||!!cohort||!!resize} onClick={()=>{setResize(row);setIncreaseSeats(false);setNewSize(Math.max(1,(row.seatCount??2)-1));setAdult(false);}}>Reduce household seats</button>}
      {cohortAvailable&&row.status==='open'&&row.registrationStatus==='confirmed'&&row.household&&(row.seatCount??1)<Math.min(6,row.capacity??1)&&row.registrationId&&row.registrationVersion&&
      <button type="button" disabled={working||!!pending||!!cohort||!!resize} onClick={()=>{setResize(row);setIncreaseSeats(true);setNewSize((row.seatCount??1)+1);setAdult(false);}}>Request extra household seats</button>}

    </article>)}
    {resize&&!pending&&<section aria-label={increaseSeats?"Review extra household seats":"Review reduced household seats"} style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:12,border:'1px solid currentColor'}}>
      <h3>{resize.title}: {increaseSeats?'increase':'reduce'} {resize.seatCount} household seats</h3><p>{increaseSeats?'Extra places can be confirmed only if enough unclaimed seats remain and nobody is waiting. Your original confirmed places stay unchanged if refused. No companion identity is collected.':'Keep one seat for yourself and release only extra seats you no longer need. Your original queue position is preserved. The whole-party FIFO queue may fill available seats; no companion identity is collected.'}</p>
      <label>{increaseSeats?'Larger total including you':'Smaller total including you'} <select style={{minHeight:44,width:'100%'}} value={newSize} onChange={e=>{setNewSize(Number(e.target.value));setAdult(false);}}>{(increaseSeats?Array.from({length:Math.min(6,resize.capacity??1)-(resize.seatCount??1)},(_,i)=>(resize.seatCount??1)+i+1):Array.from({length:(resize.seatCount??2)-1},(_,i)=>i+1)).map(n=><option key={n} value={n}>{n}</option>)}</select></label>
      <label><input type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)}/> {increaseSeats?'I am the adult lead and confirm these extra places are needed.':'I am the adult lead and confirm these seats are no longer needed.'}</label>
      <button type="button" disabled={!adult||working} onClick={()=>{if(!resize.registrationId||!resize.registrationVersion||!resize.registrationStatus||!resize.seatCount)return;
        setPending({eventId:resize.id,eventVersion:resize.version,requestId:crypto.randomUUID(),action:increaseSeats?'increase-cohort':'reduce-cohort',registrationId:resize.registrationId,registrationVersion:resize.registrationVersion,expectedStatus:resize.registrationStatus,seatCount:resize.seatCount,newSeatCount:newSize,adultLeadAttested:true,confirmed:true});
      }}>{increaseSeats?'Review exact extra household seats':'Review exact reduced household'}</button>
      <button type="button" disabled={working} onClick={()=>{setResize(null);setAdult(false);}}>Keep current household seats</button>
    </section>}
    {cohort&&!pending&&<section aria-label="Review household reservation" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:12,border:'1px solid currentColor'}}>
      <h3>{cohort.title} · Household reservation</h3><p>Reserve the total number of places for your group, including yourself. No names, ages, contacts or information about companions is collected. If all places are not available, your entire household waits together.</p>
      <label>Total seats including you <select style={{minHeight:44,width:'100%'}} value={partySize} onChange={e=>{setPartySize(Number(e.target.value));setAdult(false);}}>{Array.from({length:Math.min(6,cohort.capacity??2)-1},(_,i)=>i+2).map(n=><option key={n} value={n}>{n}</option>)}</select></label>
      <label><input type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)}/> I am the adult lead of this household and am requesting these places for our group.</label>
      <button type="button" style={{minHeight:44}} disabled={!adult||working} onClick={()=>setPending({eventId:cohort.id,eventVersion:cohort.version,requestId:crypto.randomUUID(),action:'register-cohort',seatCount:partySize,adultLeadAttested:true,confirmed:true})}>Review exact household request</button>
      <button type="button" style={{minHeight:44}} onClick={()=>{setCohort(null);setAdult(false);}}>Cancel household review</button>
    </section>}
    {pending&&<section aria-label="Confirm event request">
      <p>{pending.action==='register-cohort'?`Request all ${pending.seatCount} household seats together. No individual companion data is collected.`:pending.action==='cancel-cohort'?`Cancel the entire ${pending.seatCount}-seat household request? This releases all confirmed places if any.`:pending.action==='increase-cohort'?`Request ${pending.newSeatCount} total household seats instead of ${pending.seatCount}? Existing confirmed seats stay unchanged unless extra places are available and nobody is waiting.`:pending.action==='reduce-cohort'?`Reduce your household from ${pending.seatCount} to ${pending.newSeatCount} seats? This may promote the oldest eligible whole party.`:pending.action==='register'?'Request one seat for your account. You may be waitlisted.':'This cancels your seat or waitlist place.'}</p>
      <button type="button" disabled={working} onClick={()=>void run(send)}>{error?'Retry same request':pending.action==='increase-cohort'?'Confirm extra seats':pending.action==='reduce-cohort'?'Confirm fewer seats':pending.action==='register'||pending.action==='register-cohort'?'Confirm request':'Confirm cancellation'}</button>
      {!error&&<button type="button" disabled={working} onClick={()=>setPending(null)}>Go back</button>}
    </section>}
  </main>;
}

type QueueReview={eventId:string;eventVersion:number;capacity:number;reservedSeats:number;availableSeats:number;partySizes:number[];promotedSeats:number;digest:string};
function ChurchQueueReconciliation({tenantId,event,disabled,onChanged}:{tenantId:string;event:IndustryRecord;disabled:boolean;onChanged:()=>void}){
 const [review,setReview]=useState<QueueReview|null>(null),[pending,setPending]=useState<{eventVersion:number;requestId:string;digest:string;confirmed:true}|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const gate=useRef(false),path='/'+event.id+'/coordinator/reconcile-queue';
 async function run(fn:()=>Promise<void>){if(gate.current||disabled)return;gate.current=true;setBusy(true);setNote('');try{await fn();}catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setReview(null);}setNote(e instanceof Error?e.message:'Queue action unconfirmed.');}finally{gate.current=false;setBusy(false);}}
 async function preview(){setReview(null);const r=await request<QueueReview>(tenantId,path+'/review',{eventVersion:event.version});
   if(r.eventId!==event.id||r.eventVersion!==event.version||r.capacity!==Number(event.data.capacity)||!Number.isInteger(r.reservedSeats)||r.reservedSeats<0||r.availableSeats!==r.capacity-r.reservedSeats||
      !Array.isArray(r.partySizes)||r.partySizes.some(n=>!Number.isInteger(n)||n<1||n>6)||r.promotedSeats!==r.partySizes.reduce((n,s)=>n+s,0)||r.promotedSeats>r.availableSeats||!/^[0-9a-f]{64}$/.test(r.digest))throw Error('Exact queue review unavailable.');setReview(r);}
 async function confirm(command:NonNullable<typeof pending>){
   const result=await request<Omit<QueueReview,'digest'>&{requestId:string;promotedParties:number}>(tenantId,path+'/confirm',command);
   if(!review||result.requestId!==command.requestId||result.eventId!==event.id||result.eventVersion!==event.version||result.capacity!==review.capacity||result.reservedSeats!==review.reservedSeats||
    result.promotedParties!==review.partySizes.length||result.promotedSeats!==review.promotedSeats||JSON.stringify(result.partySizes)!==JSON.stringify(review.partySizes))throw Error('Original queue result unconfirmed. Retry only this same request.');
   setPending(null);setReview(null);setNote('Confirmed '+result.promotedParties+' eligible parties ('+result.promotedSeats+' seats). No message sent.');onChanged();
 }
 return <details><summary>Fill available places from the current waitlist</summary><p>Recheck eligibility after staffing or membership changes. The existing FIFO rule picks whole eligible parties; you cannot choose people, split a household, or increase the seat limit.</p>
 <button type="button" disabled={disabled||busy||!!pending} onClick={()=>void run(preview)}>Review current eligible FIFO places</button>
 {review&&<section aria-label="Reviewed FIFO promotion"><p>{review.availableSeats} available places. {review.partySizes.length?review.partySizes.length+' eligible parties fit ('+review.promotedSeats+' seats).':'No eligible whole party currently fits.'}</p>
 {review.partySizes.length>0&&!pending&&<button type="button" disabled={disabled||busy} onClick={()=>{const command={eventVersion:event.version,requestId:crypto.randomUUID(),digest:review.digest,confirmed:true as const};setPending(command);void run(()=>confirm(command));}}>Confirm reviewed FIFO promotion</button>}</section>}
 {pending&&<><button type="button" disabled={disabled||busy} onClick={()=>void run(()=>confirm(pending))}>Retry same FIFO reconciliation</button><button type="button" disabled={disabled||busy} onClick={()=>{setPending(null);setReview(null);onChanged();}}>Close uncertain action and reload</button></>}
 {note&&<p role="status">{note}</p>}</details>;
}
