'use client';
import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId,moduleShellApi,type TechDeckTicket,type TechDeckFollowupInput,type TechDeckFollowupReceipt} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import TechDeckResumeFollowup,{type ResumeReceipt} from './TechDeckResumeFollowup';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
type Pending={ticketId:string;commandId:string;input:TechDeckFollowupInput};
const allowed=(t:TechDeckTicket,actor:string)=>t.assignedToUserId===actor&&!['resolved','closed'].includes(t.status);
type Request={ticketId:string;version:number;requestId:string;tenant:string;actor:string};
export default function TechDeckFollowupDesk({tenant,actor,tickets,onUpdated,requested,onBlocked,onResumeWork,handoffDisabled=false}:{tenant:string;actor:string;tickets:TechDeckTicket[];onUpdated:(t:TechDeckTicket)=>void;requested?:Request;onBlocked?:(value:boolean)=>void;onResumeWork?:(t:TechDeckTicket)=>void;handoffDisabled?:boolean}){
 const [selected,setSelected]=useState(''),[basis,setBasis]=useState<TechDeckTicket|null>(null),[dueAt,setDueAt]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [pending,setPending]=useState<Pending|null>(null),[queue,setQueue]=useState<Awaited<ReturnType<typeof moduleShellApi.techdeck.followups>>|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[resumeLock,setResumeLock]=useState<string|null>(null),[resumed,setResumed]=useState<ResumeReceipt|null>(null);
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant,details=useRef<HTMLDetailsElement>(null),reasonInput=useRef<HTMLTextAreaElement>(null),usedRequest=useRef("");
 useEffect(()=>{onBlocked?.(Boolean(busy||basis||pending||resumeLock));},[busy,basis,pending,resumeLock,onBlocked]);
 useEffect(()=>{if(!requested||requested.tenant!==tenant||requested.actor!==actor||usedRequest.current===requested.requestId)return;usedRequest.current=requested.requestId;if(lock.current||pending||basis||resumeLock||!current())return;if(details.current){details.current.open=true;details.current.scrollIntoView({block:"nearest"});}void review(requested.ticketId,requested.version);},[requested]);
 useEffect(()=>{if(basis)reasonInput.current?.focus();},[basis]);
 function quickDue(hours:number){const d=new Date(Date.now()+hours*3600000);setDueAt(new Date(d.valueOf()-d.getTimezoneOffset()*60000).toISOString().slice(0,16));setConfirmed(false);}
 async function loadQueue(){const q=await moduleShellApi.techdeck.followups(tenant);if(!current()||q.tenantId!==tenant||q.actorId!==actor)throw Error();setQueue(q);}
 async function run(action:()=>Promise<void>){if(lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');
  try{await action();}catch{setNotice('Could not verify the current ticket or follow-up queue. Refresh before reviewing.');}finally{lock.current=false;setBusy(false);}}
 async function review(id:string,version?:number){if(pending||basis||resumeLock||lock.current||!id)return;setSelected(id);await run(async()=>{setBasis(null);const t=await moduleShellApi.techdeck.get(id);
  if(!current()||t.id!==id||t.tenantId!==tenant||!allowed(t,actor)||(version!==undefined&&t.version!==version))throw Error();setBasis(t);setDueAt('');setReason('');setConfirmed(false);});}
 async function persist(m:Pending){if(lock.current||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const r:TechDeckFollowupReceipt=await moduleShellApi.techdeck.recordFollowup(tenant,m.ticketId,m.commandId,m.input);
   if(!current()||r.ticketId!==m.ticketId||r.actorId!==actor||r.commandId!==m.commandId||r.version!==m.input.expectedVersion+1||
    r.input.expectedStatus!==m.input.expectedStatus||r.input.dueAt!==m.input.dueAt||r.input.reason!==m.input.reason)throw Error();
   setPending(null);setBasis(null);setReason('');setConfirmed(false);setNotice('Internal follow-up recorded. No client message was sent and SLA deadlines were not changed.');
   const t=await moduleShellApi.techdeck.get(m.ticketId);if(current()&&t.id===m.ticketId&&t.tenantId===tenant)onUpdated(t);
   await loadQueue();
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(code==='TICKET_FOLLOWUP_CHANGED'||code==='TICKET_FOLLOWUP_INVALID'){setPending(null);setBasis(null);setNotice('Follow-up not recorded. Review the current ticket again.');}
   else setNotice('Could not confirm current follow-up state. Retry the original reference if still pending, or refresh the queue.');
  }finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!basis||pending||resumeLock||!confirmed||busy||!allowed(basis,actor))return;
  const d=new Date(dueAt);if(!Number.isFinite(d.valueOf())||d.valueOf()<=Date.now()||reason.trim().length<3)return;
  const m={ticketId:basis.id,commandId:crypto.randomUUID(),input:{expectedVersion:basis.version,expectedStatus:basis.status as TechDeckFollowupInput['expectedStatus'],dueAt:d.toISOString(),reason:reason.trim(),reviewed:true as const}};
  setPending(m);void persist(m);}
 return <details ref={details}><summary>My waiting tickets and follow-up plan</summary><section aria-label="My ticket follow-ups" style={panel}>
  <h3 style={{margin:0}}>My waiting tickets and follow-up plan</h3><p>Record when you will revisit a ticket waiting on a client and what you need next. This does not send a message or pause SLA deadlines.</p>
  {notice&&<p role="status">{notice}</p>}{resumed&&current()&&<section aria-label="Verified original resumed ticket handoff" style={panel}><strong>Original response recorded at ticket revision {resumed.version}</strong><small>Native note {resumed.commentId} · reference {resumed.commandId}</small><p>Recorded next internal diagnostic action: {resumed.nextAction}</p><small>This is planned work, not proof of actual completed work.</small>{onResumeWork&&<button type="button" style={button} disabled={busy||!!basis||!!pending||!!resumeLock||handoffDisabled} onClick={()=>void run(async()=>{const t=await moduleShellApi.techdeck.get(resumed.ticketId);if(!current()||t.id!==resumed.ticketId||t.tenantId!==tenant||t.assignedToUserId!==actor||t.status!=="in_progress"||t.version!==resumed.version){setNotice("The resumed ticket changed. Review the current assigned ticket before recording work.");return;}onResumeWork(t);})}>Open actual work log for this resumed ticket</button>}</section>}
  <button type="button" style={button} disabled={busy||!!pending||!!resumeLock} onClick={()=>void run(loadQueue)}>Load my due follow-ups</button>
  {queue&&<><p>{queue.entries.length?queue.more?'Showing the first 100 assigned waiting follow-ups.':'Current assigned waiting follow-ups.':'No recorded follow-ups on your current waiting tickets.'}</p>
   {queue.entries.map(r=><article key={r.commandId} style={panel}><strong>#{r.number}: {r.title}</strong><p>{r.needsReview?'Ticket changed since this plan; review current ownership and next action.':Date.parse(r.input.dueAt)<=Date.now()?'Follow-up due now':'Scheduled for '+new Date(r.input.dueAt).toLocaleString()}</p>
   <p>{r.input.reason}</p><button type="button" style={button} disabled={busy||!!pending||!!basis||!!resumeLock} onClick={()=>void review(r.ticketId)}>Review or reschedule this follow-up</button>{!r.needsReview&&<TechDeckResumeFollowup key={r.commandId} tenant={tenant} actor={actor} plan={r} disabled={busy||!!pending||!!basis||!!resumeLock&&resumeLock!==r.commandId} onLock={locked=>setResumeLock(locked?r.commandId:null)} onSaved={receipt=>{setResumed(receipt);void run(async()=>{const t=await moduleShellApi.techdeck.get(r.ticketId);if(current()&&t.id===r.ticketId&&t.tenantId===tenant)onUpdated(t);await loadQueue();});}}/>}</article>)}</>}
  {pending?<button type="button" style={button} disabled={busy} onClick={()=>void persist(pending)}>Retry original follow-up</button>:<>
   <label>My assigned ticket<select style={field} value={selected} disabled={busy||!!basis||!!resumeLock} onChange={e=>{setSelected(e.target.value);setBasis(null);}}><option value="">Choose your ticket</option>{tickets.filter(t=>allowed(t,actor)).map(t=><option key={t.id} value={t.id}>#{t.number} - {t.title}</option>)}</select></label>
   <button type="button" style={button} disabled={busy||!!basis||!!resumeLock||!selected} onClick={()=>void review(selected)}>Review ticket and plan follow-up</button>
   {basis&&<form style={{display:'grid',gap:8}} onSubmit={submit}><strong>#{basis.number}: {basis.title}</strong><p>Current status: {basis.status.replaceAll('_',' ')}</p>
   <div role="group" aria-label="Quick internal follow-up interval" style={{display:"flex",flexWrap:"wrap",gap:6}}>{[[1,"1 hour"],[4,"4 hours"],[24,"24 hours"],[48,"2 days"]].map(([hours,label])=><button key={hours} type="button" style={button} disabled={busy} onClick={()=>quickDue(Number(hours))}>{label}</button>)}</div><label>Follow-up time (local)<input type="datetime-local" required style={field} value={dueAt} disabled={busy} onChange={e=>{setDueAt(e.target.value);setConfirmed(false);}}/></label>
   <label>What is needed before work can continue?<textarea ref={reasonInput} required minLength={3} maxLength={500} style={field} value={reason} disabled={busy} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
   <label><input checked={confirmed} type="checkbox" disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the ticket and confirm it is waiting on client information.</label>
   <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||!dueAt||reason.trim().length<3}>Record waiting status and follow-up</button><button type="button" style={button} disabled={busy} onClick={()=>{setBasis(null);setSelected("");setReason("");setDueAt("");setConfirmed(false);setNotice("Unsaved follow-up discarded.");}}>Discard unsaved follow-up</button></form>}</>}
 </section></details>;
}
