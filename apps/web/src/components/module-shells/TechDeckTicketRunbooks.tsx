'use client';
import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId,moduleShellApi,type TechDeckTicket,type TechDeckTicketRunbookInput,type TechDeckTicketRunbookPage,type TechDeckRunbookResolutionInput} from '@/lib/auth';
import TechDeckRunbookAttempt from './TechDeckRunbookAttempt';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
type Pending={ticketId:string;commandId:string;input:TechDeckTicketRunbookInput};
type ResolutionPending={ticketId:string;commandId:string;input:TechDeckRunbookResolutionInput};
type Request={ticketId:string;version:number;requestId:string;tenant:string;actor:string};
export default function TechDeckTicketRunbooks({tenant,actor,tickets,requestedId,onUpdated,requested,onBlocked}:{tenant:string;actor:string;tickets:TechDeckTicket[];requestedId?:string;onUpdated:(t:TechDeckTicket)=>void;requested?:Request;onBlocked?:(value:boolean)=>void}){
 const [selected,setSelected]=useState(requestedId??''),[page,setPage]=useState<TechDeckTicketRunbookPage|null>(null),[runbook,setRunbook]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [resolution,setResolution]=useState<TechDeckTicketRunbookPage['references'][number]|null>(null),[outcome,setOutcome]=useState(''),[verification,setVerification]=useState(''),[confirmResolution,setConfirmResolution]=useState(false),[resolutionPending,setResolutionPending]=useState<ResolutionPending|null>(null);
 const [attemptLock,setAttemptLock]=useState<string|null>(null);
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant,details=useRef<HTMLDetailsElement>(null),usedRequest=useRef(""),[receipt,setReceipt]=useState<{ticketId:string;resultEvidenceId:string;commentId:string;version:number}|null>(null);
 useEffect(()=>{onBlocked?.(Boolean(busy||pending||resolutionPending||attemptLock||resolution||runbook));},[busy,pending,resolutionPending,attemptLock,resolution,runbook,onBlocked]);
 useEffect(()=>{if(!requested||requested.tenant!==tenant||requested.actor!==actor||usedRequest.current===requested.requestId)return;usedRequest.current=requested.requestId;if(lock.current||pending||resolutionPending||attemptLock||resolution||runbook||!current())return;if(details.current){details.current.open=true;details.current.scrollIntoView({block:"nearest"});}void load(undefined,requested.ticketId,requested.version);},[requested]);
 const ticket=tickets.find(t=>t.id===selected);
 const canAttach=ticket?.assignedToUserId===actor&&!['resolved','closed'].includes(ticket?.status??'closed');
 async function read(id:string,after?:string,expectedVersion?:number){
  const p=await moduleShellApi.techdeck.ticketRunbooks(tenant,id,after);
  if(!current()||p.tenantId!==tenant||p.ticketId!==id||(expectedVersion!==undefined&&p.ticketVersion!==expectedVersion)||after&&(!page||page.ticketVersion!==p.ticketVersion))throw Error();
  setPage(old=>({...p,candidates:after?[...new Map([...(old?.candidates??[]),...p.candidates].map(d=>[d.id,d])).values()]:p.candidates}));
 }
 async function load(after?:string,id=selected,expectedVersion?:number){if(lock.current||pending||resolutionPending||attemptLock||!id||!current())return;lock.current=true;setBusy(true);setNotice('');if(!after){setSelected(id);setPage(null);setRunbook('');setConfirmed(false);setResolution(null);setReceipt(null);}
  try{if(expectedVersion!==undefined){const exact=tickets.find(t=>t.id===id&&t.tenantId===tenant&&t.assignedToUserId===actor&&t.version===expectedVersion&&!["closed","resolved"].includes(t.status));if(!exact)throw Error();}await read(id,after,expectedVersion);}catch{setPage(null);setNotice('Could not verify authorized runbooks for this exact ticket. Refresh before reviewing.');}finally{lock.current=false;setBusy(false);}}
 async function persist(m:Pending){if(lock.current||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await moduleShellApi.techdeck.attachTicketRunbook(tenant,m.ticketId,m.commandId,m.input);
   if(!current()||r.actorId!==actor||r.ticketId!==m.ticketId||r.commandId!==m.commandId||!r.evidenceId||r.input.runbookId!==m.input.runbookId||
     r.input.runbookVersion!==m.input.runbookVersion||r.input.ticketVersion!==m.input.ticketVersion)throw Error();
   setPending(null);setPage(null);setRunbook('');setConfirmed(false);setNotice('Reviewed runbook reference saved to this ticket. No script was executed and no status or approval changed.');await read(m.ticketId);
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(code==='TICKET_RUNBOOK_CHANGED'||code==='TICKET_RUNBOOK_NOT_FOUND'){setPending(null);setPage(null);setNotice('The ticket or runbook changed, or this exact revision is already attached. Review again.');}
   else setNotice('The reference could not be confirmed. Keep this form open and retry the original reference if pending.');}
  finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!page||!canAttach||pending||busy||attemptLock||!confirmed)return;
  const d=page.candidates.find(r=>r.id===runbook);if(!d||page.references.some(r=>r.runbookId===d.id&&r.version===d.version))return;
  const m={ticketId:page.ticketId,commandId:crypto.randomUUID(),input:{ticketVersion:page.ticketVersion,runbookId:d.id,runbookVersion:d.version,reviewed:true as const}};
  setPending(m);void persist(m);}
 async function recordResolution(m:ResolutionPending){
  if(lock.current||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await moduleShellApi.techdeck.resolveTicketWithRunbook(tenant,m.ticketId,m.commandId,m.input);
   if(!current()||r.actorId!==actor||r.ticketId!==m.ticketId||r.commandId!==m.commandId||r.referenceEvidenceId!==m.input.referenceEvidenceId||r.runbookId!==m.input.runbookId||
     r.runbookVersion!==m.input.runbookVersion||r.version!==m.input.ticketVersion+1||!r.resultEvidenceId||!r.commentId)throw Error();
   setReceipt({ticketId:r.ticketId,resultEvidenceId:r.resultEvidenceId,commentId:r.commentId,version:r.version});setResolutionPending(null);setResolution(null);setPage(null);setOutcome('');setVerification('');setConfirmResolution(false);
   setNotice('Technician-verified outcome recorded and ticket resolved. No script execution or client contact was asserted.');
   const t=await moduleShellApi.techdeck.get(m.ticketId);if(!current()||t.id!==m.ticketId||t.tenantId!==tenant||t.version<r.version)throw Error();
   onUpdated(t);await read(m.ticketId);
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(code==='TICKET_RUNBOOK_CHANGED'||code==='TICKET_RUNBOOK_NOT_FOUND'){setResolutionPending(null);setResolution(null);setPage(null);setNotice('Resolution not confirmed. The exact ticket or approved reference changed. Review again.');}
   else setNotice('Could not verify the latest outcome. Retry the original reference if pending; otherwise refresh the current ticket.');
  }finally{lock.current=false;setBusy(false);}
 }
 function submitResolution(e:FormEvent){e.preventDefault();if(!page||!canAttach||!resolution||!resolution.current||!confirmResolution||busy||pending||resolutionPending||attemptLock||outcome.trim().length<10||verification.trim().length<10)return;
  const m={ticketId:page.ticketId,commandId:crypto.randomUUID(),input:{ticketVersion:page.ticketVersion,runbookId:resolution.runbookId,runbookVersion:resolution.version,
    referenceEvidenceId:resolution.evidenceId,observedOutcome:outcome.trim(),verification:verification.trim(),reviewed:true as const}};
  setResolutionPending(m);void recordResolution(m);
 }
 return <details ref={details}><summary>Use a reviewed runbook on a ticket</summary><section aria-label="Ticket runbook references" style={panel}>
  <h3 style={{margin:0}}>Use a reviewed runbook on a ticket</h3><p>Find approved or published documentation, including reviewed imported Script Ops runbooks. Attach the exact current revision to your assigned incident, then reopen it directly. This never executes a script.</p>
  {notice&&<p role="status">{notice}</p>}{receipt&&<section style={panel} aria-label="Verified native runbook resolution receipt"><strong>Original resolution recorded at revision {receipt.version}</strong><small>Result evidence {receipt.resultEvidenceId}</small><small>Internal note {receipt.commentId}</small></section>}
  {resolutionPending?<button type="button" style={button} disabled={busy} onClick={()=>void recordResolution(resolutionPending)}>Retry original verified resolution</button>:pending?<button type="button" style={button} disabled={busy} onClick={()=>void persist(pending)}>Retry original runbook reference</button>:<>
   <label>Ticket<select style={field} value={selected} disabled={busy||!!attemptLock||!!resolution||!!runbook} onChange={e=>{setReceipt(null);setSelected(e.target.value);setPage(null);setRunbook('');setConfirmed(false);setResolution(null);}}><option value="">Choose ticket</option>{tickets.map(t=><option key={t.id} value={t.id}>#{t.number} - {t.title}</option>)}</select></label>
   <button type="button" style={button} disabled={!selected||busy||!!attemptLock||!!resolution||!!runbook} onClick={()=>void load()}>Load reviewed runbooks for this ticket</button>
   {page&&<><strong>#{ticket?.number}: {ticket?.title}</strong><small>Reviewed ticket revision {page.ticketVersion}</small><h4>Saved references</h4>{page.references.length===0&&<p>No authorized saved runbook references.</p>}{page.references.map(r=><article key={r.evidenceId} style={panel}><strong>{r.title} - saved revision {r.version}</strong>
    {r.current?<><a href={'/modules/techdeck/runbooks/'+r.runbookId} style={{...buttonStyles.primary,minHeight:44}}>Open exact reviewed runbook</a>{canAttach&&<button type="button" style={button} disabled={busy||!!attemptLock} onClick={()=>{setResolution(r);setOutcome('');setVerification('');setConfirmResolution(false);}}>Record observed resolution from this runbook</button>}{canAttach&&<TechDeckRunbookAttempt key={'attempt:'+r.evidenceId} tenant={tenant} actor={actor} ticketId={page.ticketId} ticketVersion={page.ticketVersion} reference={r} canWrite={!busy&&!resolution&&!pending&&!resolutionPending&&(!attemptLock||attemptLock===r.evidenceId)} onLock={v=>setAttemptLock(v?r.evidenceId:null)}/>}</>:<p>Current version or approval differs. Do not use this old reference as current instructions.</p>}</article>)}
    {resolution&&canAttach&&<form aria-label="Verified runbook resolution" style={{display:'grid',gap:8}} onSubmit={submitResolution}>
      <strong>Resolve with reviewed reference: {resolution.title} v{resolution.version}</strong>
      <p>Record only work and checks you actually performed. This will change the ticket to resolved; it does not execute a script, close the ticket, or send a reply.</p>
      <label>Observed outcome<textarea style={field} required minLength={10} maxLength={3000} value={outcome} disabled={busy} onChange={e=>{setOutcome(e.target.value);setConfirmResolution(false);}}/></label>
      <label>Verification performed<textarea style={field} required minLength={10} maxLength={3000} value={verification} disabled={busy} onChange={e=>{setVerification(e.target.value);setConfirmResolution(false);}}/></label>
      <label><input type="checkbox" checked={confirmResolution} disabled={busy} onChange={e=>setConfirmResolution(e.target.checked)}/> I personally verified the operational outcome and reviewed this exact reference.</label>
      <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmResolution||outcome.trim().length<10||verification.trim().length<10}>Record evidence and resolve ticket</button>
      <button type="button" style={button} disabled={busy} onClick={()=>setResolution(null)}>Cancel resolution review</button>
    </form>}
    {page.moreReferences&&<small>Showing the latest 100 authorized references.</small>}
    {canAttach&&!resolution?<form onSubmit={submit} style={{display:'grid',gap:8}}><label>Reviewed runbook<select style={field} required value={runbook} disabled={busy} onChange={e=>{setRunbook(e.target.value);setConfirmed(false);}}>
      <option value="">Choose a reviewed runbook</option>{page.candidates.filter(d=>!page.references.some(r=>r.runbookId===d.id&&r.version===d.version)).map(d=><option key={d.id} value={d.id}>{d.title} - v{d.version} ({d.status})</option>)}</select></label>
     {page.nextCursor&&<button type="button" style={button} disabled={busy} onClick={()=>void load(page.nextCursor!)}>Load more approved runbooks</button>}
     {runbook&&<a href={'/modules/techdeck/runbooks/'+runbook} target="_blank" rel="noopener noreferrer" style={button}>Review selected runbook first</a>}
     <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this documentation reference for the selected ticket.</label>
     <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!!attemptLock||!confirmed||!runbook}>Attach exact reviewed runbook</button>{runbook&&<button type="button" style={button} disabled={busy||!!attemptLock} onClick={()=>{setRunbook("");setConfirmed(false);}}>Discard reference selection</button>}</form>:!canAttach?<p>Only the currently assigned technician may attach another reference.</p>:null}</>}
  </>}
 </section></details>;
}
