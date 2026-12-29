'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskServiceTicket} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';

type Command={key:string;body:string;expectedVersion:number};
const clean=(v:string)=>v.replace(/\r\n?/g,'\n').trim().split('\n').map(line=>line.trimEnd()).join('\n').replace(/\n{4,}/g,'\n\n\n');
export function PulseDeskInternalHandoff({tenantKey,ticket,busy,onSaved}:{tenantKey:string;ticket:PulseDeskServiceTicket;busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[work,setWork]=useState(''),[state,setState]=useState(''),[next,setNext]=useState(''),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id,ticket.id,ticket.version]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setWork('');setState('');setNext('');setConfirmed(false);setRunning(false);setAttempt(null);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const body=clean('Internal operational handoff\n\nWork actually performed:\n'+clean(work)+'\n\nCurrent observed state:\n'+clean(state)+'\n\nRemaining next action:\n'+clean(next)),valid=!!clean(work)&&!!clean(state)&&!!clean(next)&&body.length<=10000;
 async function save(recheck=false){
  if(!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||recheck&&!attempt||!recheck&&(!!attempt||!confirmed||!valid))return;
  const command=recheck?attempt!:{key:'pulsedesk:handoff:'+crypto.randomUUID(),body,expectedVersion:ticket.version};
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setAttempt(command);setConfirmed(false);setNotice('');
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/internal-notes';
  try{
   if(!recheck)try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json','Idempotency-Key':command.key},body:JSON.stringify({body:command.body,expectedVersion:command.expectedVersion,phiAcknowledged:true})});}catch{/* Recheck read only, never issue a second write. */}
   if(!live())return;
   const res=await fetch(path+'/by-key?'+new URLSearchParams({key:command.key}),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey}});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!live())throw Error();
   const data=await res.json(),m=data.message;
   if(data.tenantId!==tenantKey||data.ticketId!==ticket.id||data.expectedVersion!==command.expectedVersion||!m||m.tenantId!==tenantKey||m.ticketId!==ticket.id||m.authorUserId!==user.id||m.visibility!=='internal'||m.idempotencyKey!==command.key||m.body!==command.body||typeof m.id!=='string')throw Error();
   if(live()){setAttempt(null);setWork('');setState('');setNext('');setNotice('Exact internal handoff recorded. No requester message or ticket status change.');onSaved();}
  }catch{if(live())setNotice('Handoff not confirmed. Recheck the exact saved note; do not submit a duplicate.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey||ticket.archivedAt)return null;
 const lock=busy||running||!!attempt;
 return <details className="pds-card pds-form" aria-label="Internal shift handoff"><summary>Prepare internal shift handoff</summary><p>Document the work you actually performed and the next operator action. This saves an internal note only; no requester or vendor message is sent.</p>
 <label>Work actually performed<textarea aria-label="Work actually performed" maxLength={3000} disabled={lock} value={work} onChange={e=>{setWork(e.target.value);setConfirmed(false);}}/></label>
 <label>Current observed state<textarea aria-label="Current observed state" maxLength={3000} disabled={lock} value={state} onChange={e=>{setState(e.target.value);setConfirmed(false);}}/></label>
 <label>Remaining next action<textarea aria-label="Remaining next action" maxLength={3000} disabled={lock} value={next} onChange={e=>{setNext(e.target.value);setConfirmed(false);}}/></label>
 {valid&&<section aria-label="Exact internal note preview"><h4>Internal note preview</h4><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{body}</p></section>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={lock||!valid} onChange={e=>setConfirmed(e.target.checked)}/> I confirm these facts and next action for this exact ticket, with no patient or clinical information.</label>
 <button type="button" disabled={lock||!valid||!confirmed} onClick={()=>void save()}>Record internal shift handoff</button>{attempt&&<button type="button" className="pds-secondary" disabled={busy||running} onClick={()=>void save(true)}>Recheck exact internal handoff</button>}{notice&&<p role="status">{notice}</p>}</details>
}
