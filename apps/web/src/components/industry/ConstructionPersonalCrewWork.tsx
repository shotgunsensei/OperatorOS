'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionCrewCompletionHandoff} from './ConstructionCrewCompletionHandoff';
type Work={id:string;projectId:string;projectTitle:string;milestoneId:string;milestoneTitle:string;milestoneVersion:number;milestoneStatus:string;version:number;status:string;startsAt:string|null;endsAt:string|null;assignmentNote:string;workArea:string;crew:string;canAcknowledge:boolean;dependencyBlocked:boolean;canReportBlocker:boolean;canOpenHandoff:boolean;fieldBlockCode:string|null;fieldBlockReason:string|null};
type Command={action:'acknowledge';expectedVersion:number}|{action:'report_blocker';expectedVersion:number;expectedMilestoneVersion:number;reasonCode:string;reason:string};
const base='/api/modules/permit-warranty';
const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
const blockLabels:Record<string,string>={access_unavailable:'Access unavailable',materials_required:'Materials required',unsafe_to_continue:'Unsafe to continue',prior_work_incomplete:'Prior work incomplete'};
const show=(date:string|null)=>date?new Date(date).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'}):'Time not verified';
export function ConstructionPersonalCrewWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(project:string,milestone:string)=>void}){
 const [work,setWork]=useState<Work[]>(),[truncated,setTruncated]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[selected,setSelected]=useState<string>(),[filter,setFilter]=useState('all');
 const running=useRef<AbortController|null>(null);
 useEffect(()=>()=>running.current?.abort(),[]);
 const path=(r:Work)=>'/projects/'+encodeURIComponent(r.projectId)+'/crew-dispatch/'+encodeURIComponent(r.id);
 async function request<T>(signal:AbortSignal,url:string,body?:object):Promise<T>{
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the crew desk.');
  const response=await fetch(base+url,{signal,method:body?'PATCH':'GET',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{body:JSON.stringify(body)}:{})});
  const result=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the crew desk.');
  if(!response.ok)throw Error(result.error??'The exact crew action was refused.');return result as T;
 }
 async function load(signal:AbortSignal){const r=await request<{assignments:Work[];truncated:boolean}>(signal,'/my-crew-work');if(!Array.isArray(r.assignments)||r.assignments.some(w=>!w.id||!w.projectId||!w.milestoneId||!Number.isInteger(w.version)||!Number.isInteger(w.milestoneVersion)))throw Error('The current assigned field work could not be verified.');setWork(r.assignments);setTruncated(r.truncated);return r.assignments;}
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(running.current)return;const c=new AbortController();running.current=c;setBusy(true);setError('');setNotice('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Assigned work could not be confirmed.');}
  finally{if(running.current===c){running.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function act(r:Work,command:Command){void run(async signal=>{
  if(!canWrite||(command.action==='acknowledge'?!r.canAcknowledge:!r.canReportBlocker))return;
  let failure:unknown;try{await request(signal,path(r),command);}catch(e){failure=e;}
  const latest=await load(signal);
  const exact=latest.find(w=>w.id===r.id&&w.projectId===r.projectId&&w.version===r.version+1&&w.milestoneId===r.milestoneId&&
   (command.action==='acknowledge'?w.status==='acknowledged':w.status==='field_blocked'&&w.fieldBlockCode===command.reasonCode&&w.fieldBlockReason===command.reason));
  if(!exact)throw Error(failure instanceof Error?failure.message:'The exact action could not be confirmed. Current assignments were refreshed.');
  setSelected(undefined);setNotice(command.action==='acknowledge'?'Exact appointment acknowledged.':'Actual field blocker recorded; manager follow-up is required.');
 });}
 function block(e:FormEvent<HTMLFormElement>,r:Work){e.preventDefault();const data=new FormData(e.currentTarget);act(r,{action:'report_blocker',expectedVersion:r.version,expectedMilestoneVersion:r.milestoneVersion,reasonCode:String(data.get('code')),reason:String(data.get('reason')).trim()});}
 const visible=(work??[]).filter(r=>filter==='all'||r.status===filter);
 return <section aria-label="My crew work across jobs" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>My crew work across jobs</h3><p>Your actual assigned visits only. Acknowledge pending visits, report a field blocker or submit a completed-work handoff using the native job controls. An independent manager still reviews completion.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(async signal=>{await load(signal);setSelected(undefined);})}>Refresh my assigned crew work</button>
  <label>Assigned work stage<select style={field} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All current assigned visits</option><option value="scheduled">Awaiting my acknowledgement</option><option value="acknowledged">Acknowledged visits</option><option value="field_blocked">Blocked visits</option></select></label>
  {truncated&&<p>First 200 assigned visits shown; this is a bounded list.</p>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {work&&visible.length===0&&<p>No current assigned visits match this stage.</p>}
  {visible.map(r=><article key={r.id+':'+r.version+':'+r.milestoneVersion} style={{display:'grid',gap:space.xs,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{r.projectTitle} / {r.milestoneTitle}</strong><p>{show(r.startsAt)} to {show(r.endsAt)} (device local time)</p>
    <p>{r.crew} / {r.workArea}; {r.status.replaceAll('_',' ')}; milestone {r.milestoneStatus.replaceAll('_',' ')}</p>
    {r.assignmentNote&&<p>Assignment: {r.assignmentNote}</p>}{r.dependencyBlocked&&<p>Recorded prerequisite is not ready; acknowledgement is withheld.</p>}
    {r.fieldBlockReason&&<p>Field blocker: {blockLabels[r.fieldBlockCode??'']??'Recorded blocker'} - {r.fieldBlockReason}</p>}
    <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>openJob(r.projectId,r.milestoneId)}>Open native crew milestone</button>
    {canWrite&&r.canAcknowledge&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>act(r,{action:'acknowledge',expectedVersion:r.version})}>Acknowledge this exact visit</button>}
    {canWrite&&r.canReportBlocker&&<><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setSelected(v=>v===r.id?undefined:r.id)}>Report an actual field blocker</button>{selected===r.id&&<form onSubmit={e=>block(e,r)} style={{display:'grid',gap:space.xs}}>
      <label>Field blocker reason<select name="code" required style={field}><option value="">Choose actual reason</option>{Object.entries(blockLabels).map(([code,label])=><option key={code} value={code}>{label}</option>)}</select></label><label>Actual field observation<textarea name="reason" minLength={6} maxLength={300} required style={field}/></label><button type="submit" style={buttonStyles.primary} disabled={busy}>Save actual field blocker</button></form>}</>}
    {r.canOpenHandoff&&<ConstructionCrewCompletionHandoff tenantId={tenantId} path={base+path(r)+'/completion-handoff'} appointmentId={r.id} appointmentVersion={r.version} milestoneVersion={r.milestoneVersion} milestoneId={r.milestoneId} disabled={busy||!canWrite}/>}
  </article>)}
 </section>;
}
