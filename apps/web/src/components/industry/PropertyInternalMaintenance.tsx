'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';

const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
type Action='bind'|'acknowledge'|'submit'|'return'|'withdraw'|'accept'|'reschedule'|'release'|'checkpoint'|'direction';
type CheckpointState='work_started'|'parts_needed'|'site_access_blocked'|'verification_pending';
const checkpointLabels:Record<CheckpointState,string>={work_started:'Work started',parts_needed:'Parts needed',site_access_blocked:'Site access blocked',verification_pending:'Verification pending'};
type Task={id:string;version:number;status:string;ownerUserId:string;sourceCurrent:boolean;canAcknowledge:boolean;canSubmit:boolean;canReview:boolean;canWithdraw:boolean;canRelease?:true;acceptance:{receiptId:string;recordedAt:string}|null;ownerName?:string|null;ownerCurrent?:boolean};
type View={tenantId:string;workId:string;unitId:string;unitVersion:number;workVersion:number;workStatus:string;manager:boolean;canBind:boolean;task:Task|null;staffRelease?:{receiptId:string;reason:string;recordedAt:string};checkpoint?:{receiptId:string;state:CheckpointState;note:string;recordedAt:string};direction?:{receiptId:string;note:string;recordedAt:string};canDirect?:true};
type Owner={id:string;membershipId:string;name:string};
type Command={action:Action;unitId:string;unitVersion:number;workVersion:number;requestId:string;confirmed:true;taskId?:string;taskVersion?:number;ownerUserId?:string;ownerMembershipId?:string;internalStaffOnlyConfirmed?:true;resolution?:string;previousScheduledDate?:string;newScheduledDate?:string;releaseReason?:string;checkpointState?:CheckpointState;checkpointNote?:string;checkpointReceiptId?:string;directionNote?:string};
type Receipt={id:string;workId:string;unitId:string;unitVersion:number;workVersion:number;requestId:string;taskId:string;taskVersion:number;action:Action;taskStatus:string;nativeWorkVersion:number;nativeStatus:string;recordedAt:string;previousScheduledDate?:string;newScheduledDate?:string;releaseReason?:string;checkpointState?:CheckpointState;checkpointNote?:string;checkpointReceiptId?:string;directionNote?:string};
const labels:Record<Action,string>={bind:'Bind exact internal staff',acknowledge:'Acknowledge scheduled work',submit:'Submit operational completion',return:'Return for additional internal work',withdraw:'Withdraw assignment without acceptance',accept:'Independently accept exact native work',reschedule:'Change internal work date',release:'Return my incomplete assignment for reassignment',checkpoint:'Review work checkpoint',direction:'Review internal response to checkpoint'};
const expectedStatus:Record<Action,string>={bind:'bound',acknowledge:'acknowledged',submit:'submitted',return:'bound',withdraw:'withdrawn',accept:'accepted',reschedule:'bound',release:'withdrawn',checkpoint:'acknowledged',direction:'acknowledged'};
const expectedNative:Record<Action,string>={bind:'scheduled',acknowledge:'scheduled',submit:'awaiting_acceptance',return:'scheduled',withdraw:'scheduled',accept:'accepted',reschedule:'scheduled',release:'scheduled',checkpoint:'scheduled',direction:'scheduled'};
const active=(task:Task|null|undefined)=>!!task&&['bound','acknowledged','submitted'].includes(task.status);
const buttonStyle={minHeight:44,width:'100%',whiteSpace:'normal' as const};
async function api(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const response=await fetch(base+path,{method:body?'POST':'GET',signal,credentials:'same-origin',redirect:'error',cache:'no-store',
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenant)throw Error();
 return await response.json() as unknown;
}
export default function PropertyInternalMaintenance({unit,work,canManage,disabled,onChanged}:{unit:Row;work:Row;canManage:boolean;disabled:boolean;onChanged:(receiptId:string)=>void}){
 const {user,captureIdentity}=useAuth();
 const tenant=unit.tenantId,scope=JSON.stringify([tenant,unit.id,unit.version,work.id,work.version,user?.id]);
 const latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [email,setEmail]=useState(''),[owner,setOwner]=useState<Owner|null>(null),[review,setReview]=useState<Command|null>(null),[checked,setChecked]=useState(false),[sent,setSent]=useState(false);
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const [resolution,setResolution]=useState(''),[newDate,setNewDate]=useState(''),[releaseReason,setReleaseReason]=useState('');
 const [checkpointState,setCheckpointState]=useState<CheckpointState>('work_started'),[checkpointNote,setCheckpointNote]=useState(''),[directionNote,setDirectionNote]=useState('');
 const source={unitId:unit.id,unitVersion:unit.version,workVersion:work.version};
 const path='/'+work.id,query='?'+new URLSearchParams({unitId:source.unitId,unitVersion:String(source.unitVersion),workVersion:String(source.workVersion)});
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setView(null);setOwner(null);setEmail('');setResolution('');setNewDate('');setReleaseReason('');setCheckpointState('work_started');setCheckpointNote('');setDirectionNote('');setReview(null);setChecked(false);setSent(false);setReceipt(null);setMessage('');setBusy(false);};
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
  if(value.tenantId!==tenant||value.workId!==work.id||value.unitId!==unit.id||value.unitVersion!==unit.version||value.workVersion!==work.version||
    value.workStatus!==work.status||value.manager!==canManage||typeof value.canBind!=='boolean'||(value.staffRelease&&(!canManage||!uuid(value.staffRelease.receiptId)||typeof value.staffRelease.reason!=='string'||!Number.isFinite(Date.parse(value.staffRelease.recordedAt))))||(value.checkpoint&&(!uuid(value.checkpoint.receiptId)||!Object.prototype.hasOwnProperty.call(checkpointLabels,value.checkpoint.state)||typeof value.checkpoint.note!=='string'||!Number.isFinite(Date.parse(value.checkpoint.recordedAt))))||(value.direction&&(!value.checkpoint||!uuid(value.direction.receiptId)||typeof value.direction.note!=='string'||!Number.isFinite(Date.parse(value.direction.recordedAt))))||(value.canDirect!==undefined&&(value.canDirect!==true||!canManage||!value.checkpoint||!!value.direction))||(value.task&&(!uuid(value.task.id)||!uuid(value.task.ownerUserId)||
      !['bound','acknowledged','submitted','accepted'].includes(value.task.status)||!Number.isInteger(value.task.version)||
      typeof value.task.sourceCurrent!=='boolean'||typeof value.task.canAcknowledge!=='boolean'||typeof value.task.canSubmit!=='boolean'||typeof value.task.canWithdraw!=='boolean'||typeof value.task.canReview!=='boolean'||(value.task.acceptance!==null&&(!uuid(value.task.acceptance?.receiptId)||!Number.isFinite(Date.parse(value.task.acceptance?.recordedAt))))||(canManage&&(typeof value.task.ownerCurrent!=='boolean'||(value.task.ownerName!==null&&typeof value.task.ownerName!=='string'))))))throw Error();
  if(current())setView(value);
 }
 function prepare(action:Action){
  if(!view||busy||review)return;
  const common={...source,requestId:crypto.randomUUID(),confirmed:true as const,action};
  if(action==='bind'){if(!owner||active(view.task)||!view.canBind||!canManage)return;setReview({...common,ownerUserId:owner.id,ownerMembershipId:owner.membershipId,internalStaffOnlyConfirmed:true});}
  else{if(!active(view.task))return;setReview({...common,taskId:view.task!.id,taskVersion:view.task!.version,...(action==='submit'?{resolution:resolution.trim()}:{}),...(action==='reschedule'?{previousScheduledDate:String(work.data.scheduledDate),newScheduledDate:newDate}:{}),...(action==='release'?{releaseReason:releaseReason.trim()}:{}),...(action==='checkpoint'?{checkpointState,checkpointNote:checkpointNote.trim()}:{}),...(action==='direction'?{checkpointReceiptId:view.checkpoint?.receiptId,directionNote:directionNote.trim()}:{})});}
  setChecked(false);setSent(false);setReceipt(null);
 }
 function perform(write:boolean){
  if(!review||busy||(write&&(!checked||sent)))return;
  const command=review;
  void guarded(async(signal,current)=>{
   if(write){setSent(true);try{await api(tenant,path,signal,command);}catch{/* verify the original durable receipt by read only */}}
   const {receipt:r}=await api(tenant,path+'/receipt/'+command.requestId,signal) as {receipt:Receipt};
   if(!r||!uuid(r.id)||!uuid(r.taskId)||r.workId!==work.id||r.unitId!==unit.id||r.unitVersion!==unit.version||r.workVersion!==work.version||
     r.requestId!==command.requestId||r.action!==command.action||r.taskStatus!==expectedStatus[command.action]||
     r.nativeStatus!==expectedNative[command.action]||r.nativeWorkVersion!==work.version+(['bind','submit','return','accept','reschedule'].includes(command.action)||command.action==='withdraw'&&work.status==='awaiting_acceptance'?1:0)||
     (command.action==='reschedule'&&(r.previousScheduledDate!==command.previousScheduledDate||r.newScheduledDate!==command.newScheduledDate))||
     (command.action==='release'&&r.releaseReason!==command.releaseReason)||(command.action==='checkpoint'&&(r.checkpointState!==command.checkpointState||r.checkpointNote!==command.checkpointNote))||
     (command.action==='direction'&&(r.checkpointReceiptId!==command.checkpointReceiptId||r.directionNote!==command.directionNote))||(command.action==='bind'?r.taskVersion!==1:r.taskId!==command.taskId||r.taskVersion!==command.taskVersion!+1))throw Error();
   if(!current())return;
   setReview(null);setReceipt(r);setChecked(false);setSent(false);setOwner(null);setEmail('');setResolution('');setNewDate('');setReleaseReason('');setCheckpointState('work_started');setCheckpointNote('');setDirectionNote('');
   setMessage(command.action==='accept'?'Exact native order accepted by a different manager. Nothing was dispatched or sent.':
     command.action==='submit'?'Exact operational completion submitted; manager acceptance is still required.':command.action==='reschedule'?'Native work date changed; assigned staff must acknowledge again. Nothing was sent.':command.action==='direction'?'Internal response recorded for the current assigned staff. No external notice or schedule change.':command.action==='checkpoint'?'Work checkpoint recorded on this exact schedule. No completion or schedule change.':command.action==='release'?'Incomplete assignment returned to the manager reassignment queue. No completion, schedule change or notice.':'Exact internal work action recorded.');
   if(r.nativeWorkVersion!==work.version){onChanged(r.id);return;}
   try{await read(signal,current);}catch{if(current())setMessage('Original internal action recorded. Reload current work order before another action.');}
  });
 }
 if(!user||!uuid(tenant)||!uuid(unit.id)||!uuid(work.id))return null;
 const task=view?.task;
 return <section aria-label="Verified internal staff work" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',border:'1px solid currentColor',borderRadius:8,padding:12}}>
  <h5>Verified internal staff work</h5>
  <p>For an already scheduled internal-only work order, verify one existing staff account, record their acknowledgment and operational completion, then a different manager reviews the same native order. No vendor assignment, resident access, dispatch or notice. Withdraw the binding to restore ordinary reassignment; a pending submission is returned without acceptance.</p>
  <button type="button" style={buttonStyle} disabled={disabled||busy||!!review} onClick={()=>void guarded(read)}>Load exact internal work</button>
  {message&&<p role="status">{message}</p>}{receipt&&<p>Receipt: {receipt.id}</p>}
  {view?.staffRelease&&canManage&&<p role="status">Previous staff returned this incomplete assignment: {view.staffRelease.reason}. The prior display assignee is historical; verify and bind a current replacement.</p>}
  {view&&task&&canManage&&<p>{task.ownerCurrent?'Verified assigned staff: '+task.ownerName:'Assigned account is no longer verified. Withdraw the binding to restore ordinary reassignment; no work is accepted by withdrawal.'}</p>}
  {view&&task&&<p>Current internal work: {task.status==='submitted'?'Submitted; manager acceptance pending':task.status}. {!task.sourceCurrent&&active(task)?'Source changed; refresh or withdraw before another action.':''}</p>}
  {view?.checkpoint&&<p role="status">Current work checkpoint: {checkpointLabels[view.checkpoint.state]} · {view.checkpoint.note} ({view.checkpoint.recordedAt})</p>}
  {view?.direction&&<p role="status">Manager response to this checkpoint: {view.direction.note} ({view.direction.recordedAt})</p>}
  {view?.canDirect&&!review&&<><label>Internal operational next step (no contact details, entry codes, purchases or outside notice)<textarea value={directionNote} maxLength={600} rows={3} onChange={e=>setDirectionNote(e.target.value)} style={{width:'100%',boxSizing:'border-box'}}/></label>
   <button type="button" style={buttonStyle} disabled={disabled||busy||directionNote.trim().length<8} onClick={()=>prepare('direction')}>{labels.direction}</button></>}
  {task?.acceptance&&<p>Verified native acceptance receipt: {task.acceptance.receiptId} · {task.acceptance.recordedAt}</p>}
  {view&&canManage&&view.canBind&&!active(task)&&!review&&<>
   <label>Exact internal staff account email<input type="email" autoComplete="off" value={email} maxLength={254} style={{width:'100%',minWidth:0,boxSizing:'border-box'}} onChange={e=>{setEmail(e.target.value);setOwner(null);}}/></label>
   <button type="button" style={buttonStyle} disabled={disabled||busy||!email.trim()} onClick={()=>void guarded(async(signal,current)=>{
    const verified=await api(tenant,'/owner-lookup',signal,{email:email.trim()}) as Owner;
    if(!uuid(verified.id)||!uuid(verified.membershipId)||typeof verified.name!=='string'||verified.id===user.id)throw Error();
    if(current())setOwner(verified);
   })}>Verify staff account</button>
   {owner&&<p>Verified internal account: {owner.name}</p>}
   {owner&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('bind')}>{labels.bind}</button>}
  </>}
  {task&&!review&&active(task)&&<>
   {task.canAcknowledge&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('acknowledge')}>{labels.acknowledge}</button>}
   {task.canSubmit&&<><label>Work checkpoint<select value={checkpointState} onChange={e=>setCheckpointState(e.target.value as CheckpointState)} style={{width:'100%'}}>{Object.entries(checkpointLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    <label>Observed work progress (operational only; no entry codes or personal information)<textarea value={checkpointNote} maxLength={600} rows={2} onChange={e=>setCheckpointNote(e.target.value)} style={{width:'100%',boxSizing:'border-box'}}/></label>
    <button type="button" style={buttonStyle} disabled={disabled||busy||checkpointNote.trim().length<8} onClick={()=>prepare('checkpoint')}>{labels.checkpoint}</button></>}
   {task.canSubmit&&<><label>Operational completion only (no resident identity, contact details, entry codes or private case text)<textarea value={resolution} maxLength={1500}
     onChange={e=>setResolution(e.target.value)} rows={3} style={{width:'100%',boxSizing:'border-box'}}/></label>
    <button type="button" style={buttonStyle} disabled={disabled||busy||resolution.trim().length<8} onClick={()=>prepare('submit')}>{labels.submit}</button></>}
   {task.canRelease&&<><label>Reason you cannot continue this exact work (operational only)<textarea value={releaseReason} maxLength={600} onChange={e=>setReleaseReason(e.target.value)} rows={3} style={{width:'100%',boxSizing:'border-box'}}/></label>
    <button type="button" style={buttonStyle} disabled={disabled||busy||releaseReason.trim().length<8} onClick={()=>prepare('release')}>{labels.release}</button></>}
   {task.canReview&&<><button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('accept')}>{labels.accept}</button>
    <button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('return')}>{labels.return}</button></>}
   {canManage&&task.ownerCurrent&&task.sourceCurrent&&work.status==='scheduled'&&['bound','acknowledged'].includes(task.status)&&
    <div style={{display:'grid',gap:6}}><label>Change scheduled internal work date (currently {String(work.data.scheduledDate)})<input type="date" value={newDate} min={new Date().toISOString().slice(0,10)} max="2099-12-31" style={{width:'100%'}} onChange={e=>setNewDate(e.target.value)}/></label>
    <p>Keep the same verified internal staff account; any previous acknowledgment ends and must be recorded again for the new date. No notice or external booking.</p>
    <button type="button" style={buttonStyle} disabled={disabled||busy||!newDate||newDate===work.data.scheduledDate} onClick={()=>prepare('reschedule')}>{labels.reschedule}</button></div>}
   {task.canWithdraw&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('withdraw')}>{labels.withdraw}</button>}
  </>}
  {review&&<div style={{display:'grid',gap:8}}><strong>{labels[review.action]}</strong>
   {!sent&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> {review.action==='reschedule'?'I confirm the new date '+review.newScheduledDate+' and fresh acknowledgment requirement.':review.action==='bind'?'I verified this exact scheduled order is internal staff work, not a vendor or private resident concern.':review.action==='submit'?'I performed the listed work and confirm the exact operational completion.':review.action==='direction'?'I reviewed the exact current staff checkpoint and confirm this internal next step: '+review.directionNote+'. No completion or external action.':review.action==='checkpoint'?'I observed this checkpoint on the current scheduled work: '+checkpointLabels[review.checkpointState!]+' · '+review.checkpointNote+'. This is not completion.':review.action==='release'?'I am returning this incomplete assignment for manager reassignment, not submitting completion.':review.action==='accept'?'I independently reviewed the exact submitted native resolution.':'I reviewed this exact order, unit and action.'}</label>
    <button type="button" style={buttonStyle} disabled={!checked||busy||disabled} onClick={()=>perform(true)}>Confirm internal work action</button></>}
   {sent&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>perform(false)}>Check original internal work receipt</button>}
   <button type="button" style={buttonStyle} disabled={busy} onClick={()=>{setReview(null);setChecked(false);setSent(false);setView(null);}}>Close review</button>
  </div>}
 </section>;
}
