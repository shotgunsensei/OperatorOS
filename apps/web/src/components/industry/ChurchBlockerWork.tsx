'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/blocker-work';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
type Action='assign'|'acknowledge'|'submit'|'return'|'withdraw'|'resolve';
type Task={id:string;version:number;status:string;ownerUserId:string;sourceCurrent:boolean;canWork:boolean;canReview:boolean;ownerName?:string|null;ownerCurrent?:boolean};
type View={tenantId:string;blockerId:string;serviceId:string;serviceVersion:number;blockerVersion:number;blockerStatus:string;manager:boolean;task:Task|null};
type Owner={id:string;membershipId:string;name:string};
type Command={action:Action;serviceId:string;serviceVersion:number;blockerVersion:number;requestId:string;confirmed:true;taskId?:string;taskVersion?:number;ownerUserId?:string;ownerMembershipId?:string};
type Receipt={id:string;blockerId:string;serviceId:string;serviceVersion:number;blockerVersion:number;requestId:string;taskId:string;taskVersion:number;action:Action;taskStatus:string;nativeBlockerVersion:number;recordedAt:string};
const labels:Record<Action,string>={assign:'Assign exact blocker',acknowledge:'Acknowledge assigned work',submit:'Report operational work complete',return:'Return for more internal work',withdraw:'Withdraw assignment',resolve:'Independently review and resolve native blocker'};
const expectedStatus:Record<Action,string>={assign:'assigned',acknowledge:'acknowledged',submit:'submitted',return:'acknowledged',withdraw:'withdrawn',resolve:'resolved'};
const active=(task:Task|null|undefined)=>!!task&&['assigned','acknowledged','submitted'].includes(task.status);
const buttonStyle={minHeight:44,width:'100%',whiteSpace:'normal' as const};
async function api(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const response=await fetch(base+path,{method:body?'POST':'GET',signal,credentials:'same-origin',redirect:'error',cache:'no-store',
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenant)throw Error();
 return await response.json() as unknown;
}
export default function ChurchBlockerWork({service,blocker,canManage,disabled,onResolved}:{service:Row;blocker:Row;canManage:boolean;disabled:boolean;onResolved:(receiptId:string)=>void}){
 const {user,captureIdentity}=useAuth();
 const tenant=service.tenantId,scope=JSON.stringify([tenant,service.id,service.version,blocker.id,blocker.version,user?.id]);
 const latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [email,setEmail]=useState(''),[owner,setOwner]=useState<Owner|null>(null),[review,setReview]=useState<Command|null>(null),[checked,setChecked]=useState(false),[sent,setSent]=useState(false);
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const source={serviceId:service.id,serviceVersion:service.version,blockerVersion:blocker.version};
 const path='/'+blocker.id,query='?'+new URLSearchParams({serviceId:source.serviceId,serviceVersion:String(source.serviceVersion),blockerVersion:String(source.blockerVersion)});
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
  else{if(!active(view.task))return;setReview({...common,taskId:view.task!.id,taskVersion:view.task!.version});}
  setChecked(false);setSent(false);setReceipt(null);
 }
 function perform(write:boolean){
  if(!review||busy||(write&&(!checked||sent)))return;
  const command=review;
  void guarded(async(signal,current)=>{
   if(write){setSent(true);try{await api(tenant,path,signal,command);}catch{/* verify the original durable receipt by read only */}}
   const {receipt:r}=await api(tenant,path+'/receipt/'+command.requestId,signal) as {receipt:Receipt};
   if(!r||!uuid(r.id)||!uuid(r.taskId)||r.blockerId!==blocker.id||r.serviceId!==service.id||r.serviceVersion!==service.version||r.blockerVersion!==blocker.version||
     r.requestId!==command.requestId||r.action!==command.action||r.taskStatus!==expectedStatus[command.action]||
     r.nativeBlockerVersion!==blocker.version+(command.action==='resolve'?1:0)||
     (command.action==='assign'?r.taskVersion!==1:r.taskId!==command.taskId||r.taskVersion!==command.taskVersion!+1))throw Error();
   if(!current())return;
   setReview(null);setReceipt(r);setChecked(false);setSent(false);setOwner(null);setEmail('');
   setMessage(command.action==='resolve'?'Exact native blocker resolved. Service readiness still requires its normal review.':
     command.action==='submit'?'Work submitted. Blocker remains open until separate manager resolution.':'Exact internal work action recorded.');
   if(command.action==='resolve'){onResolved(r.id);return;}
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
  {view&&task&&canManage&&<p>{task.ownerCurrent?'Verified assigned staff: '+task.ownerName:'Assigned account is no longer verified. Withdraw before reassigning.'}</p>}
  {view&&task&&<p>Current task: {task.status==='submitted'?'Work submitted; blocker remains open':task.status}. {!task.sourceCurrent&&active(task)?'Source changed; withdraw this assignment before reviewing a replacement.':''}</p>}
  {view&&canManage&&!active(task)&&service.status==='planned'&&blocker.status==='open'&&!review&&<>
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
   {task.canWork&&task.status==='assigned'&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('acknowledge')}>{labels.acknowledge}</button>}
   {task.canWork&&task.status==='acknowledged'&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('submit')}>{labels.submit}</button>}
   {task.canReview&&<><button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('resolve')}>{labels.resolve}</button>
    <button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('return')}>{labels.return}</button></>}
   {canManage&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>prepare('withdraw')}>{labels.withdraw}</button>}
  </>}
  {review&&<div style={{display:'grid',gap:8}}><strong>{labels[review.action]}</strong>
   {!sent&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact service, blocker and action.</label>
    <button type="button" style={buttonStyle} disabled={!checked||busy||disabled} onClick={()=>perform(true)}>Confirm operational action</button></>}
   {sent&&<button type="button" style={buttonStyle} disabled={disabled||busy} onClick={()=>perform(false)}>Check original work receipt</button>}
   <button type="button" style={buttonStyle} disabled={busy} onClick={()=>{setReview(null);setChecked(false);setSent(false);setView(null);}}>Close review</button>
  </div>}
 </section>;
}
