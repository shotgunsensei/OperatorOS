'use client';

import {useState,useRef} from 'react';
import { ClipboardCheck, Users, DoorOpen, ListMusic, ListChecks } from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

type Stage='readiness'|'coverage'|'arrival'|'cues'|'after-action';
type CloseAction='completed'|'cancelled';
export function serviceDayTarget(serviceId:string,stage:Stage){return 'church-day-'+serviceId+'-'+stage;}
function basis(service:IndustryRecord,records:IndustryRecord[]){
  return JSON.stringify([service.id,service.version,service.status,...records.filter(r=>r.tenantId===service.tenantId&&
    r.data.serviceId===service.id&&['service_blocker','coverage','volunteer_attendance','service_cue'].includes(r.kind))
    .map(r=>[r.id,r.version,r.status]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))]);
}
export default function ChurchServiceDay({service,records,tenantId,disabled,canWrite,canManage,coverageReviewCount,closeService}:{
  service:IndustryRecord;records:IndustryRecord[];tenantId:string;disabled:boolean;canWrite:boolean;canManage:boolean;
  coverageReviewCount:number;closeService:(action:CloseAction,row:IndustryRecord)=>Promise<void>;
}){
  const [review,setReview]=useState<{action:CloseAction;basis:string}|null>(null),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[ack,setAck]=useState(false);
  const gate=useRef(false);
  const scoped=records.filter(r=>r.tenantId===tenantId&&r.data.serviceId===service.id);
  const blockers=scoped.filter(r=>r.kind==='service_blocker'&&r.status==='open').length;
  const roles=scoped.filter(r=>r.kind==='coverage'),confirmed=roles.filter(r=>r.status==='confirmed').length;
  const cues=scoped.filter(r=>r.kind==='service_cue'),done=cues.filter(r=>r.status==='done').length,skipped=cues.filter(r=>r.status==='skipped').length;
  const current=service.tenantId===tenantId&&getActiveTenantId()===tenantId&&!disabled;
  const active=service.status==='planned',snapshot=basis(service,records);
  function go(stage:Stage){
    if(!current)return;
    const target=document.getElementById(serviceDayTarget(service.id,stage));
    if(!target)return;
    // Open only the exact selected native desk; no second copy of its forms.
    const details=target.querySelector('details');if(details instanceof HTMLDetailsElement)details.open=true;
    target.focus();target.scrollIntoView({block:'start'});
  }
  async function submit(){
    if(gate.current||!review||!ack||!current||!active||!canWrite||review.basis!==snapshot||review.action==='completed'&&blockers>0)return;
    gate.current=true;setBusy(true);setError('');
    try{await closeService(review.action,service);setReview(null);setAck(false);}
    catch(e){setError(e instanceof Error?e.message:'The service outcome could not be confirmed. Refresh before retrying.');setReview(null);setAck(false);}
    finally{gate.current=false;setBusy(false);}
  }
  const stages:{key:Stage;heading:string;description:string;available:boolean;icon:typeof ClipboardCheck;attention:boolean}[]=[
    {key:'readiness',heading:'1. Readiness',description:blockers?blockers+' open blockers':'No open blockers in loaded records',available:true,icon:ClipboardCheck,attention:blockers>0},
    {key:'coverage',heading:'2. Staffing',description:confirmed+' of '+roles.length+' confirmed'+(coverageReviewCount?' / '+coverageReviewCount+' need review':''),available:true,icon:Users,attention:roles.length===0||confirmed<roles.length||coverageReviewCount>0},
    {key:'arrival',heading:'3. Arrival and attendance',description:'Observe authorized adult attendance at the door',available:canWrite&&canManage,icon:DoorOpen,attention:false},
    {key:'cues',heading:'4. Run of show',description:done+' of '+cues.length+' cues done'+(skipped?' / '+skipped+' skipped':''),available:true,icon:ListMusic,attention:done+skipped<cues.length},
    {key:'after-action',heading:'5. After-action',description:active?'Available after service is recorded as held':service.status==='completed'?'Review closeout and assign follow-up':'Cancelled service; no held-service closeout',available:canWrite&&canManage&&service.status==='completed',icon:ListChecks,attention:false},
  ];
  return <section aria-label="Service day desk" style={{...cardStyle,padding:12,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
    <h4 style={{margin:0}}>Service day desk</h4>
    <p style={{margin:0,color:semantic.textMuted}}>One selected service. Open the actual operational desk for each step; these counts are from loaded records, not physical readiness or safeguarding clearance.</p>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,160px),1fr))',gap:8}}>
      {stages.map(stage=><button key={stage.key} type="button" style={{...buttonStyles.secondary,textAlign:'left',minHeight:92,whiteSpace:'normal',display:'grid',gap:5,justifyItems:'start',borderLeft:stage.attention?'4px solid #a98be8':undefined}}
        disabled={!current||!stage.available||busy} onClick={()=>go(stage.key)}>
        <stage.icon aria-hidden="true" size={20} color="#b8a0f2"/><strong>{stage.heading}</strong><span style={{display:'block',fontSize:12,marginTop:4}}>{stage.description}</span></button>)}
    </div>
    {canWrite&&active&&<div style={{display:'grid',gap:8}}>
      <p style={{margin:0}}>Finish the day only when the service was actually held, or record a cancellation. Existing service history remains.</p>
      {blockers>0&&<p role="status">Open readiness blockers prevent recording this service as held. Use readiness to resolve them or obtain an authorized exception.</p>}
      {!review&&<div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        <button type="button" style={buttonStyles.primary} disabled={!current||busy||blockers>0} onClick={()=>{setReview({action:'completed',basis:snapshot});setAck(false);setError('');}}>Record service held</button>
        <button type="button" style={buttonStyles.secondary} disabled={!current||busy} onClick={()=>{setReview({action:'cancelled',basis:snapshot});setAck(false);setError('');}}>Cancel service</button>
      </div>}
      {review&&<section aria-label="Review exact service outcome" style={{display:'grid',gap:6}}>
        <strong>{review.action==='completed'?'Record this service as held':'Cancel this service'}: {service.title}</strong>
        <p>{String(service.data.date)} at {String(service.data.time)}, {String(service.data.location)}</p>
        <p>{confirmed}/{roles.length} recorded role confirmations; {coverageReviewCount} need review; {done}/{cues.length} cues done; {skipped} skipped; {blockers} open blockers.</p>
        {review.basis!==snapshot?<p role="status">Loaded service work changed. Close this review and open the current outcome again.</p>:
          <label><input type="checkbox" checked={ack} disabled={!current||busy} onChange={e=>setAck(e.target.checked)}/> {review.action==='completed'?'I observed this exact service was held. Unfinished roles or cues are not being marked complete.':'I confirm this exact service is cancelled. This does not notify volunteers.'}</label>}
        <button type="button" style={buttonStyles.primary} disabled={!current||busy||!ack||review.basis!==snapshot||review.action==='completed'&&blockers>0}
          onClick={()=>void submit()}>{review.action==='completed'?'Confirm service held':'Confirm service cancellation'}</button>
        <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setReview(null);setAck(false);}}>Keep service open</button>
      </section>}
    </div>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
