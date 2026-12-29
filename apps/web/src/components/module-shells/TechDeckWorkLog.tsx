'use client';
import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId,moduleShellApi,type TechDeckTicket,type TechDeckWorkLogInput,type TechDeckWorkLogReceipt} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
type Pending={ticketId:string;commandId:string;input:TechDeckWorkLogInput};
const open=(t:TechDeckTicket,actor:string)=>t.assignedToUserId===actor&&!['resolved','closed'].includes(t.status);
const localNow=()=>{const d=new Date();return new Date(d.valueOf()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
export default function TechDeckWorkLog({tenant,actor,tickets,requested,onBlocked}:{tenant:string;actor:string;tickets:TechDeckTicket[];requested?:{ticketId:string;version:number;requestId:string;tenant:string;actor:string};onBlocked?:(value:boolean)=>void}){
 const [selected,setSelected]=useState(''),[basis,setBasis]=useState<TechDeckTicket|null>(null),[workedAt,setWorkedAt]=useState(localNow),[minutes,setMinutes]=useState(''),[note,setNote]=useState('');
 const [confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[receipt,setReceipt]=useState<TechDeckWorkLogReceipt|null>(null);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant,details=useRef<HTMLDetailsElement>(null),minutesInput=useRef<HTMLInputElement>(null),usedRequest=useRef('');
 async function review(ticketId=selected,version?:number){if(lock.current||pending||basis||!ticketId||!current())return;lock.current=true;setBusy(true);setNotice('');setBasis(null);setReceipt(null);
  try{const t=await moduleShellApi.techdeck.get(ticketId);if(!current()||t.id!==ticketId||t.tenantId!==tenant||!open(t,actor)||(version!==undefined&&t.version!==version))throw Error();
   setSelected(ticketId);setBasis(t);setWorkedAt(localNow());setMinutes('');setNote('');setConfirmed(false);}
  catch{setNotice('Cannot verify this exact active assigned ticket. Refresh your current work queue.');}finally{lock.current=false;setBusy(false);}}
 useEffect(()=>{onBlocked?.(Boolean(busy||basis||pending));},[busy,basis,pending,onBlocked]);
 useEffect(()=>{
  if(!requested||requested.tenant!==tenant||requested.actor!==actor||usedRequest.current===requested.requestId)return;
  usedRequest.current=requested.requestId;
  if(lock.current||pending||basis||!current())return;
  if(details.current){details.current.open=true;details.current.scrollIntoView({block:'nearest'});}
  void review(requested.ticketId,requested.version);
 },[requested]);
 useEffect(()=>{if(basis)minutesInput.current?.focus();},[basis]);
 async function persist(m:Pending){if(lock.current||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await moduleShellApi.techdeck.recordWorkLog(tenant,m.ticketId,m.commandId,m.input);
   if(!current()||r.ticketId!==m.ticketId||r.actorId!==actor||r.commandId!==m.commandId||r.expectedVersion!==m.input.expectedVersion||
    r.minutes!==m.input.minutes||r.workedAt!==m.input.workedAt||!r.commentId||!r.timeEntryId)throw Error();
   setReceipt(r);setPending(null);setBasis(null);setNote('');setMinutes('');setConfirmed(false);setNotice('Completed work recorded: one internal ticket note and one non-billable time entry. No status or SLA change.');
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(code==='TICKET_WORK_CHANGED'||code==='TICKET_WORK_INVALID'){setPending(null);setBasis(null);setNotice('The work log was refused. Review the current ticket before recording again.');}
   else setNotice('The work log outcome is unconfirmed. Keep this form open and retry the same reference; do not create another entry.');}
  finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!basis||pending||!confirmed||busy)return;
  const d=new Date(workedAt),n=Number(minutes);if(!Number.isFinite(d.valueOf())||d.valueOf()>Date.now()||!/^\d{1,4}$/.test(minutes)||!Number.isSafeInteger(n)||n<1||n>1440||note.trim().length<3)return;
  const m={ticketId:basis.id,commandId:crypto.randomUUID(),input:{expectedVersion:basis.version,workedAt:d.toISOString(),minutes:n,note:note.trim(),reviewed:true as const}};
  setPending(m);void persist(m);
 }
 return <details ref={details}><summary>Record completed ticket work</summary><section aria-label="Completed ticket work" style={panel}>
  <h3 style={{margin:0}}>Record completed ticket work</h3><p>Record actual work already performed on a ticket assigned to you. One internal note and one non-billable time entry are saved together.</p>
  {notice&&<p role="status">{notice}</p>}{receipt&&<p>Recorded {receipt.minutes} minutes. Note reference {receipt.commentId.slice(-8)}; time reference {receipt.timeEntryId.slice(-8)}.</p>}
  {pending?<button type="button" style={button} disabled={busy} onClick={()=>void persist(pending)}>Retry original work log</button>:<>
   <label>My active ticket<select style={field} value={selected} disabled={busy||!!basis} onChange={e=>{setSelected(e.target.value);setBasis(null);setReceipt(null);}}><option value="">Choose your ticket</option>{tickets.filter(t=>open(t,actor)).map(t=><option key={t.id} value={t.id}>#{t.number} - {t.title}</option>)}</select></label>
   <button type="button" style={button} disabled={busy||!!basis||!selected} onClick={()=>void review()}>Review exact assigned ticket</button>
   {basis&&<form style={{display:'grid',gap:8}} onSubmit={submit}><strong>#{basis.number}: {basis.title}</strong>
    <label>Completed work time (local)<input type="datetime-local" style={field} required value={workedAt} disabled={busy} onChange={e=>{setWorkedAt(e.target.value);setConfirmed(false);}}/></label>
    <div role="group" aria-label="Quick actual worked minutes" style={{display:"flex",flexWrap:"wrap",gap:6}}>{[5,10,15,30,45,60].map(n=><button type="button" style={button} key={n} disabled={busy} onClick={()=>{setMinutes(String(n));setConfirmed(false);}}>{n} min</button>)}</div><label>Actual minutes<input ref={minutesInput} type="number" min={1} max={1440} step={1} required style={field} value={minutes} disabled={busy} onChange={e=>{setMinutes(e.target.value);setConfirmed(false);}}/></label>
    <label>Internal work performed and next step<textarea style={field} required minLength={3} maxLength={5000} value={note} disabled={busy} onChange={e=>{setNote(e.target.value);setConfirmed(false);}}/></label>
    <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this ticket and recorded actual completed work.</label>
    <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||!workedAt||!minutes||note.trim().length<3}>Save note and actual minutes</button><button type="button" style={button} disabled={busy} onClick={()=>{setBasis(null);setSelected('');setNote('');setMinutes('');setConfirmed(false);setNotice('Unsaved work log discarded.');}}>Discard unsaved work log</button>
   </form>}</>}
 </section></details>;
}
