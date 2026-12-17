'use client';

import {useState,type FormEvent,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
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

export function PetRequestSlotReview({request,store,current,canWrite}:{request:IndustryRecord;store:Store;current:boolean;canWrite:boolean}){
  const [intent,setIntent]=useState<{id:string;first:string;second:string}|null>(null);
  const [selected,setSelected]=useState<{reviewId:string;time:string}|null>(null);
  const [applied,setApplied]=useState('');
  const [closing,setClosing]=useState(false);
  const receipts=store.records.filter(row=>row.kind==='request_slot_review'&&row.status==='recorded'&&row.data.requestId===request.id);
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
  const appliedHistory=store.records.filter(row=>row.kind==='request_slot_apply_receipt'&&row.data.requestId===request.id);
  const eligible=canWrite&&current&&request.status==='pending'&&typeof booking?.data.workerQualificationId==='string'&&typeof booking.data.roomId==='string'&&dated.length===receipts.length&&latest.length===1;
  function canApply(row:IndustryRecord){
    return eligible&&row.data.requestVersion===request.version&&row.data.visitVersion===booking?.version&&typeof row.data.checkedDate==='string';
  }
  async function apply(row:IndustryRecord,time:string){
    if(!booking||!canApply(row)||selected?.reviewId!==row.id||selected.time!==time)return;
    try{
      await store.update(booking,{data:{date:String(row.data.checkedDate),startTime:time,
        applyRequestReviewId:row.id,applyRequestReviewVersion:row.version}});
      setSelected(null);setApplied('The existing appointment was moved internally. No notice was sent.');
      store.reload();
    }catch{/* The shared workspace explains conflict; don't report a move. */}
  }
  async function run(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget), first=String(f.get('first')??''),second=String(f.get('second')??'');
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
    {current&&request.status==='pending'&&canWrite&&<form aria-label="Review candidate times" onSubmit={event=>void run(event)} style={css.cols}>
      <label style={css.label}>First candidate time<input name="first" type="time" required style={css.input}/></label>
      <label style={css.label}>Second candidate time (optional)<input name="second" type="time" style={css.input}/></label>
      <div style={{alignSelf:'end'}}><button type="submit" style={buttonStyles.secondary}
        disabled={store.loading||store.working||store.refreshRequired}>Record slot check</button></div>
    </form>}
    {(!current||request.status!=='pending')&&<p style={css.quiet}>The request is no longer current and pending. Previous checks are historical only.</p>}
    {dated.length<receipts.length&&<p role="status">Some saved checks are missing a verified time. Recheck before acting.</p>}
    {latest.length>1&&<p role="status">{latest.length} checks share the most recent recorded time; their order is unknown.</p>}
    {applied&&<p role="status">{applied}</p>}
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
    {appliedHistory.map(row=><p key={row.id} role="status">Internal move recorded: {row.data.originalDate} at {row.data.originalTime}
      {' → '}{row.data.newDate} at {row.data.newTime}. The original request and timing review are retained.</p>)}
    {latest.slice(0,2).map(({row})=><div key={row.id} aria-label="Latest recorded slot check">
      <p>Prior check saved {String(row.data.checkedAt)} · exact booking version {row.data.visitVersion}. Recheck before acting.</p>
      {results(row.data.results).map(item=><article key={item.time} style={css.panel} aria-label={item.time+' candidate'}>
        <strong>{item.time} · {item.verdict==='blocked'?'Blocked':item.verdict==='unknown'?'Unknown':'Recorded checks passed'}</strong>
        {[...item.blocked,...item.unknown].map(code=><p style={css.quiet} key={code}>{label(code)}</p>)}
        <PackageCoverage value={item.packageCoverage}/>
        {canApply(row)&&item.verdict==='recorded_checks_passed'&&<>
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
