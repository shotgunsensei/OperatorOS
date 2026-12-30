'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/blocker-work';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
type Action='assign'|'acknowledge'|'submit'|'return'|'withdraw'|'resolve'|'escalate'|'handoff'|'clear-escalation'|'reschedule';
type EscalationReason='deadline-risk'|'cross-team-dependency'|'owner-unavailable';
type EscalationResolution='dependency-resolved'|'deadline-plan-confirmed'|'staff-available-again';
const resolutionFor:Record<EscalationReason,EscalationResolution>={'cross-team-dependency':'dependency-resolved','deadline-risk':'deadline-plan-confirmed','owner-unavailable':'staff-available-again'};
const resolutionText:Record<EscalationResolution,string>={'dependency-resolved':'Cross-team dependency independently resolved','deadline-plan-confirmed':'Revised deadline plan independently confirmed','staff-available-again':'Staff availability independently confirmed'};
const dueReasons={'service-preparation-plan-changed':'Preparation plan changed','staff-availability-changed':'Staff availability changed','dependency-timing-changed':'Dependency timing changed'} as const;
type DueReason=keyof typeof dueReasons;
type HandoffReason=EscalationReason|'coordinator-rebalance';
const reasons:Record<HandoffReason,string>={'deadline-risk':'Deadline at risk','cross-team-dependency':'Cross-team dependency','owner-unavailable':'Owner unavailable','coordinator-rebalance':'Coordinator workload rebalance'};
type Task={id:string;version:number;status:string;ownerUserId:string;sourceCurrent:boolean;canWork:boolean;canReview:boolean;ownerName?:string|null;ownerCurrent?:boolean;escalation?:{reason:EscalationReason;recordedAt:string};lastEscalationResolution?:{reason:EscalationReason;resolution:EscalationResolution;recordedAt:string};handoff?:{priorTaskId:string;reason:HandoffReason;recordedAt:string}};
type View={tenantId:string;blockerId:string;serviceId:string;serviceVersion:number;blockerVersion:number;blockerStatus:string;manager:boolean;task:Task|null};
type Owner={id:string;membershipId:string;name:string};
type Command={action:Action;serviceId:string;serviceVersion:number;blockerVersion:number;requestId:string;confirmed:true;taskId?:string;taskVersion?:number;ownerUserId?:string;ownerMembershipId?:string;reason?:HandoffReason;escalatedAt?:string;resolution?:EscalationResolution;expectedStatus?:'assigned'|'acknowledged';previousDue?:string;due?:string;revisionReason?:DueReason};
type Receipt={id:string;blockerId:string;serviceId:string;serviceVersion:number;blockerVersion:number;requestId:string;taskId:string;taskVersion:number;action:Action;taskStatus:string;nativeBlockerVersion:number;recordedAt:string;reason?:HandoffReason;escalatedAt?:string;resolution?:EscalationResolution;priorTaskId?:string;priorTaskVersion?:number;replacementOwnerUserId?:string;due?:string;previousDue?:string;revisionReason?:DueReason};
type Handoff={id:string;serviceId:string;serviceVersion:number;blockerVersion:number;coordinatorUserId:string;priorTaskId:string;priorTaskVersion:number;taskId:string;taskVersion:number;replacementOwnerUserId:string;reason:HandoffReason;due:string;recordedAt:string};
const labels:Record<Action,string>={assign:'Assign exact blocker',acknowledge:'Acknowledge assigned work',submit:'Report operational work complete',return:'Return for more internal work',withdraw:'Withdraw assignment',resolve:'Independently review and resolve native blocker',escalate:'Escalate blocker internally',handoff:'Review exact staff handoff','clear-escalation':'Review and clear exact internal escalation',reschedule:'Review exact blocker due-date change'};
const expectedStatus:Record<Action,string>={assign:'assigned',acknowledge:'acknowledged',submit:'submitted',return:'acknowledged',withdraw:'withdrawn',resolve:'resolved',escalate:'',handoff:'assigned','clear-escalation':'',reschedule:'assigned'};
const active=(task:Task|null|undefined)=>!!task&&['assigned','acknowledged','submitted'].includes(task.status);
const buttonStyle={minHeight:44,width:'100%',whiteSpace:'normal' as const};
async function api(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const response=await fetch(base+path,{method:body?'POST':'GET',signal,credentials:'same-origin',redirect:'error',cache:'no-store',
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenant)throw Error();
 return await response.json() as unknown;
}
export default function ChurchBlockerWork({service,blocker,canManage,disabled,onResolved,onChanged}:{service:Row;blocker:Row;canManage:boolean;disabled:boolean;onResolved:(receiptId:string)=>void;onChanged?:()=>void}){
 const {user,captureIdentity}=useAuth();
 const tenant=service.tenantId,scope=JSON.stringify([tenant,service.id,service.version,blocker.id,blocker.version,user?.id]);
 const latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [email,setEmail]=useState(''),[owner,setOwner]=useState<Owner|null>(null),[review,setReview]=useState<Command|null>(null),[checked,setChecked]=useState(false),[sent,setSent]=useState(false);
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const [newDue,setNewDue]=useState(''),[dueReason,setDueReason]=useState<DueReason|''>('');
 const [reason,setReason]=useState<HandoffReason|''>(''),[history,setHistory]=useState<Handoff[]|null>(null),[truncated,setTruncated]=useState(false);
 const source={serviceId:service.id,serviceVersion:service.version,blockerVersion:blocker.version};
 const path='/'+blocker.id,query='?'+new URLSearchParams({serviceId:source.serviceId,serviceVersion:String(source.serviceVersion),blockerVersion:String(source.blockerVersion)});
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setView(null);setOwner(null);setEmail('');setReview(null);setChecked(false);setSent(false);setReceipt(null);setReason('');setHistory(null);setMessage('');setBusy(false);};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);
  document.addEventListener('visibilitychange',hidden);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[scope,user]);
 async function guarded(work:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&latest.current===scope&&!c.signal.aborted&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  running.current=c;setBusy(true);setMessage('');
  try{await work(c.signal,current);}catch{if(current())setMessage('Exact current evidence could not be verified. Reload or check the original receipt before another action.');}
  finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 async function read(signal:AbortSignal,current:()=>boolean){
  if(current())setView(null);
  const value=await api(tenant,path+query,signal) as View;
  if(value.tenantId!==tenant||value.blockerId!==blocker.id||value.serviceId!==service.id||value.serviceVersion!==service.version||value.blockerVersion!==blocker.version||
    value.blockerStatus!==blocker.status||value.manager!==canManage||(value.task&&(!uuid(value.task.id)||!uuid(value.task.ownerUserId)||
      !['assigned','acknowledged','submitted','resolved'].includes(value.task.status)||!Number.isInteger(value.task.version)||
      typeof value.task.sourceCurrent!=='boolean'||typeof value.task.canWork!=='boolean'||typeof value.task.canReview!=='boolean'||(canManage&&(typeof value.task.ownerCurrent!=='boolean'||(value.task.ownerName!==null&&typeof value.task.ownerName!=='string'))))))throw Error();
  if(current())setView(value);
 }
 function prepare(action:Action){
  if(!view||busy||review)return;
  const common={...source,requestId:crypto.randomUUID(),confirmed:true as const,action};
  if(action==='assign'){if(!owner||active(view.task)||!canManage)return;setReview({...common,ownerUserId:owner.id,ownerMembershipId:owner.membershipId});}
  else{if(!active(view.task))return;const task=view.task!,exact={...common,taskId:task.id,taskVersion:task.version};
   if(action==='reschedule'){if(!canManage||!task.sourceCurrent||!task.ownerCurrent||task.ownerUserId===user?.id||!['assigned','acknowledged'].includes(task.status)||!dueReason||!newDue||newDue===blocker.data.due||newDue>String(service.data.date))return;setReview({...exact,expectedStatus:task.status as 'assigned'|'acknowledged',previousDue:String(blocker.data.due),due:newDue,revisionReason:dueReason});}
   else if(action==='clear-escalation'){if(!canManage||!task.sourceCurrent||!task.ownerCurrent||task.ownerUserId===user?.id||!task.escalation||!['assigned','acknowledged'].includes(task.status))return;
    const esc=task.escalation;setReview({...exact,expectedStatus:task.status as 'assigned'|'acknowledged',reason:esc.reason,escalatedAt:esc.recordedAt,resolution:resolutionFor[esc.reason]});
   }else if(action==='escalate'||action==='handoff'){if(!reason||!['assigned','acknowledged'].includes(task.status))return;const expectedStatus=task.status as 'assigned'|'acknowledged';if(action==='escalate'){if(!task.canWork||task.escalation||reason==='coordinator-rebalance')return;setReview({...exact,reason,expectedStatus});}else{if(!canManage||!owner||owner.id===task.ownerUserId)return;setReview({...exact,reason,expectedStatus,ownerUserId:owner.id,ownerMembershipId:owner.membershipId});}}else setReview(exact);}
  setChecked(false);setSent(false);setReceipt(null);
 }
 function perform(write:boolean){
  if(!review||busy||(write&&(!checked||sent)))return;
  const command=review;
  void guarded(async(signal,current)=>{
   if(write){setSent(true);try{await api(tenant,path,signal,command);}catch{/* verify the original durable receipt by read only */}}
   const {receipt:r}=await api(tenant,path+'/receipt/'+command.requestId,signal) as {receipt:Receipt};
   if(!r||!uuid(r.id)||!uuid(r.taskId)||r.blockerId!==blocker.id||r.serviceId!==service.id||r.serviceVersion!==service.version||r.blockerVersion!==blocker.version||
     r.requestId!==command.requestId||r.action!==command.action||r.taskStatus!==((command.action==='escalate'||command.action==='clear-escalation')?command.expectedStatus:expectedStatus[command.action])||
     r.nativeBlockerVersion!==blocker.version+(command.action==='resolve'||command.action==='reschedule'?1:0)||
     (command.action==='assign'?r.taskVersion!==1:command.action==='handoff'?r.taskVersion!==1||r.priorTaskId!==command.taskId||r.priorTaskVersion!==command.taskVersion!+1||r.replacementOwnerUserId!==command.ownerUserId||r.reason!==command.reason||r.due!==blocker.data.due:r.taskId!==command.taskId||r.taskVersion!==command.taskVersion!+1)||(command.action==='escalate'||command.action==='clear-escalation')&&(r.reason!==command.reason||r.due!==blocker.data.due)||command.action==='clear-escalation'&&(r.escalatedAt!==command.escalatedAt||r.resolution!==command.resolution)||command.action==='reschedule'&&(r.previousDue!==command.previousDue||r.due!==command.due||r.revisionReason!==command.revisionReason))throw Error();
   if(!current())return;
   setReview(null);setReceipt(r);setChecked(false);setSent(false);setOwner(null);setEmail('');setReason('');
   setMessage(command.action==='resolve'?'Exact native blocker resolved. Service readiness still requires its normal review.':
     command.action==='submit'?'Work submitted. Blocker remains open until separate manager resolution.':command.action==='escalate'?'Internal escalation recorded. The blocker remains open; no notification was sent.':command.action==='clear-escalation'?'Exact escalation cleared. Original owner resumes work; the native blocker remains open.':command.action==='handoff'?'Exact work handed off. The replacement must acknowledge; original blocker and due date remain unchanged.':'Exact internal work action recorded.');
   if(command.action==='resolve'){onResolved(r.id);return;}
   if(command.action==='reschedule'){setView(null);setNewDue('');setDueReason('');setMessage('Exact blocker due date revised. Original owner must acknowledge the new schedule; existing escalation and open status remain. Refresh current records.');onChanged?.();return;}
   try{await read(signal,current);}catch{if(current())setMessage('Original work action recorded. Reload current blocker work before another action.');}
  });
 }
 if(!user||!uuid(tenant)||!uuid(service.id)||!uuid(blocker.id))return null;
 const task=view?.task;
 return <section aria-label="Assigned operational blocker work" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',border:'1px solid currentColor',borderRadius:8,padding:12}}>
  <h5>Assigned operational blocker work</h5>
  <p>Named internal staff do the work; a different manager reviews and resolves the native blocker. Submission alone does not clear service readiness, safety or safeguarding.</p>
  <button type="button" style={buttonStyle} disabled={disabled||busy||!!review} onClick={()=>void guarded(read)}>Load exact blocker work</button>
  {message&&<p role="status">{message}</p>}{receipt&&<p>Receipt: {receipt.id}</p>}
  {view&&task&&canManage&&<p>{task.ownerCurrent?'Verified assigned staff: '+task.ownerName:'Assigned account is no longer verified. Review a handoff or withdrawal.'}</p>}
  {view&&task&&<p>Current task: {task.status==='submitted'?'Work submitted; blocker remains open':task.status}. {!task.sourceCurrent&&active(task)?'Source changed; withdraw this assignment before reviewing a replacement.':''}</p>}
  {view&&canManage&&(!active(task)||task?.sourceCurrent&&['assigned','acknowledged'].includes(task.status))&&service.status==='planned'&&blocker.status==='open'&&!review&&<>
   <label>Exact internal staff account email<input type="email" autoComplete="off" value={email} maxLength={254} style={{width:'100%',minWidth:0,boxSizing:'border-box'}} onChange={e=>{setEmail(e.target.value);setOwner(null);}}/></label>
   <button type="button" style={buttonStyle} disabled={disabled||busy||!email.trim()} onClick={()=>void guarded(async(signal,current)=>{
    const verified=await api(tenant,'/owner-lookup',signal,{email:email.trim()}) as Owner;
    if(!uuid(verified.id)||!uuid(verified.membershipId)||typeof verified.name!=='string'||verified.id===user.id)throw Error();
    if(current())setOwner(verified);
   })}>Verify staff account</button>
   {owner&&<p>Verified internal account: {owner.name}</p>}
   {owner&&!active(task)&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('assign')}>{labels.assign}</button>}
   {owner&&task?.sourceCurrent&&['assigned','acknowledged'].includes(task.status)&&<><label>Recorded handoff reason<select style={buttonStyle} value={reason} onChange={e=>setReason(e.target.value as HandoffReason|'')}><option value="">Select operational reason</option>{Object.entries(reasons).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><button type="button" style={buttonStyle} disabled={disabled||busy||!reason||owner.id===task.ownerUserId} onClick={()=>prepare('handoff')}>Review exact staff handoff</button></>}
  </>}
  {task?.escalation&&<p role="status">Internal escalation: {reasons[task.escalation.reason]} · {task.escalation.recordedAt}. Native blocker remains open until separate review.</p>}
  {task?.lastEscalationResolution&&<p>{resolutionText[task.lastEscalationResolution.resolution]} at {task.lastEscalationResolution.recordedAt}. This does not resolve the native blocker.</p>}
  {task?.escalation?.reason==='cross-team-dependency'&&task.canWork&&task.status==='acknowledged'&&<p>Awaiting independent coordinator confirmation of this cross-team dependency before submitting work.</p>}
  {task?.handoff&&<p>Handed off from prior task {task.handoff.priorTaskId} · {reasons[task.handoff.reason]} · {task.handoff.recordedAt}.</p>}
  {view&&canManage&&<details><summary>Prior coordinator handoffs</summary><button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>void guarded(async(signal,current)=>{const v=await api(tenant,path+'/handoffs',signal) as {blockerId:string;history:Handoff[];truncated:boolean};if(v.blockerId!==blocker.id||!Array.isArray(v.history)||v.history.some(h=>!uuid(h.id)||h.serviceId!==service.id||!uuid(h.coordinatorUserId)||!Number.isSafeInteger(h.serviceVersion)||!Number.isSafeInteger(h.blockerVersion)||!uuid(h.priorTaskId)||!uuid(h.taskId)||!uuid(h.replacementOwnerUserId)||!Object.hasOwn(reasons,h.reason)))throw Error();if(current()){setHistory(v.history);setTruncated(v.truncated);}})}>Load handoff sign-off history</button>{history?.length===0&&<p>No handoff recorded.</p>}{history&&history.length>0&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>{if(getActiveTenantId()!==tenant)return;const file=new Blob([JSON.stringify({blockerId:blocker.id,serviceId:service.id,history,truncated},null,2)],{type:'application/json'}),url=URL.createObjectURL(file);try{const a=document.createElement('a');a.href=url;a.download='blocker-handoff-history.json';a.click();}finally{URL.revokeObjectURL(url);}}}>Download loaded handoff sign-offs</button>}{truncated&&<p>Showing 20 newest handoffs.</p>}{history?.map(h=><article key={h.id}><p>{reasons[h.reason]} · due {h.due} · {h.recordedAt}</p><small>Receipt {h.id}; coordinator account {h.coordinatorUserId}; prior task {h.priorTaskId} v{h.priorTaskVersion}, replacement {h.taskId} v{h.taskVersion}.</small></article>)}</details>}
  {task&&!review&&canManage&&task.sourceCurrent&&task.ownerCurrent&&task.ownerUserId!==user.id&&['assigned','acknowledged'].includes(task.status)&&<details><summary>Revise assigned blocker due date</summary><p>Current due: {String(blocker.data.due)}. Keep the same owner and any unresolved escalation. The new date must be on or before the service date; the owner must acknowledge again.</p>
    <label>Revised blocker due date<input type="date" max={String(service.data.date)} value={newDue} disabled={disabled||busy} onChange={e=>setNewDue(e.target.value)}/></label>
    <label>Due-date change reason<select value={dueReason} disabled={disabled||busy} onChange={e=>setDueReason(e.target.value as DueReason|'')}><option value="">Choose reason</option>{Object.entries(dueReasons).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <button type="button" style={buttonStyle} disabled={disabled||busy||!dueReason||!newDue||newDue===blocker.data.due||newDue>String(service.data.date)} onClick={()=>prepare('reschedule')}>Review exact blocker due-date change</button></details>}
  {task&&!review&&active(task)&&<>
   {task.canWork&&!task.escalation&&['assigned','acknowledged'].includes(task.status)&&<><label>Escalation reason<select style={buttonStyle} value={reason} onChange={e=>setReason(e.target.value as EscalationReason|'')}><option value="">Select operational reason</option>{Object.entries(reasons).filter(([k])=>k!=='coordinator-rebalance').map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><button style={buttonStyle} type="button" disabled={disabled||busy||!reason||reason==='coordinator-rebalance'} onClick={()=>prepare('escalate')}>Review internal escalation</button></>}

   {task.canWork&&task.status==='assigned'&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('acknowledge')}>{labels.acknowledge}</button>}
   {canManage&&task.sourceCurrent&&task.ownerCurrent&&task.ownerUserId!==user.id&&task.escalation&&['assigned','acknowledged'].includes(task.status)&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('clear-escalation')}>{labels['clear-escalation']}</button>}
   {task.canWork&&task.status==='acknowledged'&&task.escalation?.reason!=='cross-team-dependency'&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('submit')}>{labels.submit}</button>}
   {task.canReview&&<><button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('resolve')}>{labels.resolve}</button>
    <button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('return')}>{labels.return}</button></>}
   {canManage&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('withdraw')}>{labels.withdraw}</button>}
  </>}
  {review&&<div style={{display:'grid',gap:8}}><strong>{labels[review.action]}</strong>{review.action==='reschedule'&&<p>Change {review.previousDue} to {review.due} for the same assigned staff member. The task becomes assigned pending fresh acknowledgment. No escalation or blocker is cleared.</p>}{review.action==='clear-escalation'&&<p>{resolutionText[review.resolution!]} for the escalation recorded at {review.escalatedAt}. Confirm only after independently verifying the actual internal dependency, deadline plan or staff availability. Current owner and due date remain unchanged; the native blocker still requires separate submitted work and independent resolution.</p>}{(review.action==='handoff'||review.action==='escalate')&&<p>{reasons[review.reason!]} · due {String(blocker.data.due)}. {review.action==='handoff'?'The old assignment ends and this exact new account must acknowledge from the beginning.':'Keep this work open for coordinator review.'} No external notice or native blocker clearance.</p>}
   {!sent&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact service, blocker and action.</label>
    <button type="button" style={buttonStyle} disabled={!checked||busy||disabled} onClick={()=>perform(true)}>Confirm operational action</button></>}
   {sent&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>perform(false)}>Check original work receipt</button>}
   <button type="button" style={buttonStyle} disabled={busy} onClick={()=>{setReview(null);setChecked(false);setSent(false);setView(null);}}>Close review</button>
  </div>}
 </section>;
}
