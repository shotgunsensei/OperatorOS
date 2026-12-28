'use client';
import { useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import ChurchCampusBatch from './ChurchCampusBatch';
import {matchesCampusReview,matchesCampusService,type CampusReview} from './church-campus-schedule-receipt';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';
type W=ReturnType<typeof useIndustryRecords>;
const base='/api/modules/church-ops/industry-operations/campus-schedule';
class CampusRequestRefused extends Error {}
async function api<T>(tenant:string,path:string,body:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const response=await fetch(base+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before reviewing schedules.');
  const result=await response.json();
  if(!response.ok){
    if([400,401,403,404,409].includes(response.status))throw new CampusRequestRefused(typeof result?.error==='string'?result.error:'Could not verify the schedule action.');
    throw new Error('Could not verify the schedule action.');
  }
  return result as T;
}
const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export default function ChurchCampusSchedule({tenantId,records,disabled,create,update,run,onCreated,onClosure}:{
  tenantId:string;records:IndustryRecord[];disabled:boolean;create:W['create'];update:W['update'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;onCreated:(id:string)=>void;onClosure?:()=>void;
}) {
  const [campusId,setCampusId]=useState(''),[seriesId,setSeriesId]=useState(''),[date,setDate]=useState('');
  const [review,setReview]=useState<CampusReview|null>(null),[notice,setNotice]=useState(''),[working,setWorking]=useState(false);
  const [verificationError,setVerificationError]=useState('');
  const busy=useRef(false);
  const campuses=records.filter(row=>row.kind==='church_campus'&&row.status==='active');
  const series=records.filter(row=>row.kind==='church_service_series'&&row.status==='active'&&row.data.campusId===campusId);
  const versions=records.filter(row=>row.kind==='church_series_version'&&row.data.seriesId===seriesId)
    .sort((a,b)=>String(b.data.effectiveFrom).localeCompare(String(a.data.effectiveFrom)));
  const exceptions=records.filter(row=>row.kind==='church_series_exception'&&row.data.seriesId===seriesId&&row.status==='recorded');
  const blocked=disabled||working;
  const activeCampus=campuses.find(row=>row.id===campusId);
  const selection={campusId,campus:activeCampus?.title??'',timeZone:String(activeCampus?.data.timeZone??''),seriesId,date};
  const exactReview=matchesCampusReview(review,selection)?review:null;
  const field=(f:FormData,k:string)=>String(f.get(k)??'');
  function form(event:FormEvent<HTMLFormElement>,kind:string,status:string,title:(f:FormData)=>string,data:(f:FormData)=>Record<string,string>){
    event.preventDefault();if(blocked)return;
    const node=event.currentTarget,f=new FormData(node);
    void run(()=>create({kind,status,title:title(f),data:data(f)}),()=>{node.reset();setReview(null);});
  }
  async function transact(action:()=>Promise<void>){
    if(busy.current||disabled)return;
    busy.current=true;setWorking(true);setNotice('');setVerificationError('');
    try{await run(action);}
    finally{busy.current=false;setWorking(false);}
  }
  return <details>
    <summary>Campus schedules and one-date exceptions</summary>
    <ChurchCampusBatch tenantId={tenantId} records={records} disabled={disabled||working} onCreated={onCreated} onClosure={()=>{setReview(null);onClosure?.();}}/>
    <p>Services follow the campus’s local clock. Review each date before creating it. New versions and exceptions never rewrite a saved service, roster or receipt. Volunteer overlap is checked when staffing the service; room availability is not checked here.</p>
    <form aria-label="Add campus" onSubmit={e=>form(e,'church_campus','active',f=>field(f,'title'),f=>({
      code:field(f,'code').trim().toUpperCase(),timeZone:field(f,'timeZone'),
    }))}>
      <label>Campus name <input name="title" required maxLength={160}/></label>
      <label>Permanent campus code <input name="code" required maxLength={20}/></label>
      <label>Campus time zone <input name="timeZone" placeholder="America/New_York" required maxLength={60}/></label>
      <button type="submit" disabled={blocked}>Add campus</button>
    </form>
    <label>Active campus <select value={campusId} disabled={blocked} onChange={e=>{setCampusId(e.target.value);setSeriesId('');setReview(null);}}>
      <option value="">Choose campus</option>{campuses.map(row=><option key={row.id} value={row.id}>{row.title} · {String(row.data.timeZone)}</option>)}
    </select></label>
    {campusId&&campuses.some(row=>row.id===campusId)&&<>
      <form aria-label="Add weekly service series" onSubmit={e=>form(e,'church_service_series','active',f=>field(f,'title'),()=>({campusId}))}>
        <label>Series name <input name="title" required maxLength={160}/></label>
        <button type="submit" disabled={blocked}>Add weekly series</button>
      </form>
      <label>Weekly series <select value={seriesId} disabled={blocked} onChange={e=>{setSeriesId(e.target.value);setReview(null);}}>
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
        e.preventDefault();if(blocked)return;setReview(null);
        void transact(async()=>{
          const result=await api<{review?:unknown}|null>(tenantId,'/preview',{seriesId,date});
          if(!matchesCampusReview(result?.review,selection)){
            setVerificationError('Could not verify the preview for this campus, series and date. No service was created.');return;
          }
          setReview(result.review);
        });
      }}>
        <label>Service campus date <input type="date" required disabled={blocked} value={date} onChange={e=>{setDate(e.target.value);setReview(null);}}/></label>
        <button type="submit" disabled={blocked}>Review one date</button>
      </form>
      {exactReview&&<section aria-label="Reviewed campus service">
        <p>{exactReview.title} · {exactReview.campus} · {exactReview.date} at {exactReview.time} ({exactReview.timeZone}) · {exactReview.location}</p>
        <p>{exactReview.durationMinutes?exactReview.durationMinutes+' minute staffing window':'Start only; no staffing duration recorded.'}</p>
        <p>Template version effective {exactReview.versionEffectiveFrom}. {exactReview.exceptionId?'A one-date override applies.':'No date override.'} Assignments and run sheets are not copied.</p>
        <button type="button" disabled={blocked} onClick={()=>void transact(async()=>{
          setReview(null);
          let next:unknown;
          try{next=await api<unknown>(tenantId,'/materialize',{seriesId:exactReview.seriesId,date:exactReview.date,digest:exactReview.digest});}
          catch(e){
            // The signed endpoint can explicitly explain a refused action. A transport or response failure cannot prove refusal.
            if(e instanceof CampusRequestRefused)throw e;
            setVerificationError('Could not confirm this service creation. Check the service list before reviewing the date again.');return;
          }
          if(!matchesCampusService(next,exactReview)){
            setVerificationError('Could not confirm this service creation. Check the service list before reviewing the date again.');return;
          }
          setNotice('Service created for '+exactReview.date+'.');onCreated(next.serviceId);
        })}>Create reviewed campus service</button>
      </section>}
    </>}
    {verificationError&&<p role="alert">{verificationError}</p>}
    {notice&&<p role="status">{notice}</p>}
  </details>;
}
