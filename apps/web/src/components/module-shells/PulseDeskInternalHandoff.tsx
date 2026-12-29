'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskServiceTicket} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';

type RevisionSource={receiptId:string;sourceDigest:string};
type ClarificationReason='missing_next_action'|'unclear_observed_state'|'missing_work_evidence';
type Command={key:string;body:string;expectedVersion:number;respondTo?:RevisionSource};
const clean=(v:string)=>v.replace(/\r\n?/g,'\n').trim().split('\n').map(line=>line.trimEnd()).join('\n').replace(/\n{4,}/g,'\n\n\n');
type HandoffSource={messageId:string;authorUserId:string;body:string;sourceVersion:number;sourceDigest:string};
type HandoffReceipt={id:string;messageId:string;expectedVersion:number;sourceVersion:number;sourceDigest:string;commandId:string|null;acknowledgedBy:string;confirmedRead:true;decision?:'acknowledged'|'clarification_required';reason?:ClarificationReason;recordedAt:string};
type OutcomeState='completed'|'partially_done'|'blocked';
type OutcomeSource={acknowledgementId:string;messageId:string;sourceDigest:string;outcome:OutcomeState};
type OutcomeCommand={key:string;body:string;expectedVersion:number;handoffOutcome:OutcomeSource};
type AcknowledgementView={handoff:HandoffSource|null;receipt:HandoffReceipt|null;canAcknowledge:boolean;canRespond?:boolean;canRecordOutcome?:boolean;outcome?:{messageId:string;outcome:OutcomeState;body:string;recordedAt:string;expectedVersion:number}|null;currentVersion:number;currentStatus:string};
type AckCommand={commandId:string;messageId:string;expectedVersion:number;sourceDigest:string;confirmedRead:true;decision?:'clarification_required';reason?:ClarificationReason};
function HandoffAcknowledgement({tenantKey,ticket,busy,onSaved,onClarify}:{tenantKey:string;ticket:PulseDeskServiceTicket;busy:boolean;onSaved:()=>void;onClarify:(source:RevisionSource)=>void}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<AcknowledgementView|null>(null),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[attempt,setAttempt]=useState<AckCommand|null>(null),[notice,setNotice]=useState(''),[clarify,setClarify]=useState(false),[reason,setReason]=useState<ClarificationReason|''>(''),[outcome,setOutcome]=useState<OutcomeState|''>(''),[observed,setObserved]=useState(''),[outcomeConfirmed,setOutcomeConfirmed]=useState(false),[outcomeAttempt,setOutcomeAttempt]=useState<OutcomeCommand|null>(null);
 const scope=JSON.stringify([tenantKey,user?.id,ticket.id]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setConfirmed(false);setRunning(false);setAttempt(null);setNotice('');setClarify(false);setReason('');setOutcome('');setObserved('');setOutcomeConfirmed(false);setOutcomeAttempt(null);};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const source=view?.handoff,canRecord=!!source&&view?.canRecordOutcome===true&&view.currentVersion===ticket.version&&view.currentStatus===ticket.status&&view.receipt?.acknowledgedBy===user?.id&&view.receipt?.decision!=='clarification_required'&&ticket.assignedToUserId===user?.id&&!view.outcome,exact=!!source&&view?.currentVersion===ticket.version&&view.currentStatus===ticket.status&&view.canAcknowledge&&ticket.assignedToUserId===user?.id&&source.authorUserId!==user?.id;
 async function run(action:'load'|'save'|'receipt'){
  if(!user||busy||pending.current||outcomeAttempt||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||action==='load'&&!!attempt||action==='save'&&(!exact||!confirmed||!!attempt||clarify&&!reason)||action==='receipt'&&!attempt)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setConfirmed(false);setNotice('');
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/handoff-acknowledgement';
  async function api(suffix:string,body?:object){const res=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error();return res.json();}
  try{
   let cmd:AckCommand|null=null;
   if(action==='save'){cmd={commandId:crypto.randomUUID(),messageId:source!.messageId,expectedVersion:ticket.version,sourceDigest:source!.sourceDigest,confirmedRead:true,...(clarify&&reason?{decision:'clarification_required' as const,reason}:{})};setAttempt(cmd);try{await api('',cmd);}catch{/* Only read exact original receipt after ambiguous write. */}}
   else if(action==='receipt')cmd=attempt!;
   if(!live())return;
   const data=await api(cmd?'?commandId='+encodeURIComponent(cmd.commandId):'');
   if(!live())return;
   const h=data.handoff,r=data.receipt;
   if(data.tenantId!==tenantKey||data.ticketId!==ticket.id||!Number.isSafeInteger(data.currentVersion)||typeof data.currentStatus!=='string'||typeof data.canAcknowledge!=='boolean'||h!==null&&(!h||typeof h.messageId!=='string'||typeof h.authorUserId!=='string'||typeof h.body!=='string'||!Number.isSafeInteger(h.sourceVersion)||! /^[a-f0-9]{64}$/.test(h.sourceDigest)))throw Error();
   if(!cmd){if(data.currentVersion!==ticket.version||data.currentStatus!==ticket.status)throw Error();setView(data);return;}
   if(!h||h.messageId!==cmd.messageId||h.sourceDigest!==cmd.sourceDigest||!r||r.messageId!==cmd.messageId||r.sourceDigest!==cmd.sourceDigest||r.commandId!==cmd.commandId||r.expectedVersion!==cmd.expectedVersion||r.acknowledgedBy!==user.id||r.confirmedRead!==true||(r.decision??'acknowledged')!==(cmd.decision??'acknowledged')||r.reason!==cmd.reason||typeof r.id!=='string')throw Error();
   setView(data);setAttempt(null);setNotice(cmd.decision==='clarification_required'?'Clarification requested for this exact handoff. Ticket status and assignment are unchanged.':'Exact handoff acknowledged. Ticket status, assignment and requester messages are unchanged.');onSaved();
  }catch{if(live()){if(action==='load')setView(null);setNotice(action==='load'?'Current handoff unavailable. Refresh the exact ticket.':'Acknowledgement not confirmed. Recheck the original receipt; do not submit another acknowledgement.');}}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 async function recordOutcome(recheck=false){
  if(!user||busy||pending.current||attempt||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||recheck&&!outcomeAttempt||!recheck&&(!canRecord||!!outcomeAttempt||!outcome||clean(observed).length<2||!outcomeConfirmed))return;
  const command:OutcomeCommand=recheck?outcomeAttempt!:{key:'pulsedesk:handoff-outcome:'+crypto.randomUUID(),body:`Internal handoff follow-through\n\nOutcome: ${outcome}\n\nObserved work: ${clean(observed)}`,expectedVersion:ticket.version,handoffOutcome:{acknowledgementId:view!.receipt!.id,messageId:source!.messageId,sourceDigest:source!.sourceDigest,outcome:outcome as OutcomeState}};
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setOutcomeAttempt(command);setOutcomeConfirmed(false);setNotice('');
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/internal-notes';
  try{
   if(!recheck)try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json','Idempotency-Key':command.key},body:JSON.stringify({body:command.body,expectedVersion:command.expectedVersion,phiAcknowledged:true,handoffOutcome:command.handoffOutcome})});}catch{/* Recover only by exact read. */}
   if(!live())return;
   const response=await fetch(path+'/by-key?'+new URLSearchParams({key:command.key}),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey}});
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!live())throw Error();
   const data=await response.json(),m=data.message;
   if(data.tenantId!==tenantKey||data.ticketId!==ticket.id||data.expectedVersion!==command.expectedVersion||!Object.entries(command.handoffOutcome).every(([k,v])=>data.handoffOutcome?.[k]===v)||!m||m.authorUserId!==user.id||m.tenantId!==tenantKey||m.ticketId!==ticket.id||m.idempotencyKey!==command.key||m.visibility!=='internal'||m.body!==command.body||typeof m.id!=='string')throw Error();
   if(live()){setOutcomeAttempt(null);setOutcome('');setObserved('');setView(null);setNotice('Exact handoff follow-through recorded as an internal note. Ticket status and assignment are unchanged.');onSaved();}
  }catch{if(live())setNotice('Handoff follow-through not confirmed. Recheck the exact saved note; do not submit another outcome.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 return <details className="pds-card pds-form" aria-label="Receive internal shift handoff"><summary>Receive internal shift handoff</summary><p>Review the latest recorded internal handoff. Only the current assigned operator, who did not author it, can acknowledge reading it. This does not accept or resolve the ticket.</p>
 <button type="button" disabled={busy||running||!!attempt||!!outcomeAttempt} onClick={()=>void run('load')}>Check exact latest handoff</button>
 {view&&!source&&<p>No current structured handoff.</p>}
 {source&&<><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{source.body}</p><p>Source ticket v{source.sourceVersion}.</p></>}
 {view?.receipt&&<p>{view.receipt.decision==='clarification_required'?'Clarification required: '+(view.receipt.reason??'').replaceAll('_',' '):'Handoff acknowledged'} at ticket v{view.receipt.expectedVersion}. This is not completion evidence.</p>}
 {view?.canRespond&&view.receipt?.decision==='clarification_required'&&view.currentVersion===ticket.version&&view.currentStatus===ticket.status&&<button type="button" disabled={busy||running||!!attempt} onClick={()=>onClarify({receiptId:view.receipt!.id,sourceDigest:view.receipt!.sourceDigest})}>Prepare revised handoff for this clarification</button>}
 {exact&&!attempt&&<><label>Receiving decision<select value={clarify?'clarify':'ack'} disabled={running} onChange={e=>{setClarify(e.target.value==='clarify');setReason('');setConfirmed(false);}}><option value="ack">Acknowledge reading</option><option value="clarify">Request clarification</option></select></label>
 {clarify&&<label>Reason<select value={reason} disabled={running} onChange={e=>{setReason(e.target.value as ClarificationReason|'');setConfirmed(false);}}><option value="">Choose reason</option><option value="missing_next_action">Missing next action</option><option value="unclear_observed_state">Unclear observed state</option><option value="missing_work_evidence">Missing work evidence</option></select></label>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={running||clarify&&!reason} onChange={e=>setConfirmed(e.target.checked)}/> {clarify?'I read this exact handoff and need clarification before proceeding.':'I read this exact handoff and understand the recorded remaining action.'}</label><button type="button" disabled={busy||running||!confirmed||clarify&&!reason} onClick={()=>void run('save')}>{clarify?'Record exact clarification request':'Acknowledge exact handoff'}</button></>}
 {view?.outcome&&<section aria-label="Recorded handoff follow-through"><strong>Recorded next-action outcome</strong><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{view.outcome.body}</p><p>Ticket remains separately managed.</p></section>}
 {canRecord&&!outcomeAttempt&&<section className="pds-form" aria-label="Record handoff next-action outcome"><h4>Record the actual next-action outcome</h4><p>Record what happened after reading this exact handoff, not a ticket resolution.</p><label>Action outcome<select value={outcome} disabled={busy||running} onChange={e=>{setOutcome(e.target.value as OutcomeState|'');setOutcomeConfirmed(false);}}><option value="">Choose outcome</option><option value="completed">Remaining action performed</option><option value="partially_done">Partially performed</option><option value="blocked">Blocked</option></select></label><label>Observed work<textarea maxLength={1800} value={observed} disabled={busy||running} onChange={e=>{setObserved(e.target.value);setOutcomeConfirmed(false);}}/></label><label className="pds-check"><input type="checkbox" checked={outcomeConfirmed} disabled={busy||running||!outcome||clean(observed).length<2} onChange={e=>setOutcomeConfirmed(e.target.checked)}/> I confirm this actual work for the exact acknowledged handoff, with no patient or clinical information.</label><button type="button" disabled={busy||running||!outcome||clean(observed).length<2||!outcomeConfirmed} onClick={()=>void recordOutcome()}>Record exact next-action outcome</button></section>}
 {outcomeAttempt&&<button type="button" disabled={busy||running} onClick={()=>void recordOutcome(true)}>Recheck exact next-action outcome</button>}
 {attempt&&<button type="button" disabled={busy||running} onClick={()=>void run('receipt')}>Recheck original acknowledgement</button>}{notice&&<p role="status">{notice}</p>}</details>;
}

export function PulseDeskInternalHandoff({tenantKey,ticket,busy,onSaved}:{tenantKey:string;ticket:PulseDeskServiceTicket;busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[work,setWork]=useState(''),[state,setState]=useState(''),[next,setNext]=useState(''),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[notice,setNotice]=useState(''),[respondTo,setRespondTo]=useState<RevisionSource|null>(null),[handoffEpoch,setHandoffEpoch]=useState(0);
 const scope=JSON.stringify([tenantKey,user?.id,ticket.id,ticket.version]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setWork('');setState('');setNext('');setConfirmed(false);setRunning(false);setAttempt(null);setNotice('');setRespondTo(null);};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const body=clean('Internal operational handoff\n\nWork actually performed:\n'+clean(work)+'\n\nCurrent observed state:\n'+clean(state)+'\n\nRemaining next action:\n'+clean(next)),valid=!!clean(work)&&!!clean(state)&&!!clean(next)&&body.length<=10000;
 async function save(recheck=false){
  if(!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||recheck&&!attempt||!recheck&&(!!attempt||!confirmed||!valid))return;
  const command=recheck?attempt!:{key:'pulsedesk:handoff:'+crypto.randomUUID(),body,expectedVersion:ticket.version,...(respondTo?{respondTo}:{})};
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setAttempt(command);setConfirmed(false);setNotice('');
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/internal-notes';
  try{
   if(!recheck)try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json','Idempotency-Key':command.key},body:JSON.stringify({body:command.body,expectedVersion:command.expectedVersion,phiAcknowledged:true,...(command.respondTo?{respondTo:command.respondTo}:{})})});}catch{/* Recheck read only, never issue a second write. */}
   if(!live())return;
   const res=await fetch(path+'/by-key?'+new URLSearchParams({key:command.key}),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey}});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!live())throw Error();
   const data=await res.json(),m=data.message;
   if(data.tenantId!==tenantKey||data.ticketId!==ticket.id||data.expectedVersion!==command.expectedVersion||Boolean(data.respondTo)!==Boolean(command.respondTo)||command.respondTo&&(data.respondTo?.receiptId!==command.respondTo.receiptId||data.respondTo?.sourceDigest!==command.respondTo.sourceDigest)||!m||m.tenantId!==tenantKey||m.ticketId!==ticket.id||m.authorUserId!==user.id||m.visibility!=='internal'||m.idempotencyKey!==command.key||m.body!==command.body||typeof m.id!=='string')throw Error();
   if(live()){setAttempt(null);setWork('');setState('');setNext('');setRespondTo(null);setHandoffEpoch(n=>n+1);setNotice(command.respondTo?'Revised handoff recorded against exact clarification. Recipient must review the new handoff.':'Exact internal handoff recorded. No requester message or ticket status change.');onSaved();}
  }catch{if(live())setNotice('Handoff not confirmed. Recheck the exact saved note; do not submit a duplicate.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey||ticket.archivedAt)return null;
 const lock=busy||running||!!attempt;
 return <><details open={respondTo?true:undefined} className="pds-card pds-form" aria-label="Internal shift handoff"><summary>Prepare internal shift handoff</summary><p>Document the work you actually performed and the next operator action. This saves an internal note only; no requester or vendor message is sent.</p>
 {respondTo&&<p>Responding to the selected exact clarification. Record revised facts and next action; this does not acknowledge the new handoff for its recipient. <button type="button" disabled={lock} onClick={()=>{setRespondTo(null);setConfirmed(false);}}>Cancel unsaved revision</button></p>}
 <label>Work actually performed<textarea aria-label="Work actually performed" maxLength={3000} disabled={lock} value={work} onChange={e=>{setWork(e.target.value);setConfirmed(false);}}/></label>
 <label>Current observed state<textarea aria-label="Current observed state" maxLength={3000} disabled={lock} value={state} onChange={e=>{setState(e.target.value);setConfirmed(false);}}/></label>
 <label>Remaining next action<textarea aria-label="Remaining next action" maxLength={3000} disabled={lock} value={next} onChange={e=>{setNext(e.target.value);setConfirmed(false);}}/></label>
 {valid&&<section aria-label="Exact internal note preview"><h4>Internal note preview</h4><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{body}</p></section>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={lock||!valid} onChange={e=>setConfirmed(e.target.checked)}/> I confirm these facts and next action for this exact ticket, with no patient or clinical information.</label>
 <button type="button" disabled={lock||!valid||!confirmed} onClick={()=>void save()}>Record internal shift handoff</button>{attempt&&<button type="button" className="pds-secondary" disabled={busy||running} onClick={()=>void save(true)}>Recheck exact internal handoff</button>}{notice&&<p role="status">{notice}</p>}</details><HandoffAcknowledgement key={handoffEpoch} tenantKey={tenantKey} ticket={ticket} busy={busy} onSaved={onSaved} onClarify={source=>{if(!lock){setRespondTo(source);setConfirmed(false);setNotice('');}}}/></>
}
