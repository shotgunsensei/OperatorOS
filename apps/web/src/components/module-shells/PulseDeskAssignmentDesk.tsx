"use client";
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,moduleShellApi,type PulseDeskAssignee,type PulseDeskServiceConfiguration,type PulseDeskServiceTicket,type PulseDeskServiceTicketDetail} from '@/lib/auth';

import {useAuth} from '@/components/AuthProvider';

type Route={assignedToUserId:string|null;queueId:string|null;teamId:string|null};
const same=(a:Route,b:Route)=>a.assignedToUserId===b.assignedToUserId&&a.queueId===b.queueId&&a.teamId===b.teamId;
const routeOf=(r:Route):Route=>({assignedToUserId:r.assignedToUserId,queueId:r.queueId,teamId:r.teamId});
export function PulseDeskAssignmentDesk({tenantKey,ticket,history,configuration,assignees,busy,onSaved}:{tenantKey:string;ticket:PulseDeskServiceTicket;history:PulseDeskServiceTicketDetail['assignments'];configuration:PulseDeskServiceConfiguration|null;assignees:PulseDeskAssignee[];busy:boolean;onSaved:()=>void}){
 const [draft,setDraft]=useState<Route>(()=>routeOf(ticket)),[review,setReview]=useState(false),[pending,setPending]=useState(false),[uncertain,setUncertain]=useState(false),[message,setMessage]=useState('');
 const {user,captureIdentity}=useAuth();const scope=JSON.stringify([tenantKey,user?.id,ticket.id,ticket.version]);const current=useRef(scope);current.current=scope;
 const lock=useRef(false);const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false};},[scope]);
 const queues=configuration?.queues??[],teams=configuration?.teams??[];
 const eligible=(r:Route)=>Boolean(configuration)&&(!r.assignedToUserId||assignees.some(a=>a.id===r.assignedToUserId))&&(!r.queueId||queues.some(q=>q.active&&q.id===r.queueId))&&(!r.teamId||teams.some(t=>t.active&&t.id===r.teamId&&(!t.queueId||t.queueId===r.queueId)));
 const former=history.filter(a=>a.endedAt&&!same(a,ticket)&&eligible(a)).sort((a,b)=>Date.parse(b.endedAt!)-Date.parse(a.endedAt!))[0];
 const label=(rows:Array<{id:string;name:string}>,id:string|null,fallback:string)=>id?rows.find(r=>r.id===id)?.name??'Unavailable recorded selection':fallback;
 const describe=(r:Route)=>`${label(assignees,r.assignedToUserId,'Unassigned')} / ${label(queues,r.queueId,'No queue')} / ${label(teams,r.teamId,'No team')}`;
 const disabled=busy||pending||uncertain,canSave=eligible(draft)&&!same(draft,ticket);
 async function save(){
  if(!user||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||lock.current||disabled||!review||!canSave)return;
  const identity=captureIdentity(user),live=()=>mounted.current&&identity()&&current.current===scope&&getActiveTenantId()===tenantKey;
  lock.current=true;setPending(true);setMessage('');
  try{
   const result=await moduleShellApi.pulsedesk.assignServiceTicket(ticket.id,{expectedVersion:ticket.version,...draft}) as {ticket?:PulseDeskServiceTicket;assignment?:Route&{id:string}};
   if(!result.ticket||result.ticket.id!==ticket.id||result.ticket.version!==ticket.version+1||!same(result.ticket,draft)||!result.assignment?.id||!same(result.assignment,draft))throw new Error('Exact assignment receipt unavailable');
   if(live()){setMessage('Exact ticket assignment saved.');setUncertain(true);onSaved();}
  }catch{if(live()){setUncertain(true);setMessage('Assignment outcome needs a fresh ticket read. No retry was sent.');}}
  finally{lock.current=false;if(live())setPending(false);}
 }
 if(!user||getActiveTenantId()!==tenantKey)return null;
 return <section aria-label="Ticket assignment desk" style={{display:'grid',gap:10,padding:12,border:'1px solid currentColor',borderRadius:12}}>
  <h4>Route ticket work</h4><p><strong>Current:</strong> {describe(ticket)}</p>
  {assignees.some(a=>a.id===user.id)&&ticket.assignedToUserId!==user.id&&eligible({...routeOf(ticket),assignedToUserId:user.id})&&<button type="button" className="pds-secondary" style={{minHeight:44}} disabled={disabled||review} onClick={()=>{setDraft({...routeOf(ticket),assignedToUserId:user.id});setMessage('Your account loaded with the current queue and team preserved. Review before assigning.');}}>Take this ticket · keep queue and team</button>}
  {former&&<div><p>Previous eligible assignment: {describe(former)}</p><button type="button" style={{minHeight:44}} disabled={disabled||review} onClick={()=>{setDraft(routeOf(former));setMessage('Previous route loaded for review. Nothing changed yet.');}}>Restore previous route draft</button></div>}
  <label>Assigned operator<select value={draft.assignedToUserId??''} disabled={disabled||review} onChange={e=>setDraft(d=>({...d,assignedToUserId:e.target.value||null}))}><option value="">Unassigned</option>{draft.assignedToUserId&&!assignees.some(a=>a.id===draft.assignedToUserId)&&<option value={draft.assignedToUserId} disabled>Unavailable recorded operator</option>}{assignees.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
  <label>Assigned queue<select value={draft.queueId??''} disabled={disabled||review} onChange={e=>setDraft(d=>({...d,queueId:e.target.value||null}))}><option value="">No queue</option>{draft.queueId&&!queues.some(q=>q.active&&q.id===draft.queueId)&&<option value={draft.queueId} disabled>Unavailable recorded queue</option>}{queues.filter(q=>q.active).map(q=><option key={q.id} value={q.id}>{q.name}</option>)}</select></label>
  <label>Assigned team<select value={draft.teamId??''} disabled={disabled||review} onChange={e=>setDraft(d=>{const t=teams.find(t=>t.active&&t.id===e.target.value);return {...d,teamId:t?.id??null,queueId:t?.queueId??d.queueId};})}><option value="">No team</option>{draft.teamId&&!teams.some(t=>t.active&&t.id===draft.teamId)&&<option value={draft.teamId} disabled>Unavailable recorded team</option>}{teams.filter(t=>t.active).map(t=><option key={t.id} value={t.id}>{t.name}{t.queueId?' (sets its queue)':''}</option>)}</select></label>
  {!eligible(draft)&&<p role="status">Choose currently available routing. A team with a linked queue must use that queue.</p>}
  {review?<div role="group" aria-label="Exact routing review"><p>{ticket.humanId} version {ticket.version}</p><p><strong>New route:</strong> {describe(draft)}</p><p>Only the ticket assignment will change; no membership or external contact is created.</p><button type="button" style={{minHeight:44}} disabled={disabled||!canSave} onClick={()=>void save()}>Confirm exact assignment</button><button type="button" className="pds-secondary" disabled={disabled} onClick={()=>setReview(false)}>Edit route</button></div>:<button type="button" style={{minHeight:44}} disabled={disabled||!canSave} onClick={()=>setReview(true)}>Review ticket route</button>}
  {message&&<p role="status">{message}</p>}{uncertain&&<button type="button" disabled={busy||pending} onClick={onSaved}>Refresh this ticket before another assignment</button>}
 </section>;
}
