'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskServiceTicket} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
const types={maintenance:'Maintenance',equipment:'Equipment issue',access:'Operational access',other:'Other facility need'} as const;
type WorkType=keyof typeof types;
type Command={commandId:string;expectedVersion:number;title:string;requestType:WorkType;priority:string;phiAcknowledged:true};
export function PulseDeskLinkedFacilityIntake({tenantKey,ticket,busy,operationsHref}:{tenantKey:string;ticket:PulseDeskServiceTicket;busy:boolean;operationsHref:string}){
 const {user,captureIdentity}=useAuth(),[title,setTitle]=useState(''),[kind,setKind]=useState<WorkType|' '>(' '),[priority,setPriority]=useState('normal'),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[notice,setNotice]=useState(''),[receiptId,setReceiptId]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id,ticket.id,ticket.version]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setTitle('');setKind(' ');setPriority('normal');setConfirmed(false);setRunning(false);setAttempt(null);setNotice('');setReceiptId('');};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const normalized=title.trim().replace(/\s+/g,' '),valid=normalized.length>=2&&normalized.length<=200&&Object.hasOwn(types,kind)&&['low','normal','high','critical'].includes(priority);
 async function save(recheck=false){
  if(!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||recheck&&!attempt||!recheck&&(!!attempt||!confirmed||!valid))return;
  const cmd=recheck?attempt!:{commandId:crypto.randomUUID(),expectedVersion:ticket.version,title:normalized,requestType:kind as WorkType,priority,phiAcknowledged:true as const};
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setAttempt(cmd);setConfirmed(false);setNotice('');
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/facility-intake';
  try{
   if(!recheck)try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},body:JSON.stringify(cmd)});}catch{/* Read exact receipt, never repeat the POST. */}
   if(!live())return;
   const res=await fetch(path+'?'+new URLSearchParams({commandId:cmd.commandId}),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey}});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!live())throw Error();
   const data=await res.json(),r=data.receipt;
   if(data.tenantId!==tenantKey||data.ticketId!==ticket.id||!r||r.commandId!==cmd.commandId||r.expectedVersion!==cmd.expectedVersion||r.title!==cmd.title||r.requestType!==cmd.requestType||r.priority!==cmd.priority||r.directorySiteId!==(ticket.directorySiteId??null)||r.departmentId!==(ticket.departmentId??null)||r.locationLabel!==(ticket.locationLabel??null)||typeof r.facilityId!=='string')throw Error();
   if(live()){setAttempt(null);setTitle('');setKind(' ');setConfirmed(false);setNotice('Exact linked facility request recorded. Open Facility requests in Operations to assign or track it. Ticket and notifications unchanged.');setReceiptId(r.facilityId);}
  }catch{if(live())setNotice('Facility request not confirmed. Recheck the exact saved request; do not submit another task.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey||ticket.archivedAt||['resolved','closed'].includes(ticket.status))return null;
 const lock=busy||running||!!attempt;
 return <details className="pds-card pds-form" aria-label="Linked facility request"><summary>Open related facility task</summary><p>Use this exact ticket's existing facility, department and physical location. Create an internal task only, without changing the service ticket, contacting a vendor or making clinical claims.</p><small>{ticket.humanId} | {ticket.locationLabel||'No location recorded'}</small>
 <div className="pds-inline" role="group" aria-label="Facility task type">{Object.entries(types).map(([k,v])=><button type="button" key={k} className="pds-secondary" aria-pressed={kind===k} disabled={lock} onClick={()=>{setKind(k as WorkType);setConfirmed(false);}}>{v}</button>)}</div>
 <label>Actual facility task<input maxLength={200} value={title} disabled={lock} onChange={e=>{setTitle(e.target.value);setConfirmed(false);}} placeholder="Describe the actual facility need"/></label>
 <label>Facility task priority<select value={priority} disabled={lock} onChange={e=>{setPriority(e.target.value);setConfirmed(false);}}>{['low','normal','high','critical'].map(p=><option key={p}>{p}</option>)}</select></label>
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={lock||!valid} onChange={e=>setConfirmed(e.target.checked)}/> I verified this task is needed for the exact current ticket; no patient or clinical information.</label>
 <button type="button" disabled={lock||!valid||!confirmed} onClick={()=>void save()}>Create linked facility request</button>{attempt&&<button type="button" className="pds-secondary" disabled={busy||running} onClick={()=>void save(true)}>Recheck exact linked facility request</button>}
 {notice&&<p role="status">{notice}</p>}{receiptId&&<a className="pds-secondary" href={operationsHref}>Open facility work in Operations</a>}</details>
}
