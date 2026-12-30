'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskAssignee,type PulseDeskServiceConfiguration,type PulseDeskServiceTicket} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
type Route={assignedToUserId:string|null;queueId:string|null;teamId:string|null};type Pin={id:string;expectedVersion:number};type Command=Route&{commandId:string;tickets:Pin[];confirmed:true};
const same=(a:Route,b:Route)=>a.assignedToUserId===b.assignedToUserId&&a.queueId===b.queueId&&a.teamId===b.teamId;
const empty:Route={assignedToUserId:null,queueId:null,teamId:null};
export function PulseDeskBulkAssignment({tenantKey,tickets,selected,configuration,assignees,busy,onSaved}:{tenantKey:string;tickets:PulseDeskServiceTicket[];selected:Set<string>;configuration:PulseDeskServiceConfiguration|null;assignees:PulseDeskAssignee[];busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[route,setRoute]=useState<Route>(empty),[review,setReview]=useState<Pin[]|null>(null),[confirmed,setConfirmed]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[running,setRunning]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id]),latest=useRef(scope),pending=useRef<AbortController|null>(null);latest.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setRoute(empty);setReview(null);setConfirmed(false);setAttempt(null);setRunning(false);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const rows=tickets.filter(r=>selected.has(r.id)),pins=rows.map(r=>({id:r.id,expectedVersion:r.version})).sort((a,b)=>a.id.localeCompare(b.id)),queues=configuration?.queues.filter(q=>q.active)??[],teams=configuration?.teams.filter(t=>t.active)??[];
 const current=selected.size===rows.length&&rows.length>=2&&rows.length<=20&&rows.every(r=>!r.archivedAt&&!['resolved','closed'].includes(r.status)&&Number.isSafeInteger(r.version)&&r.version>0&&!same(r,route));
 const valid=!!configuration&&!!(route.assignedToUserId||route.queueId||route.teamId)&&(!route.assignedToUserId||assignees.some(a=>a.id===route.assignedToUserId))&&(!route.queueId||queues.some(q=>q.id===route.queueId))&&(!route.teamId||teams.some(t=>t.id===route.teamId&&(!t.queueId||t.queueId===route.queueId)));
 const reviewCurrent=review&&JSON.stringify(review)===JSON.stringify(pins)&&current&&valid;
 function change(next:Route){setRoute(next);setReview(null);setConfirmed(false);setNotice('');}
 const describe=(r:Route)=>`${assignees.find(a=>a.id===r.assignedToUserId)?.name??(r.assignedToUserId?'Unavailable operator':'Unassigned')} / ${queues.find(q=>q.id===r.queueId)?.name??(r.queueId?'Unavailable queue':'No queue')} / ${teams.find(t=>t.id===r.teamId)?.name??(r.teamId?'Unavailable team':'No team')}`;
 async function save(recheck=false){
  if(!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||recheck&&!attempt||!recheck&&(!!attempt||!reviewCurrent||!confirmed))return;
  const cmd=recheck?attempt!:{...route,commandId:crypto.randomUUID(),tickets:review!,confirmed:true as const},c=new AbortController(),identity=captureIdentity(user),live=()=>!c.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=c;setAttempt(cmd);setRunning(true);setConfirmed(false);setNotice('');
  const path='/api/modules/pulsedesk/tickets/bulk-assignment';
  try{if(!recheck)try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},body:JSON.stringify(cmd)});}catch{/* exact read-only receipt recovery */}
   if(!live())return;const r=await fetch(path+'?commandId='+encodeURIComponent(cmd.commandId),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantKey}});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();const data=await r.json(),saved=data.receipt;
   if(data.tenantId!==tenantKey||!saved||saved.commandId!==cmd.commandId||!same(saved,cmd)||!Array.isArray(saved.tickets)||saved.tickets.length!==cmd.tickets.length||new Set(saved.tickets.map((p:any)=>p.id)).size!==cmd.tickets.length||cmd.tickets.some(p=>!saved.tickets.some((s:any)=>s.id===p.id&&s.expectedVersion===p.expectedVersion&&s.savedVersion===p.expectedVersion+1&&typeof s.assignmentId==='string')))throw Error();
   if(live()){setAttempt(null);setReview(null);setRoute(empty);setNotice(`Exact destination recorded for ${cmd.tickets.length} tickets. Assignment history preserved. No messages sent.`);onSaved();}
  }catch{if(live())setNotice('Batch assignment not confirmed. Recheck the original exact receipt; do not send another batch.');}finally{if(pending.current===c){pending.current=null;setRunning(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey)return null;
 const lock=busy||running||!!attempt;
 const common=rows.length>=2&&rows.length<=20&&selected.size===rows.length&&rows.every(r=>!r.archivedAt&&!['resolved','closed'].includes(r.status)&&r.queueId===rows[0].queueId&&r.teamId===rows[0].teamId)?{queueId:rows[0].queueId,teamId:rows[0].teamId}:null;
 const keepRoute=common&&(!common.queueId||queues.some(q=>q.id===common.queueId))&&(!common.teamId||teams.some(t=>t.id===common.teamId&&(!t.queueId||t.queueId===common.queueId)));

 return <details className="pds-card pds-form" aria-label="Batch ticket assignment"><summary>Route selected tickets together</summary><p>Assign two to twenty explicit current open tickets to the same eligible destination. All selected tickets are checked and committed together; no membership, messages or billing are created.</p><p>{selected.size} selected. {selected.size!==rows.length?'Some selections are not currently visible; return to the original list.':''}</p>
 {keepRoute&&common&&assignees.some(a=>a.id===user.id)&&rows.every(r=>r.assignedToUserId!==user.id)&&<button type="button" className="pds-secondary" style={{minHeight:44}} disabled={lock||!!review} onClick={()=>change({...common,assignedToUserId:user.id})}>Take selected tickets · keep common queue and team</button>}
 <label>Batch operator<select value={route.assignedToUserId??''} disabled={lock||!!review} onChange={e=>change({...route,assignedToUserId:e.target.value||null})}><option value="">Unassigned</option>{assignees.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
 <label>Batch queue<select value={route.queueId??''} disabled={lock||!!review} onChange={e=>change({...route,queueId:e.target.value||null})}><option value="">No queue</option>{queues.map(q=><option key={q.id} value={q.id}>{q.name}</option>)}</select></label>
 <label>Batch team<select value={route.teamId??''} disabled={lock||!!review} onChange={e=>{const t=teams.find(t=>t.id===e.target.value);change({...route,teamId:t?.id??null,queueId:t?.queueId??route.queueId});}}><option value="">No team</option>{teams.map(t=><option key={t.id} value={t.id}>{t.name}{t.queueId?' (sets queue)':''}</option>)}</select></label>
 {!review&&<button type="button" style={{minHeight:44}} disabled={lock||!current||!valid} onClick={()=>setReview(pins)}>Review exact batch route</button>}
 {review&&<section aria-label="Exact selected ticket review"><strong>New destination: {describe(route)}</strong>{reviewCurrent?rows.map(r=><p key={r.id}>{r.humanId} v{r.version}: {describe(r)}</p>):<p role="alert">Selection, ticket version or routing changed. Reopen the exact review.</p>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={lock||!reviewCurrent} onChange={e=>setConfirmed(e.target.checked)}/> Confirm the same destination for every exact selected ticket.</label><button type="button" disabled={lock||!reviewCurrent||!confirmed} onClick={()=>void save()}>Assign exact ticket batch</button><button className="pds-secondary" type="button" disabled={lock} onClick={()=>{setReview(null);setConfirmed(false);}}>Edit batch review</button></section>}
 {attempt&&<button type="button" className="pds-secondary" disabled={busy||running} onClick={()=>void save(true)}>Recheck exact assignment batch</button>}{notice&&<p role="status">{notice}</p>}
 </details>;
}
