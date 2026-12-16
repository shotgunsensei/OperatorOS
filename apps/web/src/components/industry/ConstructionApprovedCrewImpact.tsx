'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';

type Slot={id:string;version:number;status:string;data:{startsAt:string;endsAt:string}};
type Times={startsAt:string;endsAt:string};
type Impact={approval:{id:string;version:number;deltaDays:number};appointment:{id:string;version:number};original:Times;proposed:Times;
  windowStatus:'recorded_overlap'|'unknown'|'no_recorded_overlap';unverifiedSources:number;predecessorReady:boolean;
  overlaps:{id:string;kind:'crew'|'warranty_service';projectTitle:string;startsAt:string;endsAt:string}[];
  milestone:{title:string;stage:string};authorityAppointmentVerified:false;dispatched:false};
const span=(t:Times)=>t.startsAt.slice(0,16).replace('T',' ')+' → '+t.endsAt.slice(0,16).replace('T',' ')+' UTC';
const layout={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};

export function ConstructionApprovedCrewImpact({tenantId,projectId,estimateId,approvalId,approvalVersion}:{
  tenantId:string;projectId:string;estimateId:string;approvalId:string;approvalVersion:number;
}){
  const [choices,setChoices]=useState<Slot[]>([]),[selected,setSelected]=useState(''),[report,setReport]=useState<Impact>();
  const [error,setError]=useState(''),[working,setWorking]=useState(false);
  const request=useRef<AbortController>();
  useEffect(()=>()=>request.current?.abort(),[]);
  const job='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  async function get<T>(path:string,signal:AbortSignal):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen the estimate.');
    const result=await fetch(path,{signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
    const data=await result.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen the estimate.');
    if(!result.ok)throw new Error(typeof data?.error==='string'?data.error:'The exact proposal could not be checked.');
    return data as T;
  }
  async function run(work:(signal:AbortSignal)=>Promise<void>){
    if(request.current)return;
    const ctrl=new AbortController();request.current=ctrl;setWorking(true);setError('');setReport(undefined);
    try{await work(ctrl.signal);}catch(e){if(!ctrl.signal.aborted){setChoices([]);setSelected('');setError(e instanceof Error?e.message:'The exact proposal could not be checked.');}}
    finally{if(!ctrl.signal.aborted){request.current=undefined;setWorking(false);}}
  }
  const load=()=>run(async signal=>{
    setChoices([]);setSelected('');
    const data=await get<{appointments:Slot[]}>(job+'/crew-dispatch',signal);
    if(!signal.aborted)setChoices(data.appointments.filter(row=>['scheduled','acknowledged'].includes(row.status)&&typeof row.data.startsAt==='string'&&typeof row.data.endsAt==='string'));
  });
  const review=()=>run(async signal=>{
    const slot=choices.find(row=>row.id===selected);
    if(!slot)return;
    const query=new URLSearchParams({approvalVersion:String(approvalVersion),appointmentId:slot.id,appointmentVersion:String(slot.version)});
    const data=await get<Impact>(job+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls/approvals/'+encodeURIComponent(approvalId)+'/crew-impact?'+query,signal);
    if(signal.aborted)return;
    if(data.approval?.id!==approvalId||data.approval.version!==approvalVersion||data.appointment?.id!==slot.id||
      data.appointment.version!==slot.version||data.dispatched!==false||data.authorityAppointmentVerified!==false)
      throw new Error('The approved change or appointment changed. Reload current appointments.');
    setReport(data);
  });
  return <details style={layout}>
    <summary>Check the written day offset on one crew appointment</summary>
    <p>What-if only. Pick one current booked appointment to test shifting it by the written UTC day offset. This does not establish that the change order applies to that appointment or moves any schedule.</p>
    <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void load()}>Load current crew appointments</button>
    {working&&<p role="status">Checking exact schedule evidence…</p>}
    {error&&<p role="alert">{error}</p>}
    {!!choices.length&&<><label>Exact crew appointment <select disabled={working} value={selected} onChange={e=>{setSelected(e.target.value);setReport(undefined);}}>
      <option value="">Choose a current appointment</option>{choices.map(row=><option key={row.id} value={row.id}>
        {span(row.data)} · Ref {row.id.slice(0,8)} · v{row.version}
      </option>)}
    </select></label>
    <button type="button" disabled={working||!selected} style={buttonStyles.secondary} onClick={()=>void review()}>Review proposed crew window</button></>}
    {report&&<section aria-label="Exact crew schedule impact" style={layout}>
      <p>{report.milestone.title} · Written change: {report.approval.deltaDays} UTC days</p>
      <p>Booked: {span(report.original)}</p><p>Proposed only: {span(report.proposed)}</p>
      <p>{report.windowStatus==='recorded_overlap'?'Recorded worker scheduling conflict.':report.windowStatus==='unknown'
        ?'The recorded assignments do not establish an overlap result.':'No recorded worker overlap in the checked sources.'}</p>
      {report.unverifiedSources>0&&<p>{report.unverifiedSources} unverified source checks. Do not assume the window is clear.</p>}
      <p>{report.predecessorReady?'No unfulfilled configured prerequisite was found.':'A configured crew prerequisite is not ready.'}</p>
      {!!report.overlaps.length&&<ul>{report.overlaps.map(row=><li key={row.id}>{row.kind==='crew'?'Crew appointment':'Warranty service'} · {row.projectTitle} · {span(row)}</li>)}</ul>}
      <p>No appointment was moved or booked. No authority appointment or approval was verified.</p>
    </section>}
  </details>;
}
