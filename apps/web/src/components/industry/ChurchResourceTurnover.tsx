'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/resource-turnover';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
type Action='assign'|'checkout'|'reset'|'withdraw'|'archive-cancelled'|'complete';
type Task={id:string;version:number;status:string;ownerUserId:string;sourceCurrent:boolean;canCheckout:boolean;canReset:boolean;canReview:boolean;canWithdraw:boolean;canArchive:boolean;completion:{receiptId:string;recordedAt:string}|null;ownerName?:string|null;ownerCurrent?:boolean};
type View={tenantId:string;reservationId:string;resourceId:string;resourceVersion:number;reservationVersion:number;reservationStatus:string;manager:boolean;canAssign:boolean;task:Task|null};
type Owner={id:string;membershipId:string;name:string};
type Command={action:Action;resourceId:string;resourceVersion:number;reservationVersion:number;requestId:string;confirmed:true;taskId?:string;taskVersion?:number;ownerUserId?:string;ownerMembershipId?:string};
type Receipt={id:string;reservationId:string;resourceId:string;resourceVersion:number;reservationVersion:number;requestId:string;taskId:string;taskVersion:number;action:Action;taskStatus:string;nativeReservationVersion:number;recordedAt:string};
const labels:Record<Action,string>={assign:'Assign exact turnover',checkout:'Record observed setup and checkout',reset:'Report observed reset and return',withdraw:'Withdraw unused assignment','archive-cancelled':'Archive cancelled turnover without return claim',complete:'Independently verify return and complete reservation'};
const expectedStatus:Record<Action,string>={assign:'assigned',checkout:'checked-out',reset:'reset-reported',withdraw:'withdrawn','archive-cancelled':'withdrawn',complete:'completed'};
const active=(task:Task|null|undefined)=>!!task&&['assigned','checked-out','reset-reported'].includes(task.status);
const buttonStyle={minHeight:44,width:'100%',whiteSpace:'normal' as const};
async function api(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const response=await fetch(base+path,{method:body?'POST':'GET',signal,credentials:'same-origin',redirect:'error',cache:'no-store',
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenant)throw Error();
 return await response.json() as unknown;
}
export default function ChurchResourceTurnover({resource,reservation,canManage,disabled,onCompleted}:{resource:Row;reservation:Row;canManage:boolean;disabled:boolean;onCompleted:(receiptId:string)=>void}){
 const {user,captureIdentity}=useAuth();
 const tenant=resource.tenantId,scope=JSON.stringify([tenant,resource.id,resource.version,reservation.id,reservation.version,user?.id]);
 const latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [email,setEmail]=useState(''),[owner,setOwner]=useState<Owner|null>(null),[review,setReview]=useState<Command|null>(null),[checked,setChecked]=useState(false),[sent,setSent]=useState(false);
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const source={resourceId:resource.id,resourceVersion:resource.version,reservationVersion:reservation.version};
 const path='/'+reservation.id,query='?'+new URLSearchParams({resourceId:source.resourceId,resourceVersion:String(source.resourceVersion),reservationVersion:String(source.reservationVersion)});
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setView(null);setOwner(null);setEmail('');setReview(null);setChecked(false);setSent(false);setReceipt(null);setMessage('');setBusy(false);};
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
  if(value.tenantId!==tenant||value.reservationId!==reservation.id||value.resourceId!==resource.id||value.resourceVersion!==resource.version||value.reservationVersion!==reservation.version||
    value.reservationStatus!==reservation.status||value.manager!==canManage||typeof value.canAssign!=='boolean'||(value.task&&(!uuid(value.task.id)||!uuid(value.task.ownerUserId)||
      !['assigned','checked-out','reset-reported','completed'].includes(value.task.status)||!Number.isInteger(value.task.version)||
      typeof value.task.sourceCurrent!=='boolean'||typeof value.task.canCheckout!=='boolean'||typeof value.task.canReset!=='boolean'||typeof value.task.canWithdraw!=='boolean'||typeof value.task.canArchive!=='boolean'||typeof value.task.canReview!=='boolean'||(value.task.completion!==null&&(!uuid(value.task.completion?.receiptId)||!Number.isFinite(Date.parse(value.task.completion?.recordedAt))))||(canManage&&(typeof value.task.ownerCurrent!=='boolean'||(value.task.ownerName!==null&&typeof value.task.ownerName!=='string'))))))throw Error();
  if(current())setView(value);
 }
 function prepare(action:Action){
  if(!view||busy||review)return;
  const common={...source,requestId:crypto.randomUUID(),confirmed:true as const,action};
  if(action==='assign'){if(!owner||active(view.task)||!view.canAssign||!canManage)return;setReview({...common,ownerUserId:owner.id,ownerMembershipId:owner.membershipId});}
  else{if(!active(view.task))return;setReview({...common,taskId:view.task!.id,taskVersion:view.task!.version});}
  setChecked(false);setSent(false);setReceipt(null);
 }
 function perform(write:boolean){
  if(!review||busy||(write&&(!checked||sent)))return;
  const command=review;
  void guarded(async(signal,current)=>{
   if(write){setSent(true);try{await api(tenant,path,signal,command);}catch{/* verify the original durable receipt by read only */}}
   const {receipt:r}=await api(tenant,path+'/receipt/'+command.requestId,signal) as {receipt:Receipt};
   if(!r||!uuid(r.id)||!uuid(r.taskId)||r.reservationId!==reservation.id||r.resourceId!==resource.id||r.resourceVersion!==resource.version||r.reservationVersion!==reservation.version||
     r.requestId!==command.requestId||r.action!==command.action||r.taskStatus!==expectedStatus[command.action]||
     r.nativeReservationVersion!==reservation.version+(command.action==='complete'?1:0)||
     (command.action==='assign'?r.taskVersion!==1:r.taskId!==command.taskId||r.taskVersion!==command.taskVersion!+1))throw Error();
   if(!current())return;
   setReview(null);setReceipt(r);setChecked(false);setSent(false);setOwner(null);setEmail('');
   setMessage(command.action==='complete'?'Exact native reservation completed after separate observed return review. This is not a safety or availability certification.':
     command.action==='reset'?'Return reported; the native approval remains until separate manager completion.':'Exact internal turnover action recorded.');
   if(command.action==='complete'){onCompleted(r.id);return;}
   try{await read(signal,current);}catch{if(current())setMessage('Original turnover action recorded. Reload current reservation before another action.');}
  });
 }
 if(!user||!uuid(tenant)||!uuid(resource.id)||!uuid(reservation.id))return null;
 const task=view?.task;
 return <section aria-label="Assigned room/equipment turnover" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',border:'1px solid currentColor',borderRadius:8,padding:12}}>
  <h5>Assigned room/equipment turnover</h5>
  <p>Named staff record observed setup/checkout and reset/return. A different manager reviews before completing the native reservation. The approval holds only its planned window; neither observation certifies safety or availability. Existing emergency cancellation and replacement remain available.</p>
  <button type="button" style={buttonStyle} disabled={disabled||busy||!!review} onClick={()=>void guarded(read)}>Load exact turnover</button>
  {message&&<p role="status">{message}</p>}{receipt&&<p>Receipt: {receipt.id}</p>}
  {view&&task&&canManage&&<p>{task.ownerCurrent?'Verified assigned staff: '+task.ownerName:'Assigned account is no longer verified. Withdraw an unused assignment, or use the existing explicit emergency cancellation if already checked out.'}</p>}
  {view&&task&&<p>Current turnover: {task.status==='reset-reported'?'Return reported; native approval remains':task.status}. {!task.sourceCurrent&&active(task)?'Source changed; no physical return or availability is inferred.':''}</p>}
  {task?.completion&&<p>Verified native completion receipt: {task.completion.receiptId} · {task.completion.recordedAt}</p>}
  {view&&canManage&&view.canAssign&&!active(task)&&!review&&<>
   <label>Exact internal staff account email<input type="email" autoComplete="off" value={email} maxLength={254} style={{width:'100%',minWidth:0,boxSizing:'border-box'}} onChange={e=>{setEmail(e.target.value);setOwner(null);}}/></label>
   <button type="button" style={buttonStyle} disabled={disabled||busy||!email.trim()} onClick={()=>void guarded(async(signal,current)=>{
    const verified=await api(tenant,'/owner-lookup',signal,{email:email.trim()}) as Owner;
    if(!uuid(verified.id)||!uuid(verified.membershipId)||typeof verified.name!=='string'||verified.id===user.id)throw Error();
    if(current())setOwner(verified);
   })}>Verify staff account</button>
   {owner&&<p>Verified internal account: {owner.name}</p>}
   {owner&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('assign')}>{labels.assign}</button>}
  </>}
  {task&&!review&&active(task)&&<>
   {task.canCheckout&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('checkout')}>{labels.checkout}</button>}
   {task.canReset&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('reset')}>{labels.reset}</button>}
   {task.canReview&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('complete')}>{labels.complete}</button>}
   {task.canWithdraw&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('withdraw')}>{labels.withdraw}</button>}
   {task.canArchive&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('archive-cancelled')}>{labels['archive-cancelled']}</button>}
  </>}
  {review&&<div style={{display:'grid',gap:8}}><strong>{labels[review.action]}</strong>
   {!sent&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> {review.action==='checkout'?'I observed setup and checkout of this exact resource.':review.action==='reset'?'I observed reset and return of this exact resource.':review.action==='complete'?'I independently verified the observed reset and return for this exact reservation.':'I reviewed this exact reservation, resource and action.'}</label>
    <button type="button" style={buttonStyle} disabled={!checked||busy||disabled} onClick={()=>perform(true)}>Confirm turnover action</button></>}
   {sent&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>perform(false)}>Check original turnover receipt</button>}
   <button type="button" style={buttonStyle} disabled={busy} onClick={()=>{setReview(null);setChecked(false);setSent(false);setView(null);}}>Close review</button>
  </div>}
 </section>;
}
