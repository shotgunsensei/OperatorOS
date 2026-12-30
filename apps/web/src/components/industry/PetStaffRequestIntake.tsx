'use client';

import {forwardRef,useImperativeHandle,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {petRequestEligibilityTarget,type PetEligibilityTarget} from './PetEligibilityDesk';
import {PetStaffTimingAmendment} from './PetStaffTimingAmendment';
import {PetStaleRequestBatch} from './PetStaleRequestBatch';
import {PetRequestSlotReview,currentAppliedMove,verifiedAppliedClosure} from './PetRequestSlotReview';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
type Store=ReturnType<typeof useIndustryRecords>;
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 18px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'},
  controls:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))',gap:8},
  field:{display:'grid',gap:4},
  input:{width:'100%',minWidth:0,minHeight:40,boxSizing:'border-box',padding:'5px 8px',color:semantic.text,background:semantic.bg,
    border:'1px solid '+semantic.border,borderRadius:7},
  quiet:{color:semantic.textMuted,margin:0},
} satisfies Record<string,CSSProperties>;
const labels:Record<string,string>={pending:'Pending staff review',follow_up_reviewed:'Reviewed: staff follow-up needed',
  declined:'Declined: no action taken',closed_stale:'Closed: original booking changed'};
const requestLabel=(kind:unknown)=>kind==='alternate_time'?'Alternate timing':'Pre-visit safety review';
const options={follow_up_reviewed:'staff_follow_up_needed',declined:'not_proceeding',closed_stale:'booking_changed'};
function Review({row,store,current}:{row:IndustryRecord;store:Store;current:boolean}){
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const pick=String(new FormData(event.currentTarget).get('decision')??'') as keyof typeof options;
    if(!Object.hasOwn(options,pick))return;
    await store.update(row,{status:pick,data:{reviewReason:options[pick]}}).catch(()=>{});
  }
  return <form aria-label="Review staff-recorded request" onSubmit={event=>void submit(event)} style={css.controls}>
    <label style={css.field}>Review outcome<select name="decision" required defaultValue="" style={css.input} key={String(current)}>
      <option value="" disabled>Choose a review outcome</option>
      {current?<><option value="follow_up_reviewed">Mark reviewed: staff follow-up needed</option>
        <option value="declined">Decline without taking action</option></>:
        <option value="closed_stale">Close: original booking changed</option>}
    </select></label>
    <div style={{alignSelf:'end'}}><button type="submit" style={buttonStyles.secondary}
      disabled={store.loading||store.working||store.refreshRequired}>Record review outcome</button></div>
  </form>;
}
type ExactIntakeSource={tenantId:string;visitId:string;visitVersion:number;petId:string;petVersion:number;householdId:string;householdVersion:number};
export type PetStaffRequestIntakeHandle={openVisitRequest:(source:ExactIntakeSource)=>boolean};
export const PetStaffRequestIntake=forwardRef<PetStaffRequestIntakeHandle,{
  tenantId:string;store:Store;canWrite:boolean;onCheckEligibility:(target:PetEligibilityTarget)=>void;
}>(({tenantId,store,canWrite,onCheckEligibility},ref)=>{
  const [expanded,setExpanded]=useState(false);
  const [opening,setOpening]=useState(false);
  const [kind,setKind]=useState('alternate_time');
  const [selected,setSelected]=useState('');
  const [source,setSource]=useState<ExactIntakeSource|null>(null),[notice,setNotice]=useState('');
  const sourceSelect=useRef<HTMLSelectElement|null>(null),panel=useRef<HTMLDetailsElement|null>(null);
  const ready=canWrite&&store.canManage&&!store.loading&&!store.working&&!store.refreshRequired&&!store.error&&getActiveTenantId()===tenantId;
  const pets=store.records.filter(row=>row.kind==='pet_profile');
  const visits=store.records.filter(row=>row.kind==='service_booking');
  const records=store.records.filter(row=>row.kind==='staff_request_intake');
  const queue=[...records.filter(row=>row.status==='pending'),...records.filter(row=>row.status!=='pending')];
  const available=visits.filter(visit=>visit.status==='booked'&&pets.some(pet=>pet.id===visit.data.petId));
  const visit=available.find(row=>row.id===selected);
  const sourceCurrent=(target:ExactIntakeSource)=>target.tenantId===tenantId&&store.records.some(r=>r.tenantId===tenantId&&r.kind==='household'&&r.id===target.householdId&&r.version===target.householdVersion&&r.status==='active')&&pets.some(r=>r.tenantId===tenantId&&r.id===target.petId&&r.version===target.petVersion&&r.status==='active'&&r.data.householdId===target.householdId)&&available.some(r=>r.tenantId===tenantId&&r.id===target.visitId&&r.version===target.visitVersion&&r.data.petId===target.petId);
  useImperativeHandle(ref,()=>({openVisitRequest(target){
    if(!ready||!sourceCurrent(target))return false;
    setExpanded(true);
    if(opening){setNotice('Finish or cancel the open staff request before recording another.');requestAnimationFrame(()=>panel.current?.querySelector('summary')?.focus());return false;}
    setSource(target);setSelected(target.visitId);setKind('alternate_time');setNotice('');setOpening(true);
    requestAnimationFrame(()=>sourceSelect.current?.focus());
    return true;
  }}));
  if(!store.canManage)return null;

  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!visit||!ready||source&&(!sourceCurrent(source)||visit.id!==source.visitId||visit.version!==source.visitVersion))return;
    const f=new FormData(event.currentTarget);
    const pet=pets.find(row=>row.id===visit.data.petId);
    if(!pet||typeof pet.data.householdId!=='string'||!f.get('verified'))return;
    try{
      const data={
        householdId:pet.data.householdId,petId:pet.id,visitId:visit.id,visitVersion:visit.version,requestType:kind,
        source:String(f.get('source')),staffVerified:true,preferredDate:kind==='alternate_time'?String(f.get('preferredDate')):null,
        preferredWindow:kind==='alternate_time'?String(f.get('window')):null,
      };
      await store.create({kind:'staff_request_intake',title:'Staff-recorded request',status:'pending',data},source?saved=>saved.tenantId===tenantId&&saved.kind==='staff_request_intake'&&saved.status==='pending'&&saved.version===1&&Object.entries(data).every(([k,v])=>saved.data[k]===v)&&saved.data.originalDate===visit.data.date&&saved.data.originalTime===visit.data.startTime:undefined);
      setOpening(false);setSelected('');setSource(null);setNotice('');
    }catch{/* Workspace reports the rejection; keep the form values. */}
  }
  return <details ref={panel} aria-label="Staff-recorded Pet requests" style={css.panel} open={expanded}
    onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary>Staff-recorded visit requests</summary>
    <p style={css.quiet}>Record an already verified request for an existing booked visit. This is internal staff intake, not an owner sign-in, new booking, message, or billing change.</p>
    {canWrite&&available.length>0&&<div><button type="button" style={buttonStyles.secondary} onClick={()=>{if(opening){setOpening(false);setSource(null);setSelected('');setNotice('');}else{setOpening(true);setKind('alternate_time');}}}
      aria-expanded={opening}>{opening?'Hide request form':'Record staff intake'}</button></div>}
    {notice&&<p role="status">{notice}</p>}
    {canWrite&&opening&&<form aria-label="Record a verified visit request" style={css.panel} onSubmit={event=>void submit(event)}>
      <div style={css.controls}>
        {source?<section aria-label="Request from exact booked visit"><strong>{pets.find(row=>row.id===source.petId)?.title??'Selected pet'} | {visit?.title??'Visit needs review'}</strong><p>{visit?.data.date} {visit?.data.startTime}</p>{!sourceCurrent(source)&&<p role="alert">The original visit, pet or household changed. Close this draft and open the current appointment again.</p>}</section>:<label style={css.field}>Exact booked visit<select value={selected} onChange={e=>setSelected(e.target.value)} required style={css.input}>
          <option value="" disabled>Choose booked visit</option>{available.map(row=><option key={row.id} value={row.id}>
            {pets.find(pet=>pet.id===row.data.petId)?.title} · {row.data.date} {row.data.startTime} · {row.title}</option>)}</select></label>}

        <label style={css.field}>Request type<select value={kind} onChange={e=>setKind(e.target.value)} style={css.input}>
          <option value="alternate_time">Alternate timing</option><option value="previsit_safety_review">Pre-visit safety review</option></select></label>
        <label style={css.field}>How staff verified the request<select ref={sourceSelect} name="source" required defaultValue="" style={css.input}>
          <option value="" disabled>Choose verified source</option><option value="in_person_verified">Verified in person</option>
          <option value="existing_verified_request">Existing verified staff record</option></select></label>
        {kind==='alternate_time'&&<>
          <label style={css.field}>Preferred date<input name="preferredDate" type="date" required style={css.input}/></label>
          <label style={css.field}>Preferred time window<select name="window" style={css.input} defaultValue="any">
            <option value="any">Any time</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="evening">Evening</option></select></label>
        </>}
      </div>
      <label><input type="checkbox" name="verified" required/> I verified the requester against the existing household and exact booked visit.</label>
      <p style={css.quiet}>No availability is promised. Do not enter contact information or private care details.</p>
      <div><button type="submit" style={buttonStyles.primary} disabled={!ready||!!source&&!sourceCurrent(source)}>Record as pending</button></div>
    </form>}
    {canWrite&&<PetStaleRequestBatch tenantId={tenantId} records={store.records} ready={ready} reload={store.reload}/>}
    {!records.length&&<p style={css.quiet}>No staff requests recorded.</p>}
    {queue.slice(0,100).map(row=>{
      const pet=pets.find(candidate=>candidate.id===row.data.petId);
      const current=visits.some(candidate=>candidate.id===row.data.visitId&&candidate.status==='booked'&&candidate.version===row.data.visitVersion);
      const appliedMove=currentAppliedMove(row,store.records);
      const appliedClosure=verifiedAppliedClosure(row,store.records);
      const isSafetyReview=row.status==='pending'&&row.data.requestType==='previsit_safety_review';
      const eligibility=isSafetyReview?petRequestEligibilityTarget(store.records,tenantId,{id:row.id,version:row.version}):undefined;
      return <article key={row.id} aria-label={requestLabel(row.data.requestType)+' request'} style={css.panel}>
        <strong>{pet?.title??'Existing pet'} · {requestLabel(row.data.requestType)}</strong>
        <p>{appliedClosure?'Closed: reviewed appointment move recorded':labels[row.status]} · original visit {row.data.originalDate} at {row.data.originalTime}</p>
        {row.data.preferredDate&&<p>Requested: {row.data.preferredDate} · {row.data.preferredWindow}</p>}
        {canWrite&&row.data.requestType==='alternate_time'&&<PetStaffTimingAmendment tenantId={tenantId} row={row} visit={visits.find(r=>r.id===row.data.visitId)} pet={pet} house={store.records.find(r=>r.kind==='household'&&r.id===row.data.householdId)} ready={ready} reload={store.reload}/>}
        {row.data.requestType==='alternate_time'&&<PetRequestSlotReview request={row} store={store} current={current} canWrite={canWrite}/>}
        {isSafetyReview&&canWrite&&(eligibility?
          <div><button type="button" style={buttonStyles.secondary} disabled={store.loading||store.working||store.refreshRequired||Boolean(store.error)}
            onClick={()=>onCheckEligibility(eligibility)}>Open eligibility for this request</button></div>:
          <p style={css.quiet}>This request no longer matches one current booked visit.</p>)}
        {row.status==='pending'&&canWrite&&!appliedMove&&<Review row={row} store={store} current={current}/>}
        {row.status!=='pending'&&<p style={css.quiet}>{appliedClosure?'The closure records an existing move; it did not change the appointment or bill anything.':'No appointment or billing change was made by this review.'}</p>}
      </article>;
    })}
    {records.length>100&&<p style={css.quiet}>Showing up to 100 records, with pending reviews first.</p>}
  </details>;
});
