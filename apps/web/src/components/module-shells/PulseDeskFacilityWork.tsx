'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskAssignee} from '@/lib/auth';
const decisions={assign:'Assign existing qualified operator',start:'Start actual facility work',resolve:'Record actual work resolved',close:'Independently verify and close',return:'Work remains: return to assigned'} as const;
type Action=keyof typeof decisions;
type Facility={id:string;tenantId:string;title:string;status:string;version:number;assignedToUserId:string|null;requestType:string;priority:string;locationLabel:string|null;ticketId:string|null};
type Review={tenantId:string;request:Facility;actions:Action[];receipt:{id:string;expectedVersion:number;savedVersion:number;commandId:string|null;action:Action;assignee:string;fromStatus:string;toStatus:string;recordedAt:string}|null};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
function valid(value:unknown,t:string):value is Facility{const r=value as Facility;return !!r&&uuid(r.id)&&r.tenantId===t&&typeof r.title==='string'&&['new','assigned','in_progress','resolved','closed','cancelled'].includes(r.status)&&Number.isInteger(r.version)&&r.version>0&&(r.assignedToUserId===null||uuid(r.assignedToUserId))&&typeof r.requestType==='string'&&typeof r.priority==='string'&&(r.locationLabel===null||typeof r.locationLabel==='string')&&(r.ticketId===null||uuid(r.ticketId));}
function FacilityCard({tenantKey,row,assignees,busy,onSaved}:{tenantKey:string;row:Facility;assignees:PulseDeskAssignee[];busy:boolean;onSaved:()=>void}){
 const [view,setView]=useState<Review|null>(null),[action,setAction]=useState<Action|''>(''),[assignee,setAssignee]=useState(''),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,row.id,row.version]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setAction('');setAssignee('');setConfirmed(false);setNotice('');setRunning(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const exact=view?.request.version===row.version&&view.request.status===row.status&&view.request.assignedToUserId===row.assignedToUserId;
 async function run(write=false){
  if(busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||write&&(!exact||!confirmed||!action||!view?.actions.includes(action)||action==='assign'&&!assignees.some(a=>a.id===assignee)))return;
  const body=write?{expectedVersion:row.version,commandId:crypto.randomUUID(),action,assignee:action==='assign'?assignee:null,confirmed:true}:undefined;
  const ctl=new AbortController(),live=()=>!ctl.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setView(null);setRunning(true);setNotice('');setConfirmed(false);
  const path='/api/modules/pulsedesk/facility-requests/'+encodeURIComponent(row.id)+'/work';
  async function read(payload?:object){if(!live())throw Error();const r=await fetch(path,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<Review>;}
  try{if(body)try{await read(body);}catch{/* Recover exact receipt by read; never retry a write. */}
   const v=await read();
   if(v.tenantId!==tenantKey||!valid(v.request,tenantKey)||v.request.id!==row.id||v.request.version<row.version||!Array.isArray(v.actions)||new Set(v.actions).size!==v.actions.length||v.actions.some(a=>!Object.hasOwn(decisions,a))||v.receipt!==null&&(!uuid(v.receipt?.id)||!uuid(v.receipt.assignee)||v.receipt.commandId!==null&&!uuid(v.receipt.commandId)||!Number.isInteger(v.receipt.expectedVersion)||v.receipt.savedVersion!==v.receipt.expectedVersion+1||v.receipt.savedVersion>v.request.version||!Object.hasOwn(decisions,v.receipt.action)||!Number.isFinite(Date.parse(v.receipt.recordedAt))))throw Error();
   if(live()){setView(v);setAction('');setAssignee('');if(body){const saved=v.receipt?.commandId===body.commandId&&v.receipt.expectedVersion===body.expectedVersion&&v.receipt.action===body.action&&v.receipt.savedVersion===v.request.version&&v.receipt.toStatus===v.request.status&&v.receipt.assignee===v.request.assignedToUserId&&(body.action!=='assign'||v.receipt.assignee===body.assignee);setNotice(saved?'Exact facility work decision recorded. Linked ticket and notifications unchanged.':'Decision not confirmed. Refresh this task before continuing.');if(saved)onSaved();}}
  }catch{if(live())setNotice('Exact facility task not available to this account. Refresh before continuing.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 const current=view?.request??row;
 return <details className="pds-card pds-form" aria-label={'Facility task '+row.title}><summary style={{fontWeight:750,minHeight:44,cursor:'pointer'}}>{row.title} | {current.status.replaceAll('_',' ')}</summary>
 <p>{row.requestType.replaceAll('_',' ')} | {row.priority}{row.locationLabel?' | '+row.locationLabel:''}</p>
 <small>{current.assignedToUserId?'Assigned: '+(assignees.find(a=>a.id===current.assignedToUserId)?.name??'Existing operator '+current.assignedToUserId.slice(-6)):'Unassigned'}{row.ticketId?' | Linked service ticket stays separate':''}</small>
 <button type="button" className="pds-secondary" disabled={busy||running} onClick={()=>void run()}>Review exact facility work</button>
 {view&&<>{view.receipt&&<p><strong>Recorded:</strong> {decisions[view.receipt.action]} | {new Date(view.receipt.recordedAt).toLocaleString()}{view.receipt.savedVersion!==view.request.version?' (historical)':''}</p>}
 {exact&&view.actions.length>0&&<><label>Actual facility action<select aria-label="Actual facility action" value={action} onChange={e=>{setAction(e.target.value as Action|'');setAssignee('');setConfirmed(false);}}><option value="">Choose actual next action</option>{view.actions.map(a=><option key={a} value={a}>{decisions[a]}</option>)}</select></label>
 {action==='assign'&&<label>Facility operator<select aria-label="Facility operator" value={assignee} onChange={e=>{setAssignee(e.target.value);setConfirmed(false);}}><option value="">Choose existing operator</option>{assignees.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I personally reviewed this exact facility task and confirm the actual selected action; no clinical information.</label>
 <button type="button" disabled={busy||running||!confirmed||!action||action==='assign'&&!assignee} onClick={()=>void run(true)}>Record facility work decision</button></>}
 {(!exact||!view.actions.length)&&<p>No exact current action for this account. A different authorized operator or manager may need to review it.</p>}</>}
 {notice&&<p role="status">{notice}</p>}</details>;
}
export function PulseDeskFacilityWork({tenantKey,records,assignees,busy,onSaved}:{tenantKey:string;records:Record<string,unknown>[];assignees:PulseDeskAssignee[];busy:boolean;onSaved:()=>void}){
 if(getActiveTenantId()!==tenantKey)return null;
 const rows=records.filter(r=>valid(r,tenantKey)) as unknown as Facility[];
 if(rows.length!==records.length||new Set(rows.map(r=>r.id)).size!==rows.length)return <p>Could not verify current facility request identities. Refresh workspace.</p>;
 return <section className="pds-list" aria-label="Facility work follow-through"><p>Assign a current facility task, record actual work, and independently close it. No linked ticket, vendor, or notification is changed.</p>{rows.length===0?<p>No facility requests yet.</p>:rows.slice(0,20).map(row=><FacilityCard key={tenantKey+':'+row.id+':'+row.version} tenantKey={tenantKey} row={row} assignees={assignees} busy={busy} onSaved={onSaved}/>)}{rows.length>20&&<p>First 20 loaded facility tasks shown.</p>}</section>;
}
