'use client';
import {useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,moduleShellApi,type TechDeckTicket,type TechDeckRecurrenceInput} from '@/lib/auth';
import {buttonStyles,semantic} from '@/lib/design-tokens';
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
type Pending={commandId:string;input:TechDeckRecurrenceInput};
export default function TechDeckRecurrence({tenant,actor,ticket,onSaved}:{tenant:string;actor:string;ticket:TechDeckTicket;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth();
 const [basis,setBasis]=useState<TechDeckTicket|null>(null),[issue,setIssue]=useState(''),[next,setNext]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false);
 async function run(fn:(current:()=>boolean)=>Promise<void>){if(lock.current||!user||user.id!==actor||getActiveTenantId()!==tenant||!navigator.onLine)return;
  lock.current=true;setBusy(true);setNotice('');const identity=captureIdentity(user),current=()=>identity()&&getActiveTenantId()===tenant;
  try{await fn(current);}finally{lock.current=false;if(current())setBusy(false);}}
 function review(){void run(async current=>{try{const t=await moduleShellApi.techdeck.get(ticket.id);if(!current())return;
  if(t.id!==ticket.id||t.tenantId!==tenant||t.assignedToUserId!==actor||t.status!=='resolved'||!t.resolvedAt)throw Error();
  setBasis(t);setIssue('');setNext('');setConfirmed(false);
 }catch{if(current())setNotice('The exact assigned resolved ticket is unavailable. Refresh the queue.');}});}
 function persist(m:Pending){void run(async current=>{try{const r=await moduleShellApi.techdeck.recordRecurrence(tenant,ticket.id,m.commandId,m.input);
  if(!current())return;if(r.ticketId!==ticket.id||r.actorId!==actor||r.commandId!==m.commandId||r.previousResolvedAt!==m.input.resolvedAt||r.version!==m.input.expectedVersion+1||!r.commentId)throw Error();
  setPending(null);setBasis(null);setIssue('');setNext('');setNotice('Recurrence recorded and ticket returned to active work. Prior resolution history remains.');onSaved();
 }catch(e){if(!current())return;const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
  if(code==='TICKET_WORK_CHANGED'||code==='TICKET_WORK_INVALID'){setBasis(null);setPending(null);setNotice('The ticket changed or request was refused. Review current details before resubmitting.');}
  else setNotice('Outcome unconfirmed. Retry this same reference; do not enter a second recurrence.');}});}
 function submit(e:FormEvent){e.preventDefault();if(!basis||!basis.resolvedAt||pending||busy||!confirmed||issue.trim().length<10||next.trim().length<5)return;
  const m={commandId:crypto.randomUUID(),input:{expectedVersion:basis.version,resolvedAt:basis.resolvedAt,observedIssue:issue.trim(),nextAction:next.trim(),reviewed:true as const}};setPending(m);persist(m);}
 return <details><summary>Return recurring incident to active work</summary><section aria-label="Observed ticket recurrence" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Use when a previously resolved issue has returned. Record the observed problem and next diagnostic action; original resolution evidence and deadlines are retained.</p>
  {notice&&<p role="status">{notice}</p>}{pending?<button type="button" style={button} disabled={busy} onClick={()=>persist(pending)}>Retry original recurrence</button>:<>
   <button type="button" style={button} disabled={busy} onClick={review}>Review exact resolved ticket</button>
   {basis&&<form onSubmit={submit} style={{display:'grid',gap:8}}><strong>#{basis.number}: {basis.title}</strong><p>Previous resolution: {new Date(basis.resolvedAt!).toLocaleString()}</p>
    <label>Observed recurring issue<textarea style={field} required minLength={10} maxLength={3000} value={issue} onChange={e=>{setIssue(e.target.value);setConfirmed(false);}}/></label>
    <label>Next diagnostic action<textarea style={field} required minLength={5} maxLength={2000} value={next} onChange={e=>{setNext(e.target.value);setConfirmed(false);}}/></label>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the prior resolution and witnessed the issue recurring.</label>
    <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||issue.trim().length<10||next.trim().length<5}>Record recurrence and resume work</button>
   </form>}</>}
 </section></details>;
}
