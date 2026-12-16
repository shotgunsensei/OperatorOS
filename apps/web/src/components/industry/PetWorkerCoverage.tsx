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
};
type Entry={visitId:string;visitVersion:number;date:string|null;time:string|null;status:string;code:keyof typeof reason;proof:string|null;
  dispatch:'ready'|'already_open'|'unavailable'};
type View={state:'checked';date:string;evidence:Entry[];checked:number}|{state:'unverified';date:string;reason:'day_limit'};
export function PetWorkerCoverage({tenantId,defaultDay,store,canWrite,onReviewIncident}:{
  tenantId:string;defaultDay:string;store:ReturnType<typeof useIndustryRecords>;canWrite:boolean;
  onReviewIncident:(target:CoverageDispatchTarget)=>boolean;
}){
  const [day,setDay]=useState(defaultDay),[view,setView]=useState<View|null>(null),[error,setError]=useState(''),
    [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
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
    setBusy(true);setView(null);setError('');setNotice('');
    try{
      const res=await fetch('/api/modules/pet-service-manager/industry-operations/worker-coverage?'+new URLSearchParams({date:day}),
        {credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},cache:'no-store',signal:controller.signal});
      if(!res.ok)throw new Error('Could not check worker coverage.');
      const next=await res.json() as View;
      if(next?.date!==day||!(next.state==='checked'&&Array.isArray(next.evidence)||next.state==='unverified'))
        throw new Error('Could not verify the coverage response.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setView(next);
    }catch{if(!controller.signal.aborted)setError('Could not verify worker coverage. Try the scan again.');}
    finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  function current(entry:Entry){
    return store.records.find(row=>row.id===entry.visitId&&row.kind==='service_booking'&&row.tenantId===tenantId&&
      row.version===entry.visitVersion&&row.status==='booked'&&row.data.date===entry.date&&row.data.startTime===entry.time);
  }
  async function open(entry:Entry){
    if(!available||!current(entry)||entry.dispatch!=='ready'||!entry.proof||getActiveTenantId()!==tenantId)return;
    setBusy(true);setView(null);setNotice('');setError('');
    try{
      await store.create({kind:'visit_dispatch',title:'Visit dispatch incident',status:'open',
        data:{visitId:entry.visitId,incident:'coverage_gap',incidentNote:'Verified coverage review',coverageProof:entry.proof}});
      if(getActiveTenantId()===tenantId)setNotice('Dispatch incident opened. The appointment and its assigned worker were not changed.');
    }catch{setError('No new dispatch incident was confirmed. Check the current dispatch queue, then scan again.');}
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
      {view.evidence.map(entry=>Object.hasOwn(reason,entry.code)&&<article key={entry.visitId}
        aria-label={'Coverage exception at '+(entry.time??'unverified time')} style={{...cardStyle,marginBlockStart:8,padding:8}}>
        <strong>{entry.time??'Time unknown'} · {entry.status==='arrived'?'Checked in':'Booked'}</strong>
        <p>{reason[entry.code]}</p>
        <small>Visit reference …{entry.visitId.slice(-8)} · revision {entry.visitVersion}</small>
        {entry.dispatch==='already_open'&&<>
          <p>Already in Visit dispatch.</p>
          {exactOpenCoverageIncident(store.records,target(entry))&&<button type="button" disabled={!available}
            style={buttonStyles.secondary} onClick={()=>reviewIncident(entry)}>Review open dispatch incident</button>}
        </>}
        {entry.dispatch==='ready'&&current(entry)&&!store.records.some(row=>row.kind==='visit_dispatch'&&row.status==='open'&&row.data.visitId===entry.visitId)&&
          <button type="button" disabled={!available} style={buttonStyles.primary} onClick={()=>void open(entry)}>Open coverage incident</button>}
      </article>)}
    </>}
  </details>;
}
