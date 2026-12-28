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
    <MaterializedServiceEdit tenantId={tenantId} records={records} disabled={disabled||working} onChanged={onCreated}/>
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

type EditDraft={serviceId:string;serviceVersion:number;time:string;location:string;durationMinutes:number};
type EditReview=EditDraft&{campusId:string;campus:string;timeZone:string;title:string;seriesId:string;versionId:string;date:string;
 oldTime:string;oldLocation:string;oldDurationMinutes:number;openRoles:number;digest:string};
type EditReceipt=EditReview&{id:string;requestId:string;resultVersion:number;currentStatus:string;currentVersion:number|null};
function MaterializedServiceEdit({tenantId,records,disabled,onChanged}:{tenantId:string;records:readonly IndustryRecord[];disabled:boolean;onChanged:(id:string)=>void}){
 const services=records.filter(r=>r.tenantId===tenantId&&r.kind==='service'&&r.status==='planned'&&r.data.recurringSeriesId&&r.data.date===r.data.recurringDate);
 const [selected,setSelected]=useState(''),[time,setTime]=useState(''),[location,setLocation]=useState(''),[duration,setDuration]=useState('');
 const [review,setReview]=useState<EditReview|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{review:EditReview;requestId:string}|null>(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[receipt,setReceipt]=useState<EditReceipt|null>(null);
 const active=useRef(false),row=services.find(s=>s.id===selected),blocked=disabled||busy;
 const clear=()=>{setReview(null);setConfirmed(false);setReceipt(null);setMessage('');};
 async function run(fn:()=>Promise<void>){if(blocked||active.current)return;active.current=true;setBusy(true);setMessage('');
  try{await fn();}catch(e){setMessage(e instanceof Error?e.message:'Exact schedule edit could not be verified.');}finally{active.current=false;setBusy(false);}}
 function select(id:string){clear();setSelected(id);const record=services.find(s=>s.id===id);setTime(String(record?.data.time??''));setLocation(String(record?.data.location??''));setDuration(String(record?.data.durationMinutes??''));}
 async function prepare(){if(!row)return;clear();const d:EditDraft={serviceId:row.id,serviceVersion:row.version,time,location:location.trim(),durationMinutes:Number(duration)};
  const {review:v}=await api<{review:EditReview}>(tenantId,'/materialized-edit/review',d);
  if(v.serviceId!==d.serviceId||v.serviceVersion!==d.serviceVersion||v.time!==d.time||v.location!==d.location||v.durationMinutes!==d.durationMinutes||
    v.date!==row.data.date||v.oldTime!==row.data.time||v.oldLocation!==row.data.location||v.oldDurationMinutes!==Number(row.data.durationMinutes||0)||
    v.campusId!==row.data.recurringCampusId||v.seriesId!==row.data.recurringSeriesId||v.versionId!==row.data.recurringVersionId||!/^[a-f0-9]{64}$/.test(v.digest))
    throw Error('The exact service revision did not match the selected occurrence. Reload before editing.');
  setReview(v);
 }
 async function save(receiptOnly=false){
  const cmd=pending??(review&&confirmed?{review,requestId:crypto.randomUUID()}:null);if(!cmd)return;
  setPending(cmd);const v=cmd.review;let result:EditReceipt|undefined;
  if(!receiptOnly)try{result=(await api<{receipt:EditReceipt}>(tenantId,'/materialized-edit/confirm',{serviceId:v.serviceId,serviceVersion:v.serviceVersion,time:v.time,
    location:v.location,durationMinutes:v.durationMinutes,digest:v.digest,requestId:cmd.requestId,confirmed:true})).receipt;}
  catch(e){if(e instanceof CampusRequestRefused){setPending(null);clear();throw e;}}
  if(!result){const r=await fetch(base+'/materialized-edit/receipt/'+cmd.requestId,{headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',redirect:'error'});
    if(!r.ok||getActiveTenantId()!==tenantId||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Original schedule revision remains unconfirmed.');result=(await r.json()).receipt;}
  if(!result?.id||result.requestId!==cmd.requestId||result.digest!==v.digest||result.serviceId!==v.serviceId||result.serviceVersion!==v.serviceVersion||result.resultVersion!==v.serviceVersion+1||
    result.date!==v.date||result.seriesId!==v.seriesId||result.versionId!==v.versionId||result.campusId!==v.campusId||result.time!==v.time||result.location!==v.location||result.durationMinutes!==v.durationMinutes||
    result.oldTime!==v.oldTime||result.oldLocation!==v.oldLocation||result.oldDurationMinutes!==v.oldDurationMinutes)throw Error('Exact schedule edit receipt not verified.');
  setReceipt(result);setPending(null);setReview(null);setConfirmed(false);setMessage('One materialized service revised. Open unassigned roles and recurring schedule provenance remain intact.');onChanged(v.serviceId);
 }
 const ready=!!row&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time)&&!!location.trim()&&Number.isInteger(Number(duration))&&Number(duration)>=1&&Number(duration)<=720;
 return <details style={{minWidth:0,overflowWrap:'anywhere'}}><summary>Revise a materialized one-date service</summary><section aria-label="Exact materialized service edit" style={{display:'grid',gap:8,minWidth:0}}>
  <p>Change the actual saved service time, location or elapsed duration for one future date; all other series dates remain unchanged. Only untouched open staffing roles may exist. Room reservations, staffing, readiness, attendance or controller evidence must be reviewed separately.</p>
  {!pending&&<><label>Exact materialized service <select style={{maxWidth:"100%",minWidth:0}} value={selected} disabled={blocked} onChange={e=>select(e.target.value)}><option value="">Select a planned service</option>
    {services.map(r=><option key={r.id} value={r.id}>{r.title} - {String(r.data.date)} {String(r.data.time)} - {String(r.data.location)}</option>)}</select></label>
  {row&&<><label>Revised local start <input style={{maxWidth:"100%"}} type="time" value={time} disabled={blocked} onChange={e=>{clear();setTime(e.target.value);}}/></label>
   <label>Revised location <input style={{maxWidth:"100%"}} value={location} maxLength={120} disabled={blocked} onChange={e=>{clear();setLocation(e.target.value);}}/></label>
   <label>Revised elapsed minutes <input type="number" min={1} max={720} value={duration} disabled={blocked} onChange={e=>{clear();setDuration(e.target.value);}}/></label>
   <button type="button" disabled={blocked||!ready} onClick={()=>void run(prepare)}>Review exact materialized service change</button></>}
  {review&&<section aria-label="Reviewed one-date service change"><p>{review.campus} ({review.timeZone}), {review.date}. {review.oldTime}, {review.oldLocation}, {review.oldDurationMinutes||'unverified'} minutes → {review.time}, {review.location}, {review.durationMinutes} minutes.</p>
   <p>{review.openRoles} pristine open roles retained. Same-campus recorded service conflicts are checked; this is not a room reservation or legal capacity approval.</p>
   <label><input type="checkbox" checked={confirmed} disabled={blocked} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact one-date schedule revision.</label>
   <button type="button" disabled={blocked||!confirmed||row?.version!==review.serviceVersion} onClick={()=>void run(()=>save())}>Confirm exact service revision</button>
  </section>}</>}
  {pending&&<><p>Original schedule revision pending verification.</p><button type="button" disabled={blocked} onClick={()=>void run(()=>save(true))}>Check original schedule revision receipt</button></>}
  {message&&<p role="status">{message}</p>}{receipt&&<p>Receipt {receipt.id}, service revision {receipt.resultVersion}; current revision {receipt.currentVersion??'unavailable'}.</p>}
 </section></details>;
}
