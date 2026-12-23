'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {practiceConsentKey} from './pet-homework-exact-consent';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=IndustryRecord;
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:8},
  field:{display:'grid',gap:4},
  input:{width:'100%',minHeight:40,boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    border:'1px solid '+semantic.border,borderRadius:7},
  wrap:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;
const states:Record<string,string>={draft:'Needs manager review',acknowledged:'Internally acknowledged · not sent',
  withdrawn:'Acknowledgement withdrawn',voided:'Review voided'};
function download(record:Row){
  const data=record.data;
  const content=[
    'Internal acknowledgement of practice handoff','Not evidence of owner receipt, acceptance, or completion.',
    'Pet: '+data.petLabel,'Visit date: '+data.visitDate,'Internal review revision: '+data.reviewRevision,
    'Approved practice: '+data.homeworkLabel+' (edition '+data.homeworkRevision+')',
    'Manager acknowledged at: '+data.acknowledgedAt+' (UTC)','',data.practiceInstructions,
    ...(data.publicVideo?['Public video reference: '+data.publicVideo]:[]),'',
  ].join('\n');
  const link=document.createElement('a');
  const href=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
  link.href=href;
  link.download='pet-internal-practice-review-'+data.visitDate+'-v'+data.reviewRevision+'.txt';
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(href),1000);
}

function downloadAddendum(row:Row){
  const data=row.data,body=[
    'Practice correction addendum','Separate from the original visit report. This file does not verify delivery or completion.',
    'Pet: '+data.petLabel,'Visit date: '+data.visitDate,'Practice: '+data.homeworkLabel,
    'Original edition: '+data.originalEdition+' · corrected edition: '+data.correctedEdition,'',
    'Use these corrected practice instructions instead of the historical edition:','',data.practiceInstructions,
    ...(data.publicVideo?['','Public video reference: '+data.publicVideo]:[]),'',
  ].join('\n');
  const link=document.createElement('a'),href=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
  link.href=href;link.download='pet-practice-addendum-'+data.visitDate+'.txt';link.click();
  window.setTimeout(()=>URL.revokeObjectURL(href),1000);
}

export function PetHomeworkHandoff({tenantId,store,ready,canWrite}:{tenantId:string;store:Store;ready:boolean;canWrite:boolean}){
  const {user,captureIdentity}=useAuth();
  const [selectedReview,setSelectedReview]=useState<string|null>(null);
  const [correcting,setCorrecting]=useState<string|null>(null);
  const [exporting,setExporting]=useState(false),[exportError,setExportError]=useState('');
  const exportRequest=useRef<AbortController|null>(null);
  useEffect(()=>{
    setExporting(false);setExportError('');setSelectedReview(null);setCorrecting(null);
    return ()=>{exportRequest.current?.abort();exportRequest.current=null;};
  },[tenantId,user,store.canManage]);
  if(!store.canManage)return null;
  async function exportPractice(row:Row){
    if(!user||!ready||store.refreshRequired||row.tenantId!==tenantId||getActiveTenantId()!==tenantId||exportRequest.current)return;
    if(row.kind!=='homework_handoff'&&row.kind!=='homework_correction')return;
    const controller=new AbortController();
    exportRequest.current=controller;setExporting(true);setExportError('');
    const identity=captureIdentity(user);
    const valid=()=>!controller.signal.aborted&&identity()&&getActiveTenantId()===tenantId;
    try{
      const query=new URLSearchParams({id:row.id,kind:row.kind,expectedVersion:String(row.version)});
      const response=await fetch('/api/modules/pet-service-manager/industry-operations/practice-export-scope?'+query,
        {credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-Tenant-Id':tenantId},signal:controller.signal});
      if(!valid())return;
      if(!response.ok)throw new Error('The exact practice record could not be reverified. Refresh before exporting.');
      const current=await response.json() as {id:string;kind:string;version:number};
      if(!valid())return;
      if(current.id!==row.id||current.kind!==row.kind||current.version!==row.version)
        throw new Error('The exact practice record changed. Refresh before exporting.');
      if(row.kind==='homework_correction')downloadAddendum(row);else download(row);
    }catch(error){if(valid())setExportError(error instanceof Error?error.message:'Could not verify the practice export.');}
    finally{if(exportRequest.current===controller){exportRequest.current=null;setExporting(false);}}
  }
  const reviews=store.records.filter(row=>row.kind==='homework_handoff'&&row.tenantId===tenantId);
  const corrections=store.records.filter(row=>row.kind==='homework_correction'&&row.status==='recorded');
  const editions=store.records.filter(row=>row.kind==='homework_edition');
  const pets=store.records.filter(row=>row.kind==='pet_profile');
  const eligible=store.records.filter(row=>row.kind==='service_booking'&&row.status==='completed'&&row.data.ownerSummary&&
    row.data.homeworkEditionId&&row.data.homeworkInstructionsSnapshot&&!corrections.some(item=>item.data.visitId===row.id)&&!reviews.some(review=>review.data.visitId===row.id&&
      ['draft','acknowledged'].includes(review.status)));
  function currentDraftEvidence(review:Row){
    const visits=store.records.filter(row=>row.tenantId===tenantId&&row.kind==='service_booking'&&row.id===review.data.visitId);
    const visit=visits[0];
    if(visits.length!==1||visit.status!=='completed'||!visit.data.ownerSummary||!visit.data.homeworkEditionId||
      !visit.data.homeworkInstructionsSnapshot||visit.version!==review.data.visitVersion)return false;
    const pet=pets.find(row=>row.tenantId===tenantId&&row.id===visit.data.petId);
    const petLabel=pet&&(pet.title.replace(/[\x00-\x1f\x7f]+/g,' ').trim()||'Pet');
    return Boolean(petLabel)&&review.data.petLabel===petLabel&&review.data.visitDate===visit.data.date&&review.data.homeworkEditionId===visit.data.homeworkEditionId&&
      review.data.homeworkRevision===visit.data.homeworkRevisionSnapshot&&review.data.homeworkLabel===visit.data.homeworkLabelSnapshot&&
      review.data.practiceInstructions===visit.data.homeworkInstructionsSnapshot&&review.data.publicVideo===visit.data.homeworkVideoSnapshot;
  }
  const openReviews=reviews.filter(row=>row.status==='draft').sort((first,second)=>
    String(first.data.visitDate).localeCompare(String(second.data.visitDate))||first.id.localeCompare(second.id));
  const reviewId=(row:Row)=>row.id+':'+row.version;
  const canReview=ready&&!store.refreshRequired&&canWrite;
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget,formData=new FormData(form);
    try{
      await store.create({kind:'homework_handoff',title:'Internal practice handoff review',status:'draft',
        data:{visitId:String(formData.get('visit')??'')}});
      form.reset();
    }catch{}
  }
  function withdraw(event:FormEvent<HTMLFormElement>,row:Row){
    event.preventDefault();
    const f=new FormData(event.currentTarget);
    void store.update(row,{status:'withdrawn',data:{withdrawalReason:String(f.get('reason')??'')}}).catch(()=>{});
  }
  async function correct(event:FormEvent<HTMLFormElement>,review:Row,visit:Row,edition:Row){
    event.preventDefault();
    if(!user||!store.canManage||!ready||store.refreshRequired||!canWrite||getActiveTenantId()!==tenantId||!new FormData(event.currentTarget).has('verified'))return;
    try{
      await store.create({kind:'homework_correction',title:'Practice correction addendum',status:'recorded',data:{visitId:visit.id,
        visitVersion:visit.version,handoffId:review.id,handoffVersion:review.version,editionId:edition.id,editionVersion:edition.version,
        reason:'incorrect_practice',managerVerified:true}});
      setCorrecting(null);
    }catch{/* Shared workspace keeps the unconfirmed action visible. */}
  }
  return <details aria-label="Internal practice handoff desk" style={css.panel}>
    <summary>Practice handoff acknowledgement</summary>
    <p>Verify the approved practice edition saved with a completed owner report. Acknowledging it is an internal review only. It does not change the report, send anything, or establish that the owner saw or completed it.</p>
    {exportError&&<p role="alert">{exportError}</p>}
    {openReviews.length>0&&<section aria-label="Practice reviews needing action" style={{...css.panel,...css.fields}}>
      <strong>Practice reviews needing action</strong>
      <p>These are internal drafts. Household acknowledgement and completion are not tracked here.</p>
      {openReviews.map(review=><div key={review.id} style={css.fields}>
        <span>{review.data.petLabel} · {review.data.visitDate} · {review.data.homeworkLabel} · review {review.data.reviewRevision}</span>
        <small>{currentDraftEvidence(review)?'Exact visit snapshot matches. Review before acknowledging internally.':
          'Visit or saved edition changed or cannot be verified. Do not acknowledge this draft.'}</small>
        <div><button type="button" style={buttonStyles.secondary} disabled={!canReview}
          onClick={()=>{
            if(getActiveTenantId()!==tenantId||!canReview)return;
            setSelectedReview(reviewId(review));
            document.getElementById('pet-practice-review-'+review.id)?.focus();
          }}>Open exact review</button></div>
      </div>)}
    </section>}
    {canWrite&&eligible.length>0&&<form aria-label="Review a practice handoff" onSubmit={event=>void create(event)} style={css.fields}>
      <label style={css.field}>Review completed practice visit<select name="visit" style={css.input} required defaultValue="">
        <option value="">Choose a visit with approved practice</option>
        {eligible.map(visit=><option key={visit.id} value={visit.id}>{visit.data.date} · {
          pets.find(row=>row.id===visit.data.petId)?.title??'Pet'} · {visit.data.homeworkLabelSnapshot}</option>)}
      </select></label>
      <div><button style={buttonStyles.primary} disabled={!ready}>Record internal review draft</button></div>
    </form>}
    {reviews.map(review=>{
      const correction=corrections.find(row=>row.data.visitId===review.data.visitId);
      const visit=store.records.find(row=>row.kind==='service_booking'&&row.id===review.data.visitId&&row.status==='completed'&&
        row.version===review.data.visitVersion);
      const original=editions.find(row=>row.id===review.data.homeworkEditionId);
      const proposed=original&&editions.filter(row=>row.data.topic===original.data.topic)
        .sort((a,b)=>Number(b.data.revision)-Number(a.data.revision))[0];
      const canCorrect=!!user&&canWrite&&!correction&&visit&&original&&proposed&&proposed.status==='approved'&&
        Number(proposed.data.revision)>Number(original.data.revision)&&['label','instructions','video'].some(field=>proposed.data[field]!==original.data[field])&&
        review.status==='withdrawn'&&review.data.withdrawalReason==='record_error'&&
        !reviews.some(row=>row.data.visitId===review.data.visitId&&Number(row.data.reviewRevision)>Number(review.data.reviewRevision));
      return <article key={review.id} id={'pet-practice-review-'+review.id} tabIndex={-1} style={css.panel} aria-label={String(review.data.homeworkLabel)+' handoff revision '+review.data.reviewRevision}>
      <strong>{review.data.petLabel} · {review.data.visitDate} · review {review.data.reviewRevision}</strong>
      <p>{states[review.status]}</p>
      {selectedReview===reviewId(review)&&review.status==='draft'&&<p role="status">Opened from the internal action list. Nothing was sent or recorded.</p>}
      <p>{review.data.homeworkLabel} · exact practice edition {review.data.homeworkRevision}</p>
      <p style={css.wrap}>{review.data.practiceInstructions}</p>
      {review.data.publicVideo&&<p style={css.wrap}>{review.data.publicVideo}</p>}
      {review.data.acknowledgedAt&&<p>Manager acknowledged at {review.data.acknowledgedAt} (UTC).</p>}
      {review.data.withdrawnAt&&<p>Withdrawn at {review.data.withdrawnAt} (UTC): {
        review.data.withdrawalReason==='needs_review'?'Needs review':'Recording error'}.</p>}
      {correction&&correction.data.handoffId===review.id&&<div>
        <p role="status">Corrected practice addendum recorded. The original remains historical and nothing was sent.</p>
        <p>{correction.data.homeworkLabel} · corrected edition {correction.data.correctedEdition}</p>
        <p style={css.wrap}>{correction.data.practiceInstructions}</p>
        <button type="button" style={buttonStyles.secondary} disabled={!ready||store.refreshRequired||exporting||!user} onClick={()=>void exportPractice(correction)}>Download practice correction addendum</button>
      </div>}
      {canCorrect&&<>
        <button type="button" style={buttonStyles.secondary} disabled={!ready||store.refreshRequired} aria-expanded={correcting===review.id}
          onClick={()=>setCorrecting(correcting===review.id?null:review.id)}>Review practice correction</button>
        {correcting===review.id&&<form key={practiceConsentKey(tenantId,user?.id??'',canReview,visit,review,proposed)} aria-label="Correct completed practice handoff" style={css.fields}
          onSubmit={event=>void correct(event,review,visit,proposed)}>
          <p>Corrected edition {proposed.data.revision} · {proposed.data.label}</p>
          <p style={css.wrap}>{proposed.data.instructions}</p>
          {proposed.data.video&&<p style={css.wrap}>{proposed.data.video}</p>}
          <label><input type="checkbox" name="verified" required disabled={!canReview}/> I verified these corrected instructions for this exact visit.</label>
          <button type="submit" style={buttonStyles.primary} disabled={!ready||store.refreshRequired}>Record practice correction</button>
        </form>}
      </>}
      {review.status==='draft'&&canWrite&&<div>
        <button type="button" style={buttonStyles.primary} disabled={!canReview||!currentDraftEvidence(review)} onClick={()=>{
          if(!canReview||!currentDraftEvidence(review)||getActiveTenantId()!==tenantId)return;
          if(window.confirm('Acknowledge that you reviewed this exact practice edition? No message will be sent.'))
            void store.update(review,{status:'acknowledged'}).catch(()=>{});
        }}>Acknowledge exact practice internally</button>{' '}
        <button type="button" style={buttonStyles.secondary} disabled={!canReview}
          onClick={()=>{
            if(!canReview||getActiveTenantId()!==tenantId)return;
            if(window.confirm('Void this exact internal draft? The original visit report will not change.'))
              void store.update(review,{status:'voided'}).catch(()=>{});
          }}>Void practice review</button>
      </div>}
      {review.status==='acknowledged'&&<button type="button" style={buttonStyles.secondary} disabled={!ready||store.refreshRequired||exporting||!user} onClick={()=>void exportPractice(review)}>Download internal acknowledgement</button>}
      {review.status==='acknowledged'&&canWrite&&<form aria-label="Withdraw practice acknowledgement" style={css.fields}
        onSubmit={event=>withdraw(event,review)}>
        <label style={css.field}>Withdrawal reason<select name="reason" style={css.input} required defaultValue="">
          <option value="">Choose why this acknowledgement is withdrawn</option><option value="needs_review">Needs review</option>
          <option value="record_error">Recording error</option></select></label>
        <div><button style={buttonStyles.secondary} disabled={!ready}>Withdraw acknowledgement</button></div>
      </form>}
    </article>;})}
  </details>;
}
