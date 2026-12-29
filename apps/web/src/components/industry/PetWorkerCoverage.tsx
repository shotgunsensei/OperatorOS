'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {exactOpenCoverageIncident,type CoverageDispatchTarget} from './PetVisitDispatch';
import type {useIndustryRecords} from './useIndustryRecords';

const reason={
  unverified_schedule:'Recorded visit time could not be verified.',
  named_only:'This visit has a name only, not a verified account assignment.',
  unverified_qualification:'The assigned qualification record could not be verified.',
  qualification_revoked:'The assigned worker’s qualification was revoked.',
  outside_qualification:'This visit falls outside the assigned worker’s qualification dates.',
  account_access_missing:'The assigned account no longer has current worker access.',
  recorded_time_off:'The assigned worker has recorded time off overlapping this visit.',
  unverified_time_off:'Recorded time off could not be verified.',
  recorded_working_hours:'The assigned worker is outside recorded working hours.',
  unverified_working_hours:'Recorded working hours could not be verified.',
};
type Entry={visitId:string;visitVersion:number;date:string|null;time:string|null;status:string;code:keyof typeof reason;proof:string|null;
  dispatch:'ready'|'already_open'|'unavailable'};
type View={state:'checked';date:string;evidence:Entry[];checked:number}|{state:'unverified';date:string;reason:'day_limit'};
const dispatchProofCodes=new Set(['qualification_revoked','outside_qualification','account_access_missing','recorded_time_off','recorded_working_hours']);
function coverageView(value:unknown,day:string):value is View{
  if(!value||typeof value!=='object')return false;
  const next=value as View;
  if(next.date!==day)return false;
  if(next.state==='unverified')return next.reason==='day_limit';
  if(next.state!=='checked'||!Number.isSafeInteger(next.checked)||next.checked<0||next.checked>50||
    !Array.isArray(next.evidence)||next.evidence.length>next.checked)return false;
  const seen=new Set<string>();
  return next.evidence.every(entry=>{
    if(!entry||typeof entry.visitId!=='string'||!/^[\w-]{1,64}$/.test(entry.visitId)||seen.has(entry.visitId)||
      !Number.isSafeInteger(entry.visitVersion)||entry.visitVersion<1||entry.date!==day||
      (entry.status!=='booked'&&entry.status!=='arrived')||!Object.hasOwn(reason,entry.code)||
      (entry.time!==null&&(typeof entry.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.time))))return false;
    seen.add(entry.visitId);
    if(entry.dispatch==='unavailable')return entry.proof===null&&(entry.time!==null||entry.code==='unverified_schedule');
    if(entry.status!=='booked'||!entry.time||!dispatchProofCodes.has(entry.code))return false;
    return entry.dispatch==='already_open'?entry.proof===null:
      entry.dispatch==='ready'&&typeof entry.proof==='string'&&/^[a-f0-9]{64}$/.test(entry.proof);
  });
}
type QueueFilter='all'|'ready'|'open'|'review';
export function PetWorkerCoverage({tenantId,defaultDay,store,canWrite,onReviewIncident}:{
  tenantId:string;defaultDay:string;store:ReturnType<typeof useIndustryRecords>;canWrite:boolean;
  onReviewIncident:(target:CoverageDispatchTarget)=>boolean;
}){
  const [day,setDay]=useState(defaultDay),[view,setView]=useState<View|null>(null),[error,setError]=useState(''),
    [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [filter,setFilter]=useState<QueueFilter>('all');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  if(!store.canManage||!canWrite)return null;
  const available=!busy&&!store.loading&&!store.working&&!store.refreshRequired&&!store.error;
  const target=(entry:Entry):CoverageDispatchTarget=>({tenantId,visitId:entry.visitId,visitVersion:entry.visitVersion,date:entry.date,time:entry.time});
  function reviewIncident(entry:Entry){
    if(!available||getActiveTenantId()!==tenantId||!onReviewIncident(target(entry)))
      setError('Could not open the exact incident. Refresh and check the current dispatch queue.');
  }
  async function scan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(pending.current||!available||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setView(null);setError('');setNotice('');setFilter('all');
    try{
      const res=await fetch('/api/modules/pet-service-manager/industry-operations/worker-coverage?'+new URLSearchParams({date:day}),
        {credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},cache:'no-store',redirect:'error',signal:controller.signal});
      if(!res.ok)throw new Error('Could not check worker coverage.');
      const next:unknown=await res.json();
      if(!coverageView(next,day))
        throw new Error('Could not verify the coverage response.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setView(next);
    }catch{if(!controller.signal.aborted)setError('Could not verify worker coverage. Try the scan again.');}
    finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  function current(entry:Entry){
    const visits=store.records.filter(row=>row.id===entry.visitId&&row.kind==='service_booking'&&row.tenantId===tenantId);
    const row=visits.length===1?visits[0]:null;
    return row&&row.version===entry.visitVersion&&row.status==='booked'&&row.data.date===entry.date&&row.data.startTime===entry.time&&
      typeof row.data.workerQualificationId==='string'?row:null;
  }
  function action(entry:Entry):Exclude<QueueFilter,'all'>{
    if(entry.dispatch==='already_open'&&exactOpenCoverageIncident(store.records,target(entry)))return 'open';
    if(entry.dispatch==='ready'&&entry.proof&&current(entry)&&!store.records.some(row=>
      row.tenantId===tenantId&&row.kind==='visit_dispatch'&&row.status==='open'&&row.data.visitId===entry.visitId))return 'ready';
    return 'review';
  }
  const visible=view?.state==='checked'?view.evidence.filter(entry=>filter==='all'||filter===action(entry)):[];
  async function open(entry:Entry){
    const visit=current(entry);
    if(!available||!visit||action(entry)!=='ready'||!entry.proof||getActiveTenantId()!==tenantId)return;
    setBusy(true);setView(null);setNotice('');setError('');
    try{
      await store.create({kind:'visit_dispatch',title:'Visit dispatch incident',status:'open',
        data:{visitId:entry.visitId,incident:'coverage_gap',incidentNote:'Verified coverage review',coverageProof:entry.proof}},
      saved=>Boolean(saved?.id)&&saved.version===1&&saved.data?.incident==='coverage_gap'&&
        exactOpenCoverageIncident([visit,saved],target(entry))===saved);
      if(getActiveTenantId()===tenantId)setNotice('Dispatch incident opened. The appointment and its assigned worker were not changed.');
    }catch{setError('No new dispatch incident was confirmed. Refresh the workspace and check the current dispatch queue before scanning again.');}
    finally{setBusy(false);}
  }
  return <details aria-label="Worker coverage exceptions" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <summary>Worker coverage exceptions</summary>
    <p style={{color:semantic.textMuted}}>Review booked and checked-in visits by their recorded service date. This is not a live availability guarantee. An incident flags the existing visit for separate dispatch review.</p>
    <form onSubmit={event=>void scan(event)}>
      <label>Coverage date <input aria-label="Coverage date" type="date" required value={day} disabled={busy}
        onChange={event=>{setDay(event.target.value);setView(null);setNotice('');setError('');}}/></label>{' '}
      <button type="submit" disabled={!available} style={buttonStyles.secondary}>Check worker coverage</button>
    </form>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {view?.state==='unverified'&&<p role="status">Coverage unknown: more than 50 open appointments match this date. No partial result is shown.</p>}
    {view?.state==='checked'&&<>
      <p>{view.checked} appointments checked. {view.evidence.length?view.evidence.length+' to review.':'No exceptions found in recorded checks.'}</p>
      {view.evidence.length>0&&<label>Filter coverage exceptions{' '}
        <select value={filter} onChange={event=>setFilter(event.currentTarget.value as QueueFilter)}>
          <option value="all">All scanned exceptions</option>
          <option value="ready">Can open an incident</option>
          <option value="open">Current incident available</option>
          <option value="review">Needs manual review</option>
        </select>
      </label>}
      {filter!=='all'&&<p role="status">{visible.length} of {view.evidence.length} exceptions shown.</p>}
      {filter!=='all'&&!visible.length&&<p>No scanned exceptions match this filter.</p>}
      {visible.map(entry=><article key={entry.visitId}
        aria-label={'Coverage exception at '+(entry.time??'unverified time')} style={{...cardStyle,marginBlockStart:8,padding:8}}>
        <strong>{entry.time??'Time unknown'} · {entry.status==='arrived'?'Checked in':'Booked'}</strong>
        <p>{reason[entry.code]}</p>
        <small>Visit reference …{entry.visitId.slice(-8)} · revision {entry.visitVersion}</small>
        {entry.dispatch==='already_open'&&<>
          <p>{action(entry)==='open'?'Already in Visit dispatch.':'An incident was reported, but the exact current record is not available here.'}</p>
          {action(entry)==='open'&&<button type="button" disabled={!available}
            style={buttonStyles.secondary} onClick={()=>reviewIncident(entry)}>Review open dispatch incident</button>}
        </>}
        {action(entry)==='ready'&&
          <button type="button" disabled={!available} style={buttonStyles.primary} onClick={()=>void open(entry)}>Open coverage incident</button>}
      </article>)}
    </>}
  </details>;
}
