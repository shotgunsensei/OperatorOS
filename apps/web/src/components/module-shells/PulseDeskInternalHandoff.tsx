'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskServiceTicket} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';

type Command={key:string;body:string;expectedVersion:number};
const clean=(v:string)=>v.replace(/\r\n?/g,'\n').trim().split('\n').map(line=>line.trimEnd()).join('\n').replace(/\n{4,}/g,'\n\n\n');
type HandoffSource={messageId:string;authorUserId:string;body:string;sourceVersion:number;sourceDigest:string};
type HandoffReceipt={id:string;messageId:string;expectedVersion:number;sourceVersion:number;sourceDigest:string;commandId:string|null;acknowledgedBy:string;confirmedRead:true;recordedAt:string};
type AcknowledgementView={handoff:HandoffSource|null;receipt:HandoffReceipt|null;canAcknowledge:boolean;currentVersion:number;currentStatus:string};
type AckCommand={commandId:string;messageId:string;expectedVersion:number;sourceDigest:string;confirmedRead:true};
function HandoffAcknowledgement({tenantKey,ticket,busy,onSaved}:{tenantKey:string;ticket:PulseDeskServiceTicket;busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<AcknowledgementView|null>(null),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[attempt,setAttempt]=useState<AckCommand|null>(null),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id,ticket.id]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setConfirmed(false);setRunning(false);setAttempt(null);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const source=view?.handoff,exact=!!source&&view?.currentVersion===ticket.version&&view.currentStatus===ticket.status&&view.canAcknowledge&&ticket.assignedToUserId===user?.id&&source.authorUserId!==user?.id;
 async function run(action:'load'|'save'|'receipt'){
  if(!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||action==='load'&&!!attempt||action==='save'&&(!exact||!confirmed||!!attempt)||action==='receipt'&&!attempt)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setConfirmed(false);setNotice('');
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/handoff-acknowledgement';
  async function api(suffix:string,body?:object){const res=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error();return res.json();}
  try{
   let cmd:AckCommand|null=null;
   if(action==='save'){cmd={commandId:crypto.randomUUID(),messageId:source!.messageId,expectedVersion:ticket.version,sourceDigest:source!.sourceDigest,confirmedRead:true};setAttempt(cmd);try{await api('',cmd);}catch{/* Only read exact original receipt after ambiguous write. */}}
   else if(action==='receipt')cmd=attempt!;
   if(!live())return;
   const data=await api(cmd?'?commandId='+encodeURIComponent(cmd.commandId):'');
   if(!live())return;
   const h=data.handoff,r=data.receipt;
   if(data.tenantId!==tenantKey||data.ticketId!==ticket.id||!Number.isSafeInteger(data.currentVersion)||typeof data.currentStatus!=='string'||typeof data.canAcknowledge!=='boolean'||h!==null&&(!h||typeof h.messageId!=='string'||typeof h.authorUserId!=='string'||typeof h.body!=='string'||!Number.isSafeInteger(h.sourceVersion)||! /^[a-f0-9]{64}$/.test(h.sourceDigest)))throw Error();
   if(!cmd){if(data.currentVersion!==ticket.version||data.currentStatus!==ticket.status)throw Error();setView(data);return;}
   if(!h||h.messageId!==cmd.messageId||h.sourceDigest!==cmd.sourceDigest||!r||r.messageId!==cmd.messageId||r.sourceDigest!==cmd.sourceDigest||r.commandId!==cmd.commandId||r.expectedVersion!==cmd.expectedVersion||r.acknowledgedBy!==user.id||r.confirmedRead!==true||typeof r.id!=='string')throw Error();
   setView(data);setAttempt(null);setNotice('Exact handoff acknowledged. Ticket status, assignment and requester messages are unchanged.');onSaved();
  }catch{if(live()){if(action==='load')setView(null);setNotice(action==='load'?'Current handoff unavailable. Refresh the exact ticket.':'Acknowledgement not confirmed. Recheck the original receipt; do not submit another acknowledgement.');}}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 return <details className="pds-card pds-form" aria-label="Receive internal shift handoff"><summary>Receive internal shift handoff</summary><p>Review the latest recorded internal handoff. Only the current assigned operator, who did not author it, can acknowledge reading it. This does not accept or resolve the ticket.</p>
 <button type="button" disabled={busy||running||!!attempt} onClick={()=>void run('load')}>Check exact latest handoff</button>
 {view&&!source&&<p>No current structured handoff.</p>}
 {source&&<><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{source.body}</p><p>Source ticket v{source.sourceVersion}.</p></>}
 {view?.receipt&&<p>Handoff acknowledged at ticket v{view.receipt.expectedVersion}. This is not completion evidence.</p>}
 {exact&&!attempt&&<><label className="pds-check"><input type="checkbox" checked={confirmed} disabled={running} onChange={e=>setConfirmed(e.target.checked)}/> I read this exact handoff and understand the recorded remaining action.</label><button type="button" disabled={busy||running||!confirmed} onClick={()=>void run('save')}>Acknowledge exact handoff</button></>}
 {attempt&&<button type="button" disabled={busy||running} onClick={()=>void run('receipt')}>Recheck original acknowledgement</button>}{notice&&<p role="status">{notice}</p>}</details>;
}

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
 return <><details className="pds-card pds-form" aria-label="Internal shift handoff"><summary>Prepare internal shift handoff</summary><p>Document the work you actually performed and the next operator action. This saves an internal note only; no requester or vendor message is sent.</p>
 <label>Work actually performed<textarea aria-label="Work actually performed" maxLength={3000} disabled={lock} value={work} onChange={e=>{setWork(e.target.value);setConfirmed(false);}}/></label>
 <label>Current observed state<textarea aria-label="Current observed state" maxLength={3000} disabled={lock} value={state} onChange={e=>{setState(e.target.value);setConfirmed(false);}}/></label>
 <label>Remaining next action<textarea aria-label="Remaining next action" maxLength={3000} disabled={lock} value={next} onChange={e=>{setNext(e.target.value);setConfirmed(false);}}/></label>
 {valid&&<section aria-label="Exact internal note preview"><h4>Internal note preview</h4><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{body}</p></section>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={lock||!valid} onChange={e=>setConfirmed(e.target.checked)}/> I confirm these facts and next action for this exact ticket, with no patient or clinical information.</label>
 <button type="button" disabled={lock||!valid||!confirmed} onClick={()=>void save()}>Record internal shift handoff</button>{attempt&&<button type="button" className="pds-secondary" disabled={busy||running} onClick={()=>void save(true)}>Recheck exact internal handoff</button>}{notice&&<p role="status">{notice}</p>}</details><HandoffAcknowledgement tenantKey={tenantKey} ticket={ticket} busy={busy} onSaved={onSaved}/></>
}
