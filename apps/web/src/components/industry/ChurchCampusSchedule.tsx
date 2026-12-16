'use client';
import { useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';
type W=ReturnType<typeof useIndustryRecords>;
type Review={seriesId:string;date:string;time:string;location:string;title:string;campus:string;timeZone:string;
  versionEffectiveFrom:string;durationMinutes?:string;exceptionId:string|null;digest:string};
const base='/api/modules/church-ops/industry-operations/campus-schedule';
async function api<T>(tenant:string,path:string,body:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const response=await fetch(base+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before reviewing schedules.');
  const result=await response.json();
  if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not verify the schedule action.');
  return result as T;
}
const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export default function ChurchCampusSchedule({tenantId,records,disabled,create,update,run,onCreated}:{
  tenantId:string;records:IndustryRecord[];disabled:boolean;create:W['create'];update:W['update'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;onCreated:(id:string)=>void;
}) {
  const [campusId,setCampusId]=useState(''),[seriesId,setSeriesId]=useState(''),[date,setDate]=useState('');
  const [review,setReview]=useState<Review|null>(null),[notice,setNotice]=useState(''),[working,setWorking]=useState(false);
  const busy=useRef(false);
  const campuses=records.filter(row=>row.kind==='church_campus'&&row.status==='active');
  const series=records.filter(row=>row.kind==='church_service_series'&&row.status==='active'&&row.data.campusId===campusId);
  const versions=records.filter(row=>row.kind==='church_series_version'&&row.data.seriesId===seriesId)
    .sort((a,b)=>String(b.data.effectiveFrom).localeCompare(String(a.data.effectiveFrom)));
  const exceptions=records.filter(row=>row.kind==='church_series_exception'&&row.data.seriesId===seriesId&&row.status==='recorded');
  const blocked=disabled||working;
  const field=(f:FormData,k:string)=>String(f.get(k)??'');
  function form(event:FormEvent<HTMLFormElement>,kind:string,status:string,title:(f:FormData)=>string,data:(f:FormData)=>Record<string,string>){
    event.preventDefault();if(blocked)return;
    const node=event.currentTarget,f=new FormData(node);
    void run(()=>create({kind,status,title:title(f),data:data(f)}),()=>{node.reset();setReview(null);});
  }
  async function transact(action:()=>Promise<void>){
    if(busy.current||disabled)return;
    busy.current=true;setWorking(true);setNotice('');
    try{await run(action);}
    finally{busy.current=false;setWorking(false);}
  }
  return <details>
    <summary>Campus schedules and one-date exceptions</summary>
    <p>Services follow the campus’s local clock. Review each date before creating it. New versions and exceptions never rewrite a saved service, roster or receipt. Volunteer overlap is checked when staffing the service; room availability is not checked here.</p>
    <form aria-label="Add campus" onSubmit={e=>form(e,'church_campus','active',f=>field(f,'title'),f=>({
      code:field(f,'code').trim().toUpperCase(),timeZone:field(f,'timeZone'),
    }))}>
      <label>Campus name <input name="title" required maxLength={160}/></label>
      <label>Permanent campus code <input name="code" required maxLength={20}/></label>
      <label>Campus time zone <input name="timeZone" placeholder="America/New_York" required maxLength={60}/></label>
      <button type="submit" disabled={blocked}>Add campus</button>
    </form>
    <label>Active campus <select value={campusId} onChange={e=>{setCampusId(e.target.value);setSeriesId('');setReview(null);}}>
      <option value="">Choose campus</option>{campuses.map(row=><option key={row.id} value={row.id}>{row.title} · {String(row.data.timeZone)}</option>)}
    </select></label>
    {campusId&&campuses.some(row=>row.id===campusId)&&<>
      <form aria-label="Add weekly service series" onSubmit={e=>form(e,'church_service_series','active',f=>field(f,'title'),()=>({campusId}))}>
        <label>Series name <input name="title" required maxLength={160}/></label>
        <button type="submit" disabled={blocked}>Add weekly series</button>
      </form>
      <label>Weekly series <select value={seriesId} onChange={e=>{setSeriesId(e.target.value);setReview(null);}}>
        <option value="">Choose series</option>{series.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
      </select></label>
    </>}
    {seriesId&&series.some(row=>row.id===seriesId)&&<>
      <form aria-label="Add future-effective version" onSubmit={e=>form(e,'church_series_version','recorded',()=> 'Weekly service version',f=>({
        seriesId,effectiveFrom:field(f,'effective'),weeklyDay:field(f,'weekday'),time:field(f,'time'),location:field(f,'location'),serviceName:field(f,'serviceName'),durationMinutes:field(f,'durationMinutes'),
      }))}>
        <label>Effective from campus date <input name="effective" type="date" required/></label>
        <label>Weekly day <select name="weekday">{weekdays.map((day,index)=><option key={day} value={index}>{day}</option>)}</select></label>
        <label>Service title <input name="serviceName" required maxLength={160}/></label>
        <label>Campus-local start <input name="time" type="time" required/></label>
        <label>Staffing duration in minutes (optional) <input name="durationMinutes" type="number" min={1} max={720}/></label>
        <label>Room or meeting location <input name="location" required maxLength={120}/></label>
        <button type="submit" disabled={blocked}>Save immutable series version</button>
      </form>
      <ul aria-label="Series versions">{versions.map(row=><li key={row.id}>Effective {String(row.data.effectiveFrom)} · {weekdays[Number(row.data.weeklyDay)]} at {String(row.data.time)} · {String(row.data.location)}</li>)}</ul>
      <form aria-label="Add one-date exception" onSubmit={e=>form(e,'church_series_exception','recorded',()=> 'One-date schedule exception',f=>({
        seriesId,date:field(f,'exceptionDate'),mode:field(f,'mode'),time:field(f,'overrideTime'),location:field(f,'overrideLocation'),
      }))}>
        <label>Exception campus date <input name="exceptionDate" type="date" required/></label>
        <label>Exception action <select name="mode"><option value="skip">Skip occurrence</option><option value="override">Override one date</option></select></label>
        <label>Replacement local time <input name="overrideTime" type="time"/></label>
        <label>Replacement location <input name="overrideLocation" maxLength={120}/></label>
        <button type="submit" disabled={blocked}>Save one-date exception</button>
      </form>
      <ul aria-label="Current exceptions">{exceptions.map(row=><li key={row.id}>{String(row.data.date)} · {String(row.data.mode)}{' '}
        <button type="button" disabled={blocked} onClick={()=>void run(()=>update(row,{status:'withdrawn'}),()=>setReview(null))}>Withdraw exception for {String(row.data.date)}</button></li>)}</ul>
      <form aria-label="Review one service date" onSubmit={e=>{
        e.preventDefault();setReview(null);
        void transact(async()=>setReview((await api<{review:Review}>(tenantId,'/preview',{seriesId,date})).review));
      }}>
        <label>Service campus date <input type="date" required value={date} onChange={e=>{setDate(e.target.value);setReview(null);}}/></label>
        <button type="submit" disabled={blocked}>Review one date</button>
      </form>
      {review&&<section aria-label="Reviewed campus service">
        <p>{review.title} · {review.campus} · {review.date} at {review.time} ({review.timeZone}) · {review.location}</p>
        <p>{review.durationMinutes?review.durationMinutes+' minute staffing window':'Start only; no staffing duration recorded.'}</p>
        <p>Template version effective {review.versionEffectiveFrom}. {review.exceptionId?'A one-date override applies.':'No date override.'} Assignments and run sheets are not copied.</p>
        <button type="button" disabled={blocked} onClick={()=>void transact(async()=>{
          const next=await api<{serviceId:string}>(tenantId,'/materialize',{seriesId:review.seriesId,date:review.date,digest:review.digest});
          setReview(null);setNotice('Service created for '+review.date+'.');onCreated(next.serviceId);
        })}>Create reviewed campus service</button>
      </section>}
    </>}
    {notice&&<p role="status">{notice}</p>}
  </details>;
}
