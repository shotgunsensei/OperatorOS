'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {CalendarDays,Clock3,CheckCircle2,ClipboardCheck,AlertTriangle,ArrowRight} from 'lucide-react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {exactOpenCoverageIncident} from './PetVisitDispatch';
import {petReturnConcern} from './PetVisitReturnChecklist';
import {PetMyClassAssignments} from './PetMyClassAssignments';
import type {IndustryRecord} from './useIndustryRecords';
type Row=IndustryRecord;
export type WorkdayAction='visit'|'complete'|'training'|'training-outcome'|'care'|'arrival'|'arrival-scheduling'|'timeline'|'dispatch-delay'|'dispatch-review';
export function petWorkdayVisits(records:Row[],tenantId:string,date:string,userId:string,manager:boolean){
 const qualifications=new Map(records.filter(q=>q.tenantId===tenantId&&q.kind==='worker_qualification').map(q=>[q.id,q]));
 return records.filter(r=>r.tenantId===tenantId&&r.kind==='service_booking'&&r.data.date===date&&['booked','arrived','completed'].includes(r.status)).filter(r=>{
  if(manager)return true;const q=qualifications.get(String(r.data.workerQualificationId));return q?.status==='qualified'&&q.data.workerId===userId&&typeof q.data.effectiveFrom==='string'&&q.data.effectiveFrom<=date&&typeof q.data.validThrough==='string'&&q.data.validThrough>=date&&(r.status!=='completed'||r.data.actualCompletionWorkerId===userId);
 }).sort((a,b)=>String(a.data.startTime).localeCompare(String(b.data.startTime))||a.id.localeCompare(b.id));
}
// Direct arrival is only for the actual qualified assigned account, never a
// manager acting on behalf of somebody else. The native transition rechecks it.
export function canRecordWorkdayArrival(row:Row,records:Row[],tenantId:string,userId:string){
 const today=new Date(),day=[today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('-');
 return row.status==='booked'&&row.data.date===day&&typeof row.data.workerQualificationId==='string'&&
 petWorkdayVisits(records,tenantId,day,userId,false).some(v=>v.id===row.id&&v.version===row.version&&v.status==='booked');
}
const panel={...cardStyle,display:'grid',gap:10,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const actionButton={...buttonStyles.secondary,minHeight:44,maxWidth:'100%',whiteSpace:'normal'} as const;
const primaryAction={...buttonStyles.primary,minHeight:44,maxWidth:'100%',whiteSpace:'normal'} as const;
const taskCard={display:'grid',gap:7,minWidth:0,padding:10,border:'1px solid '+semantic.border,borderRadius:9,background:semantic.bgPanel,overflowWrap:'anywhere'} as const;
const sectionTitle={display:'flex',alignItems:'center',gap:7,margin:0,flexWrap:'wrap'} as const;
const readinessStyle=(warning:boolean,unknown=false)=>({border:'1px solid '+(unknown?semantic.border:warning?semantic.accentWarning:semantic.accentSuccess),color:unknown?semantic.textMuted:semantic.text,fontSize:12,borderRadius:7,padding:'5px 7px',overflowWrap:'anywhere' as const});
const flags=(r:Row)=>r.status==='completed'&&!!r.data.careRecordedAt&&(r.data.careWater==='needs_followup'||r.data.careCondition==='needs_followup');
type ArrivalStatus='clear'|'manager_review'|'worker_confirmation'|'scheduling_review'|'resolved'|'unknown';
type Readiness={arrival?:ArrivalStatus;handoff?:'read'|'pending'|'unknown';training?:'acknowledged'|'pending'|'returned'|'none'|'unknown'};
const base='/api/modules/pet-service-manager/industry-operations';
export function PetWorkdayOverview({tenantId,date,records,manager,ready,blocked,exceptionRevision,onOpen,onCheckIn}:{tenantId:string;date:string;records:Row[];manager:boolean;ready:boolean;blocked:boolean;exceptionRevision:number;onOpen:(row:Row,action:WorkdayAction)=>void;onCheckIn:(row:Row)=>Promise<void>}){
 const {user,captureIdentity}=useAuth(),[checked,setChecked]=useState<Record<string,Readiness>|null>(null),[busy,setBusy]=useState(false);
 const visits=petWorkdayVisits(records,tenantId,date,user?.id??'',manager),booked=visits.filter(v=>v.status==='booked'),arrived=visits.filter(v=>v.status==='arrived'),completed=visits.filter(v=>v.status==='completed'),followups=completed.filter(v=>flags(v)||petReturnConcern(v.data)||v.data.serviceType==='training');
 const reviewable=booked.filter(v=>typeof v.data.workerQualificationId==='string');
 const scope=JSON.stringify([tenantId,user?.id,date,manager,ready,exceptionRevision,visits.map(v=>[v.id,v.version,v.status]),records.filter(q=>q.tenantId===tenantId&&q.kind==='worker_qualification'&&reviewable.some(v=>v.data.workerQualificationId===q.id)).map(q=>[q.id,q.version,q.status])]),latest=useRef(scope);latest.current=scope;
 const pending=useRef<AbortController|null>(null);
 const [arrival,setArrival]=useState<{id:string;version:number;scope:string}|null>(null);
 const arrivalPending=useRef(false);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setChecked(null);setBusy(false);setArrival(null);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function check(){
  if(!user||!ready||blocked||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const ctl=new AbortController(),id=captureIdentity(user),live=()=>!ctl.signal.aborted&&id()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  pending.current=ctl;setBusy(true);setChecked(null);
  async function read(path:string){if(!live())throw Error();const r=await fetch(base+path,{credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json();}
  try{const results:Record<string,Readiness>={};for(const v of reviewable.slice(0,12)){
    if(!live())return;const status:Readiness={};
    try{const a=await read('/arrival-exception?'+new URLSearchParams({visitId:v.id,visitVersion:String(v.version)}));
     status.arrival=a.tenantId!==tenantId||a.visitId!==v.id||a.visitVersion!==v.version?'unknown':
      a.cycleLimitReached===true?'scheduling_review':a.issue===null&&a.review===null&&a.resolution===null?'clear':
      !a.issue||typeof a.issue.id!=='string'?'unknown':a.review===null&&a.resolution===null?'manager_review':
      typeof a.review?.id==='string'&&a.review.decision==='review_scheduling'&&a.resolution===null?'scheduling_review':
      typeof a.review?.id==='string'&&a.review.decision==='retry_when_ready'?(a.resolution===null?'worker_confirmation':a.resolution?.id?'resolved':'unknown'):'unknown';
    }catch{status.arrival='unknown';}
    if(typeof v.data.instruction==='string'&&v.data.instruction.trim())try{const h=await read('/booked-handoff?'+new URLSearchParams({visitId:v.id,expectedVersion:String(v.version)}));status.handoff=h.visitId===v.id&&h.version===v.version?h.state==='acknowledged'&&typeof h.acknowledgedAt==='string'?'read':h.state==='not_acknowledged'?'pending':'unknown':'unknown';}catch{status.handoff='unknown';}
    if(v.data.serviceType==='training')try{const t=await read('/training-followup?'+new URLSearchParams({visitId:v.id,visitVersion:String(v.version)}));status.training=t.tenantId!==tenantId?'unknown':t.state==='none'?'none':t.content?.visitId!==v.id||t.content?.visitVersion!==v.version?'unknown':t.returned?'returned':typeof t.acknowledgedAt==='string'?'acknowledged':'pending';}catch{status.training='unknown';}
    results[v.id]=status;
  }if(live())setChecked(results);}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 const open=(r:Row,a:WorkdayAction,label:string,primary=false)=><button type="button" style={primary?primaryAction:actionButton} disabled={!ready||blocked||busy||!!arrival} onClick={()=>onOpen(r,a)}>{label}: {r.title}</button>;
 return <section aria-label="Service workday plan" style={panel}>
  <header style={sectionTitle}><CalendarDays size={20} color={semantic.accent} aria-hidden="true"/><h3 style={{margin:0,flex:1}}>{manager?'Service workday overview':'My service workday'} · {date}</h3></header>
  <div aria-label="Recorded workday counts" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,92px),1fr))',gap:8}}>
   {[{label:'Scheduled',count:booked.length,Icon:CalendarDays,color:semantic.accent},{label:'Checked in',count:arrived.length,Icon:Clock3,color:semantic.accentWarning},{label:'Completed',count:completed.length,Icon:CheckCircle2,color:semantic.accentSuccess}].map(({label,count,Icon,color})=><div key={label} style={{...taskCard,borderInlineStart:'3px solid '+color,padding:8}}><span style={{display:'flex',gap:5,alignItems:'center',fontSize:12,color:semantic.textMuted}}><Icon size={15} color={color} aria-hidden="true"/> {label}</span><strong style={{fontSize:25,lineHeight:1.1}}>{count}</strong></div>)}
  </div>
  <p style={{color:semantic.textMuted,margin:0,fontSize:13,lineHeight:1.45}}>Scoped recorded visits for this date. Check actual access blockers, handoffs and training before opening the native visit or class action. A care flag does not prove an open handoff.</p>
  {blocked&&<p style={readinessStyle(true)}>Finish or cancel the open visit form before opening another workday action.</p>}
  {arrived.length>0&&<section style={panel}><strong style={sectionTitle}><Clock3 size={17} color={semantic.accentWarning} aria-hidden="true"/>1. Finish checked-in visits</strong>{arrived.slice(0,12).map(r=><div key={r.id} style={taskCard}><strong>{String(r.data.startTime)} · {r.title}</strong>{typeof r.data.actualArrivedAt==='string'&&typeof r.data.workerQualificationId==='string'&&open(r,'timeline','Open in-service care timeline')}{typeof r.data.actualArrivedAt==='string'&&r.data.actualArrivalWorkerId===user.id&&Number.isFinite(Date.parse(r.data.actualArrivedAt))&&<p style={{margin:0}}>Your actual arrival: {new Date(r.data.actualArrivedAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</p>}{open(r,'complete','Open completion workflow',true)}</div>)}</section>}
  {booked.length>0&&<section style={panel}><strong style={sectionTitle}><ClipboardCheck size={18} color={semantic.accent} aria-hidden="true"/>2. Prepare scheduled work</strong>
    {reviewable.length>0&&<button type="button" style={actionButton} disabled={!ready||blocked||busy||!!arrival} onClick={()=>void check()}>Check current access blockers, handoffs and training plans</button>}
    {reviewable.length>12&&<p>Only the first twelve qualified appointments are checked here for access exceptions, handoffs and training. Open remaining visits individually.</p>}
    {checked&&<section aria-label="Current pre-service exceptions" style={{...panel,borderInlineStart:'3px solid '+semantic.accentWarning}}>
      <strong style={sectionTitle}><AlertTriangle size={16} color={semantic.accentWarning} aria-hidden="true"/>Pre-service blockers to address</strong>
      <p style={{margin:0}}>{Object.values(checked).filter(v=>v.arrival==='manager_review'||v.arrival==='worker_confirmation'||v.arrival==='scheduling_review').length} checked appointments need action; {Object.values(checked).filter(v=>v.arrival==='unknown').length} could not be verified. This is a bounded live review, not a check-in authorization.</p>
      {booked.filter(r=>['manager_review','worker_confirmation','scheduling_review'].includes(checked[r.id]?.arrival??'')).map(r=><div key={r.id} style={{display:'grid',gap:5}}><strong>{String(r.data.startTime)} — {r.title}</strong>
        <span>{checked[r.id].arrival==='manager_review'?'Independent manager direction needed':checked[r.id].arrival==='worker_confirmation'?'Assigned worker access confirmation needed':'Manager scheduling review needed'}</span>
        {open(r,'arrival','Open exact pre-service exception')}
        {manager&&checked[r.id].arrival==='scheduling_review'&&open(r,'arrival-scheduling','Review appointment reschedule')}</div>)}
    </section>}
    {booked.slice(0,24).map(r=><div key={r.id} style={taskCard}><strong>{String(r.data.startTime)} · {r.title}</strong>{!checked?.[r.id]&&reviewable.some(v=>v.id===r.id)&&<span style={readinessStyle(false,true)}>Current access / handoff readiness not checked here.</span>}
      {checked?.[r.id]?.handoff&&<span style={readinessStyle(checked[r.id].handoff!=='read',checked[r.id].handoff==='unknown')}>Handoff: {checked[r.id].handoff==='read'?'acknowledged':checked[r.id].handoff==='pending'?'not acknowledged':'not verified'}</span>}
      {checked?.[r.id]?.training&&<span style={readinessStyle(['pending','returned'].includes(checked[r.id].training!),checked[r.id].training==='unknown')}>Training plan: {({acknowledged:'acknowledged',pending:'awaiting acknowledgement',returned:'returned for manager review',none:'none recorded',unknown:'not verified'} as const)[checked[r.id].training!]}</span>}
      {checked?.[r.id]?.arrival&&<span style={readinessStyle(!['clear','resolved'].includes(checked[r.id].arrival!),checked[r.id].arrival==='unknown')}>Access exception: {({clear:'none recorded',manager_review:'manager review pending',worker_confirmation:'worker confirmation pending',scheduling_review:'scheduling review pending',resolved:'worker confirmed access',unknown:'not verified'} as const)[checked[r.id].arrival!]}</span>}
      {manager&&exactOpenCoverageIncident(records,{tenantId,visitId:r.id,visitVersion:r.version,date:String(r.data.date),time:String(r.data.startTime)})&&<><strong>Current exact dispatch incident needs manager action</strong>{open(r,'dispatch-review','Resolve current dispatch incident')}</>}
      {typeof r.data.workerQualificationId==='string'&&open(r,'arrival','Open pre-service access action')}
      {records.some(q=>q.tenantId===tenantId&&q.kind==='worker_qualification'&&q.status==='qualified'&&q.id===r.data.workerQualificationId&&q.data.workerId===user.id)&&open(r,'dispatch-delay','Report delay to dispatch')}
      {canRecordWorkdayArrival(r,records,tenantId,user.id)&&<>{arrival?.id===r.id&&arrival.version===r.version&&arrival.scope===scope?
       <section style={panel} aria-label="Confirm actual service arrival">
        <strong>Record your actual arrival for {r.title}?</strong>
        <p style={{margin:0}}>Only confirm when you are present and ready to begin this exact appointment. Current eligibility, access and assignment rules still apply; no visit is completed or billed.</p>
        <button type="button" style={actionButton} onClick={()=>setArrival(null)}>Not yet</button>
        <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||blocked||busy||arrivalPending.current} onClick={async()=>{
         if(arrivalPending.current||!ready||blocked||busy||getActiveTenantId()!==tenantId||latest.current!==scope||!canRecordWorkdayArrival(r,records,tenantId,user.id))return;
         const identity=captureIdentity(user);if(!identity())return;
         arrivalPending.current=true;setArrival(null);try{await onCheckIn(r);}finally{arrivalPending.current=false;}
        }}>Confirm actual arrival</button>
       </section>:<button type="button" style={primaryAction} disabled={!ready||blocked||busy||!!arrival} onClick={()=>setArrival({id:r.id,version:r.version,scope})}>Record my arrival: {r.title}</button>}</>}
      {open(r,'visit','Open booked appointment',!canRecordWorkdayArrival(r,records,tenantId,user.id))}{r.data.serviceType==='training'&&typeof r.data.workerQualificationId==='string'&&open(r,'training','Open training follow-up')}</div>)}
  </section>}
  <PetMyClassAssignments key={tenantId+':'+date} tenantId={tenantId} defaultDay={date} ready={ready&&!blocked}/>
  {followups.length>0&&<section style={panel}><strong style={sectionTitle}><ArrowRight size={18} color={semantic.accent} aria-hidden="true"/>3. Review recorded follow-up</strong>{followups.slice(0,24).map(r=><div key={r.id} style={taskCard}><span>{r.title}</span>{flags(r)&&open(r,'care','Open recorded care follow-up')}{petReturnConcern(r.data)&&<><span>Recorded handback item needs staff follow-up; current resolution is not verified here.</span>{open(r,'visit','Review recorded handback and next action')}</>}{r.data.serviceType==='training'&&open(r,'training-outcome','Open completed training outcome')}</div>)}</section>}
  {!visits.length&&<p>No scoped service appointments for this date. Check your assigned classes separately.</p>}
 </section>;
}
