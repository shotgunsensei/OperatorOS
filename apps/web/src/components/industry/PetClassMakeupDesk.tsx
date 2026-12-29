'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
import {PetMakeupCohort} from './PetMakeupCohort';

type Store=ReturnType<typeof useIndustryRecords>;
const styles={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:8},
  label:{display:'grid',gap:4},
  input:{width:'100%',minHeight:40,boxSizing:'border-box',padding:8,background:semantic.bg,color:semantic.text,
    border:'1px solid '+semantic.border,borderRadius:7},
} satisfies Record<string,CSSProperties>;
const cancellationReasons={pet_unavailable:'Pet unavailable',class_will_not_run:'Class will not run',internal_scheduling_change:'Internal scheduling change'};
const states:Record<string,string>={draft:'Reviewed terms only · no seat held',approved:'Makeup was issued',voided:'Voided review'};

export function PetClassMakeupDesk({store,canWrite,ready}:{store:Store;canWrite:boolean;ready:boolean}){
  const [selected,setSelected]=useState(''),[search,setSearch]=useState('');
  const [expanded,setExpanded]=useState(false);
  const [release,setRelease]=useState<string|null>(null);
  if(!store.canManage)return null;
  const classes=store.records.filter(row=>row.kind==='group_class');
  const pets=store.records.filter(row=>row.kind==='pet_profile');
  const reviews=store.records.filter(row=>row.kind==='class_makeup');
  const cancellations=store.records.filter(row=>row.kind==='class_makeup_cancel'&&row.status==='recorded');
  const missed=store.records.filter(row=>row.kind==='class_enrollment'&&['no_show','cancelled'].includes(row.status)&&
    classes.some(session=>session.id===row.data.classId&&session.status==='completed')&&
    !reviews.some(review=>(review.data.sourceEnrollmentId===row.id&&review.status!=='voided')||review.data.enrollmentId===row.id));
  const seat=missed.find(row=>row.id===selected),source=classes.find(row=>row.id===seat?.data.classId);
  const petNames=new Map(pets.map(pet=>[pet.id,pet.title]));
  const sessions=new Map(classes.map(session=>[session.id,session]));
  function seatLabel(item:Store['records'][number]){
    const session=sessions.get(String(item.data.classId));
    return [petNames.get(String(item.data.petId))??'Pet',String(session?.data.classLabel??'Class'),String(session?.data.date??''),item.status==='cancelled'?'Cancelled · verify interruption':'No-show'];
  }
  const words=search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const otherMatches=missed.filter(item=>item.id!==seat?.id&&words.every(word=>seatLabel(item).join(' ').toLowerCase().includes(word)));
  const visible=words.length?(seat?[seat,...otherMatches]:otherMatches):missed;
  const targets=source?classes.filter(row=>row.status==='open'&&String(row.data.date)>String(source.data.date)&&
    ((source.data.seriesId||row.data.seriesId)?Boolean(source.data.seriesId&&source.data.seriesId===row.data.seriesId):
      String(source.data.classLabel).trim().toLowerCase()===String(row.data.classLabel).trim().toLowerCase())):[];
  async function plan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canWrite||!ready||store.refreshRequired||!seat)return;
    const form=new FormData(event.currentTarget),targetClassId=String(form.get('target')??'');
    if(!targets.some(target=>target.id===targetClassId))return;
    try{
      await store.create({kind:'class_makeup',title:'Class makeup review',status:'draft',data:{sourceEnrollmentId:seat.id,
        targetClassId,reason:seat.status==='cancelled'?'interrupted_service_recovery':String(form.get('reason')??'')}});
      setSelected('');
    }catch{}
  }
  async function cancel(event:FormEvent<HTMLFormElement>,makeup:Store['records'][number],reservation:Store['records'][number],
    target:Store['records'][number]){
    event.preventDefault();
    if(!canWrite||!ready||store.refreshRequired||release!==makeup.id)return;
    const form=new FormData(event.currentTarget),reason=String(form.get('reason')??'');
    if(!form.has('unused')||!Object.hasOwn(cancellationReasons,reason))return;
    try{
      const data={makeupId:makeup.id,makeupVersion:makeup.version,enrollmentId:reservation.id,
        enrollmentVersion:reservation.version,classVersion:target.version,reason,managerVerified:true};
      await store.create({kind:'class_makeup_cancel',title:'Unused makeup cancellation receipt',status:'recorded',data},
        saved=>saved.kind==='class_makeup_cancel'&&saved.status==='recorded'&&saved.version===1&&
          Object.entries(data).every(([key,value])=>saved.data[key]===value)&&
          saved.data.targetClassId===target.id&&saved.data.originalEnrollmentId===makeup.data.sourceEnrollmentId&&
          saved.data.releasedSeatVersion===reservation.version+1);
      setRelease(null);store.reload();
    }catch{/* Existing workspace error keeps the manager from treating it as released. */}
  }
  return <details aria-label="Private class makeup review" style={styles.panel} open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary>Group class makeups</summary>
    <p>Review one replacement for a missed, completed class session or an exact interrupted-class cancellation. Ordinary cancelled seats are not eligible; the server must verify the exact interrupted closeout before saving. A review does not hold a seat. Approval requires a verified upcoming start; for a standalone class without a time zone, choose a date at least two calendar days ahead (UTC). Normal clearance, capacity and standby order still apply. No charge, package use or message is recorded.</p>
    {missed.length===0&&<p>No unreviewed missed or cancelled seats from completed classes.</p>}
    {canWrite&&missed.length>0&&<form aria-label="Review a makeup seat" style={styles.fields} onSubmit={event=>void plan(event)}>
      <label style={styles.label}>Find a missed seat<input type="search" placeholder="Pet, class, or date" maxLength={100}
        value={search} disabled={!ready} onChange={event=>setSearch(event.target.value)} style={{...styles.input,minHeight:44}}/></label>
      {words.length>0&&!otherMatches.length&&<p role="status">{seat?'No other eligible missed seats match.':'No eligible missed seats match.'}</p>}
      <label style={styles.label}>Original missed seat<select value={seat?.id??''} onChange={event=>setSelected(event.target.value)} required style={styles.input}>
        <option value="">Choose the original seat</option>{visible.map(item=><option key={item.id} value={item.id}>{seatLabel(item).join(' · ')}</option>)}</select></label>
      <label style={styles.label}>Later matching class<select key={seat?.id} name="target" required defaultValue="" style={styles.input}>
        <option value="">Choose a replacement session</option>{targets.map(item=><option key={item.id} value={item.id}>
          {item.data.classLabel} · {item.data.date} at {item.data.startTime}</option>)}</select></label>
      {seat?.status==='cancelled'?<p role="status">Interrupted-service recovery only. Saving verifies the actual closeout; the original cancelled attendance remains unchanged.</p>:<label style={styles.label}>Reason for makeup<select name="reason" style={styles.input}>
        <option value="service_recovery">Service recovery</option><option value="manager_exception">Manager exception</option></select></label>}
      <div><button style={buttonStyles.secondary} disabled={!ready||targets.length===0}>Save makeup review</button></div>
    </form>}
    {canWrite&&classes[0]?.tenantId&&<PetMakeupCohort tenantId={classes[0].tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
    {reviews.map(review=>{
      const reservation=store.records.find(row=>row.kind==='class_enrollment'&&row.id===review.data.enrollmentId);
      const linkedClass=classes.find(row=>row.id===review.data.targetClassId);
      const receipts=cancellations.filter(row=>row.data.makeupId===review.id);
      const cancelled=receipts.length===1&&reservation?.status==='cancelled'&&reservation.data.classId===review.data.targetClassId&&
        reservation.data.petId===review.data.petId&&receipts.some(row=>row.data.makeupVersion===review.version&&
          row.data.enrollmentId===reservation.id&&row.data.targetClassId===review.data.targetClassId&&
          row.data.originalEnrollmentId===review.data.sourceEnrollmentId&&row.data.managerVerified===true&&
          row.data.releasedSeatVersion===reservation.version&&row.data.enrollmentVersion===reservation.version-1);
      return <article key={review.id} style={styles.panel} aria-label={String(review.data.classLabel)+' makeup'}>
      <strong>{pets.find(pet=>pet.id===review.data.petId)?.title??'Pet'} · {review.data.classLabel}</strong>
      <p>{review.data.reason==='interrupted_service_recovery'?'Interrupted cancellation':'Missed'} {review.data.sourceDate} · replacement {review.data.targetDate} · {states[review.status]}</p>
      {review.status==='approved'&&<p>This original missed seat cannot issue another makeup, even if the replacement seat is later cancelled.</p>}
      {cancelled&&<p role="status">Unused makeup cancelled. The seat is free for the class’s normal standby process. No replacement entitlement was created.</p>}
      {!cancelled&&reservation?.status==='cancelled'&&<p>Reservation cancelled previously. No verified unused-cancellation receipt is available.</p>}
      {canWrite&&review.status==='approved'&&receipts.length===0&&reservation?.status==='reserved'&&linkedClass?.status==='open'&&<>
        <button type="button" style={buttonStyles.secondary} disabled={!ready||store.refreshRequired} aria-expanded={release===review.id}
          onClick={()=>setRelease(release===review.id?null:review.id)}>Review unused cancellation</button>
        {release===review.id&&<form aria-label="Cancel exact unused makeup" style={styles.fields}
          onSubmit={event=>void cancel(event,review,reservation,linkedClass)}>
          <label style={styles.label}>Cancellation reason<select style={styles.input} name="reason" required defaultValue="">
            <option value="" disabled>Choose a reason</option>
            {Object.entries(cancellationReasons).map(([id,label])=><option key={id} value={id}>{label}</option>)}
          </select></label>
          <label><input type="checkbox" name="unused" required/> I verified the upcoming makeup seat was not used.</label>
          <button type="submit" style={buttonStyles.primary} disabled={!ready||store.refreshRequired}>Cancel unused makeup seat</button>
        </form>}
      </>}
      {canWrite&&review.status==='draft'&&<div>
        <button type="button" style={buttonStyles.primary} disabled={!ready} onClick={()=>{
          if(window.confirm('Issue this makeup seat only if it is still eligible and available? No fees or messages will be issued.'))
            void store.update(review,{status:'approved'}).then(()=>store.reload()).catch(()=>{});
        }}>Approve makeup seat</button>{' '}
        <button type="button" style={buttonStyles.secondary} disabled={!ready}
          onClick={()=>void store.update(review,{status:'voided'}).catch(()=>{})}>Void makeup review</button>
      </div>}
    </article>;})}
  </details>;
}
