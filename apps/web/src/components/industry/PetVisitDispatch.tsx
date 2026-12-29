'use client';
import {PetCoverageBackupCohort} from './PetCoverageBackupCohort';

import {forwardRef,useEffect,useImperativeHandle,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {verifiesPetDispatchOpening} from './pet-dispatch-opening-receipt';
import {PetPackageReconciliation} from './PetPackageReconciliation';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',display:'grid',gap:12},
  field:{display:'grid',gap:4,fontSize:13,fontWeight:650},
  fields:{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 145px), 1fr))',gap:8},
  row:{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'},
  input:{boxSizing:'border-box',width:'100%',minHeight:38,padding:'7px 9px',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7},
  quiet:{color:semantic.textMuted,margin:0,overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();
export type CoverageDispatchTarget={tenantId:string;visitId:string;visitVersion:number;date:string|null;time:string|null};
export type PetDispatchHandle={reviewCoverageIncident:(target:CoverageDispatchTarget)=>boolean};
export function exactOpenCoverageIncident(records:Row[],target:CoverageDispatchTarget){
  if(!target.date||!target.time)return;
  const visits=records.filter(row=>row.tenantId===target.tenantId&&row.kind==='service_booking'&&row.id===target.visitId);
  const visit=visits[0];
  if(visits.length!==1||visit.status!=='booked'||visit.version!==target.visitVersion||
    visit.data.date!==target.date||visit.data.startTime!==target.time||typeof visit.data.workerQualificationId!=='string')return;
  const incidents=records.filter(row=>row.tenantId===target.tenantId&&row.kind==='visit_dispatch'&&
    row.status==='open'&&row.data.visitId===target.visitId);
  const incident=incidents[0];
  if(incidents.length!==1||incident.data.originalBookingVersion!==target.visitVersion||
    incident.data.originalQualificationId!==visit.data.workerQualificationId||
    incident.data.visitDate!==target.date||incident.data.visitTime!==target.time)return;
  return incident;
}
const visitChoice=(row:Row)=>JSON.stringify([row.tenantId,row.id,row.version,row.data.workerQualificationId]);
const incidentScope=['visitId','originalBookingVersion','originalQualificationId','originalWorkerId','visitDate','visitTime','incident','incidentNote'] as const;
type DecisionAttempt={incident:Row;decision:'reassigned'|'closed_no_change';resolutionNote:string;replacementQualificationId:string|null};
// Do not jump to the first wallet package or infer an assignment from a name.
// A changed appointment or incomplete loaded evidence requires normal wallet review.
function exactReassignedPackage(incident:Row,records:Row[]){
  if(incident.kind!=='visit_dispatch'||incident.status!=='reassigned'||!Number.isSafeInteger(incident.data.reassignedBookingVersion)||
    typeof incident.data.replacementQualificationId!=='string')return;
  const visits=records.filter(row=>row.tenantId===incident.tenantId&&row.kind==='service_booking'&&row.id===incident.data.visitId);
  const visit=visits[0];
  if(visits.length!==1||visit.status!=='booked'||visit.version!==incident.data.reassignedBookingVersion||
    visit.data.workerQualificationId!==incident.data.replacementQualificationId||visit.data.date!==incident.data.visitDate||
    visit.data.startTime!==incident.data.visitTime||typeof visit.data.packageId!=='string')return;
  const packages=records.filter(row=>row.tenantId===incident.tenantId&&row.kind==='visit_package'&&row.id===visit.data.packageId&&row.data.petId===visit.data.petId);
  if(packages.length===1&&Number.isSafeInteger(packages[0].version)&&packages[0].version>0)return {visit,pack:packages[0]};
}

// A resolved dispatch may lead to the exact new appointment, but never to
// a similarly named worker or a booking subsequently changed by another action.
export function exactDispatchReassignedVisit(incident:Row,records:Row[]){
 if(incident.kind!=='visit_dispatch'||incident.status!=='reassigned'||typeof incident.data.replacementWorkerId!=='string'||
   typeof incident.data.replacementQualificationId!=='string'||!Number.isSafeInteger(incident.data.reassignedBookingVersion)||
   !Number.isSafeInteger(incident.data.originalBookingVersion)||Number(incident.data.reassignedBookingVersion)!==Number(incident.data.originalBookingVersion)+1)return;
 const matches=records.filter(r=>r.tenantId===incident.tenantId&&r.kind==='service_booking'&&r.id===incident.data.visitId),visit=matches[0];
 if(matches.length!==1||visit.status!=='booked'||visit.version!==incident.data.reassignedBookingVersion||
   visit.data.workerQualificationId!==incident.data.replacementQualificationId||visit.data.date!==incident.data.visitDate||
   visit.data.startTime!==incident.data.visitTime)return;
 const workers=records.filter(r=>r.tenantId===incident.tenantId&&r.kind==='worker_qualification'&&r.id===incident.data.replacementQualificationId);
 if(workers.length!==1||workers[0].data.workerId!==incident.data.replacementWorkerId)return;
 return visit;
}
function DispatchPackageReview({incident,store,ready}:{incident:Row;store:Store;ready:boolean}){
  const [expanded,setExpanded]=useState(false);
  const exact=exactReassignedPackage(incident,store.records);
  if(!ready||!store.canManage||store.refreshRequired||store.error||getActiveTenantId()!==incident.tenantId||!exact)return null;
  return <section style={{display:'grid',gap:8,minWidth:0}} aria-label="Reassigned visit package review">
    <button type="button" style={buttonStyles.secondary} aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>
      {expanded?'Close package review':'Review this visit’s package credits'}
    </button>
    {expanded&&<>
      <p style={css.quiet}>The exact reassigned booking still identifies this package. Review its recorded credit history without changing the visit or issuing credits. A missing historical audit remains unverified.</p>
      <PetPackageReconciliation key={`${exact.visit.id}:${exact.visit.version}:${exact.pack.id}:${exact.pack.version}`} tenantId={incident.tenantId} packages={[exact.pack]} ready={ready}/>
    </>}
  </section>;
}
function sameIncident(record:Row,original:Row){
  return record.tenantId===original.tenantId&&record.id===original.id&&record.kind==='visit_dispatch'&&
    incidentScope.every(key=>record.data[key]===original.data[key]);
}
function savedDecision(record:Row,attempt:DecisionAttempt){
  return sameIncident(record,attempt.incident)&&record.version===attempt.incident.version+1&&
    record.status===attempt.decision&&record.data.resolutionNote===attempt.resolutionNote&&
    record.data.replacementQualificationId===attempt.replacementQualificationId;
}

function DispatchDecision({incident,workers,store,ready,onUnconfirmed,onConfirmed}:{incident:Row;workers:Row[];store:Store;ready:boolean;onUnconfirmed:(attempt:DecisionAttempt)=>void;onConfirmed:(saved:Row)=>void}){
  const [selectedDecision,setDecision]=useState('reassigned');
  const pending=useRef(false);
  const visits=store.records.filter(row=>row.kind==='service_booking'&&row.tenantId===incident.tenantId&&row.id===incident.data.visitId);
  const visit=visits.length===1?visits[0]:undefined;
  const current=visit?.status==='booked'&&Number.isInteger(incident.data.originalBookingVersion)&&
    visit.version===incident.data.originalBookingVersion&&typeof incident.data.originalQualificationId==='string'&&
    visit.data.workerQualificationId===incident.data.originalQualificationId;
  const decision=!current&&selectedDecision==='reassigned'?'':selectedDecision;
  const candidates=workers.filter(worker=>worker.data.workerId!==incident.data.originalWorkerId &&
    String(worker.data.effectiveFrom)<=String(incident.data.visitDate)&&String(worker.data.validThrough)>=String(incident.data.visitDate));
  async function finish(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!ready||store.working||pending.current||!store.canManage||getActiveTenantId()!==incident.tenantId||
      (decision!=='closed_no_change'&&(decision!=='reassigned'||!current||!candidates.length)))return;
    const f=new FormData(event.currentTarget);
    const resolutionNote=text(f,'reason'),replacementQualificationId=decision==='reassigned'?text(f,'backup'):null;
    if(!resolutionNote||resolutionNote.length>300||(decision==='reassigned'&&!candidates.some(worker=>worker.id===replacementQualificationId)))return;
    const attempt:DecisionAttempt={incident,decision,resolutionNote,replacementQualificationId};
    pending.current=true;
    try {
      const saved=await store.update(incident,{status:decision,data:{resolutionNote,replacementQualificationId}},saved=>savedDecision(saved,attempt));
      if(getActiveTenantId()===incident.tenantId)onConfirmed(saved);
      store.reload();
    } catch { if(getActiveTenantId()===incident.tenantId)onUnconfirmed(attempt); }
    finally {pending.current=false;}
  }
  return <form aria-label="Resolve dispatch incident" style={css.fields} onSubmit={event=>void finish(event)}>
    <label style={css.field}>Dispatch decision<select value={decision} onChange={event=>setDecision(event.target.value)} style={css.input}>
      {!current&&<option value="" disabled>Choose how to close this incident</option>}
      <option value="reassigned" disabled={!current}>Assign qualified backup</option><option value="closed_no_change">Close without changing visit</option>
    </select></label>
    {decision==='reassigned'&&<label style={css.field}>Backup worker<select name="backup" required defaultValue="" style={css.input}>
      <option value="" disabled>Choose a backup</option>{candidates.map(worker=><option key={worker.id} value={worker.id}>{worker.title}</option>)}
    </select></label>}
    <label style={css.field}>Decision reason<textarea name="reason" maxLength={300} required style={css.input}/></label>
    <div><button style={buttonStyles.primary} disabled={!ready||store.working||!decision||(decision==='reassigned'&&!candidates.length)}>Record dispatch decision</button></div>
    {!current&&<p role="status" style={css.quiet}>{visit?'Visit changed since this incident was opened. Review the current appointment before assigning coverage.':'The original visit could not be verified in the current workspace. You can close the incident without changing an appointment.'}</p>}
    {decision==='reassigned'&&!candidates.length&&<p style={css.quiet}>No other worker has a qualification covering this visit date.</p>}
  </form>;
}

export function PetDispatchFromVisit({row,store,ready}:{row:Row;store:Store;ready:boolean}){
  const [expanded,setExpanded]=useState(false),[result,setResult]=useState<'recorded'|'unconfirmed'|null>(null);
  const pending=useRef(false);
  const open=store.records.some(incident=>incident.tenantId===row.tenantId&&incident.kind==='visit_dispatch'&&
    incident.status==='open'&&incident.data.visitId===row.id);
  async function report(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!ready||store.refreshRequired||!store.canManage||open||pending.current||result||getActiveTenantId()!==row.tenantId)return;
    const matches=store.records.filter(visit=>visit.id===row.id&&visit.tenantId===row.tenantId&&visit.kind==='service_booking');
    if(matches.length!==1||matches[0].version!==row.version||matches[0].status!=='booked'||
      matches[0].data.workerQualificationId!==row.data.workerQualificationId)return;
    const f=new FormData(event.currentTarget),incident=text(f,'incident'),note=text(f,'note');
    if(!['late','missed'].includes(incident)||!note||note.length>300)return;
    pending.current=true;
    try{
      await store.create({kind:'visit_dispatch',title:'Visit dispatch incident',status:'open',
        data:{visitId:row.id,expectedVisitVersion:row.version,incident,incidentNote:note}},
      saved=>verifiesPetDispatchOpening(saved,row,incident,note));
      if(getActiveTenantId()===row.tenantId)setResult('recorded');
    }catch{
      if(getActiveTenantId()===row.tenantId)setResult('unconfirmed');
    }finally{pending.current=false;setExpanded(false);}
  }
  if(!store.canManage)return null;
  return <div>
    {result==='recorded'?<p role="status">Dispatch incident recorded for this visit. Appointment unchanged.</p>:
     result==='unconfirmed'?<p role="alert">Could not confirm this dispatch report. Refresh and review Visit dispatch before reporting again.</p>:
     open?<p>Open dispatch incident · review in Visit dispatch.</p>:<>
      <button type="button" aria-expanded={expanded} style={buttonStyles.secondary} disabled={!ready||store.refreshRequired}
        onClick={()=>setExpanded(!expanded)}>Report late or missed visit</button>
      {expanded&&<form aria-label="Report dispatch for this exact visit" style={css.fields} onSubmit={event=>void report(event)}>
        <label style={css.field}>Coverage issue<select name="incident" style={css.input}>
          <option value="late">Late</option><option value="missed">Missed</option>
        </select></label>
        <label style={css.field}>Private incident note<textarea name="note" required maxLength={300} style={css.input}/></label>
        <div><button style={buttonStyles.primary} disabled={!ready||store.refreshRequired}>Open dispatch incident</button></div>
      </form>}
    </>}
  </div>;
}

export const PetVisitDispatch=forwardRef<PetDispatchHandle,{store:Store;canWrite:boolean;ready:boolean;onOpenVisit?:(incident:Row)=>void;visitNavigationReady?:boolean}>(
function PetVisitDispatch({store,canWrite,ready,onOpenVisit,visitNavigationReady=false},ref){
  const [adding,setAdding]=useState(false),[selection,setSelection]=useState('');
  const [expanded,setExpanded]=useState(false);
  const [filter,setFilter]=useState<'all'|'open'|'closed'>('all');
  const [focusTarget,setFocusTarget]=useState<CoverageDispatchTarget|null>(null);
  const [decisionFocus,setDecisionFocus]=useState<{tenantId:string;id:string;version:number}|null>(null);
  const [recovery,setRecovery]=useState<(DecisionAttempt&{checking:boolean})|null>(null);
  const detail=useRef<HTMLDetailsElement>(null),cards=useRef(new Map<string,HTMLElement>());
  useImperativeHandle(ref,()=>({reviewCoverageIncident(target){
    if(!ready||!canWrite||!store.canManage||store.error||store.refreshRequired||getActiveTenantId()!==target.tenantId)return false;
    const exact=exactOpenCoverageIncident(store.records,target);
    if(!detail.current||!exact||!cards.current.has(exact.id))return false;
    setFilter('open');
    setExpanded(true);
    setFocusTarget(target);
    return true;
  }}));
  useEffect(()=>{
    if(!focusTarget)return;
    setFocusTarget(null);
    if(!ready||!canWrite||!store.canManage||store.error||store.refreshRequired||getActiveTenantId()!==focusTarget.tenantId)return;
    const exact=exactOpenCoverageIncident(store.records,focusTarget);
    if(exact)cards.current.get(exact.id)?.focus();
  },[focusTarget,ready,canWrite,store.canManage,store.error,store.refreshRequired,store.records]);
  useEffect(()=>{
    if(!decisionFocus||!ready||store.loading||store.working)return;
    setDecisionFocus(null);
    if(!store.canManage||store.refreshRequired||store.error||getActiveTenantId()!==decisionFocus.tenantId)return;
    const exact=store.records.find(r=>r.tenantId===decisionFocus.tenantId&&r.kind==='visit_dispatch'&&r.id===decisionFocus.id&&r.version===decisionFocus.version&&r.status!=='open');
    if(exact)cards.current.get(exact.id)?.focus();
  },[decisionFocus,ready,store.loading,store.working,store.canManage,store.refreshRequired,store.error,store.records]);
  // A failed response is not evidence of a failed write. Keep only the exact record key
  // in this mounted organization; use a fresh authorized read, never a blind write retry.
  if(!store.canManage&&(!recovery?.checking||!store.loading&&!store.error))return null;
  const incidents=store.records.filter(row=>row.kind==='visit_dispatch');
  const visible=(incident:Row)=>filter==='all'||(filter==='open'?incident.status==='open':
    incident.status==='reassigned'||incident.status==='closed_no_change');
  const visibleCount=incidents.filter(visible).length;
  const sameKey=recovery?.checking&&!store.loading&&!store.error&&!store.refreshRequired&&store.canManage&&
    getActiveTenantId()===recovery.incident.tenantId
    ?incidents.filter(row=>row.id===recovery.incident.id&&row.tenantId===recovery.incident.tenantId):[];
  const exact=recovery&&sameKey.length===1&&sameIncident(sameKey[0],recovery.incident)?sameKey[0]:undefined;
  const confirmed=exact&&recovery&&savedDecision(exact,recovery);
  const bookings=store.records.filter(row=>row.kind==='service_booking'&&row.status==='booked'&&
    typeof row.data.workerQualificationId==='string'&&row.data.workerQualificationId&&Number.isSafeInteger(row.version)&&row.version>0&&
    !incidents.some(incident=>incident.status==='open'&&incident.tenantId===row.tenantId&&incident.data.visitId===row.id));
  const matches=selection?bookings.filter(visit=>visitChoice(visit)===selection):[];
  const selected=matches.length===1?matches[0]:undefined;
  const canReport=canWrite&&store.canManage&&ready&&!store.refreshRequired&&!store.error;
  const workers=store.records.filter(row=>row.kind==='worker_qualification'&&row.status==='qualified');
  async function report(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canReport||!selected||getActiveTenantId()!==selected.tenantId)return;
    const f=new FormData(event.currentTarget),incident=text(f,'incident'),note=text(f,'note');
    if(!['late','missed'].includes(incident)||!note||note.length>300)return;
    try {
      await store.create({kind:'visit_dispatch',title:'Visit dispatch incident',status:'open',
        data:{visitId:selected.id,expectedVisitVersion:selected.version,incident,incidentNote:note}},
      saved=>verifiesPetDispatchOpening(saved,selected,incident,note));
      setSelection('');setAdding(false);
    } catch { /* Keep the workspace error visible; do not replay. */ }
  }
  return <>
    {recovery&&<section aria-label="Dispatch decision recovery" style={css.panel}>
      {!recovery.checking?<p role="status">The decision response was not confirmed. Check this exact incident before trying again.</p>
        :store.loading?<p role="status">Checking the exact dispatch incident…</p>
        :!exact||exact.version<recovery.incident.version?<p role="status">The exact incident could not be verified. Do not assume a decision was saved.</p>
        :exact.status==='open'?<p role="status">The exact incident is still open. Review its current details before submitting any new decision.</p>
        :!confirmed?<p role="status">The latest decision does not match your original submission. Review the incident before taking further action.</p>
        :exact.status==='reassigned'?<p role="status">The saved incident records reassignment to {exact.data.replacementStaff}. Verify this is the intended decision.</p>
        :exact.status==='closed_no_change'?<p role="status">The saved incident was closed without changing the visit.</p>
        :<p role="status">The exact incident has an unrecognized status. Do not assume a decision was saved.</p>}
      <div style={css.row}>
        <button type="button" style={buttonStyles.secondary} disabled={store.loading||store.working}
          onClick={()=>{setRecovery({...recovery,checking:true});store.reload();}}>Check exact incident</button>
        <button type="button" style={buttonStyles.secondary} disabled={store.loading||!recovery.checking||!exact}
          onClick={()=>setRecovery(null)}>Return to dispatch</button>
      </div>
    </section>}
    {store.canManage&&<details ref={detail} style={css.panel} open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary>Visit dispatch</summary>
    <p style={css.quiet}>Review coverage gaps, late visits, or missed visits before check-in. Reassignment keeps the same visit and records the previous worker. No notification is sent.</p>
    {canWrite&&<div><button type="button" style={buttonStyles.secondary} disabled={!canReport||(!adding&&!bookings.length)} aria-expanded={adding}
      onClick={()=>{setSelection('');setAdding(!adding);}}>Report coverage issue</button></div>}
    {!bookings.length&&<p style={css.quiet}>No assigned booked visits are available for a new incident.</p>}
    {canWrite&&adding&&<form aria-label="Report visit dispatch incident" style={css.fields} onSubmit={event=>void report(event)}>
      <label style={css.field}>Affected visit<select name="visit" required value={selected?selection:''} style={css.input} disabled={!canReport}
        onChange={event=>setSelection(event.target.value)}>
        <option value="" disabled>Choose an assigned visit</option>
        {bookings.map(booking=><option key={booking.id} value={visitChoice(booking)}>{booking.data.date} {booking.data.startTime} · {booking.title} · {booking.data.staff}</option>)}
      </select></label>
      {selection&&!selected&&canReport&&<p role="status" style={css.quiet}>The selected appointment changed or is no longer available. Choose the current visit before reporting.</p>}
      <label style={css.field}>Coverage issue<select name="incident" style={css.input}><option value="late">Late</option><option value="missed">Missed</option></select></label>
      <label style={css.field}>Private incident note<textarea name="note" required maxLength={300} style={css.input}/></label>
      <div><button style={buttonStyles.primary} disabled={!canReport||!selected}>Open dispatch incident</button></div>
    </form>}
    {canWrite&&<PetCoverageBackupCohort store={store} ready={canReport&&!recovery&&!store.working} incidents={incidents} workers={workers}/>}
    {incidents.length>0&&<label style={css.field}>Dispatch incident view
      <select value={filter} style={{...css.input,minHeight:44}} onChange={event=>{
        const value=event.currentTarget.value;
        if(value==='all'||value==='open'||value==='closed')setFilter(value);
      }}>
        <option value="all">All loaded incidents</option>
        <option value="open">Open incidents</option>
        <option value="closed">Closed incidents</option>
      </select>
    </label>}
    {!incidents.length?<p style={css.quiet}>No dispatch incidents recorded.</p>:visibleCount===0?
      <p role="status" style={css.quiet}>No {filter} incidents in the loaded records.</p>:
      <p role="status" style={css.quiet}>{visibleCount} of {incidents.length} loaded incidents shown.</p>}
    {incidents.map(incident=><article key={incident.id} aria-label={String(incident.data.visitDate)+' dispatch'} tabIndex={-1}
      hidden={!visible(incident)} style={visible(incident)?css.panel:{display:'none'}}
      ref={node=>{if(node)cards.current.set(incident.id,node);else cards.current.delete(incident.id);}}>
      <strong>{incident.data.incident==='coverage_gap'?'Coverage gap':incident.data.incident==='late'?'Late':'Missed'} · {incident.data.visitDate} at {incident.data.visitTime}</strong>
      <p style={css.quiet}>Original worker: {incident.data.originalStaff}</p>
      <p style={css.quiet}>{incident.data.incidentNote}</p>
      {incident.status==='reassigned'&&<p role="status">Reassigned to {incident.data.replacementStaff}</p>}
      {incident.status==='reassigned'&&onOpenVisit&&exactDispatchReassignedVisit(incident,store.records)&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!ready||!visitNavigationReady||!canWrite||!store.canManage||store.refreshRequired||!!store.error||!!recovery} onClick={()=>{
        if(getActiveTenantId()===incident.tenantId&&exactDispatchReassignedVisit(incident,store.records))onOpenVisit(incident);
      }}>Open exact reassigned appointment</button>}
      {incident.status==='reassigned'&&<DispatchPackageReview incident={incident} store={store} ready={ready}/>}
      {incident.status==='closed_no_change'&&<p>Closed without changing visit.</p>}
      {incident.status!=='open'&&<p style={css.quiet}>{incident.data.resolutionNote}</p>}
      {incident.status==='open'&&canWrite&&<DispatchDecision incident={incident} workers={workers} store={store} ready={ready&&!store.refreshRequired&&!recovery} onUnconfirmed={attempt=>setRecovery({...attempt,checking:false})} onConfirmed={saved=>{setFilter('all');setDecisionFocus({tenantId:saved.tenantId,id:saved.id,version:saved.version});}}/>}
    </article>)}
  </details>}
  </>;
});
