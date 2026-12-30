'use client';
import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId,moduleShellApi,type TechDeckTicket,type TechDeckDispatchInput,type TechDeckDispatchReceipt} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={ticketId:string;commandId:string;input:TechDeckDispatchInput};
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const same=(a:TechDeckDispatchInput,b:TechDeckDispatchInput)=>a.expectedVersion===b.expectedVersion&&a.expectedAssigneeId===b.expectedAssigneeId&&a.assignedToUserId===b.assignedToUserId&&a.reason===b.reason&&a.reviewed===true;
const open=(t:TechDeckTicket)=>!['closed','resolved'].includes(t.status);
type Request={ticketId:string;version:number;assignee:string|null;requestId:string;tenant:string;actor:string};
export default function TechDeckDispatchDesk({tenant,actor,tickets,onUpdated,requested,onBlocked}:{tenant:string;actor:string;tickets:TechDeckTicket[];onUpdated:(t:TechDeckTicket)=>void;requested?:Request;onBlocked?:(value:boolean)=>void}){
 const [selected,setSelected]=useState(''),[basis,setBasis]=useState<TechDeckTicket|null>(null),[roster,setRoster]=useState<{id:string;name:string}[]>([]),[next,setNext]=useState<string|null>(null);
 const [target,setTarget]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Marker|null>(null),[ready,setReady]=useState(false),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),details=useRef<HTMLDetailsElement>(null),usedRequest=useRef(""),[receipt,setReceipt]=useState<TechDeckDispatchReceipt|null>(null),key='techdeck-dispatch:'+JSON.stringify([tenant,actor]),current=()=>getActiveTenantId()===tenant;
 useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!uuid(m.ticketId)||!uuid(m.commandId)||!Number.isSafeInteger(m.input?.expectedVersion)||m.input.reviewed!==true)throw Error();setPending(m);}}
  catch{setBlocked(true);}finally{setReady(true);}},[key]);
 useEffect(()=>{onBlocked?.(Boolean(basis||busy||blocked||pending));},[basis,busy,blocked,pending,onBlocked]);
 useEffect(()=>{if(!ready||!requested||requested.tenant!==tenant||requested.actor!==actor||usedRequest.current===requested.requestId)return;usedRequest.current=requested.requestId;if(lock.current||pending||basis||blocked||!current())return;if(details.current){details.current.open=true;details.current.scrollIntoView({block:"nearest"});}void load(requested.ticketId,undefined,requested);},[requested,ready]);
 async function load(id:string,after?:string,expected?:Request){
  if(lock.current||pending||blocked||!ready||!current()||!id)return;lock.current=true;setBusy(true);setNotice('');
  if(!after){setSelected(id);setBasis(null);setRoster([]);setTarget('');setReason('');setConfirmed(false);setReceipt(null);}
  try{
   const [ticket,page]=await Promise.all([moduleShellApi.techdeck.get(id),moduleShellApi.techdeck.dispatchAssignees(tenant,after)]);
   if(!current()||ticket.id!==id||ticket.tenantId!==tenant||page.tenantId!==tenant||!open(ticket)||!Number.isSafeInteger(ticket.version)||
    page.assignees.some(m=>!uuid(m.id)||typeof m.name!=='string')||expected&&(ticket.version!==expected.version||ticket.assignedToUserId!==expected.assignee))throw Error();
   if(after&&(!basis||ticket.version!==basis.version||ticket.assignedToUserId!==basis.assignedToUserId))throw Error();
   setBasis(ticket);setRoster(old=>[...new Map([...(after?old:[]),...page.assignees].map(m=>[m.id,m])).values()]);setNext(page.nextCursor);
  }catch{setBasis(null);setRoster([]);setNext(null);setNotice('Could not verify the current active ticket and eligible technicians. Refresh before reviewing.');}
  finally{lock.current=false;setBusy(false);}
 }
 async function persist(m:Marker){
  if(lock.current||blocked||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{
   const r=await moduleShellApi.techdeck.dispatchTicket(tenant,m.ticketId,m.commandId,m.input);
   if(!current()||r.actorId!==actor||r.commandId!==m.commandId||r.ticketId!==m.ticketId||!same(r.input,m.input)||r.version!==m.input.expectedVersion+1||!Number.isFinite(Date.parse(r.recordedAt)))throw Error();
   setReceipt(r);sessionStorage.removeItem(key);setPending(null);setBasis(null);setTarget('');setReason('');setConfirmed(false);
   setNotice('Exact technician dispatch recorded. Refreshing the current ticket; status, priority and SLA deadlines were not changed.');
   const t=await moduleShellApi.techdeck.get(m.ticketId);if(!current()||t.tenantId!==tenant||t.id!==m.ticketId||t.version<r.version)throw Error();
   onUpdated(t);setNotice(t.version===r.version&&t.assignedToUserId===m.input.assignedToUserId?'Technician assignment recorded and current ticket verified.':'Original dispatch recorded; the ticket has a later revision. Review current ownership before another action.');
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(code==='TICKET_DISPATCH_CHANGED'){sessionStorage.removeItem(key);setPending(null);setBasis(null);setRoster([]);setConfirmed(false);setNotice('No new dispatch confirmed. Current ownership, ticket version or technician eligibility changed. Review again.');}
   else setNotice('Could not confirm the latest dispatch outcome. Recover the original reference or reload the ticket before another action.');
  }finally{lock.current=false;setBusy(false);}
 }
 function submit(e:FormEvent){e.preventDefault();if(!basis||!confirmed||busy||blocked||pending||reason.trim().length<3)return;
  const newId=target==='unassigned'?null:target;if(newId===basis.assignedToUserId||(newId!==null&&!roster.some(r=>r.id===newId)))return;
  const m={ticketId:basis.id,commandId:crypto.randomUUID(),input:{expectedVersion:basis.version,expectedAssigneeId:basis.assignedToUserId,assignedToUserId:newId,reason:reason.trim(),reviewed:true as const}};
  try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void persist(m);
 }
 const name=(id:string|null)=>id===null?'Unassigned':roster.find(m=>m.id===id)?.name??'Current technician (not in loaded roster)';
 return <details ref={details}><summary>Dispatch and reassign technician</summary><section aria-label="Technician dispatch" style={panel}>
  <h3 style={{margin:0}}>Dispatch and reassign technician</h3><p style={{margin:0,color:semantic.textMuted}}>Assign an exact active incident to a currently eligible technician. Ownership changes are logged with an internal reason and do not change status, priority or deadlines.</p>
  {notice&&<p role="status">{notice}</p>}{receipt&&<section aria-label="Verified original technician dispatch" style={panel}><strong>Original dispatch recorded at ticket revision {receipt.version}</strong><small>Reference {receipt.commandId} · {new Date(receipt.recordedAt).toLocaleString()}</small><span>Assigned technician: {receipt.input.assignedToUserId===null?"Unassigned":roster.find(m=>m.id===receipt.input.assignedToUserId)?.name??receipt.input.assignedToUserId}</span><span>Recorded internal reason: {receipt.input.reason}</span><small>Historical assignment, not current ownership.</small></section>}{blocked&&<p role="alert">Saved dispatch recovery cannot be verified. Reconcile the original ticket before another assignment.</p>}
  {pending?<button type="button" style={button} disabled={busy||blocked} onClick={()=>void persist(pending)}>Retry original technician dispatch</button>:<>
   <label>Active ticket<select style={field} value={selected} disabled={!ready||busy||blocked||!!basis} onChange={e=>{setSelected(e.target.value);setBasis(null);setRoster([]);setConfirmed(false);setNext(null);}}><option value="">Select an active incident</option>{tickets.filter(open).map(t=><option key={t.id} value={t.id}>#{t.number} — {t.title}</option>)}</select></label>
   <button type="button" style={button} disabled={!ready||busy||blocked||!!basis||!selected} onClick={()=>void load(selected)}>Review exact ticket and technicians</button>
   {basis&&<form style={{display:'grid',gap:8}} onSubmit={submit}><strong>#{basis.number}: {basis.title}</strong><p>Current ownership: {name(basis.assignedToUserId)} · Revision {basis.version}</p>
    {next&&<button type="button" style={button} disabled={busy} onClick={()=>void load(basis.id,next)}>Load more eligible technicians</button>}
    <div role="group" aria-label="Eligible technician quick pick" style={{display:"flex",gap:6,flexWrap:"wrap"}}>{roster.filter(m=>m.id!==basis.assignedToUserId).slice(0,8).map(m=><button key={m.id} type="button" aria-pressed={target===m.id} style={{...(target===m.id?buttonStyles.primary:buttonStyles.secondary),minHeight:44,minWidth:90}} disabled={busy} onClick={()=>{setTarget(m.id);setConfirmed(false);}}>{m.name}</button>)}</div><label>New technician<select style={field} value={target} required disabled={busy} onChange={e=>{setTarget(e.target.value);setConfirmed(false);}}><option value="">Choose a technician</option><option value="unassigned">Return to unassigned queue</option>{roster.filter(m=>m.id!==basis.assignedToUserId).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
    <label>Internal handoff reason<textarea style={field} value={reason} required minLength={3} maxLength={240} disabled={busy} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
    <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the current ticket owner and selected technician.</label>
    <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||!target||(target==='unassigned'?basis.assignedToUserId===null:target===basis.assignedToUserId)||reason.trim().length<3}>Record reviewed technician dispatch</button><button type="button" style={button} disabled={busy} onClick={()=>{setBasis(null);setRoster([]);setSelected("");setTarget("");setReason("");setConfirmed(false);setNotice("Unsaved technician dispatch discarded.");}}>Discard unsaved dispatch review</button>
   </form>}</>}
 </section></details>;
}
