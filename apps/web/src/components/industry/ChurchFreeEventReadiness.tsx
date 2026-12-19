'use client';

import { useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

type Plan={eventVersion:number;roomReservationId:string;roomReservationVersion:number;serviceId:string;serviceVersion:number;
  coverageId:string;coverageVersion:number;durationMinutes:number;verifiedSeatLimit:number;deskPlan:'primary-ready'|'alternate-desk-verified';
  adultLeadVerified:true;seatLimitVerified:true};
type Checks={eventId:string;eventVersion:number;eventTitle:string;campus:string;timeZone:string;eventStartsAt:string;eventEndsAt:string;
  seats:number;limit:number;room:string;openingDuty:string;coverageId:string;coverageVersion:number;deskPlan:Plan['deskPlan'];
  reservationId:string;reservationVersion:number;serviceId:string;serviceVersion:number};
type Preview={checks:Checks;digest:string};
type Latest={id:string;checks:Checks;recordedAt:string;plan?:Plan};
type OpeningReview={evidence:Preview;plan:Plan};
function matchesOpeningPlan(checks:Checks|undefined, eventId:string, plan:Plan){
  return Boolean(checks&&checks.eventId===eventId&&checks.eventVersion===plan.eventVersion&&
    checks.reservationId===plan.roomReservationId&&checks.reservationVersion===plan.roomReservationVersion&&
    checks.serviceId===plan.serviceId&&checks.serviceVersion===plan.serviceVersion&&
    checks.coverageId===plan.coverageId&&checks.coverageVersion===plan.coverageVersion&&
    checks.limit===plan.verifiedSeatLimit&&checks.deskPlan===plan.deskPlan&&
    Date.parse(checks.eventEndsAt)-Date.parse(checks.eventStartsAt)===plan.durationMinutes*60_000);
}
function sameReviewedFacts(review:Checks,saved:Checks){
  return Object.entries(review).every(([field,value])=>saved[field as keyof Checks]===value);
}
function matchesOpeningReceipt(receipt:Latest|undefined,eventId:string,draft:OpeningReview){
  const plan=receipt?.plan;
  return Boolean(receipt&&typeof receipt.id==='string'&&receipt.id.trim()&&Number.isFinite(Date.parse(receipt.recordedAt))&&
    matchesOpeningPlan(receipt.checks,eventId,draft.plan)&&sameReviewedFacts(draft.evidence.checks,receipt.checks)&&
    plan&&Object.entries(draft.plan).every(([field,value])=>plan[field as keyof Plan]===value));
}
type ReservePlan={releaseId:string;coverageVersion:number;candidateId:string;candidateVersion:number;reportedUnavailable:true;adultReserveVerified:true};
type ReserveReview={eventId:string;releaseId:string;coverageId:string;coverageVersion:number;candidateId:string;candidateVersion:number;candidateLabel:string;qualificationCode:string;
  resultState:string;
  openingDuty:string;eventStartsAt:string;eventEndsAt:string;timeZone:string;digest:string};
type ReserveReceipt={id:string;releaseId:string;previousCoverageVersion:number;newCoverageVersion:number;
  coverageReceiptId:string;openingDuty:string;resultState:string;recordedAt:string};
function matchesReserveReceipt(receipt:ReserveReceipt|undefined,release:Latest){
  return Boolean(receipt&&typeof receipt.id==='string'&&receipt.id.trim()&&
    typeof receipt.coverageReceiptId==='string'&&receipt.coverageReceiptId.trim()&&
    receipt.releaseId===release.id&&receipt.previousCoverageVersion===release.checks.coverageVersion&&
    receipt.newCoverageVersion===receipt.previousCoverageVersion+1&&receipt.openingDuty===release.checks.openingDuty&&
    receipt.resultState==='assigned-awaiting-confirmation'&&Number.isFinite(Date.parse(receipt.recordedAt)));
}
const base='/api/modules/church-ops/industry-operations/free-events-readiness';
export default function ChurchFreeEventReadiness({tenantId,event,records,disabled}:{
  tenantId:string;event:IndustryRecord;records:readonly IndustryRecord[];disabled:boolean;
}){
  const [preview,setPreview]=useState<OpeningReview|null>(null);
  const [latest,setLatest]=useState<{receipt:Latest;current:boolean;reason?:string;replacementReceipt?:ReserveReceipt|null}|null>(null);
  const [checked,setChecked]=useState(false),[working,setWorking]=useState(false),[error,setError]=useState('');
  const [reserveDraft,setReserveDraft]=useState<{plan:ReservePlan;review:ReserveReview}|null>(null);
  const [reserveChecked,setReserveChecked]=useState(false);
  const [needsReadback,setNeedsReadback]=useState(false);
  const attemptedOpening=useRef<OpeningReview|null>(null);
  const [canStartNew,setCanStartNew]=useState(false);
  const inFlight=useRef(false);
  const eventsRooms=records.filter(row=>row.kind==='resource_reservation'&&row.status==='approved'&&
    String(row.data.date)<=String(event.data.date)&&String(row.data.resetDate||row.data.date)>=String(event.data.date)&&
    records.some(room=>room.kind==='church_resource'&&room.id===row.data.resourceId&&room.status==='active'&&
      room.data.category==='room'&&room.data.location===event.data.location));
  const duties=records.filter(row=>row.kind==='coverage'&&row.status==='confirmed'&&records.some(service=>service.kind==='service'&&
    service.id===row.data.serviceId&&service.status==='planned'&&String(service.data.date)===String(event.data.date)));
  async function api<T>(path:string,body?:unknown){
    if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization before continuing.');
    const result=await fetch(base+'/'+event.id+path,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',
      headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reload the event.');
    const data=await result.json();
    if(!result.ok)throw new Error(typeof data.error==='string'?data.error:'The operation could not be verified.');
    return data as T;
  }
  async function run(work:()=>Promise<void>){
    if(disabled||inFlight.current)return;
    inFlight.current=true;setWorking(true);setError('');
    try{await work();}
    catch(e){setError(e instanceof Error?e.message:'The operation could not be verified.');}
    finally{setWorking(false);inFlight.current=false;}
  }
  async function load(){
    setLatest(null);setPreview(null);setChecked(false);setReserveDraft(null);setReserveChecked(false);setCanStartNew(false);
    const result=await api<{receipt:Latest|null;current:boolean;reason?:string;replacementReceipt?:ReserveReceipt|null}>('/latest');
    const attempted=attemptedOpening.current;
    if(result.receipt===null){
      if(attempted){
        setCanStartNew(true);
        setError('The attempted release is not confirmed. No recorded readiness decision was found at this check.');
      }else{
        setNeedsReadback(false);setError('There is no recorded readiness decision for this event.');
      }
      return;
    }
    const checks=result.receipt?.checks;
    if(checks?.eventId!==event.id||!Number.isSafeInteger(checks.eventVersion)||checks.eventVersion<1||checks.eventVersion>event.version)
      throw new Error('The readiness receipt did not match this event. Refresh the event before reviewing.');
    if(result.replacementReceipt&&!matchesReserveReceipt(result.replacementReceipt,result.receipt))
      throw new Error('The reserve receipt did not match this release. Check the latest recorded release again.');
    if(attempted&&!matchesOpeningReceipt(result.receipt,event.id,attempted)){
      setCanStartNew(true);
      throw new Error('The latest receipt did not match the attempted release. No confirmation was shown or resubmitted.');
    }
    attemptedOpening.current=null;
    setLatest({...result,receipt:result.receipt,current:!result.replacementReceipt&&result.current===true&&checks.eventVersion===event.version});
    setNeedsReadback(false);
  }
  function propose(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(needsReadback)return;
    const f=new FormData(e.currentTarget);
    const room=eventsRooms.find(row=>row.id===f.get('room')),role=duties.find(row=>row.id===f.get('coverage'));
    const service=records.find(row=>row.kind==='service'&&row.id===role?.data.serviceId);
    if(!room||!role||!service||!f.has('staff')||!f.has('capacity'))return;
    const desk=f.get('desk');
    if(desk!=='primary-ready'&&desk!=='alternate-desk-verified')return;
    const plan:Plan={eventVersion:event.version,roomReservationId:room.id,roomReservationVersion:room.version,serviceId:service.id,
      serviceVersion:service.version,coverageId:role.id,coverageVersion:role.version,durationMinutes:Number(f.get('duration')),
      verifiedSeatLimit:Number(f.get('limit')),deskPlan:desk,adultLeadVerified:true,seatLimitVerified:true};
    setPreview(null);setChecked(false);
    void run(async()=>{
      const {review}=await api<{review:Preview}>('/review',plan);
      if(!matchesOpeningPlan(review?.checks,event.id,plan)||!/^([a-f0-9]{64})$/.test(review?.digest??''))
        throw new Error('The review did not match the selected opening plan.');
      setPreview({evidence:review,plan});
    });
  }
  async function confirm(){
    if(!preview||!checked||needsReadback)return;
    setPreview(null);setChecked(false);setLatest(null);
    try{
      const {receipt}=await api<{receipt:Latest}>('/release',{...preview.plan,expectedDigest:preview.evidence.digest,confirmed:true});
      if(!matchesOpeningReceipt(receipt,event.id,preview))throw new Error('Unmatched opening receipt');
      setLatest({receipt,current:true});
    }catch{
      attemptedOpening.current=preview;
      setNeedsReadback(true);
      throw new Error('Could not confirm the internal release. Check the latest recorded release before trying again.');
    }
  }
  const currentDuty=records.find(row=>row.kind==='coverage'&&row.id===latest?.receipt.checks.coverageId&&
    row.version===latest.receipt.checks.coverageVersion&&row.status==='confirmed');
  const reserves=records.filter(row=>row.kind==='volunteer'&&row.status==='active'&&row.id!==currentDuty?.data.volunteerId);
  function proposeReserve(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!latest?.current||latest.replacementReceipt||!currentDuty||needsReadback)return;
    const data=new FormData(e.currentTarget);
    const candidate=reserves.find(row=>row.id===data.get('candidate'));
    if(!candidate||!data.has('reported')||!data.has('adult'))return;
    const plan:ReservePlan={releaseId:latest.receipt.id,coverageVersion:currentDuty.version,candidateId:candidate.id,
      candidateVersion:candidate.version,reportedUnavailable:true,adultReserveVerified:true};
    setReserveDraft(null);setReserveChecked(false);
    void run(async()=>{
      const {review}=await api<{review:ReserveReview}>('/reserve/review',plan);
      const checks=latest.receipt.checks;
      if(review?.eventId!==event.id||review.releaseId!==plan.releaseId||review.coverageVersion!==plan.coverageVersion||
        review.coverageId!==currentDuty.id||review.candidateId!==candidate.id||review.candidateVersion!==candidate.version||
        review.candidateLabel!==candidate.title||review.openingDuty!==checks.openingDuty||
        review.qualificationCode!==currentDuty.data.qualificationCode||review.eventStartsAt!==checks.eventStartsAt||
        review.eventEndsAt!==checks.eventEndsAt||review.timeZone!==checks.timeZone||
        review.resultState!=='assigned-awaiting-confirmation'||!/^[a-f0-9]{64}$/.test(review.digest))
        throw new Error('The exact opening duty changed. Reload the readiness record.');
      setReserveDraft({plan,review});
    });
  }
  async function confirmReserve(){
    if(!latest?.current||!reserveDraft||!reserveChecked||needsReadback)return;
    setReserveDraft(null);setReserveChecked(false);setLatest(null);
    try{
      const {receipt}=await api<{receipt:ReserveReceipt}>('/reserve/confirm',{...reserveDraft.plan,expectedDigest:reserveDraft.review.digest,confirmed:true});
      if(!matchesReserveReceipt(receipt,latest.receipt))throw Error('Unmatched reserve receipt');
      setLatest({...latest,current:false,reason:'A reserve is assigned but not confirmed. Confirm the role and review readiness again.',
        replacementReceipt:receipt});
    }catch{
      setNeedsReadback(true);
      throw new Error('Could not confirm the reserve assignment. Check the latest recorded release before trying again.');
    }
  }
  function evidence(details:Checks){
    return <p>{details.campus} · {details.room} · {details.openingDuty} · {details.seats} seats / {details.limit} verified operational limit ·{' '}
      {details.eventStartsAt} to {details.eventEndsAt} ({details.timeZone}) · {details.deskPlan==='primary-ready'?'Primary desk ready':'Verified alternate desk exception'}</p>;
  }
  return <details>
    <summary>Internal event readiness and opening handoff</summary>
    <p>Review the approved venue and the confirmed adult opening duty for the entire event. This decision does not open registration, admit anyone, or send a message.</p>
    <button type="button" disabled={disabled||working} onClick={()=>void run(load)}>Check latest internal release</button>
    {error&&<p role="alert">{error}</p>}
    {canStartNew&&<div>
      <p>Starting over does not confirm the previous attempt. Review and confirm the opening evidence again before saving.</p>
      <button type="button" disabled={disabled||working} onClick={()=>{
        attemptedOpening.current=null;setCanStartNew(false);setNeedsReadback(false);setError('');
      }}>Start a new readiness review</button>
    </div>}
    {latest&&<section aria-label="Recorded internal event readiness">
      <p role="status">{latest.current?'Readiness verified at this check':'Earlier readiness is no longer current'} · Receipt {latest.receipt.id}</p>
      {evidence(latest.receipt.checks)}{latest.reason&&<p>{latest.reason}</p>}
      {latest.replacementReceipt?<p>Reserve assignment recorded · Receipt {latest.replacementReceipt.id} · Role v{latest.replacementReceipt.newCoverageVersion}.
        This did not confirm the role or notify anyone.</p>:
        latest.current&&currentDuty&&!!currentDuty.data.qualificationCode&&reserves.length>0&&<form aria-label="Review adult opening reserve" onSubmit={proposeReserve}>
          <p>Use this only for a reported callout before the event starts. The reserve must qualify for the full window. The original release is kept.</p>
          <label>Adult reserve roster entry <select name="candidate" required defaultValue=""><option value="">Choose roster entry</option>
            {reserves.map(row=><option key={row.id} value={row.id}>{row.title} · Roster v{row.version}</option>)}
          </select></label>
          <label><input name="reported" type="checkbox" required/> The current worker reported they are unavailable.</label>
          <label><input name="adult" type="checkbox" required/> I verified the exact adult reserve roster entry.</label>
          <button type="submit" disabled={disabled||working}>Review qualified reserve</button>
        </form>}
      {reserveDraft&&<section aria-label="Confirm exact opening reserve">
        <p>{reserveDraft.review.candidateLabel} · {reserveDraft.review.openingDuty} · {reserveDraft.review.qualificationCode} ·{' '}
          {reserveDraft.review.eventStartsAt} to {reserveDraft.review.eventEndsAt} ({reserveDraft.review.timeZone})</p>
        <p>The reserve will be assigned awaiting confirmation. This will not admit or notify anyone.</p>
        <label><input type="checkbox" checked={reserveChecked} onChange={e=>setReserveChecked(e.target.checked)}/> I reviewed this exact reserve replacement.</label>
        <button type="button" disabled={disabled||working||!reserveChecked} onClick={()=>void run(confirmReserve)}>Assign reserve awaiting confirmation</button>
        <button type="button" disabled={working} onClick={()=>{setReserveDraft(null);setReserveChecked(false);}}>Keep current duty</button>
      </section>}
    </section>}
    {eventsRooms.length===0&&<p>No approved matching room booking. Reserve a campus room for this event before reviewing readiness.</p>}
    {duties.length===0&&<p>No confirmed opening duty for the event date. Review the campus service staffing plan first.</p>}
    {eventsRooms.length>0&&duties.length>0&&<form aria-label="Review event opening readiness" onSubmit={propose}
      onChange={()=>{if(preview){setPreview(null);setChecked(false);}}}>
      <fieldset aria-label="Opening readiness terms" disabled={disabled||working||needsReadback} style={{border:0,margin:0,padding:0,minWidth:0}}>
      <label>Exact approved room booking <select name="room" required defaultValue=""><option value="">Choose approved booking</option>
        {eventsRooms.map(row=><option key={row.id} value={row.id}>{row.title} · Booking v{row.version}</option>)}
      </select></label>
      <label>Exact confirmed adult opening duty <select name="coverage" required defaultValue=""><option value="">Choose confirmed duty</option>
        {duties.map(row=><option key={row.id} value={row.id}>{row.title} · Duty v{row.version}</option>)}
      </select></label>
      <label>Reviewed event length in minutes <input type="number" name="duration" min={15} max={480} required/></label>
      <label>Verified operational seat limit <input type="number" name="limit" min={1} max={200} required/></label>
      <label>Opening desk plan <select name="desk" defaultValue="" required><option value="">Choose a verified desk plan</option>
        <option value="primary-ready">Primary desk verified ready</option>
        <option value="alternate-desk-verified">Explicit exception: verified alternate desk</option>
      </select></label>
      <label><input type="checkbox" name="staff" required/> I verified the exact adult opening duty.</label>
      <label><input type="checkbox" name="capacity" required/> I verified this location’s operational seat limit. This does not certify legal occupancy.</label>
      <button type="submit" disabled={disabled||working}>Review exact readiness</button>
      </fieldset>
    </form>}
    {preview&&<section aria-label="Confirm exact internal event release">
      {evidence(preview.evidence.checks)}
      <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact internal opening evidence.</label>
      <button type="button" disabled={disabled||working||!checked} onClick={()=>void run(confirm)}>Record internal readiness release</button>
      <button type="button" disabled={working} onClick={()=>{setPreview(null);setChecked(false);}}>Keep event unchanged</button>
    </section>}
  </details>;
}
