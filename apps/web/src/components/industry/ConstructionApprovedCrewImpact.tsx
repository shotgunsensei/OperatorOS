'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';

type Slot={id:string;version:number;status:string;data:{startsAt:string;endsAt:string}};
type Times={startsAt:string;endsAt:string};
type Impact={approval:{id:string;version:number;deltaDays:number};appointment:{id:string;version:number};original:Times;proposed:Times;
  windowStatus:'recorded_overlap'|'unknown'|'no_recorded_overlap';unverifiedSources:number;predecessorReady:boolean;
  overlaps:{id:string;kind:'crew'|'warranty_service';projectTitle:string;startsAt:string;endsAt:string}[];
  milestone:{title:string;stage:string};authorityAppointmentVerified:false;dispatched:false;canApply?:boolean;reviewSha256?:string;activeWorkOrder?:boolean};
type Receipt={id:string;projectId:string;estimateId:string;approvalId:string;requestId:string;reason:string;reviewSha256:string;original:{id:string;version:number};originalWindow:Times;proposedWindow:Times;successorId:string;successorVersion:number;costChanged:false;authorityBooking:false};
type Command={approvalVersion:number;appointmentId:string;appointmentVersion:number;requestId:string;expectedReviewSha256:string;reason:string;confirmed:true};
const span=(t:Times)=>t.startsAt.slice(0,16).replace('T',' ')+' → '+t.endsAt.slice(0,16).replace('T',' ')+' UTC';
const layout={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};

export function ConstructionApprovedCrewImpact({tenantId,projectId,estimateId,approvalId,approvalVersion,canWrite=false,onRefresh}:{
  tenantId:string;projectId:string;estimateId:string;approvalId:string;approvalVersion:number;canWrite?:boolean;onRefresh?:()=>void;
}){
  const [choices,setChoices]=useState<Slot[]>([]),[selected,setSelected]=useState(''),[report,setReport]=useState<Impact>();
  const [error,setError]=useState(''),[working,setWorking]=useState(false);
  const request=useRef<AbortController>();
  const [receipt,setReceipt]=useState<Receipt>(),[notice,setNotice]=useState(''),[waiting,setWaiting]=useState(false);
  const pending=useRef<{command:Command;impact:Impact}>();
  useEffect(()=>()=>request.current?.abort(),[]);
  const job='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  const applyPath=job+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls/approvals/'+encodeURIComponent(approvalId)+'/crew-impact/apply';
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
  function verifyReceipt(v:Receipt|undefined){
    return !!v&&v.projectId===projectId&&v.estimateId===estimateId&&v.approvalId===approvalId&&!!v.id&&!!v.successorId&&v.successorId!==v.original?.id&&v.costChanged===false&&v.authorityBooking===false;
  }
  const loadReceipt=()=>run(async signal=>{
    const v=await get<{receipt:Receipt|null}>(applyPath,signal);if(signal.aborted)return;
    if(v.receipt&&!verifyReceipt(v.receipt))throw Error('The recorded crew shift receipt could not be verified.');
    const attempt=pending.current;
    if(attempt){const r=v.receipt,c=attempt.command,impact=attempt.impact;
      if(r&&r.requestId===c.requestId&&r.reason===c.reason&&r.reviewSha256===c.expectedReviewSha256&&r.original.id===c.appointmentId&&r.original.version===c.appointmentVersion&&
         r.originalWindow.startsAt===impact.original.startsAt&&r.originalWindow.endsAt===impact.original.endsAt&&r.proposedWindow.startsAt===impact.proposed.startsAt&&r.proposedWindow.endsAt===impact.proposed.endsAt){
        setReceipt(r);setNotice('Exact native successor appointment verified. No cost or authority booking was changed.');onRefresh?.();
      }else{setError('No exact crew shift receipt confirmed. Review current appointments before another explicit action.');}
      pending.current=undefined;setWaiting(false);
    }else if(v.receipt){setReceipt(v.receipt);setNotice('Historical applied crew shift receipt loaded.');}else{setReceipt(undefined);setNotice('No applied crew shift receipt recorded.');}
  });
  function apply(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!report?.canApply||!report.reviewSha256||!canWrite||pending.current||request.current)return;
    const f=new FormData(e.currentTarget);if(!f.get('confirmed'))return;
    const command:Command={approvalVersion,appointmentId:report.appointment.id,appointmentVersion:report.appointment.version,requestId:crypto.randomUUID(),expectedReviewSha256:report.reviewSha256,reason:String(f.get('reason')??'').trim(),confirmed:true};
    pending.current={command,impact:report};setWaiting(true);
    void (async()=>{
      const ctrl=new AbortController();request.current=ctrl;setWorking(true);setNotice('');setError('');
      try{if(getActiveTenantId()!==tenantId)throw Error();await fetch(applyPath,{method:'POST',signal:ctrl.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command)});}catch{/* Confirm by signed GET only; no duplicate write. */}
      finally{if(request.current===ctrl){request.current=undefined;setWorking(false);if(!ctrl.signal.aborted)loadReceipt();}}
    })();
  }
  return <details style={layout}>
    <summary>Check the written day offset on one crew appointment</summary>
    <p>Review one current booked appointment against the written UTC day offset. The comparison alone neither establishes applicability nor moves a schedule. An eligible untouched appointment can be moved only by a separate explicit manager decision.</p>
    <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void load()}>Load current crew appointments</button>
    {working&&<p role="status">Checking exact schedule evidence…</p>}
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <button type="button" disabled={working} onClick={()=>void loadReceipt()}>{waiting?'Recheck original applied crew shift receipt':'Load applied crew shift receipt'}</button>{receipt&&<p>Original {span(receipt.originalWindow)}. Recorded successor {span(receipt.proposedWindow)}. Receipt {receipt.id}. This is historical, not a current availability check.</p>}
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
      {report.canApply&&canWrite&&!waiting&&!receipt&&<form style={layout} onSubmit={apply}><label>Reason written approval applies to this exact crew appointment <textarea name="reason" required minLength={6} maxLength={550}/></label><label><input name="confirmed" type="checkbox" required/> I confirmed the written approval applies to this untouched internal appointment and exact proposed window.</label><button disabled={working}>Apply written day offset to native appointment</button></form>}
      {report.canApply===false&&<p>Application is withheld for started or acknowledged work, active work orders, unknown or conflicting availability, an unfulfilled prerequisite, or a proposed window outside native planned dates.</p>}
    </section>}
  </details>;
}
