'use client';

import {forwardRef,useImperativeHandle,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryData,useIndustryRecords} from './useIndustryRecords';
import {reminderBasis,exactReminderReview} from './pet-reminder-worklist';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const style={
  desk:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  grid:{display:'grid',gap:8},
  label:{display:'grid',gap:4},
  input:{minHeight:40,width:'100%',boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    borderRadius:7,border:'1px solid '+semantic.border},
} satisfies Record<string,CSSProperties>;
const get=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const labels:Record<string,string>={reviewed_no_send:'Reviewed only · nothing sent',excluded_not_booked:'Excluded · visit is no longer booked',
  excluded_opt_out:'Excluded · household declined this channel',excluded_no_preference:'Excluded · channel permission not confirmed'};
const channels:Record<string,string>={email:'Email',sms:'Text message'};
const choices:Record<string,string>={allowed:'Allowed (recorded separately)',declined:'Declined',unknown:'Not confirmed'};

type VisitReviewSource={tenantId:string;visitId:string;visitVersion:number;petId:string;petVersion:number;householdId:string;householdVersion:number};
export type PetReminderReviewHandle={openVisitReview:(source:VisitReviewSource)=>boolean};
export const PetReminderReview=forwardRef<PetReminderReviewHandle,{tenantId:string;store:Store;canWrite:boolean;ready:boolean}>(({tenantId,store,canWrite,ready},ref)=>{
  const [templateChannel,setTemplateChannel]=useState('email');
  const [preference,setPreference]=useState('');
  const [reviewDate,setReviewDate]=useState(''),[visitId,setVisitId]=useState(''),[wordingId,setWordingId]=useState('');
  const [source,setSource]=useState<VisitReviewSource|null>(null),[notice,setNotice]=useState('');
  const panel=useRef<HTMLDetailsElement|null>(null),wordingSelect=useRef<HTMLSelectElement|null>(null);
  const writeReady=canWrite&&ready&&store.canManage&&!store.refreshRequired&&!store.error&&getActiveTenantId()===tenantId;
  const templates=store.records.filter(row=>row.kind==='reminder_template').sort((a,b)=>Number(b.data.revision)-Number(a.data.revision));
  const current=Object.keys(channels).map(channel=>templates.find(row=>row.data.channel===channel)).filter((v):v is Row=>Boolean(v));
  const edition=current.find(row=>row.data.channel===templateChannel);
  const households=store.records.filter(row=>row.kind==='household');
  const prefs=store.records.filter(row=>row.kind==='reminder_preference').sort((a,b)=>Number(b.data.preferenceRevision)-Number(a.data.preferenceRevision));
  const visits=store.records.filter(row=>row.kind==='service_booking');
  const reviews=store.records.filter(row=>row.kind==='reminder_review');
  const dates=[...new Set(visits.map(visit=>String(visit.data.date??'')).filter(date=>/^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
  const visibleVisits=visits.filter(visit=>!reviewDate||visit.data.date===reviewDate).sort((a,b)=>
    (String(a.data.date)+String(a.data.startTime)).localeCompare(String(b.data.date)+String(b.data.startTime))||a.id.localeCompare(b.id));
  const selectedVisit=visibleVisits.find(visit=>visit.id===visitId);
  const wording=current.find(item=>item.id===wordingId);
  const selectedBasis=selectedVisit&&wording?reminderBasis(selectedVisit,wording,store.records):null;
  const alreadyReviewed=!!selectedBasis&&reviews.some(item=>exactReminderReview(item,selectedBasis));
  const bookedBases=wording?visibleVisits.filter(visit=>visit.status==='booked').map(visit=>({visit,basis:reminderBasis(visit,wording,store.records)})):[];
  const nextUnreviewed=bookedBases.filter(item=>item.basis&&!reviews.some(review=>exactReminderReview(review,item.basis!)));
  const sourceCurrent=(target:VisitReviewSource)=>target.tenantId===tenantId&&visits.some(r=>r.tenantId===tenantId&&r.id===target.visitId&&r.version===target.visitVersion&&r.status==='booked'&&r.data.petId===target.petId)&&store.records.some(r=>r.tenantId===tenantId&&r.kind==='pet_profile'&&r.id===target.petId&&r.version===target.petVersion&&r.status==='active'&&r.data.householdId===target.householdId)&&households.some(r=>r.tenantId===tenantId&&r.id===target.householdId&&r.version===target.householdVersion&&r.status==='active');
  useImperativeHandle(ref,()=>({openVisitReview(target){
    if(!writeReady||store.working||!current.length||!sourceCurrent(target))return false;
    if(panel.current)panel.current.open=true;
    if(visitId){setNotice('Finish or clear the open reminder review before opening another appointment.');requestAnimationFrame(()=>wordingSelect.current?.focus());return false;}
    const exact=visits.find(v=>v.id===target.visitId&&v.version===target.visitVersion);
    if(!exact||typeof exact.data.date!=='string')return false;
    setSource(target);setReviewDate(exact.data.date);setVisitId(exact.id);setWordingId('');setNotice('');
    requestAnimationFrame(()=>wordingSelect.current?.focus());return true;
  }}));
  if(!store.canManage)return null;

  function currentReview(item:Row){
    const visit=visits.find(row=>row.id===item.data.visitId),template=current.find(row=>row.id===item.data.templateId);
    const basis=visit&&template?reminderBasis(visit,template,store.records):null;
    return !!basis&&exactReminderReview(item,basis);
  }
  async function submit(event:FormEvent<HTMLFormElement>,kind:'reminder_template'|'reminder_preference'|'reminder_review'){
    event.preventDefault();
    if(!writeReady||store.working)return;
    const node=event.currentTarget,f=new FormData(node);
    const data:IndustryData=kind==='reminder_template'?{channel:templateChannel,revision:Number(edition?.data.revision??0)+1,body:get(f,'body')}:
      kind==='reminder_preference'?{householdId:get(f,'household'),channel:get(f,'channel'),preference,
        source:preference==='unknown'?'not_confirmed':get(f,'source')}:
      {visitId:get(f,'visit'),templateId:get(f,'template')};
    try{
      const input={kind,title:kind==='reminder_template'?'Reminder wording':kind==='reminder_preference'?'Contact preference':'No-send reminder review',data};
      if(kind==='reminder_review'){
        if(!selectedBasis||alreadyReviewed||data.visitId!==selectedBasis.visitId||data.templateId!==selectedBasis.templateId||source&&(!sourceCurrent(source)||source.visitId!==selectedBasis.visitId||source.visitVersion!==selectedBasis.visitVersion))return;
        await store.create(input,saved=>exactReminderReview(saved,selectedBasis));
        setVisitId('');setSource(null);setNotice('');
      }else if(kind==='reminder_preference'){
        const house=households.find(row=>row.id===data.householdId);
        if(!house||!Object.hasOwn(choices,preference)||!Object.hasOwn(channels,String(data.channel)))return;
        await store.create(input,saved=>saved.kind==='reminder_preference'&&saved.status==='recorded'&&saved.tenantId===house.tenantId&&
          saved.data?.householdId===house.id&&saved.data?.channel===data.channel&&saved.data?.preference===preference&&
          saved.data?.source===data.source&&typeof saved.data?.preferenceRevision==='number'&&
          Number.isSafeInteger(saved.data.preferenceRevision)&&saved.data.preferenceRevision>0);
        setPreference('');
      }else await store.create(input);
      if(kind!=='reminder_review')node.reset();
    }catch{}
  }
  return <details ref={panel} aria-label="Private reminder review" style={style.desk}>
    <summary>Private reminder review</summary>
    <p>Review appointment wording and channel preferences. This desk never queues or sends messages and does not collect contact addresses or phone numbers.</p>
    {canWrite&&<details><summary>Manage reminder wording</summary>
      <form aria-label="Approve reminder wording" style={style.grid} onSubmit={event=>void submit(event,'reminder_template')}>
        <label style={style.label}>Wording channel<select style={style.input} value={templateChannel} onChange={event=>setTemplateChannel(event.target.value)}>
          {Object.entries(channels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label style={style.label}>Reminder wording<textarea key={edition?.id??templateChannel} name="body" style={style.input} required
          maxLength={templateChannel==='sms'?320:1000} defaultValue={String(edition?.data.body??'')}/></label>
        <p>Allowed placeholders: <code>{'{{pet}}'}</code>, <code>{'{{date}}'}</code>, <code>{'{{time}}'}</code> (local appointment time). Keep wording safe for the customer.</p>
        <button style={buttonStyles.secondary} disabled={!writeReady}>Approve wording edition {Number(edition?.data.revision??0)+1}</button>
      </form>
    </details>}
    {canWrite&&households.length>0&&<details><summary>Record household preference</summary>
      <form aria-label="Record contact preference" style={style.grid} onSubmit={event=>void submit(event,'reminder_preference')}>
        <label style={style.label}>Preference household<select name="household" style={style.input} required defaultValue="" disabled={store.working} onChange={()=>setPreference('')}>
          <option value="">Choose a household</option>{households.map(house=><option key={house.id} value={house.id}>{house.title}</option>)}</select></label>
        <label style={style.label}>Contact channel<select name="channel" style={style.input} disabled={store.working} onChange={()=>setPreference('')}>
          {Object.entries(channels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label style={style.label}>Recorded preference<select style={style.input} value={preference} required disabled={store.working} onChange={event=>setPreference(event.target.value)}>
          <option value="">Choose the recorded preference</option>
          {Object.entries(choices).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        {preference&&preference!=='unknown'&&<label style={style.label}>Preference source<select key={preference} name="source" style={style.input} required defaultValue="" disabled={store.working}>
          <option value="">Choose the observed source</option><option value="in_person">In person</option><option value="written_record">Written record</option>
        </select></label>}
        <button style={buttonStyles.secondary} disabled={!writeReady||store.working||!preference}>Record preference</button>
      </form>
      {prefs.length>0&&<details><summary>Preference history</summary><ul>{prefs.map(item=><li key={item.id}>
        {households.find(row=>row.id===item.data.householdId)?.title??'Household'} · {channels[String(item.data.channel)]} · {choices[String(item.data.preference)]} · version {item.data.preferenceRevision}</li>)}</ul></details>}
    </details>}
    {canWrite&&current.length>0&&visits.length>0&&<form aria-label="Review an appointment reminder" style={style.grid} onSubmit={event=>void submit(event,'reminder_review')}>
      {notice&&<p role="status">{notice}</p>}
      {source?<section aria-label="Reminder review from exact appointment"><strong>{selectedVisit?.title??'Current appointment unavailable'}</strong><p>{selectedVisit?.data.date} at {selectedVisit?.data.startTime} | appointment version {source.visitVersion}</p><input type="hidden" name="visit" value={visitId}/>{!sourceCurrent(source)&&<p role="alert">The appointment, pet or household changed. Clear this review and reopen the current appointment.</p>}</section>:<>
      <label style={style.label}>Review visit date<select style={style.input} value={reviewDate} disabled={store.working}
        onChange={event=>{setReviewDate(event.target.value);setVisitId('');}}>
        <option value="">All loaded dates</option>
        {reviewDate&&!dates.includes(reviewDate)&&<option value={reviewDate} disabled>Previously selected date</option>}
        {dates.map(date=><option key={date} value={date}>{date}</option>)}
      </select></label>
      <label style={style.label}>Reminder visit<select name="visit" style={style.input} required value={visitId} disabled={store.working}
        onChange={event=>setVisitId(event.target.value)}>
        <option value="">Choose a visit</option>
        {visitId&&!selectedVisit&&<option value={visitId} disabled>Previously selected visit unavailable</option>}
        {visibleVisits.map(visit=><option key={visit.id} value={visit.id}>
          {visit.data.date} · {visit.data.startTime} · {visit.title} ({visit.status.replaceAll('_',' ')})</option>)}
      </select></label>
      </>}
      {visitId&&<button type="button" style={buttonStyles.secondary} disabled={store.working} onClick={()=>{setVisitId('');setSource(null);setNotice('');}}>Clear unsaved reminder review</button>}
      <label style={style.label}>Approved wording<select ref={wordingSelect} name="template" style={style.input} required value={wordingId} disabled={store.working}
        onChange={event=>setWordingId(event.target.value)}>
        <option value="">Choose a wording edition</option>
        {wordingId&&!wording&&<option value={wordingId} disabled>Previously selected wording no longer current</option>}
        {current.map(item=><option key={item.id} value={item.id}>
          {channels[String(item.data.channel)]} · edition {item.data.revision}</option>)}
      </select></label>
      {wording&&<p>{nextUnreviewed.length} loaded booked visits still need this exact review · {bookedBases.filter(item=>!item.basis).length} have an unverified review basis.</p>}
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!writeReady||!!source||!nextUnreviewed.length}
        onClick={()=>setVisitId(nextUnreviewed[0].visit.id)}>Select next unreviewed booked visit</button>
      {source&&selectedBasis&&<p>Current review result: {labels[selectedBasis.decision]}. No message will be sent.</p>}
      {alreadyReviewed&&<p role="status">This exact visit, wording and preference were already reviewed.</p>}
      {selectedVisit&&wording&&!selectedBasis&&<p role="status">Could not verify the current review basis from loaded records. Refresh before recording.</p>}
      <button style={buttonStyles.primary} disabled={!writeReady||!selectedBasis||alreadyReviewed||!!source&&!sourceCurrent(source)}>Record no-send review</button>
    </form>}
    {reviews.map(item=><article key={item.id} aria-label={'Reminder '+item.data.visitDate+' '+item.data.visitTime} style={style.desk}>
      <strong>{labels[String(item.data.decision)]}</strong>
      <small>{currentReview(item)?'Current exact review':'Historical review — current visit, wording or preference differs or is not verified.'}</small>
      <p>{item.data.visitDate} at {item.data.visitTime} · {channels[String(item.data.channel)]} · wording edition {item.data.templateRevision} · appointment version {item.data.visitVersion}</p>
      {item.data.preview&&<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{item.data.preview}</p>}
    </article>)}
  </details>;
});
