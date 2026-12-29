'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId,moduleShellApi,type TechDeckTicket,type TechDeckTicketRunbookInput,type TechDeckTicketRunbookPage} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
type Pending={ticketId:string;commandId:string;input:TechDeckTicketRunbookInput};
export default function TechDeckTicketRunbooks({tenant,actor,tickets,requestedId}:{tenant:string;actor:string;tickets:TechDeckTicket[];requestedId?:string}){
 const [selected,setSelected]=useState(requestedId??''),[page,setPage]=useState<TechDeckTicketRunbookPage|null>(null),[runbook,setRunbook]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant;
 const ticket=tickets.find(t=>t.id===selected);
 const canAttach=ticket?.assignedToUserId===actor&&!['resolved','closed'].includes(ticket?.status??'closed');
 async function read(id:string,after?:string){
  const p=await moduleShellApi.techdeck.ticketRunbooks(tenant,id,after);
  if(!current()||p.tenantId!==tenant||p.ticketId!==id||after&&(!page||page.ticketVersion!==p.ticketVersion))throw Error();
  setPage(old=>({...p,candidates:after?[...new Map([...(old?.candidates??[]),...p.candidates].map(d=>[d.id,d])).values()]:p.candidates}));
 }
 async function load(after?:string){if(lock.current||pending||!selected||!current())return;lock.current=true;setBusy(true);setNotice('');if(!after){setPage(null);setRunbook('');setConfirmed(false);}
  try{await read(selected,after);}catch{setPage(null);setNotice('Could not verify authorized runbooks for this exact ticket. Refresh before reviewing.');}finally{lock.current=false;setBusy(false);}}
 async function persist(m:Pending){if(lock.current||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await moduleShellApi.techdeck.attachTicketRunbook(tenant,m.ticketId,m.commandId,m.input);
   if(!current()||r.actorId!==actor||r.ticketId!==m.ticketId||r.commandId!==m.commandId||!r.evidenceId||r.input.runbookId!==m.input.runbookId||
     r.input.runbookVersion!==m.input.runbookVersion||r.input.ticketVersion!==m.input.ticketVersion)throw Error();
   setPending(null);setPage(null);setRunbook('');setConfirmed(false);setNotice('Reviewed runbook reference saved to this ticket. No script was executed and no status or approval changed.');await read(m.ticketId);
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(code==='TICKET_RUNBOOK_CHANGED'||code==='TICKET_RUNBOOK_NOT_FOUND'){setPending(null);setPage(null);setNotice('The ticket or runbook changed, or this exact revision is already attached. Review again.');}
   else setNotice('The reference could not be confirmed. Keep this form open and retry the original reference if pending.');}
  finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!page||!canAttach||pending||busy||!confirmed)return;
  const d=page.candidates.find(r=>r.id===runbook);if(!d||page.references.some(r=>r.runbookId===d.id&&r.version===d.version))return;
  const m={ticketId:page.ticketId,commandId:crypto.randomUUID(),input:{ticketVersion:page.ticketVersion,runbookId:d.id,runbookVersion:d.version,reviewed:true as const}};
  setPending(m);void persist(m);}
 return <details><summary>Use a reviewed runbook on a ticket</summary><section aria-label="Ticket runbook references" style={panel}>
  <h3 style={{margin:0}}>Use a reviewed runbook on a ticket</h3><p>Find approved or published documentation, including reviewed imported Script Ops runbooks. Attach the exact current revision to your assigned incident, then reopen it directly. This never executes a script.</p>
  {notice&&<p role="status">{notice}</p>}
  {pending?<button type="button" style={button} disabled={busy} onClick={()=>void persist(pending)}>Retry original runbook reference</button>:<>
   <label>Ticket<select style={field} value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);setPage(null);setRunbook('');setConfirmed(false);}}><option value="">Choose ticket</option>{tickets.map(t=><option key={t.id} value={t.id}>#{t.number} - {t.title}</option>)}</select></label>
   <button type="button" style={button} disabled={!selected||busy} onClick={()=>void load()}>Load reviewed runbooks for this ticket</button>
   {page&&<><h4>Saved references</h4>{page.references.length===0&&<p>No authorized saved runbook references.</p>}{page.references.map(r=><article key={r.evidenceId} style={panel}><strong>{r.title} - saved revision {r.version}</strong>
    {r.current?<a href={'/modules/techdeck/runbooks/'+r.runbookId} style={{...buttonStyles.primary,minHeight:44}}>Open exact reviewed runbook</a>:<p>Current version or approval differs. Do not use this old reference as current instructions.</p>}</article>)}
    {page.moreReferences&&<small>Showing the latest 100 authorized references.</small>}
    {canAttach?<form onSubmit={submit} style={{display:'grid',gap:8}}><label>Reviewed runbook<select style={field} required value={runbook} disabled={busy} onChange={e=>{setRunbook(e.target.value);setConfirmed(false);}}>
      <option value="">Choose a reviewed runbook</option>{page.candidates.filter(d=>!page.references.some(r=>r.runbookId===d.id&&r.version===d.version)).map(d=><option key={d.id} value={d.id}>{d.title} - v{d.version} ({d.status})</option>)}</select></label>
     {page.nextCursor&&<button type="button" style={button} disabled={busy} onClick={()=>void load(page.nextCursor!)}>Load more approved runbooks</button>}
     {runbook&&<a href={'/modules/techdeck/runbooks/'+runbook} target="_blank" rel="noopener noreferrer" style={button}>Review selected runbook first</a>}
     <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this documentation reference for the selected ticket.</label>
     <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||!runbook}>Attach exact reviewed runbook</button></form>:<p>Only the currently assigned technician may attach another reference.</p>}</>}
  </>}
 </section></details>;
}
