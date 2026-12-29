'use client';
import {ConstructionMyTurnoverDesk} from './ConstructionMyTurnoverDesk';
import {ConstructionMyAssignedFieldWalks} from './ConstructionAssignedFieldWalk';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionSiteLogistics} from './ConstructionSiteLogistics';
import {ConstructionCrewVisitObservation} from './ConstructionCrewVisitObservation';
import {ConstructionCrewCompletionHandoff} from './ConstructionCrewCompletionHandoff';
type Work={id:string;projectId:string;projectTitle:string;milestoneId:string;milestoneTitle:string;milestoneVersion:number;milestoneStatus:string;version:number;status:string;startsAt:string|null;endsAt:string|null;assignmentNote:string;workArea:string;crew:string;canAcknowledge:boolean;dependencyBlocked:boolean;canReportBlocker:boolean;canOpenHandoff:boolean;fieldBlockCode:string|null;fieldBlockReason:string|null;resumedSameSlotReason?:string;resourceAllocations?:{code:string;name:string;startsAt:string;endsAt:string}[];resourceAllocationUnverified?:boolean};
type Command={action:'acknowledge';expectedVersion:number}|{action:'report_blocker';expectedVersion:number;expectedMilestoneVersion:number;reasonCode:string;reason:string};
const base='/api/modules/permit-warranty';
const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
const blockLabels:Record<string,string>={access_unavailable:'Access unavailable',materials_required:'Materials required',unsafe_to_continue:'Unsafe to continue',prior_work_incomplete:'Prior work incomplete'};
const blockerQuestions:Record<string,string>={access_unavailable:'Which entrance or area cannot be accessed, and what access issue did you actually observe? Do not enter access codes.',materials_required:'Which item and actual quantity are missing, damaged or unsuitable?',unsafe_to_continue:'What did you actually observe, and where did work stop? Do not re-enter an unsafe area to collect evidence.',prior_work_incomplete:'Which prerequisite task or area is still incomplete, and what did you actually observe?'};
function FieldBlockerEntry({disabled,onSubmit}:{disabled:boolean;onSubmit:(e:FormEvent<HTMLFormElement>)=>void}){
 const [code,setCode]=useState(''),[reason,setReason]=useState('');
 return <form onSubmit={onSubmit} style={{display:'grid',gap:space.xs,minWidth:0}}>
  <strong>Choose the actual obstruction</strong><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,135px),1fr))',gap:space.xs}}>{Object.entries(blockLabels).map(([value,label])=><button key={value} type="button" aria-pressed={code===value} style={{...(code===value?buttonStyles.primary:buttonStyles.secondary),minHeight:52,whiteSpace:'normal'}} disabled={disabled} onClick={()=>setCode(value)}>{label}</button>)}</div>
  <label>Field blocker reason<select name="code" required style={field} value={code} onChange={e=>setCode(e.target.value)} disabled={disabled}><option value="">Choose actual reason</option>{Object.entries(blockLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
  {code&&<p role="note">{blockerQuestions[code]}</p>}
  <label>Actual field observation<textarea name="reason" minLength={6} maxLength={300} required style={field} value={reason} disabled={disabled} onChange={e=>setReason(e.target.value)}/></label><small>{reason.length}/300 characters. This records the actual obstruction for manager follow-up; it does not resolve it or assign a replacement worker.</small>
  <button type="submit" style={buttonStyles.primary} disabled={disabled||!code||reason.trim().length<6}>Save actual field blocker</button>
 </form>;
}
const show=(date:string|null)=>date?new Date(date).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'}):'Time not verified';
type Focus={id:string;projectId:string;milestoneId:string;version:number;milestoneVersion:number};
export function ConstructionPersonalCrewWork({tenantId,canWrite,openJob,focus,onWorkPending}:{tenantId:string;canWrite:boolean;openJob:(project:string,milestone:string)=>void;focus?:Focus;onWorkPending?:(pending:boolean)=>void}){
 const [work,setWork]=useState<Work[]>(),[truncated,setTruncated]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[selected,setSelected]=useState<string>(),[filter,setFilter]=useState('all');
 const running=useRef<AbortController|null>(null),focusVersion=useRef(focus?.version),focusMilestoneVersion=useRef(focus?.milestoneVersion),write=useRef(canWrite);write.current=canWrite;
 const [pending,setPending]=useState<{row:Work;command:Command}>(),[handoffPending,setHandoffPending]=useState(false),[visitPending,setVisitPending]=useState(false),[logisticsPending,setLogisticsPending]=useState(false);
 useEffect(()=>{onWorkPending?.(busy||!!selected||!!pending||handoffPending||visitPending||logisticsPending);},[busy,selected,pending,handoffPending,visitPending,logisticsPending,onWorkPending]);
 useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
 useEffect(()=>()=>running.current?.abort(),[]);
 const path=(r:Work)=>'/projects/'+encodeURIComponent(r.projectId)+'/crew-dispatch/'+encodeURIComponent(r.id);
 async function request<T>(signal:AbortSignal,url:string,body?:object):Promise<T>{
  if(signal.aborted||getActiveTenantId()!==tenantId||body&&!write.current)throw Error('Organization or write access changed. Reopen the crew desk.');
  const response=await fetch(base+url,{signal,method:body?'PATCH':'GET',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{body:JSON.stringify(body)}:{})});
  const result=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the crew desk.');
  if(!response.ok)throw Error(result.error??'The exact crew action was refused.');if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private crew response could not be verified.');return result as T;
 }
 async function load(signal:AbortSignal,version=focusVersion.current,milestoneVersion=focusMilestoneVersion.current){const r=await request<{assignments:Work[];truncated:boolean}>(signal,'/my-crew-work');if(!Array.isArray(r.assignments)||r.assignments.length>200||typeof r.truncated!=='boolean'||r.assignments.some(w=>!w.id||!w.projectId||!w.milestoneId||!Number.isInteger(w.version)||!Number.isInteger(w.milestoneVersion)))throw Error('The current assigned field work could not be verified.');
  const rows=focus?r.assignments.filter(w=>w.id===focus.id&&w.projectId===focus.projectId&&w.milestoneId===focus.milestoneId&&w.version===version&&w.milestoneVersion===milestoneVersion):r.assignments;
  if(focus&&rows.length!==1)throw Error('The exact field-day assignment or milestone changed. Inspect the original job or refresh your field day.');
  setWork(rows);setTruncated(r.truncated);return rows;}
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(running.current)return;const c=new AbortController();running.current=c;setBusy(true);setError('');setNotice('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Assigned work could not be confirmed.');}
  finally{if(running.current===c){running.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function verify(signal:AbortSignal,r:Work,command:Command,failure?:unknown){
  const latest=await load(signal,r.version+1,r.milestoneVersion);
  const exact=latest.find(w=>w.id===r.id&&w.projectId===r.projectId&&w.version===r.version+1&&w.milestoneId===r.milestoneId&&
   (command.action==='acknowledge'?w.status==='acknowledged':w.status==='field_blocked'&&w.fieldBlockCode===command.reasonCode&&w.fieldBlockReason===command.reason));
  if(!exact)throw Error(failure instanceof Error?failure.message:'The exact action could not be confirmed. Current assignments were refreshed.');
  if(focus){focusVersion.current=exact.version;focusMilestoneVersion.current=exact.milestoneVersion;}
  setPending(undefined);setSelected(undefined);setNotice(command.action==='acknowledge'?'Exact appointment acknowledged.':'Actual field blocker recorded; manager follow-up is required.');
 }
 function act(r:Work,command:Command){void run(async signal=>{
  if(!write.current||pending||(command.action==='acknowledge'?!r.canAcknowledge:!r.canReportBlocker))return;
  const current=await load(signal,r.version,r.milestoneVersion),fresh=current.find(w=>w.id===r.id&&w.projectId===r.projectId&&w.milestoneId===r.milestoneId&&w.version===r.version&&w.milestoneVersion===r.milestoneVersion);
  if(!fresh||!write.current||(command.action==='acknowledge'?!fresh.canAcknowledge:!fresh.canReportBlocker))throw Error('The current exact crew action is no longer available. Refresh the assignment before entering new work.');setPending({row:r,command});
  let failure:unknown;try{await request(signal,path(r),command);}catch(e){failure=e;}
  await verify(signal,r,command,failure);
 });}
 function block(e:FormEvent<HTMLFormElement>,r:Work){e.preventDefault();const data=new FormData(e.currentTarget);act(r,{action:'report_blocker',expectedVersion:r.version,expectedMilestoneVersion:r.milestoneVersion,reasonCode:String(data.get('code')),reason:String(data.get('reason')).trim()});}
 const visible=(work??[]).filter(r=>filter==='all'||r.status===filter);
 return <section aria-label="My crew work across jobs" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>My crew work across jobs</h3><p>Your actual assigned visits only. Acknowledge pending visits, report a field blocker or submit a completed-work handoff using the native job controls. An independent manager still reviews completion.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||handoffPending||visitPending||logisticsPending||!!focus&&!!selected} onClick={()=>void run(async signal=>{await load(signal);setSelected(undefined);})}>{focus?'Load exact assigned crew visit':'Refresh my assigned crew work'}</button>
  {!focus&&<><ConstructionMyAssignedFieldWalks tenantId={tenantId} canWrite={canWrite}/><ConstructionMyTurnoverDesk tenantId={tenantId} canWrite={canWrite}/></>}
  {!focus&&<label>Assigned work stage<select style={field} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All current assigned visits</option><option value="scheduled">Awaiting my acknowledgement</option><option value="acknowledged">Acknowledged visits</option><option value="field_blocked">Blocked visits</option></select></label>}
  {truncated&&<p>First 200 assigned visits shown; this is a bounded list.</p>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {pending&&<div><p>Original crew action unconfirmed. Recheck its exact saved appointment; no repeat action will be sent.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(signal=>verify(signal,pending.row,pending.command))}>Recheck original crew action</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>openJob(pending.row.projectId,pending.row.milestoneId)}>Inspect original crew milestone without repeating the action</button></div>}
  {work&&visible.length===0&&<p>No current assigned visits match this stage.</p>}
  {visible.map(r=><article key={r.id+':'+r.version+':'+r.milestoneVersion} style={{display:'grid',gap:space.xs,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{r.projectTitle} / {r.milestoneTitle}</strong><p>{show(r.startsAt)} to {show(r.endsAt)} (device local time)</p>
    <p>{r.crew} / {r.workArea}; {r.status.replaceAll('_',' ')}; milestone {r.milestoneStatus.replaceAll('_',' ')}</p>
    {!!r.resourceAllocations?.length&&<section aria-label="Recorded named resources"><strong>Resources for this visit</strong><ul>{r.resourceAllocations.map(resource=><li key={resource.code}>{resource.code} / {resource.name}: {show(resource.startsAt)} to {show(resource.endsAt)}</li>)}</ul><small>Internal allocation only. Confirm actual condition and handoff separately.</small></section>}{r.resourceAllocationUnverified&&<p>Recorded resource allocation could not be verified. Check with the current manager before using it.</p>}{r.assignmentNote&&<p>Assignment: {r.assignmentNote}</p>}{r.dependencyBlocked&&<p>Recorded prerequisite is not ready; acknowledgement is withheld.</p>}
    {r.resumedSameSlotReason&&<p><strong>Original visit reopened for you:</strong> {r.resumedSameSlotReason}. Confirm the current visit again before continuing.</p>}
    {r.fieldBlockReason&&<p>Field blocker: {blockLabels[r.fieldBlockCode??'']??'Recorded blocker'} - {r.fieldBlockReason}</p>}
    <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||handoffPending||visitPending||logisticsPending||!!focus&&!!selected} onClick={()=>openJob(r.projectId,r.milestoneId)}>Open native crew milestone</button>
    {canWrite&&r.canAcknowledge&&<button type="button" style={buttonStyles.primary} disabled={busy||!!pending||handoffPending||visitPending||logisticsPending} onClick={()=>act(r,{action:'acknowledge',expectedVersion:r.version})}>Acknowledge this exact visit</button>}
    {canWrite&&r.canReportBlocker&&<><button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||handoffPending||visitPending||logisticsPending} onClick={()=>setSelected(v=>v===r.id?undefined:r.id)}>Report an actual field blocker</button>{selected===r.id&&!pending&&<FieldBlockerEntry disabled={busy||!!pending||handoffPending||visitPending||logisticsPending} onSubmit={e=>block(e,r)}/>}</>}
    {['scheduled','acknowledged','field_blocked'].includes(r.status)&&<ConstructionSiteLogistics tenantId={tenantId} projectId={r.projectId} appointmentId={r.id} milestoneId={r.milestoneId} appointmentVersion={r.version} milestoneVersion={r.milestoneVersion} canWrite={canWrite} disabled={busy||!!pending||!!selected||handoffPending||visitPending} onWorkPending={focus?setLogisticsPending:undefined}/>}
    {['acknowledged','field_blocked'].includes(r.status)&&<ConstructionCrewVisitObservation tenantId={tenantId} projectId={r.projectId} appointmentId={r.id} milestoneId={r.milestoneId} appointmentVersion={r.version} milestoneVersion={r.milestoneVersion} canWrite={canWrite} disabled={busy||!!pending||!!selected||handoffPending||logisticsPending} onWorkPending={focus?setVisitPending:undefined}/>}
    {r.canOpenHandoff&&<ConstructionCrewCompletionHandoff tenantId={tenantId} path={base+path(r)+'/completion-handoff'} appointmentId={r.id} appointmentVersion={r.version} milestoneVersion={r.milestoneVersion} milestoneId={r.milestoneId} disabled={busy||!canWrite||!!pending||!!selected||visitPending||logisticsPending} onWorkPending={focus?setHandoffPending:undefined}/>}
  </article>)}
 </section>;
}
