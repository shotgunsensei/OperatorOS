'use client';
import ChurchResourceTurnover from './ChurchResourceTurnover';
import ChurchResourceWorkday from './ChurchResourceWorkday';
import ChurchResourceSeries from './ChurchResourceSeries';
import ChurchRoomReconciliation from './ChurchRoomReconciliation';
import {churchFollowOnResourceRequest} from './church-resource-follow-on';
import {churchLoadedApprovalConflict} from './church-resource-approval-preview';

import { ChurchReschedule, ChurchRescheduleHistory, ChurchRescheduleSummary, type RescheduleReceipt } from './ChurchResourceReschedule';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { buttonStyles, cardStyle, space } from '@/lib/design-tokens';
import { getActiveTenantId, type IndustryCreate, type IndustryPatch } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';
import { churchEffectiveResourceOutage,churchReservationNextDate,churchResourceOutageOverlaps,churchResourceWindow } from '@operatoros/sdk/church-resource-window';

const grid={display:'grid',gap:space.sm};
const pane={...cardStyle,padding:space.lg,overflowWrap:'anywhere' as const};
const row={display:'flex',flexWrap:'wrap' as const,gap:space.sm,alignItems:'center'};
const reservationStages=['requested','approved','completed','rejected','cancelled'] as const;
const stageLabel={requested:'Awaiting review',approved:'Active holds',completed:'Finished',rejected:'Declined',cancelled:'Withdrawn'};
const statusLabel:Record<string,string>={requested:'Requested; not held',approved:'Approved; held',rejected:'Rejected',
  cancelled:'Cancelled',completed:'Completed; released'};
const val=(record:IndustryRecord,key:string)=>String(record.data[key]??'');
const searchText=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();
const optionName=(record:IndustryRecord)=>record.title+' · '+val(record,'code');
type Props={
  tenantId:string; records:readonly IndustryRecord[]; today:string; canWrite:boolean; canManage:boolean; disabled:boolean;
  reload:()=>void;
  create:(draft:IndustryCreate)=>Promise<unknown>;
  update:(record:IndustryRecord,change:IndustryPatch)=>Promise<unknown>;
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<void>;
};
type ReservationWitness={id:string;version:number;status:'requested'|'approved';resourceId:string};
type ConflictJump={tenantId:string;source:ReservationWitness;hold:ReservationWitness;date:string;filter:string;stage:string;query:string};
type Decision={id:string;status:'retired'|'cancelled'|'completed'|'released'};

type Alternative={id:string;title:string;code:string;status:'clear'|'unavailable';reason?:string};
const alternativesPath='/api/modules/church-ops/industry-operations/resource-alternatives';

type ReplacementReceipt={id:string;originalId:string;originalApprovedVersion:number;originalReleasedVersion:number;replacementId:string;
  replacementApprovedVersion:number;sourceLabel:string;replacementLabel:string;recordedAt:string;
  reviewDigest:string;outageId:string;outageVersion:number;
  timeZone:string;setupDate:string;setupStart:string;resetDate:string;resetEnd:string};
type MoveReview={digest:string;source:{title:string;code:string;version:number};replacement:{id:string;title:string;code:string;version:number};
  reservationId:string;reservationVersion:number;outageId:string;outageVersion:number;campus:string;timeZone:string;window:{
    setupDate:string;setupStart:string;useDate:string;useStart:string;useEndDate:string;useEnd:string;resetDate:string;resetEnd:string;
  }};
const movePath='/api/modules/church-ops/industry-operations/resource-replacement';
class MoveRequestError extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
async function moveApi<T>(tenantId:string,path:string,payload?:unknown):Promise<T>{
  const assertScope=()=>{if(getActiveTenantId()!==tenantId)
    throw new MoveRequestError(403,'Organization changed. Check the schedule before continuing.');};
  assertScope();
  const response=await fetch(movePath+path,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  const body=await response.json().catch(()=>null);
  assertScope();
  if(!response.ok)throw new MoveRequestError(response.status,typeof body?.error==='string'?body.error:'Could not verify the replacement.');
  return body as T;
}
const digest=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const safeReceipt=(receipt:ReplacementReceipt|null|undefined,originalId:string,releasedVersion:number)=>
  !!receipt&&receipt.originalId===originalId&&receipt.originalReleasedVersion===releasedVersion&&
  Number.isSafeInteger(receipt.originalApprovedVersion)&&receipt.originalApprovedVersion>0&&receipt.originalApprovedVersion+1===releasedVersion&&
  typeof receipt.id==='string'&&receipt.id.length>0&&typeof receipt.replacementId==='string'&&receipt.replacementId.length>0&&
  typeof receipt.sourceLabel==='string'&&typeof receipt.replacementLabel==='string'&&typeof receipt.timeZone==='string'&&
  typeof receipt.recordedAt==='string'&&Number.isFinite(Date.parse(receipt.recordedAt))&&digest(receipt.reviewDigest);
function matchesMove(receipt:ReplacementReceipt|null|undefined,review:MoveReview){
  return !!receipt&&safeReceipt(receipt,review.reservationId,review.reservationVersion+1)&&
    receipt.reviewDigest===review.digest&&receipt.outageId===review.outageId&&receipt.outageVersion===review.outageVersion&&
    receipt.replacementId!==review.reservationId&&receipt.replacementApprovedVersion===1&&receipt.timeZone===review.timeZone&&
    receipt.sourceLabel===review.source.title+' · '+review.source.code&&receipt.replacementLabel===review.replacement.title+' · '+review.replacement.code&&
    receipt.setupDate===review.window.setupDate&&receipt.setupStart===review.window.setupStart&&
    receipt.resetDate===review.window.resetDate&&receipt.resetEnd===review.window.resetEnd;
}
function ReplacementReceiptText({receipt}:{receipt:ReplacementReceipt}){
  return <p>Receipt {receipt.id} · {receipt.sourceLabel} released · {receipt.replacementLabel} approved · Original approval v{receipt.originalApprovedVersion} retained.<br/>
    {receipt.setupDate} {receipt.setupStart} through {receipt.resetDate} {receipt.resetEnd} · {receipt.timeZone}.</p>;
}
function ReplacementHistory({tenantId,booking,disabled}:{tenantId:string;booking:IndustryRecord;disabled:boolean}){
  const [receipt,setReceipt]=useState<ReplacementReceipt|null>(null),[error,setError]=useState(''),[working,setWorking]=useState(false);
  async function inspect(){
    setWorking(true);setReceipt(null);setError('');
    try{
      const result=await moveApi<{receipt:ReplacementReceipt}>(tenantId,'/receipt/'+encodeURIComponent(booking.id));
      if(!safeReceipt(result?.receipt,booking.id,booking.version))throw new Error('No exact archived replacement receipt could be verified.');
      setReceipt(result.receipt);
    }catch(e){setError(e instanceof Error?e.message:'Could not load the receipt.');}
    finally{setWorking(false);}
  }
  return <details><summary>Outage replacement history</summary>
    <button type="button" style={buttonStyles.secondary} disabled={disabled||working} onClick={()=>void inspect()}>Check recorded replacement</button>
    {error&&<p role="status">{error}</p>}{receipt&&<ReplacementReceiptText receipt={receipt}/>}
  </details>;
}

function OutageAlternativeReview({tenantId,booking,outage,disabled,onReplaced,reload}:{tenantId:string;booking:IndustryRecord;outage:IndustryRecord;disabled:boolean;onReplaced:(receipt:ReplacementReceipt)=>void;reload:()=>void}) {
  const [result,setResult]=useState<{checkedAt:string;alternatives:Alternative[]}|null>(null);
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const [proposal,setProposal]=useState<{candidateId:string;review:MoveReview}|null>(null);
  const [needsRefresh,setNeedsRefresh]=useState(false);
  const confirming=useRef(false);
  const pair={reservationId:booking.id,reservationVersion:booking.version,outageId:outage.id,outageVersion:outage.version};
  async function prepare(candidateId:string){
    if(needsRefresh||disabled||working)return;
    setWorking(true);setError('');setProposal(null);
    try{
      const {review}=await moveApi<{review:MoveReview}>(tenantId,'/review',{...pair,candidateId});
      if(!review||!digest(review.digest)||review.reservationId!==booking.id||review.reservationVersion!==booking.version||
        review.outageId!==outage.id||review.outageVersion!==outage.version||review.replacement?.id!==candidateId||!review.source||!review.window)throw new Error('The review does not match this booking.');
      setProposal({candidateId,review});
    }catch(e){setError(e instanceof Error?e.message:'Could not prepare the replacement.');}
    finally{setWorking(false);}
  }
  async function replace(){
    if(!proposal||working||disabled||needsRefresh||confirming.current)return;
    const {candidateId,review}=proposal;
    confirming.current=true;setWorking(true);setError('');
    try{
      const result=await moveApi<{receipt:ReplacementReceipt}>(tenantId,'/confirm',{
        ...pair,candidateId,reviewDigest:review.digest,confirmed:true,
      });
      if(!matchesMove(result?.receipt,review))throw new Error('The replacement response did not match this review.');
      setProposal(null);onReplaced(result.receipt);
    }catch(e){
      setProposal(null);
      if(e instanceof MoveRequestError&&e.status>=400&&e.status<500&&e.status!==408){
        setError(e.message);
        if(e.status===401||e.status===403||e.status===404||e.status===409)setNeedsRefresh(true);
        return;
      }
      try{
        const saved=await moveApi<{receipt:ReplacementReceipt}>(tenantId,'/receipt/'+encodeURIComponent(booking.id));
        if(matchesMove(saved?.receipt,review)){onReplaced(saved.receipt);return;}
      }catch{/* Unverified is not a second move. */}
      setNeedsRefresh(true);
      setError('Could not verify the original replacement receipt. Refresh the schedule before considering another move.');
    }finally{confirming.current=false;setWorking(false);}
  }
  async function check(){
    if(needsRefresh||disabled||working)return;
    setWorking(true);setError('');setResult(null);setProposal(null);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization before checking.');
      const query=new URLSearchParams({reservationId:booking.id,reservationVersion:String(booking.version),
        outageId:outage.id,outageVersion:String(outage.version)});
      const response=await fetch(alternativesPath+'?'+query,{headers:{'X-Tenant-Id':tenantId},
        credentials:'same-origin',cache:'no-store',redirect:'error'});
      if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Check again.');
      const body=await response.json();
      if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'Unable to review alternatives.');
      if(body.reservationId!==booking.id||body.reservationVersion!==booking.version||body.outageId!==outage.id||
        body.outageVersion!==outage.version||!Array.isArray(body.alternatives))throw new Error('The booking or outage changed. Refresh and check again.');
      setResult(body);
    }catch(e){setError(e instanceof Error?e.message:'Unable to review alternatives.');}
    finally{setWorking(false);}
  }
  return <details style={{marginBlock:space.sm}}>
    <summary>Review same-campus alternatives</summary>
    <p>Checks the same setup, use and reset times for resources of the same type. No space is held and the existing approval stays in place.</p>
    <button type="button" style={buttonStyles.secondary} disabled={disabled||working||needsRefresh} onClick={()=>void check()}>
      {working?'Checking schedule…':'Check alternatives now'}
    </button>
    {error&&<p role="alert">{error}</p>}
    {needsRefresh&&<button type="button" style={buttonStyles.secondary} onClick={reload}>Refresh resource schedule</button>}
    {result&&!needsRefresh&&<div aria-live="polite">
      <p>Schedule checked at {new Date(result.checkedAt).toISOString().replace('T',' ').replace('Z',' UTC')}. Review an alternative before deciding whether to replace the existing reservation.</p>
      {result.alternatives.length===0?<p>No active alternatives of this type on the same campus.</p>:<ul aria-label="Alternative resources">
        {result.alternatives.map(item=><li key={item.id}><strong>{item.title} · {item.code}</strong>:{' '}
          {item.status==='clear'?'No conflict found at check time':item.reason||'Not available for this window'}
          {item.status==='clear'&&<p><button type="button" style={buttonStyles.secondary} disabled={disabled||working}
            onClick={()=>void prepare(item.id)}>Review moving to {item.title}</button></p>}</li>)}
      </ul>}
    </div>}
    {proposal&&<section aria-label="Exact booking replacement confirmation">
      <h4>Move {booking.title} to {proposal.review.replacement.title}?</h4>
      <p>{proposal.review.campus} · {proposal.review.timeZone} · From {proposal.review.source.title} ({proposal.review.source.code}) to {proposal.review.replacement.title} ({proposal.review.replacement.code})</p>
      <p>Setup: {proposal.review.window.setupDate} {proposal.review.window.setupStart} · In use: {proposal.review.window.useDate} {proposal.review.window.useStart} to {proposal.review.window.useEndDate} {proposal.review.window.useEnd} · Reset ends: {proposal.review.window.resetDate} {proposal.review.window.resetEnd}</p>
      <p>Confirming approves the new resource and releases the old hold together. Original approval evidence is kept. No notifications are sent.</p>
      <button type="button" style={buttonStyles.primary} disabled={disabled||working} onClick={()=>void replace()}>Confirm replacement</button>
      <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setProposal(null)}>Keep original booking</button>
    </section>}
  </details>;
}

function FollowOnResourceRequest({source,resource,campus,tenantId,today,disabled,create,run,completed}:{
  source:IndustryRecord;resource:IndustryRecord;campus?:IndustryRecord;tenantId:string;today:string;disabled:boolean;
  create:Props['create'];run:Props['run'];completed:(date:string)=>void;
}){
  const [target,setTarget]=useState(''),[review,setReview]=useState<ReturnType<typeof churchFollowOnResourceRequest>|null>(null),[error,setError]=useState('');
  function prepare(){
    setReview(null);setError('');
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization before preparing a request.');
      setReview(churchFollowOnResourceRequest({source,resource,campus,tenantId,today,targetDate:target}));
    }catch(e){setError(e instanceof Error?e.message:'The follow-on dates could not be verified.');}
  }
  async function submit(){
    if(!review||disabled||getActiveTenantId()!==tenantId)return;
    const checked=churchFollowOnResourceRequest({source,resource,campus,tenantId,today,targetDate:target});
    if(JSON.stringify(checked)!==JSON.stringify(review))throw new Error('The original scope or dates changed. Review the new request again.');
    await create(checked);
  }
  return <details>
    <summary>Prepare another date for {source.title}</summary>
    <p>Copy only the existing setup, use and reset timing as one new request. The original stays unchanged; a request does not hold the room or equipment.</p>
    <label>New booking date <input type="date" min={today} value={target} disabled={disabled}
      onChange={event=>{setTarget(event.target.value);setReview(null);setError('');}}/></label>
    <button type="button" disabled={disabled||!target} onClick={prepare}>Review follow-on times</button>
    {error&&<p role="alert">{error}</p>}
    {review&&<section aria-label="Reviewed follow-on booking">
      <p>{review.title} · {optionName(resource)} · {typeof resource.data.campusTimeZone==='string'?resource.data.campusTimeZone:'same-day local time'}</p>
      <p>Setup: {review.data.date} {review.data.setupStart} · Use: {review.data.useDate||review.data.date} {review.data.useStart} to {review.data.useEndDate||review.data.date} {review.data.useEnd} · Reset ends: {review.data.resetDate||review.data.date} {review.data.resetEnd}</p>
      <button type="button" disabled={disabled} onClick={()=>void run(submit,()=>{setReview(null);completed(target);})}>Send follow-on request for review</button>
    </section>}
  </details>;
}

export default function ChurchResources({tenantId,records,today,canWrite,canManage,disabled,reload,create,update,run}:Props) {
  const [latestReschedule,setLatestReschedule]=useState<RescheduleReceipt|null>(null);
  const [latestMove,setLatestMove]=useState<ReplacementReceipt|null>(null);
  const [date,setDate]=useState(today);
  const [filter,setFilter]=useState('');
  const [stage,setStage]=useState('');
  const [query,setQuery]=useState('');
  const searchInput=useRef<HTMLInputElement>(null);
  const [requestResource,setRequestResource]=useState('');
  const [serviceLink,setServiceLink]=useState<{id:string;version:number}|null>(null);
  const [draftDate,setDraftDate]=useState<string|null>(null);
  const [showResourceForm,setShowResourceForm]=useState(false);
  const [showOutageForm,setShowOutageForm]=useState(false);
  const [decision,setDecision]=useState<Decision|null>(null);
  const [jump,setJump]=useState<ConflictJump|null>(null);
  const [focusKey,setFocusKey]=useState('');
  const activeReservation=useRef<HTMLElement|null>(null);
  useEffect(()=>{if(focusKey)activeReservation.current?.focus();},[focusKey]);
  const resources=records.filter(record=>record.kind==='church_resource').sort((a,b)=>a.title.localeCompare(b.title));
  const available=resources.filter(record=>record.status==='active');
  const campuses=records.filter(record=>record.kind==='church_campus'&&record.status==='active');
  const materialized=records.filter(record=>record.tenantId===tenantId&&record.kind==='service'&&record.status==='planned'&&
    record.data.recurringCampusId&&record.data.recurringSeriesId&&record.data.recurringVersionId&&record.data.recurringDate&&
    Number(record.data.durationMinutes)>0&&campuses.some(c=>c.id===record.data.recurringCampusId));
  const linkedService=serviceLink&&materialized.find(record=>record.id===serviceLink.id&&record.version===serviceLink.version);
  const requestChoices=serviceLink?(linkedService?available.filter(r=>r.data.campusId===linkedService.data.recurringCampusId):[]):available;
  const validLink=!serviceLink||(canManage&&!!linkedService&&requestChoices.some(record=>record.id===requestResource));
  const resourceClock=available.find(record=>record.id===requestResource)?.data.campusTimeZone;
  const setupDate=draftDate??date;
  const nextDate=churchReservationNextDate(setupDate);
  const outages=records.filter(row=>row.kind==='church_resource_outage');
  const displayedOutages=outages.filter(row=>val(row,'startDate')<=date&&val(row,'endDate')>=date&&(!filter||row.data.resourceId===filter));
  const reasonLabel:Record<string,string>={maintenance:'Maintenance','safety-review':'Safety review','equipment-fault':'Equipment fault'};
  const campusResources=available.filter(row=>row.data.campusTimeZone);
  const reservations=records.filter(record=>record.kind==='resource_reservation'&&val(record,'date')<=date&&
    (val(record,'resetDate')||val(record,'date'))>=date&&!(date!==val(record,'date')&&val(record,'resetDate')===date&&val(record,'resetEnd')==='00:00')&&
    (!filter||record.data.resourceId===filter)).sort((a,b)=>val(a,'setupStart').localeCompare(val(b,'setupStart'))||a.id.localeCompare(b.id));
  const search=searchText(query);
  const searchedReservations=reservations.filter(record=>{
    const resource=resources.find(item=>item.id===record.data.resourceId);
    return !search||[record.title,resource?.title??'',resource?val(resource,'code'):'']
      .some(value=>searchText(value).includes(search));
  });
  const visibleReservationCount=stage?searchedReservations.filter(record=>record.status===stage).length:searchedReservations.length;
  const canInspect=canWrite&&canManage&&!disabled&&getActiveTenantId()===tenantId;
  function exact(witness:ReservationWitness) {
    const matching=records.filter(record=>record.tenantId===tenantId&&record.id===witness.id);
    const record=matching.length===1?matching[0]:null;
    return record?.kind==='resource_reservation'&&record.version===witness.version&&record.status===witness.status&&
      record.data.resourceId===witness.resourceId?record:null;
  }
  const currentJump=canInspect&&jump?.tenantId===tenantId?jump:null;
  const matchingHold=currentJump?exact(currentJump.hold):null;
  function clearJump() {setJump(null);setFocusKey('');}
  function showConflict(record:IndustryRecord,resource:IndustryRecord|undefined,expected:{id:string;version:number}) {
    if(!canInspect||!resource||getActiveTenantId()!==tenantId)return;
    const conflict=churchLoadedApprovalConflict(tenantId,record,resource,records);
    if(!conflict||conflict.id!==expected.id||conflict.version!==expected.version)return;
    const hold:ReservationWitness={id:conflict.id,version:conflict.version,status:'approved',resourceId:resource.id};
    const source:ReservationWitness={id:record.id,version:record.version,status:'requested',resourceId:resource.id};
    if(!exact(hold)||!exact(source))return;
    setJump({tenantId,source,hold,date,filter,stage,query});
    setQuery('');
    setDecision(null);
    setDate(conflict.setupDate);setFilter(resource.id);setStage('approved');setFocusKey(hold.id+':'+hold.version);
  }
  function backToRequest() {
    if(!currentJump||getActiveTenantId()!==tenantId)return;
    const {source,date,filter,stage,query}=currentJump;
    setDecision(null);
    setDate(date);setFilter(filter);setStage(stage);setQuery(query);setJump(null);
    setFocusKey(exact(source)?source.id+':'+source.version:'');
  }
  function revealRequest(setup:string) {
    clearJump();
    setDate(setup);
    setFilter('');
    setQuery('');
    setStage(current=>current===''?'':'requested');
  }
  function addResource(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget, fields=new FormData(form);
    const campus=campuses.find(record=>record.id===fields.get('campusId'));
    void run(()=>create({kind:'church_resource',status:'active',title:String(fields.get('title')),
      data:{code:String(fields.get('code')).trim().toUpperCase(),category:String(fields.get('category')),
        location:String(fields.get('location')),...(campus?{campusId:campus.id,campusTimeZone:String(campus.data.timeZone)}:{})}}),()=>{form.reset();setShowResourceForm(false);});
  }
  function propose(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget, fields=new FormData(form);
    if(!setupDate||!validLink)return;
    const dates=Object.fromEntries(['useDate','useEndDate','resetDate'].flatMap(key=>{
      const value=fields.get(key);
      return typeof value==='string'&&value?[[key,value]]:[];
    }));
    void run(()=>create({kind:'resource_reservation',status:'requested',title:String(fields.get('title')),
      data:{resourceId:String(fields.get('resourceId')),date:setupDate,setupStart:String(fields.get('setupStart')),
        useStart:String(fields.get('useStart')),useEnd:String(fields.get('useEnd')),resetEnd:String(fields.get('resetEnd')),...dates,...(serviceLink?{serviceId:serviceLink.id,serviceVersion:String(serviceLink.version)}:{})}}),()=>{form.reset();setRequestResource('');setServiceLink(null);setDraftDate(null);revealRequest(setupDate);});
  }
  function recordOutage(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget,fields=new FormData(form);
    const data=Object.fromEntries(['resourceId','startDate','startTime','endDate','endTime','reason'].map(key=>[key,String(fields.get(key))]));
    void run(()=>create({kind:'church_resource_outage',status:'active',title:'Temporary resource outage',data}),()=>{
      setDate(data.startDate);form.reset();setShowOutageForm(false);
    });
  }
  function intersectingOutages(reservation:IndustryRecord,resource:IndustryRecord|undefined) {
    if(typeof resource?.data.campusTimeZone!=='string')return [];
    try {
      const window=churchResourceWindow(reservation.data,resource.data.campusTimeZone);
      return outages.filter(row=>row.data.resourceId===resource.id&&
        churchResourceOutageOverlaps(churchEffectiveResourceOutage(row.data),window));
    }catch{return [];}
  }
  function release(record:IndustryRecord,status:Decision['status'],label:string) {
    const asks=decision?.id===record.id&&decision.status===status;
    return asks ? <div style={row}>
      <strong>{status==='retired'?'Retire this resource?':status==='released'?'End the outage now without rewriting its original schedule?':'Release this reservation?'}</strong>
      <button type="button" style={buttonStyles.primary} disabled={disabled}
        onClick={()=>void run(()=>update(record,{status}),()=>setDecision(null))}>Confirm {label.toLowerCase()}</button>
      <button type="button" style={buttonStyles.secondary} onClick={()=>setDecision(null)}>Keep unchanged</button>
    </div> : <button type="button" style={buttonStyles.secondary} disabled={disabled}
      onClick={()=>setDecision({id:record.id,status})}>{label}</button>;
  }

  return <section aria-label="Rooms and equipment" style={grid}>
    {canWrite&&<ChurchResourceWorkday key={'resource-workday:'+tenantId} tenantId={tenantId} records={records} canManage={canManage} disabled={disabled} reload={reload}/>}
    {canWrite&&canManage&&<ChurchRoomReconciliation key={'room-reconciliation:'+tenantId} tenantId={tenantId} records={records} disabled={disabled} reload={reload}/>}
    <section aria-label="Resource schedule" style={pane}>
      <h3>Room and equipment reservations</h3>
      {canWrite&&canManage&&latestReschedule&&<div role="status"><ChurchRescheduleSummary receipt={latestReschedule}/></div>}
      {canWrite&&canManage&&latestMove&&<div role="status"><ReplacementReceiptText receipt={latestMove}/></div>}
      <p>Only approved reservations hold a resource, from setup start through reset end. Campus-clock resources support the setup date and following date, with at most 36 elapsed hours and DST validation. Legacy resources use one local date. No external calendar sync.</p>
      <div style={row}>
        <label>Reservation date <input type="date" value={date} onChange={event=>{clearJump();setDate(event.target.value);}} /></label>
        <label>Resource filter <select value={filter} onChange={event=>{clearJump();setFilter(event.target.value);}}>
          <option value="">All resources</option>
          {resources.map(record=><option key={record.id} value={record.id}>{optionName(record)}</option>)}
        </select></label>
        <label>Reservation status <select aria-label="Reservation status" value={stage} onChange={event=>{clearJump();setStage(event.target.value);}}>
          <option value="">All statuses ({reservations.length})</option>
          {reservationStages.map(status=><option key={status} value={status}>{stageLabel[status]} ({reservations.filter(record=>record.status===status).length})</option>)}
        </select></label>
      </div>
      <div style={row}>
        <label>Find reservation <input type="search" value={query} ref={searchInput} maxLength={160}
          placeholder="Booking, room or equipment code" onChange={event=>{clearJump();setQuery(event.target.value);}}/></label>
        {query&&<button type="button" style={buttonStyles.secondary}
          onClick={()=>{clearJump();setQuery('');searchInput.current?.focus();}}>Clear reservation search</button>}
      </div>
      {currentJump&&<div style={row}>
        {!matchingHold&&<p role="status">The selected hold is no longer loaded as the same approved reservation.</p>}
        <button type="button" style={buttonStyles.secondary} onClick={backToRequest}>
          {exact(currentJump.source)?'Back to blocked request':'Back to previous schedule'}</button>
      </div>}
      {displayedOutages.length>0&&<section aria-label="Temporary resource outages">
        <h4>Temporary resource outages</h4>
        <ul>{displayedOutages.map(outage=>{
          const resource=resources.find(row=>row.id===outage.data.resourceId);
          const ended=outage.status==='released'||Number(outage.data.endEpoch)<=Date.now();
          return <li key={outage.id} style={{marginBlock:space.md}}>
            <strong>{resource?optionName(resource):'Resource not listed'} · {reasonLabel[val(outage,'reason')]??'Outage'}</strong>
            <p>{val(outage,'startDate')} {val(outage,'startTime')} to {val(outage,'endDate')} {val(outage,'endTime')} · {String(resource?.data.campusTimeZone??'')}</p>
            <p>{outage.status==='released'?'Released early; original dates retained':ended?'Elapsed; original dates retained':'Blocks new requests and approvals during this window'}</p>
            {Number(outage.data.conflictsAtCreate)>0&&<p>At creation, {String(outage.data.conflictsAtCreate)} existing approved booking(s) overlapped. They were not cancelled.</p>}
            {canWrite&&canManage&&!ended&&release(outage,'released','End outage now')}
          </li>;
        })}</ul>
      </section>}
      {reservations.length>0&&visibleReservationCount===0&&<p role="status">{search?'No reservations match this search and status.':'No reservations match this status.'}</p>}
      {reservations.length===0 ? <p>No reservations for this date and resource filter.</p> : <ul>
        {searchedReservations.map(record=>{
          const resource=resources.find(item=>item.id===record.data.resourceId);
          const affected=intersectingOutages(record,resource);
          const heldConflict=canInspect
            ?churchLoadedApprovalConflict(tenantId,record,resource,records):null;
          const futureOutages=affected.filter(item=>item.status==='active'&&Number(item.data.endEpoch)>Date.now());
          const focusThis=canInspect&&record.tenantId===tenantId&&focusKey===record.id+':'+record.version&&
            (!currentJump||matchingHold===record);
          return <li key={record.id} hidden={!!stage&&record.status!==stage} style={{marginBlock:space.md}}>
            <strong ref={focusThis?activeReservation:undefined} tabIndex={focusThis?-1:undefined}>{record.title}</strong> · {resource?optionName(resource):'Resource no longer listed'} · {statusLabel[record.status]??record.status}
            <p>Booking window: {val(record,'date')} {val(record,'setupStart')} to {val(record,'resetDate')||val(record,'date')} {val(record,'resetEnd')} · In use: {val(record,'useDate')||val(record,'date')} {val(record,'useStart')} to {val(record,'useEndDate')||val(record,'date')} {val(record,'useEnd')} {resource?.data.campusTimeZone?' · '+String(resource.data.campusTimeZone):''}</p>
            {record.data.serviceId&&<p>Linked service: {records.find(s=>s.kind==='service'&&s.tenantId===tenantId&&s.id===record.data.serviceId)?.title??'Service not currently loaded'} · recorded version {String(record.data.serviceVersion)} · {String(record.data.serviceId)}. {records.some(s=>s.kind==='service'&&s.tenantId===tenantId&&s.id===record.data.serviceId&&s.version===Number(record.data.serviceVersion)&&s.status==='planned')?'Same reviewed service version.':'Current service differs or is unavailable; link retained in history.'}</p>}
            {affected.length>0&&<p>{record.status==='approved'
              ?'Approved booking intersects an outage. It stays approved until a manager explicitly changes it.'
              :'This booking window intersects an outage; approval is blocked.'}</p>}
            {canWrite&&resource&&typeof resource.data.campusTimeZone==='string'&&['approved','completed','cancelled'].includes(record.status)&&
              <ChurchResourceTurnover key={record.id+':'+record.version+':'+resource.version} resource={resource} reservation={record}
                canManage={canManage} disabled={disabled} onCompleted={()=>reload()}/>}
            {canWrite&&canManage&&record.status==='approved'&&futureOutages.slice(0,1).map(outage=>
              <OutageAlternativeReview key={record.id+':'+record.version+':'+outage.id+':'+outage.version}
                tenantId={tenantId} booking={record} outage={outage} disabled={disabled} reload={reload}
                onReplaced={receipt=>{setLatestMove(receipt);reload();}}/>)}
            {canWrite&&canManage&&record.status==='approved'&&resource?.status==='active'&&typeof resource.data.campusTimeZone==='string'&&
              <ChurchReschedule key={record.id+':'+record.version} booking={record} tenantId={tenantId} disabled={disabled}
                onMoved={receipt=>{setLatestReschedule(receipt);reload();}}/>}
            {canWrite&&canManage&&record.status==='cancelled'&&
              <ChurchRescheduleHistory booking={record} tenantId={tenantId} disabled={disabled}/>}
            {canWrite&&canManage&&record.status==='cancelled'&&
              <ReplacementHistory tenantId={tenantId} booking={record} disabled={disabled}/>}
            {canWrite&&canManage&&<div style={row}>
              {record.status==='requested'&&<>
                {heldConflict&&<><p role="status">Approval blocked by loaded approved hold {heldConflict.id} v{heldConflict.version}:
                  {' '}{heldConflict.setupDate} {heldConflict.setupStart} through {heldConflict.resetDate} {heldConflict.resetEnd}.
                  Refresh after reviewing or releasing that booking.</p>
                  <button type="button" style={buttonStyles.secondary} onClick={()=>showConflict(record,resource,heldConflict)}>
                    Show conflicting reservation</button></>}
                <button type="button" style={buttonStyles.primary} disabled={disabled||resource?.status!=='active'||affected.length>0||!!heldConflict}
                  onClick={()=>void run(()=>update(record,{status:'approved'}))}>Approve {record.title}</button>
                <button type="button" style={buttonStyles.secondary} disabled={disabled}
                  onClick={()=>void run(()=>update(record,{status:'rejected'}))}>Reject {record.title}</button>
              </>}
              {resource&&typeof resource.data.campusTimeZone==='string'&&
                <ChurchResourceSeries key={tenantId+':'+record.id+':'+record.version} tenantId={tenantId} source={record} today={today} disabled={disabled} canPrepare={resource.status==='active'&&['requested','approved','completed'].includes(record.status)} reload={reload} selectDate={nextDate=>{setDate(nextDate);setFilter(resource.id);setStage('');setQuery('');}}/>}
              {resource?.status==='active'&&['requested','approved','completed'].includes(record.status)&&
                <FollowOnResourceRequest key={tenantId+':'+record.id+':'+record.version+':'+resource.version}
                  tenantId={tenantId} source={record} resource={resource} today={today} disabled={disabled} create={create} run={run}
                  campus={campuses.find(c=>c.tenantId===tenantId&&c.id===resource.data.campusId)}
                  completed={revealRequest}/>}
              {record.status==='approved'&&release(record,'completed','Complete '+record.title)}
              {['requested','approved'].includes(record.status)&&release(record,'cancelled','Cancel '+record.title)}
            </div>}
          </li>;
        })}
      </ul>}
    </section>
    {canWrite&&available.length>0&&<form aria-label="Request a resource" style={{...pane,...grid}} onSubmit={propose}
      onChange={event=>{
        const target=event.target;
        if(draftDate===null&&(target instanceof HTMLInputElement||target instanceof HTMLSelectElement)&&target.name!=='requestSetupDate'&&target.name!=='serviceOccurrence')
          setDraftDate(date);
      }}>
      <h3>Request a resource</h3>
      <p>Requesting does not book it. A manager must approve the selected date and times.</p>
      {canManage&&<label>Link to materialized service (optional) <select name="serviceOccurrence" value={serviceLink?serviceLink.id+':'+serviceLink.version:''}
        onChange={event=>{const picked=materialized.find(record=>record.id+':'+record.version===event.target.value);
          setServiceLink(picked?{id:picked.id,version:picked.version}:null);setRequestResource('');if(picked)setDraftDate(val(picked,'date'));}}>
        <option value="">Standalone reservation</option>
        {serviceLink&&!linkedService&&<option value={serviceLink.id+':'+serviceLink.version}>Previous service review is stale</option>}
        {materialized.map(record=><option key={record.id} value={record.id+':'+record.version}>{record.title} · {val(record,'date')} {val(record,'time')} · {campuses.find(c=>c.id===record.data.recurringCampusId)?.title}</option>)}
      </select></label>}
      {serviceLink&&!linkedService&&<p role="status">The exact service version is no longer loaded. Select the current service again before requesting.</p>}
      {linkedService&&<p>Selected service version {linkedService.version}: {linkedService.title} · {val(linkedService,'date')} {val(linkedService,'time')} · {val(linkedService,'durationMinutes')} minutes. Choose a same-campus resource and a use window covering the full service. The server checks overlap and outages; the request alone does not reserve it.</p>}
      <label>Booking title <input name="title" required minLength={2} maxLength={160} /></label>
      <label>Room or equipment <select name="resourceId" required value={requestResource} onChange={event=>setRequestResource(event.target.value)}>
        <option value="">Choose active resource</option>
        {requestChoices.map(record=><option key={record.id} value={record.id}>{optionName(record)}</option>)}
      </select></label>
      <label>Request setup date <input name="requestSetupDate" type="date" required value={setupDate} disabled={disabled}
        onChange={event=>setDraftDate(event.target.value)}/></label>
      {draftDate!==null&&setupDate!==date&&<p>The schedule is showing another date. This request keeps its own setup date.</p>}
      {resourceClock&&<p>Campus clock: {String(resourceClock)}. For overnight phases, choose the next date. Changing this request’s setup date clears optional phase dates.</p>}
      <div style={row}>
        <label>Setup starts <input type="time" name="setupStart" required /></label>
        <label>Use starts <input type="time" name="useStart" required /></label>
        <label>Use ends <input type="time" name="useEnd" required /></label>
        <label>Reset ends <input type="time" name="resetEnd" required /></label>
      </div>
      {resourceClock&&<div style={row} key={setupDate+'-'+requestResource}>
        <label>Use starts date (optional) <input type="date" name="useDate" min={setupDate||undefined} max={nextDate}/></label>
        <label>Use ends date (optional) <input type="date" name="useEndDate" min={setupDate||undefined} max={nextDate}/></label>
        <label>Reset ends date (optional) <input type="date" name="resetDate" min={setupDate||undefined} max={nextDate}/></label>
      </div>}
      <button type="submit" style={buttonStyles.primary} disabled={disabled||!setupDate||!validLink}>Send reservation for review</button>
    </form>}
    <section aria-label="Resource inventory" style={pane}>
      <h3>Resource inventory</h3>
      {canWrite&&canManage&&campusResources.length>0&&<>
        <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>setShowOutageForm(value=>!value)}>
          {showOutageForm?'Close outage form':'Schedule temporary outage'}</button>
        {showOutageForm&&<form aria-label="Schedule exact resource outage" style={{...grid,marginBlock:space.md}} onSubmit={recordOutage}>
          <p>The campus-local window blocks requests/approvals, not existing approvals. Release early to end it prospectively. Maximum seven elapsed days.</p>
          <label>Campus room or equipment <select name="resourceId" required defaultValue=""><option value="">Choose campus resource</option>
            {campusResources.map(row=><option key={row.id} value={row.id}>{optionName(row)} · {String(row.data.campusTimeZone)}</option>)}
          </select></label>
          <label>Outage category <select name="reason"><option value="maintenance">Maintenance</option>
            <option value="safety-review">Safety review</option><option value="equipment-fault">Equipment fault</option></select></label>
          <label>Outage start date <input name="startDate" type="date" required defaultValue={date}/></label>
          <label>Outage start time <input name="startTime" type="time" required/></label>
          <label>Outage end date <input name="endDate" type="date" required defaultValue={date}/></label>
          <label>Outage end time <input name="endTime" type="time" required/></label>
          <button type="submit" style={buttonStyles.primary} disabled={disabled}>Record temporary outage</button>
        </form>}
      </>}
      {resources.length===0&&<p>No rooms or equipment have been added.</p>}
      {resources.length>0&&<ul>{resources.map(record=><li key={record.id} style={{marginBlock:space.sm}}>
        <strong>{optionName(record)}</strong> · {val(record,'category')} · {val(record,'location')} · {record.status}{record.data.campusTimeZone?' · '+String(record.data.campusTimeZone):' · Legacy local clock'}
        {canWrite&&canManage&&record.status==='active'&&release(record,'retired','Retire '+record.title)}
      </li>)}</ul>}
      {canWrite&&canManage&&<>
        <button type="button" style={buttonStyles.secondary} aria-expanded={showResourceForm}
          disabled={disabled} onClick={()=>setShowResourceForm(before=>!before)}>{showResourceForm?'Close resource form':'Add room or equipment'}</button>
        {showResourceForm&&<form aria-label="Resource details" style={{...grid,marginBlock:space.md}} onSubmit={addResource}>
          <label>Resource name <input name="title" required minLength={2} maxLength={160} /></label>
          <label>Permanent resource code <input name="code" required minLength={2} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{1,31}" placeholder="ROOM-01" /></label>
          <label>Resource category <select name="category" required><option value="room">Room</option><option value="equipment">Equipment</option></select></label>
          <label>Location <input name="location" required maxLength={120} /></label>
          <label>Campus clock <select name="campusId" defaultValue=""><option value="">Legacy one-date local clock</option>
            {campuses.map(campus=><option key={campus.id} value={campus.id}>{campus.title} · {String(campus.data.timeZone)}</option>)}
          </select></label>
          <button type="submit" style={buttonStyles.primary} disabled={disabled}>Save resource</button>
        </form>}
      </>}
    </section>
  </section>;
}
