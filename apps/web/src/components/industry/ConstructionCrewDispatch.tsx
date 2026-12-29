'use client';
import {ConstructionSiteLogistics} from './ConstructionSiteLogistics';
import {ConstructionFieldBlockerTask} from './ConstructionFieldBlockerTask';
import {ConstructionCrewSameSlotResume} from './ConstructionCrewSameSlotResume';

import {ConstructionCrewVisitObservation} from './ConstructionCrewVisitObservation';
import {ConstructionCrewCompletionHandoff} from './ConstructionCrewCompletionHandoff';
import {ConstructionCrewNativeCompletion} from './ConstructionCrewNativeCompletion';
import {ConstructionCrewScheduleMove} from './ConstructionCrewScheduleMove';
import {ConstructionCrewPredecessors,type DependencyMilestone} from './ConstructionCrewPredecessors';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {appointmentWindow,localDay,nextActiveCrewDay,previousActiveCrewDay,shiftDay,windowForDay} from './permit-crew-next-active-day';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Fields=Record<string,string|number|boolean|null>;
type Milestone=DependencyMilestone;
type Appointment={id:string;title:string;status:string;version:number;data:Fields;canAcknowledge:boolean;canChange:boolean;canReportBlocker?:boolean;canRecover?:boolean;dependencyBlocked?:boolean;resourceAllocations?:{name:string;code:string;startsAt:string;endsAt:string}[];resourceAllocationUnverified?:boolean};
type Team={id:string;name:string};
type WindowReview={startsAt:string;endsAt:string;windowStatus:'recorded_overlap'|'unknown'|'no_recorded_overlap';unverifiedSources:number;limited:boolean;predecessorReady?:boolean;recoveryReady?:boolean;correctiveReady?:boolean;recoverySha256?:string|null;
  overlaps:{id:string;kind:'crew'|'warranty_service';workTitle:string;projectTitle:string;startsAt:string;endsAt:string;sameJob:boolean}[];
  milestone:{title:string;stage:string;planning:{start:string;due:string}|null}};
const windowStatus={
  recorded_overlap:'Recorded internal overlap for this worker',
  no_recorded_overlap:'No overlap found in recorded internal work',
  unknown:'Conflict status unknown: some recorded sources could not be verified',
};
const blockLabels={access_unavailable:'Access unavailable',materials_required:'Materials needed',unsafe_to_continue:'Unsafe to continue',prior_work_incomplete:'Prior work incomplete'};
const milestoneStatus:Record<string,string>={
  not_dispatchable:'Milestone is blocked or complete',
  occupied:'Milestone already has an active appointment',
  available_for_internal_review:'Milestone has recorded planned days',
  unknown_planning_dates:'Milestone planning dates are unverified',
};
const stack={display:'grid',gap:space.sm,maxWidth:'38rem'};
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const field=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const stamp=(s:unknown)=>new Date(String(s)).toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function exactTime(value:string){
  const d=new Date(value);
  const z=(n:number)=>String(n).padStart(2,'0');
  const roundTrip=d.getFullYear()+'-'+z(d.getMonth()+1)+'-'+z(d.getDate())+'T'+z(d.getHours())+':'+z(d.getMinutes());
  if(!Number.isFinite(d.getTime())||roundTrip!==value)throw new Error('Choose a valid local date and time.');
  return d.toISOString();
}


export type CrewFocus={id:string;version:number;milestoneId:string;assigneeId:string;startsAt:string;endsAt:string;status:string};
export function ConstructionCrewDispatch({tenantId,projectId,canManage,canWrite,milestones,focus,onMilestoneCompleted}:{
  tenantId:string;projectId:string;canManage:boolean;canWrite:boolean;milestones:Milestone[];focus?:CrewFocus;onMilestoneCompleted?:()=>void;
}){
  const [appointments,setAppointments]=useState<Appointment[]>();
  const [agendaDate,setAgendaDate]=useState('');
  const [team,setTeam]=useState<Team[]>([]);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [working,setWorking]=useState(false);
  const [windowResult,setWindowResult]=useState<{key:string;report:WindowReview}>();
  const [windowError,setWindowError]=useState<{key:string;message:string}>();
  const [checking,setChecking]=useState<string>();
  const checkGeneration=useRef(0);
  const ctrl=useRef<AbortController>();
  const busy=useRef(false);
  const lastRequest=useRef<{key:string;id:string}>();
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  function assertTenant(){if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the project.');}
  async function api<T>(suffix:string,init:RequestInit={}) {
    assertTenant();
    const response=await fetch(base+suffix,{...init,cache:'no-store',credentials:'include',
      headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
    const data=await response.json();
    assertTenant();
    if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Could not confirm the crew request.');
    return data as T;
  }
  useEffect(()=>{
    const abort=new AbortController();ctrl.current=abort;busy.current=false;lastRequest.current=undefined;
    checkGeneration.current++;setWindowResult(undefined);setWindowError(undefined);setChecking(undefined);
    setAppointments(undefined);setAgendaDate('');setTeam([]);setError('');setNotice('');setWorking(false);
    async function load(){
      async function get<T>(path:string):Promise<T>{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the project.');
        const response=await fetch(base+path,{signal:abort.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
        const data=await response.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the project.');
        if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Could not load crew dispatch.');
        return data as T;
      }
      try{
        const index=await get<{appointments:Appointment[]}>('/crew-dispatch');
        const exact=focus?index.appointments.find(a=>a.id===focus.id&&a.version===focus.version&&a.status===focus.status&&
          a.data.milestoneId===focus.milestoneId&&a.data.assigneeId===focus.assigneeId&&
          a.data.startsAt===focus.startsAt&&a.data.endsAt===focus.endsAt):undefined;
        if(focus&&(!canManage||!exact))throw new Error('This exact appointment changed. Close the editor and reload the week.');
        if(!abort.signal.aborted)setAppointments(focus&&exact?[exact]:index.appointments);
        if(canManage&&canWrite){
          const roster=await get<{team:Team[]}>('/inspection-corrections/team');
          if(!abort.signal.aborted)setTeam(roster.team);
        }
      }catch(e){if(!abort.signal.aborted)setError(e instanceof Error?e.message:'Could not load crew dispatch.');}
    }
    void load();return()=>abort.abort();
  },[base,tenantId,canManage,canWrite,focus]);
  async function write(suffix:string,method:'POST'|'PATCH',data:()=>Record<string,string|number>,message:string,reset?:HTMLFormElement){
    if(busy.current||!ctrl.current)return;
    const {signal}=ctrl.current;busy.current=true;setWorking(true);setError('');setNotice('');
    const refresh=async()=>{const current=await api<{appointments:Appointment[]}>('/crew-dispatch',{signal});
      if(!signal.aborted)setAppointments(focus?current.appointments.filter(a=>a.id===focus.id):current.appointments);};
    try{
      let payload=data();
      if(method==='POST'){
        const key=suffix+JSON.stringify(payload);
        if(lastRequest.current?.key!==key)lastRequest.current={key,id:crypto.randomUUID()};
        payload={...payload,requestId:lastRequest.current.id};
      }
      if(suffix.endsWith('/recover')&&payload.reviewSha256){
        const originalId=suffix.slice(1,-'/recover'.length);
        let response:Appointment|undefined;
        try{response=(await api<{appointment:Appointment}>('/crew-dispatch'+suffix,{signal,method,body:JSON.stringify(payload)})).appointment;}catch{/* Verify the native successor before retrying. */}
        const current=await api<{appointments:Appointment[]}>('/crew-dispatch',{signal});
        if(signal.aborted)return;
        const old=current.appointments.find(r=>r.id===originalId&&r.status==='replaced'&&r.version===Number(payload.expectedVersion)+1&&r.data.replacementReason===payload.reason);
        const successor=current.appointments.find(r=>r.id===old?.data.replacementId&&r.data.replacesId===originalId&&r.status==='scheduled'&&r.data.recoveredFromBlocker===true&&
          r.data.recoveryReviewSha256===payload.reviewSha256&&r.data.milestoneId===payload.milestoneId&&r.data.assigneeId===payload.assigneeId&&r.data.startsAt===payload.startsAt&&
          r.data.endsAt===payload.endsAt&&r.data.assignmentNote===payload.assignmentNote&&r.data.reviewedMilestoneVersion===payload.expectedMilestoneVersion);
        if(!successor||(response&&response.id!==successor.id))throw Error('Exact successor not confirmed. Reload or retry the original reviewed recovery.');
        setAppointments(focus?current.appointments.filter(r=>r.id===originalId||r.id===successor.id):current.appointments);
        lastRequest.current=undefined;setWindowResult(undefined);reset?.reset();setNotice(message);return;
      }
      await api('/crew-dispatch'+suffix,{signal,method,body:JSON.stringify(payload)});
      if(signal.aborted)return;
      lastRequest.current=undefined;reset?.reset();setNotice(message);await refresh();
    }catch(e){
      if(!signal.aborted){setError(e instanceof Error?e.message:'Could not confirm the crew update.');try{await refresh();}catch{/* Keep last confirmed state. */}}
    }finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  function clearPreflight(key:string){
    if(checking===key||windowResult?.key===key||windowError?.key===key){
      checkGeneration.current++;setWindowResult(undefined);setWindowError(undefined);setChecking(undefined);
    }
  }
  async function checkWindow(target:HTMLFormElement|null,prior?:Appointment){
    if(!canManage||!target||!ctrl.current)return;
    const key=prior?.id??'new';
    const attempt=++checkGeneration.current;setWindowResult(undefined);setWindowError(undefined);setChecking(key);
    const {signal}=ctrl.current;
    try{
      const f=new FormData(target),milestoneId=prior?String(prior.data.milestoneId):field(f,'milestone'),assigneeId=field(f,'assignee');
      if(!milestoneId||!assigneeId)throw new Error('Select the exact milestone and named worker first.');
      const report=await api<WindowReview>('/crew-dispatch/preflight',{signal,method:'POST',body:JSON.stringify({milestoneId,assigneeId,
        startsAt:exactTime(field(f,'start')),endsAt:exactTime(field(f,'end')),
        ...(prior?{replacing:{id:prior.id,expectedVersion:prior.version,...(prior.status==='field_blocked'?{expectedMilestoneVersion:milestones.find(m=>m.id===prior.data.milestoneId)?.version}:{})}}:{})})});
      if(!signal.aborted&&attempt===checkGeneration.current)setWindowResult({key,report});
    }catch(e){if(!signal.aborted&&attempt===checkGeneration.current)setWindowError({key,message:e instanceof Error?e.message:'Could not verify this window.'});}
    finally{if(!signal.aborted&&attempt===checkGeneration.current)setChecking(undefined);}
  }
  function schedule(e:FormEvent<HTMLFormElement>,prior?:Appointment){
    e.preventDefault();
    const target=e.currentTarget,f=new FormData(target);
    const recoveryReview=windowResult&&windowResult.key===prior?.id?windowResult.report:undefined;
    const recovering=prior?.status==='field_blocked';
    const reviewed=prior?milestones.find(m=>m.id===prior.data.milestoneId):undefined;
    if(recovering&&(!reviewed||!recoveryReview?.recoveryReady||!recoveryReview.recoverySha256||!/^[a-f0-9]{64}$/.test(recoveryReview.recoverySha256)))return;
    if(!recovering)clearPreflight(prior?.id??'new');
    void write(prior?'/'+prior.id+(recovering?'/recover':'/replace'):'','POST',()=>({
      milestoneId:prior?String(prior.data.milestoneId):field(f,'milestone'),assigneeId:field(f,'assignee'),
      startsAt:exactTime(field(f,'start')),endsAt:exactTime(field(f,'end')),assignmentNote:field(f,'note'),
      ...(prior?{expectedVersion:prior.version,reason:field(f,'reason')}:{}),
      ...(recovering&&reviewed&&recoveryReview?.recoverySha256?{expectedMilestoneVersion:reviewed.version,reviewSha256:recoveryReview.recoverySha256}:{}),
    }),recovering?'Follow-up assigned. The original field blocker was preserved.':prior?'Appointment replaced; prior assignment kept in history.':'Crew appointment scheduled. No notifications sent.',target);
  }
  function cancel(e:FormEvent<HTMLFormElement>,r:Appointment){
    e.preventDefault();
    const target=e.currentTarget,why=field(new FormData(target),'reason');
    void write('/'+r.id,'PATCH',()=>({action:'cancel',expectedVersion:r.version,reason:why}),'Crew appointment cancelled.',target);
  }
  const scheduled=new Set(appointments?.filter(r=>r.canChange||r.status==='field_blocked').map(r=>r.data.milestoneId));
  const available=milestones.filter(row=>['scheduled','in_progress'].includes(row.status)&&!scheduled.has(row.id));
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dateWindow=agendaDate?windowForDay(agendaDate):null;
  const overlapsDay=(range:ReturnType<typeof appointmentWindow>)=>Boolean(range&&dateWindow&&range.start<dateWindow.end&&range.end>dateWindow.start);
  const unverifiedCount=appointments?.filter(r=>!appointmentWindow(r)).length??0;
  const visibleCount=appointments?.filter(r=>overlapsDay(appointmentWindow(r))).length??0;
  const previousDay=agendaDate?shiftDay(agendaDate,-1):'';
  const nextDay=agendaDate?shiftDay(agendaDate,1):'';
  const nextActiveDay=nextActiveCrewDay(appointments??[],agendaDate?nextDay:shiftDay(localDay(new Date()),1));
  const previousActiveDay=previousActiveCrewDay(appointments??[],agendaDate?previousDay:shiftDay(localDay(new Date()),-1));
  function slot(prior?:Appointment){
    const key=prior?.id??'new',review=windowResult?.key===key?windowResult.report:undefined;
    return <form style={stack} onInput={()=>clearPreflight(key)} onSubmit={e=>schedule(e,prior)}>
      {!prior&&<label>Open crew milestone <select name="milestone" required defaultValue=""><option value="" disabled>Choose a milestone</option>
        {available.map(x=><option key={x.id} value={x.id}>{x.title} · {String(x.data.workArea)}</option>)}</select></label>}
      <label>Assigned worker <select name="assignee" defaultValue={team.some(m=>m.id===prior?.data.assigneeId)?String(prior?.data.assigneeId):''} required>
        <option value="" disabled>Choose a worker</option>{team.map(m=><option key={m.id} value={m.id}>{m.name}{team.some(other=>other.id!==m.id&&other.name===m.name)?" ("+m.id.slice(-8)+")":""}</option>)}</select></label>
      <label>{prior?'New local start time':'Local start time'} <input type="datetime-local" name="start" required/></label>
      <label>{prior?'New local end time':'Local end time'} <input type="datetime-local" name="end" required/></label>
      <label>Assignment note <textarea name="note" defaultValue={String(prior?.data.assignmentNote??'')} maxLength={750}/></label>
      {prior&&<label>{prior.status==='field_blocked'?'Manager review and remediation plan':'Reason for rescheduling'} <textarea name="reason" required maxLength={750}/></label>}
      <button type="button" disabled={working||checking===key} style={buttonStyles.secondary}
        onClick={e=>void checkWindow(e.currentTarget.form,prior)}>{checking===key?'Checking recorded work.':prior?.status==='field_blocked'?'Review exact blocker recovery window':'Check worker and window'}</button>
      {windowError?.key===key&&<p role="alert">{windowError.message}</p>}
      {review&&<section aria-label="Crew window preflight" style={panel}>
        <strong>{windowStatus[review.windowStatus]}</strong>
        <p>Checked internal window: {stamp(review.startsAt)} to {stamp(review.endsAt)}.</p>
        {review.overlaps.length>0&&<ul>{review.overlaps.map(x=><li key={x.id}>
          {x.kind==='crew'?'Crew dispatch':'Warranty service'} · {x.sameJob?'This job':x.projectTitle} · {x.workTitle} · {stamp(x.startsAt)} to {stamp(x.endsAt)}
        </li>)}</ul>}
        {review.unverifiedSources>0&&<p>{review.limited?'Some recorded assignments were outside this bounded check. ':'Some source records could not be verified. '}Do not treat this as availability.</p>}
        {review.predecessorReady===false&&<p>The current recorded predecessor is incomplete. Worker confirmation remains blocked.</p>}
        <p>{milestoneStatus[review.milestone.stage]}{review.milestone.planning?' · '+review.milestone.planning.start+' to '+review.milestone.planning.due:''}.</p>
        {prior?.status==='field_blocked'&&<p role="status" style={{border:'1px solid currentColor',padding:space.sm,fontWeight:600}}>{review.recoveryReady?'Ready for internal successor assignment. Original blocker and crew acknowledgment history remain intact.':review.correctiveReady===false?'Successor withheld until the recorded corrective work has actual completion proof.':'Successor withheld until the exact blocker, worker window, and recorded prerequisite are ready.'}</p>}
        <p>Official authority appointment and inspection dependencies are unverified. No time was reserved or changed.</p>
      </section>}
      <button type="submit" disabled={working||(prior?.status==='field_blocked'&&(!review?.recoveryReady||!review.recoverySha256))} style={buttonStyles.secondary}>{prior?.status==='field_blocked'?'Assign reviewed successor':prior?'Replace appointment':'Schedule crew appointment'}</button>
    </form>;
  }
  if(!canManage&&appointments?.length===0&&!error)return null;
  return <section aria-label={focus?"Exact crew appointment":"Crew dispatch board"} style={{...panel,minWidth:0,overflowWrap:"anywhere"}}>
    <h3>{focus?"Exact crew appointment":"Crew dispatch board"}</h3>
    {!focus&&canManage&&<ConstructionCrewPredecessors tenantId={tenantId} projectId={projectId} canWrite={canWrite} milestones={milestones}/>}
    {!focus&&canManage&&<ConstructionCrewScheduleMove key={tenantId+projectId} tenantId={tenantId} projectId={projectId} canWrite={canWrite} milestones={milestones} onMoved={onMilestoneCompleted}/>}
    <p>Time and date are shown in your device’s local time zone ({zone}). This schedules internal work only; no appointment messages are sent.</p>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {appointments?.length===0&&<p>No crew appointments for this job yet.</p>}
    {!focus&&!!appointments?.length&&<section aria-label="Daily crew agenda" style={{display:'grid',gap:space.sm,minWidth:0}}>
      <label style={{display:'grid',gap:4}}>Crew agenda date
        <input type="date" value={agendaDate} onChange={e=>setAgendaDate(e.target.value)}
          style={{boxSizing:'border-box',width:'100%',maxWidth:'15rem',minWidth:0,minHeight:44}}/>
      </label>
      <div style={{display:'flex',gap:space.sm,flexWrap:'wrap'}}>
        <button type="button" style={buttonStyles.secondary} onClick={()=>setAgendaDate(localDay(new Date()))}>Today</button>
        <button type="button" style={buttonStyles.secondary} disabled={!previousDay} onClick={()=>setAgendaDate(previousDay)}>Previous day</button>
        <button type="button" style={buttonStyles.secondary} disabled={!nextDay} onClick={()=>setAgendaDate(nextDay)}>Next day</button>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!previousActiveDay}
          onClick={()=>setAgendaDate(previousActiveDay)}>Previous day with an active appointment</button>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!nextActiveDay}
          onClick={()=>setAgendaDate(nextActiveDay)}>Next day with an active appointment</button>
        <button type="button" style={buttonStyles.secondary} disabled={!agendaDate} onClick={()=>setAgendaDate('')}>All loaded appointments</button>
      </div>
      <p role="status" style={{margin:0}}>
        {!agendaDate?'Showing this job’s loaded appointments, including history.':!dateWindow?'This local calendar date could not be verified.':
          visibleCount===0?'No verified loaded crew appointments overlap this day.':
          visibleCount+' loaded crew '+(visibleCount===1?'appointment overlaps':'appointments overlap')+' this local day.'}
      </p>
      {!!agendaDate&&unverifiedCount>0&&<p style={{margin:0}}>{unverifiedCount} loaded {unverifiedCount===1?'appointment has an unverified time':'appointments have unverified times'}; use All loaded appointments to review {unverifiedCount===1?'it':'them'}.</p>}
      <small>These shortcuts use loaded scheduled and acknowledged appointments only. This view does not check availability or change an appointment.</small>
    </section>}

    {!focus&&canManage&&canWrite&&!!appointments&&team.length>0&&(available.length?
      <details><summary>Schedule a crew appointment</summary>{slot()}</details>:
      <p>Add an open crew milestone or reschedule an active appointment below.</p>)}
    {appointments?.map(r=>{
      const member=team.find(person=>person.id===r.data.assigneeId);
      const m=milestones.find(row=>row.id===r.data.milestoneId);
      const range=appointmentWindow(r),visible=!agendaDate||overlapsDay(range);
      return <article key={r.id} hidden={!visible} style={{...stack,display:visible?'grid':'none',borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
        <h4>{r.title} · {r.status==='field_blocked'?'Field blocker awaiting review':r.status.charAt(0).toUpperCase()+r.status.slice(1)}</h4>
        <p>{range?stamp(r.data.startsAt)+' to '+stamp(r.data.endsAt):'Appointment time is unverified.'}</p>
        <p>{String(r.data.crew)} · {String(r.data.workArea)}{member?' · '+member.name:''}</p>
        {r.dependencyBlocked&&<p>Staff confirmation is waiting for recorded predecessor completion.</p>}
        {r.data.fieldBlockResolvedAt&&<p><strong>Prior administrative blocker cleared</strong> · {String(r.data.fieldBlockResolutionReason)} · Reference {String(r.data.fieldBlockResolutionReference)}</p>}
        {r.data.fieldBlockedAt&&!r.data.fieldBlockResolvedAt&&<p><strong>{blockLabels[String(r.data.fieldBlockCode) as keyof typeof blockLabels]}</strong> · {String(r.data.fieldBlockReason)}
          {' · '}{stamp(r.data.fieldBlockedAt)}</p>}
        {m&&(canManage||r.canReportBlocker||r.canAcknowledge)&&['scheduled','acknowledged','field_blocked'].includes(r.status)&&<ConstructionSiteLogistics tenantId={tenantId} projectId={projectId} appointmentId={r.id} milestoneId={m.id} appointmentVersion={r.version} milestoneVersion={m.version} canWrite={canWrite} disabled={working} sourceCandidates={canManage&&!focus&&typeof r.data.workArea==='string'&&r.data.workArea.trim()?(appointments??[]).filter(other=>other.id!==r.id&&other.data.workArea===r.data.workArea&&['scheduled','acknowledged','field_blocked'].includes(other.status)).flatMap(other=>{const sourceMilestone=milestones.find(row=>row.id===other.data.milestoneId);return sourceMilestone?[{id:other.id,milestoneId:sourceMilestone.id,appointmentVersion:other.version,milestoneVersion:sourceMilestone.version,label:other.title+' · '+String(other.data.workArea)}]:[];}).slice(0,20):[]}/>}
        {m&&(canManage||r.canReportBlocker)&&<ConstructionCrewVisitObservation tenantId={tenantId} projectId={projectId} appointmentId={r.id} milestoneId={m.id} appointmentVersion={r.version} milestoneVersion={m.version} canWrite={canWrite} disabled={working}/>}
        {canWrite&&m&&['in_progress','complete'].includes(m.status)&&r.status==='acknowledged'&&(canManage||r.canReportBlocker)&&
          <ConstructionCrewCompletionHandoff key={tenantId+':'+projectId+':'+r.id+':'+r.version+':'+m.version}
            tenantId={tenantId} path={base+'/crew-dispatch/'+encodeURIComponent(r.id)+'/completion-handoff'}
            appointmentId={r.id} appointmentVersion={r.version} milestoneVersion={m.version} milestoneId={m.id} disabled={working} onCompleted={onMilestoneCompleted}/>}
        {canWrite&&canManage&&m&&((m.status==='in_progress'&&r.status==='acknowledged')||m.status==='complete')&&
          <details><summary>Earlier-release exact completion and receipt recovery</summary>
            <ConstructionCrewNativeCompletion key={'native:'+tenantId+':'+projectId+':'+r.id+':'+r.version+':'+m.version}
              tenantId={tenantId} projectId={projectId} appointmentId={r.id} appointmentVersion={r.version} milestoneId={m.id} milestoneVersion={m.version}
              disabled={working} onCompleted={onMilestoneCompleted}/>
          </details>}
        {canWrite&&m&&m.status!=='complete'&&r.canReportBlocker&&<details><summary>Report a field blocker</summary>
          <form style={stack} onSubmit={e=>{
            e.preventDefault();const target=e.currentTarget,f=new FormData(target);
            void write('/'+r.id,'PATCH',()=>({action:'report_blocker',expectedVersion:r.version,expectedMilestoneVersion:m.version,
              reasonCode:field(f,'blockCode'),reason:field(f,'blockReason')}),'Field blocker recorded. No work was marked complete.',target);
          }}>
            <label>Field blocker reason <select name="blockCode" required defaultValue=""><option value="" disabled>Choose a reason</option>
              {Object.entries(blockLabels).map(([code,label])=><option key={code} value={code}>{label}</option>)}</select></label>
            <label>What needs to change? <textarea name="blockReason" minLength={6} maxLength={300} required/></label>
            <button type="submit" disabled={working} style={buttonStyles.secondary}>Record field blocker</button>
          </form></details>}
        {canManage&&m&&r.data.fieldBlockedAt&&<ConstructionFieldBlockerTask key={'corrective:'+tenantId+':'+r.id} tenantId={tenantId} projectId={projectId} appointmentId={r.id} milestoneId={m.id} appointmentVersion={r.version} milestoneVersion={m.version} canWrite={canWrite} disabled={working} onCreated={()=>void onMilestoneCompleted?.()}/>}
        {canWrite&&m&&['scheduled','in_progress'].includes(m.status)&&r.canRecover&&['access_unavailable','materials_required','prior_work_incomplete'].includes(String(r.data.fieldBlockCode))&&<ConstructionCrewSameSlotResume tenantId={tenantId} projectId={projectId} appointmentId={r.id} milestoneId={m.id} appointmentVersion={r.version} milestoneVersion={m.version} canWrite={canWrite} onSaved={()=>{if(!ctrl.current)return;const signal=ctrl.current.signal;void api<{appointments:Appointment[]}>('/crew-dispatch',{signal}).then(current=>{if(!signal.aborted&&getActiveTenantId()===tenantId)setAppointments(focus?current.appointments.filter(a=>a.id===r.id):current.appointments);}).catch(()=>{if(!signal.aborted)setError('Original recovery recorded; reload crew appointments to view it.');});}}/>}
        {canWrite&&m&&['scheduled','in_progress'].includes(m.status)&&r.canRecover&&team.length>0&&<details><summary>Review blocker and plan follow-up</summary>
          <p>The original blocker stays in history. The successor still requires worker acknowledgment.</p>{slot(r)}</details>}
        {r.data.assignmentNote&&<small>{String(r.data.assignmentNote)}</small>}
        {!!r.resourceAllocations?.length&&<section aria-label="Named resources assigned to this appointment"><strong>Recorded resources for this work</strong><ul>{r.resourceAllocations.map(resource=><li key={resource.code}>{resource.code} / {resource.name} — {stamp(resource.startsAt)} to {stamp(resource.endsAt)}</li>)}</ul><small>Internal allocation only; confirm actual resource condition and handoff separately.</small></section>}
        {r.resourceAllocationUnverified&&<p>One or more recorded resource allocations could not be verified. Check with the current manager before using them.</p>}
        {r.data.cancellationReason&&<small>Cancelled: {String(r.data.cancellationReason)}</small>}
        {r.data.replacementReason&&<small>Replaced: {String(r.data.replacementReason)}</small>}
        {canWrite&&r.canAcknowledge&&<button type="button" disabled={working} style={buttonStyles.secondary}
          onClick={()=>void write('/'+r.id,'PATCH',()=>({action:'acknowledge',expectedVersion:r.version}),'Appointment acknowledged.')}>Acknowledge crew appointment</button>}
        {canWrite&&r.canChange&&<>
          {team.length>0?<details><summary>Reschedule appointment</summary>{slot(r)}</details>:<p>Verified staff roster is required to reschedule.</p>}
          <details><summary>Cancel appointment</summary><form style={stack} onSubmit={e=>cancel(e,r)}>
            <label>Reason for cancellation <textarea name="reason" required maxLength={750}/></label>
            <button type="submit" disabled={working} style={buttonStyles.secondary}>Confirm cancellation</button>
          </form></details>
        </>}
      </article>;
    })}
  </section>;
}
