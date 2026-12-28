'use client';

import {useState,type FormEvent,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {PetTimingOutcomeDesk} from './PetOwnerTimingOutcome';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
type Store=ReturnType<typeof useIndustryRecords>;
const paths={
  schedule_conflict:'Pet or staff visit overlaps',eligibility_blocked:'Eligibility or intake blocks this date',
  worker_blocked:'Worker is not qualified or has time off',room_blocked:'Managed room or turnaround blocks this slot',
  package_blocked:'Package terms or freeze block this date',class_conflict:'Pet overlaps a group class or recorded class drop-in',
  named_worker_only:'No verified assigned worker account',unmanaged_location:'No managed room to verify',
  missing_record:'Required saved evidence could not be verified',
};
const coverageLabels={
  unverified:'The dated package reservation could not be verified.',
  before_validity:'The requested date is before this package becomes valid.',
  after_expiry:'The requested date is after this package expires.',
  category_mismatch:'The package does not cover this service category.',
  frozen:'The package is frozen on the requested date.',
  existing_reservation:'This move would reuse the existing reserved credit, not take a new one.',
};
function PackageCoverage({value}:{value:unknown}){
  if(!value||typeof value!=='object')return null;
  const row=value as Record<string,unknown>;
  if(typeof row.state!=='string'||!Object.hasOwn(coverageLabels,row.state))return null;
  const through=typeof row.validThrough==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(row.validThrough)?row.validThrough:null;
  const count=typeof row.unreservedCredits==='number'&&Number.isSafeInteger(row.unreservedCredits)&&row.unreservedCredits>=0?row.unreservedCredits:null;
  return <div aria-label="Recorded package coverage">
    <p style={css.quiet}>{coverageLabels[row.state as keyof typeof coverageLabels]}</p>
    {through&&<p style={css.quiet}>Package valid through {through}.</p>}
    <p style={css.quiet}>{count===null?'Unreserved credits at review: unknown.':`Unreserved credits at review: ${count}.`}</p>
  </div>;
}
type Result={time:string;verdict:'recorded_checks_passed'|'blocked'|'unknown';blocked:string[];unknown:string[];packageCoverage?:unknown};
function results(value:unknown):Result[]{
  if(typeof value!=='string')return [];
  try{
    const rows:unknown=JSON.parse(value);
    return Array.isArray(rows)&&rows.length<=2?rows.filter(row=>row&&typeof row.time==='string'&&
      ['recorded_checks_passed','blocked','unknown'].includes(row.verdict)&&Array.isArray(row.blocked)&&Array.isArray(row.unknown)):[];
  }catch{return [];}
}
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'},
  cols:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))',gap:8},
  label:{display:'grid',gap:4},
  input:{minHeight:40,minWidth:0,width:'100%',boxSizing:'border-box',padding:'4px 7px',border:'1px solid '+semantic.border,
    color:semantic.text,background:semantic.bg,borderRadius:7},
  quiet:{margin:0,color:semantic.textMuted},
} satisfies Record<string,CSSProperties>;
function newReviewId(){
  if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}
const label=(value:string)=>Object.hasOwn(paths,value)?paths[value as keyof typeof paths]:'Recorded evidence could not be verified';

function closedChoices(value:unknown){
  if(typeof value!=='string')return [];
  try{
    const items:unknown=JSON.parse(value);
    if(!Array.isArray(items)||items.length>2)return [];
    return items.filter(row=>row&&typeof row.time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(row.time)&&
      ['recorded_checks_passed','blocked','unknown'].includes(row.verdict)) as {time:string;verdict:string}[];
  }catch{return [];}
}
const checkStatus=(verdict:string)=>verdict==='recorded_checks_passed'?'recorded checks passed':verdict==='blocked'?'blocked':'unknown';
const exactTime=(value:unknown):value is string=>typeof value==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value);
function exactDate(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
}
const exactVersion=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
function passedOnce(review:IndustryRecord,time:string){
  const matches=results(review.data.results).filter(item=>item.time===time);
  return matches.length===1&&matches[0].verdict==='recorded_checks_passed'&&
    matches[0].blocked.length===0&&matches[0].unknown.length===0;
}
function matchesAppliedVisit(saved:IndustryRecord,before:IndustryRecord,date:string,time:string){
  return saved?.tenantId===before.tenantId&&saved.id===before.id&&saved.kind==='service_booking'&&saved.status==='booked'&&
    saved.title===before.title&&saved.version===before.version+1&&saved.data?.date===date&&saved.data.startTime===time&&
    [...new Set([...Object.keys(before.data),...Object.keys(saved.data)])]
      .every(key=>key==='date'||key==='startTime'||saved.data[key]===before.data[key]);
}
function matchesMoveReceipt(receipt:IndustryRecord,request:IndustryRecord,reviews:IndustryRecord[]){
  if(receipt.tenantId!==request.tenantId||receipt.kind!=='request_slot_apply_receipt'||receipt.status!=='recorded'||receipt.version!==1)return false;
  const d=receipt.data,p=request.data;
  if(d.requestId!==request.id||d.visitId!==p.visitId||!exactVersion(d.requestVersion)||d.requestVersion>request.version||
    !exactVersion(d.previousVisitVersion)||d.previousVisitVersion!==p.visitVersion||d.appliedVisitVersion!==d.previousVisitVersion+1||
    !exactVersion(d.slotReviewVersion)||d.originalDate!==p.originalDate||d.originalTime!==p.originalTime||
    !exactDate(d.originalDate)||!exactTime(d.originalTime)||!exactDate(d.newDate)||!exactTime(d.newTime)||
    d.newDate!==p.preferredDate||(d.newDate===d.originalDate&&d.newTime===d.originalTime))return false;
  const tied=reviews.filter(review=>review.id===d.slotReviewId&&review.version===d.slotReviewVersion&&
    review.data.requestVersion===d.requestVersion&&review.data.visitId===d.visitId&&review.data.visitVersion===d.previousVisitVersion&&
    review.data.checkedDate===d.newDate);
  return tied.length===1&&passedOnce(tied[0],d.newTime);
}


// A changed booking is only eligible for applied closure if the precise
// persisted move still describes its current version. Never infer a move
// from the requested date, latest appointment, or an HTTP success alone.
export function currentAppliedMove(request:IndustryRecord,records:IndustryRecord[]){
  if(request.status!=='pending'||request.data.requestType!=='alternate_time')return null;
  const reviews=records.filter(row=>row.tenantId===request.tenantId&&row.kind==='request_slot_review'&&row.status==='recorded');
  const candidates=records.filter(row=>row.tenantId===request.tenantId&&row.kind==='request_slot_apply_receipt'&&
    row.data.requestId===request.id&&row.data.requestVersion===request.version&&row.data.visitId===request.data.visitId);
  if(candidates.length!==1||!matchesMoveReceipt(candidates[0],request,reviews))return null;
  const receipt=candidates[0],d=receipt.data;
  const current=records.filter(row=>row.tenantId===request.tenantId&&row.kind==='service_booking'&&
    row.id===d.visitId&&row.status==='booked'&&row.version===d.appliedVisitVersion&&row.data.petId===request.data.petId&&
    row.data.date===d.newDate&&row.data.startTime===d.newTime);
  return current.length===1?receipt:null;
}
export function verifiedAppliedClosure(request:IndustryRecord,records:IndustryRecord[]){
  if(request.status!=='closed_stale'||request.data.timingAppliedVerified!==true||
    request.data.reviewReason!=='booking_changed')return null;
  const reviews=records.filter(row=>row.tenantId===request.tenantId&&row.kind==='request_slot_review'&&row.status==='recorded');
  const candidates=records.filter(row=>row.tenantId===request.tenantId&&row.kind==='request_slot_apply_receipt'&&
    row.data.requestId===request.id&&row.data.requestVersion===request.version-1&&row.data.visitId===request.data.visitId);
  if(candidates.length!==1)return null;
  const receipt=candidates[0];
  return receipt.id===request.data.timingAppliedReceiptId&&receipt.version===request.data.timingAppliedReceiptVersion&&
    matchesMoveReceipt(receipt,request,reviews)?receipt:null;
}

export function PetRequestSlotReview({request,store,current,canWrite}:{request:IndustryRecord;store:Store;current:boolean;canWrite:boolean}){
  const [intent,setIntent]=useState<{id:string;first:string;second:string}|null>(null);
  const [selected,setSelected]=useState<{reviewId:string;time:string}|null>(null);
  const [applied,setApplied]=useState('');
  const [applyError,setApplyError]=useState('');
  const [closing,setClosing]=useState(false);
  const [closingApplied,setClosingApplied]=useState(false);
  const [appliedCloseError,setAppliedCloseError]=useState('');
  const appliedMove=currentAppliedMove(request,store.records);
  const appliedClosure=verifiedAppliedClosure(request,store.records);
  async function closeApplied(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!appliedMove||!canWrite||store.loading||store.working||store.refreshRequired||
      !new FormData(event.currentTarget).has('verifiedMove'))return;
    setAppliedCloseError('');
    const expected={reviewReason:'booking_changed',timingAppliedReceiptId:appliedMove.id,
      timingAppliedReceiptVersion:appliedMove.version,timingAppliedVerified:true};
    try{
      await store.update(request,{status:'closed_stale',data:expected},saved=>
        saved.id===request.id&&saved.tenantId===request.tenantId&&saved.kind===request.kind&&
        saved.status==='closed_stale'&&saved.version===request.version+1&&
        Object.entries(expected).every(([key,value])=>saved.data[key]===value)&&
        Object.entries(request.data).every(([key,value])=>saved.data[key]===value));
      setClosingApplied(false);
    }catch{setAppliedCloseError('The exact request closure could not be confirmed. Refresh and check the retained move before retrying.');}
  }

  const receipts=store.records.filter(row=>row.tenantId===request.tenantId&&row.kind==='request_slot_review'&&row.status==='recorded'&&row.data.requestId===request.id);
  const dated=receipts.flatMap(row=>{
    const value=row.data.checkedAt;
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return [];
    const checked=Date.parse(value);
    if(!Number.isFinite(checked)||new Date(checked).toISOString()!==(value.includes('.')?value:value.replace('Z','.000Z')))return [];
    return [{row,checked}];
  });
  const newest=dated.reduce((best,{checked})=>Math.max(best,checked),Number.NEGATIVE_INFINITY);
  const latest=dated.filter(({checked})=>checked===newest).sort((a,b)=>a.row.id.localeCompare(b.row.id));
  const booking=store.records.find(row=>row.kind==='service_booking'&&row.id===request.data.visitId&&
    row.version===request.data.visitVersion&&row.status==='booked');
  const matchingReceipts=store.records.filter(row=>matchesMoveReceipt(row,request,receipts));
  const appliedHistory=matchingReceipts.filter(row=>matchingReceipts.filter(other=>
    other.data.previousVisitVersion===row.data.previousVisitVersion).length===1);
  const eligible=canWrite&&current&&request.status==='pending'&&typeof booking?.data.workerQualificationId==='string'&&typeof booking.data.roomId==='string'&&dated.length===receipts.length&&latest.length===1;
  function canApply(row:IndustryRecord){
    return eligible&&row.data.requestVersion===request.version&&row.data.visitId===booking?.id&&row.data.visitVersion===booking?.version&&
      exactDate(row.data.checkedDate)&&row.data.checkedDate===request.data.preferredDate;
  }
  async function apply(row:IndustryRecord,time:string){
    if(!booking||!canApply(row)||selected?.reviewId!==row.id||selected.time!==time||!exactTime(time)||!passedOnce(row,time)||
      store.loading||store.working||store.refreshRequired)return;
    const date=String(row.data.checkedDate);
    setApplied('');setApplyError('');
    try{
      await store.update(booking,{data:{date,startTime:time,applyRequestReviewId:row.id,applyRequestReviewVersion:row.version}},
        saved=>matchesAppliedVisit(saved,booking,date,time));
      setSelected(null);setApplied('The existing appointment was moved internally. No notice was sent.');
      store.reload();
    }catch{
      setApplyError('Could not verify this exact appointment move. Refresh the appointment and check its timing history before trying again.');
    }
  }
  const [slotError,setSlotError]=useState('');
  async function run(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!current||!canWrite||request.status!=='pending'||store.loading||store.working||store.refreshRequired)return;
    const node=event.currentTarget;
    const f=new FormData(node), first=String(f.get('first')??''),second=String(f.get('second')??'');
    if(second&&first===second){
      setSlotError('Choose a different second time or leave it blank.');
      node.querySelector<HTMLInputElement>('input[name="second"]')?.focus();
      return;
    }
    setSlotError('');
    const same=intent?.first===first&&intent.second===second;
    const id=same?intent.id:newReviewId();
    setIntent({id,first,second});
    try{
      await store.create({kind:'request_slot_review',title:'Recorded candidate times check',status:'recorded',
        data:{requestId:request.id,requestVersion:request.version,reviewIntentId:id,firstTime:first,secondTime:second||null}});
      setIntent(null);
    }catch{/* Preserve exact intent for a retry after an uncertain response. */}
  }
  const latestRow=latest.length===1&&dated.length===receipts.length?latest[0].row:null;
  const closeOptions=latestRow&&latestRow.data.visitVersion===booking?.version&&latestRow.data.requestVersion===request.version?
    results(latestRow.data.results):[];
  const mayClose=canWrite&&current&&request.status==='pending'&&!!booking&&!!latestRow&&closeOptions.length>0;
  async function close(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!mayClose||!latestRow||store.loading||store.working||store.refreshRequired)return;
    const form=new FormData(event.currentTarget),outcome=String(form.get('outcome'));
    if(!form.has('verified')||!['alternatives_declined','request_withdrawn'].includes(outcome))return;
    try{
      await store.update(request,{status:'declined',data:{reviewReason:'not_proceeding',timingOutcome:outcome,
        timingReviewId:latestRow.id,timingReviewVersion:latestRow.version,timingStaffVerified:true}});
      setClosing(false);
    }catch{/* The workspace reports a stale result. No change is inferred. */}
  }
  return <section aria-label="Check requested timing alternatives" style={css.panel}>
    <strong>Check candidate times</strong>
    <p style={css.quiet}>Checks recorded constraints on {request.data.preferredDate} in the requested {request.data.preferredWindow} window. Checking does not reserve or confirm a time. Applying is a separate manager action.</p>
    {current&&request.status==='pending'&&canWrite&&<form aria-label="Review candidate times" onSubmit={event=>void run(event)} onChange={()=>setSlotError('')} style={css.cols}>
      <label style={css.label}>First candidate time<input name="first" type="time" required style={css.input}/></label>
      <label style={css.label}>Second candidate time (optional)<input name="second" type="time" style={css.input}/></label>
      {slotError&&<p role="alert">{slotError}</p>}
      <div style={{alignSelf:'end'}}><button type="submit" style={buttonStyles.secondary}
        disabled={store.loading||store.working||store.refreshRequired}>Record slot check</button></div>
    </form>}
    {(!current||request.status!=='pending')&&<p style={css.quiet}>The request is no longer current and pending. Previous checks are historical only.</p>}
    {dated.length<receipts.length&&<p role="status">Some saved checks are missing a verified time. Recheck before acting.</p>}
    {latest.length>1&&<p role="status">{latest.length} checks share the most recent recorded time; their order is unknown.</p>}
    {applied&&<p role="status">{applied}</p>}
    {applyError&&<p role="alert">{applyError}</p>}
    {request.status==='declined'&&typeof request.data.timingOutcome==='string'&&<div aria-label="Recorded timing disposition">
      <p role="status">{request.data.timingOutcome==='alternatives_declined'?'Staff recorded: alternatives declined.':'Staff recorded: request withdrawn.'} Original appointment unchanged.</p>
      <p>Saved review date: {request.data.timingCheckedDate}. {closedChoices(request.data.timingAlternatives).map(choice=>
        choice.time+' ('+checkStatus(choice.verdict)+')').join('; ')}.</p>
    </div>}
    {mayClose&&<div>
      <button type="button" style={buttonStyles.secondary} aria-expanded={closing}
        disabled={store.loading||store.working||store.refreshRequired} onClick={()=>setClosing(!closing)}>Close checked timing request</button>
      {closing&&<form aria-label="Close checked timing request without rebooking" onSubmit={event=>void close(event)} style={css.cols}>
        <label style={css.label}>Staff-recorded timing outcome<select name="outcome" style={css.input} required defaultValue="">
          <option value="" disabled>Choose the outcome</option>
          {closeOptions.some(option=>option.verdict==='recorded_checks_passed')&&
            <option value="alternatives_declined">Reviewed alternatives declined</option>}
          <option value="request_withdrawn">Request withdrawn</option>
        </select></label>
        <label><input type="checkbox" name="verified" required/> I verified this outcome in our existing staff record.</label>
        <button type="submit" style={buttonStyles.primary} disabled={store.loading||store.working||store.refreshRequired}>Record without rebooking</button>
      </form>}
    </div>}
    {appliedMove&&canWrite&&<div aria-label="Close applied timing request">
      <p>The retained move is the current appointment: {appliedMove.data.newDate} at {appliedMove.data.newTime}.</p>
      <button type="button" aria-expanded={closingApplied} style={buttonStyles.secondary}
        disabled={store.loading||store.working||store.refreshRequired} onClick={()=>setClosingApplied(!closingApplied)}>Close applied request</button>
      {closingApplied&&<form aria-label="Confirm internal appointment move outcome" onSubmit={event=>void closeApplied(event)} style={css.cols}>
        <label><input type="checkbox" name="verifiedMove" required/> I verified the recorded internal appointment move.</label>
        <p style={css.quiet}>Closes this request only. Does not contact the household, confirm client acceptance, rebook, or bill anything.</p>
        <button type="submit" style={buttonStyles.primary} disabled={store.loading||store.working||store.refreshRequired}>Record applied outcome</button>
      </form>}
    </div>}
    {appliedCloseError&&<p role="alert">{appliedCloseError}</p>}
    {appliedClosure&&<p role="status">Applied request closed: {appliedClosure.data.newDate} at {appliedClosure.data.newTime}. The internal move and original request remain in history. No household confirmation or notice is implied.</p>}
    {appliedHistory.map(row=><p key={row.id} role="status">Internal move recorded: {row.data.originalDate} at {row.data.originalTime}
      {' → '}{row.data.newDate} at {row.data.newTime}. The original request and timing review are retained.</p>)}
    {canWrite&&appliedHistory.length>0&&<PetTimingOutcomeDesk tenantId={request.tenantId} staffIntakeId={request.id} receiptKey={appliedHistory.map(r=>r.id).join(',')}/>}
    {latest.slice(0,2).map(({row})=><div key={row.id} aria-label="Latest recorded slot check">
      <p>Prior check saved {String(row.data.checkedAt)} · exact booking version {row.data.visitVersion}. Recheck before acting.</p>
      {results(row.data.results).map(item=><article key={item.time} style={css.panel} aria-label={item.time+' candidate'}>
        <strong>{item.time} · {item.verdict==='blocked'?'Blocked':item.verdict==='unknown'?'Unknown':'Recorded checks passed'}</strong>
        {[...item.blocked,...item.unknown].map(code=><p style={css.quiet} key={code}>{label(code)}</p>)}
        <PackageCoverage value={item.packageCoverage}/>
        {canApply(row)&&exactTime(item.time)&&passedOnce(row,item.time)&&<>
          {selected?.reviewId!==row.id||selected.time!==item.time?<div><button type="button" style={buttonStyles.secondary} onClick={()=>setSelected({reviewId:row.id,time:item.time})}
            disabled={store.loading||store.working||store.refreshRequired}>Select this timing option</button></div>:
            <div><p>Move the existing appointment to {row.data.checkedDate} at {item.time}? The scheduler checks the worker, room and package again. This does not confirm client acceptance or send a message.</p>
              <button type="button" style={buttonStyles.primary} disabled={store.loading||store.working||store.refreshRequired}
                onClick={()=>void apply(row,item.time)}>Apply internal appointment move</button>{' '}
              <button type="button" style={buttonStyles.secondary} onClick={()=>setSelected(null)}>Keep existing appointment</button></div>}
        </>}

      </article>)}
    </div>)}
  </section>;
}
