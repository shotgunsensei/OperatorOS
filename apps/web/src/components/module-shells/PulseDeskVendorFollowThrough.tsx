'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type DirectoryOrganization,type PulseDeskServiceTicket} from '@/lib/auth';
const statuses=['requested','acknowledged','scheduled','waiting','completed','cancelled'] as const;
type Status=typeof statuses[number];
type Engagement={id:string;tenantId:string;ticketId:string;vendorOrganizationId:string;version:number;status:Status;referenceCode:string|null;expectedAt:string|null};
type Review={tenantId:string;ticketId:string;ticketVersion:number;engagement:Engagement;commandId:string|null};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
function valid(v:unknown,tenant:string,ticket:string):v is Engagement{const r=v as Engagement;return !!r&&uuid(r.id)&&r.tenantId===tenant&&r.ticketId===ticket&&uuid(r.vendorOrganizationId)&&Number.isInteger(r.version)&&r.version>0&&statuses.includes(r.status)&&(r.referenceCode===null||typeof r.referenceCode==='string')&&(r.expectedAt===null||typeof r.expectedAt==='string'&&Number.isFinite(Date.parse(r.expectedAt)));}
const timeInput=(value:string|null)=>value?new Date(value).toISOString().slice(0,19):'';
function VendorCard({tenantKey,ticket,row,vendorName,busy,onSaved}:{tenantKey:string;ticket:Pick<PulseDeskServiceTicket,'id'|'version'>;row:Engagement;vendorName:string;busy:boolean;onSaved:()=>void}){
 const [view,setView]=useState<Review|null>(null),[status,setStatus]=useState<Status>(row.status),[reference,setReference]=useState(row.referenceCode??''),[eta,setEta]=useState(timeInput(row.expectedAt)),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,ticket.id,ticket.version,row.id,row.version]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setConfirmed(false);setNotice('');setRunning(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const exact=view?.ticketVersion===ticket.version&&view.engagement.version===row.version;
 const normalizedReference=reference.trim().replace(/\s+/g,' ')||null;
 const etaChanged=!!view&&eta!==timeInput(view.engagement.expectedAt);
 const newEta=eta?new Date(eta+(eta.length===16?':00':'')+'Z'):null;
 const validEta=!etaChanged||!eta||!!newEta&&Number.isFinite(newEta.valueOf())&&newEta.toISOString().slice(0,19)===(eta.length===16?eta+':00':eta);
 const changed=!!view&&(status!==view.engagement.status||normalizedReference!==view.engagement.referenceCode||etaChanged);
 async function run(write=false){
  if(busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||write&&(!exact||!confirmed||!changed||!validEta))return;
  const body=write?{expectedVersion:row.version,expectedTicketVersion:ticket.version,commandId:crypto.randomUUID(),status,referenceCode:normalizedReference,...(etaChanged?{expectedAt:newEta?.toISOString()??null}:{})}:undefined;
  const expectedEta=etaChanged?newEta?.toISOString()??null:view?.engagement.expectedAt??null;
  const ctl=new AbortController(),live=()=>!ctl.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setView(null);setRunning(true);setNotice('');setConfirmed(false);
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/vendor-engagements/'+encodeURIComponent(row.id);
  async function read(payload?:object){if(!live())throw Error();const r=await fetch(path,{method:payload?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<Review>;}
  try{if(body)try{await read(body);}catch{/* Read exact actor-bound receipt, never repeat a write. */}
   const v=await read();
   if(v.tenantId!==tenantKey||v.ticketId!==ticket.id||!Number.isInteger(v.ticketVersion)||v.ticketVersion<ticket.version||!valid(v.engagement,tenantKey,ticket.id)||v.engagement.id!==row.id||v.engagement.vendorOrganizationId!==row.vendorOrganizationId||v.engagement.version<row.version||v.commandId!==null&&!uuid(v.commandId))throw Error();
   if(live()){setView(v);setStatus(v.engagement.status);setReference(v.engagement.referenceCode??'');setEta(timeInput(v.engagement.expectedAt));if(body){const saved=v.commandId===body.commandId&&v.engagement.version===body.expectedVersion+1&&v.engagement.status===body.status&&v.engagement.referenceCode===body.referenceCode&&v.engagement.expectedAt===expectedEta;setNotice(saved?'Exact vendor update recorded. No vendor contacted.':'Vendor update could not be confirmed. Refresh the exact ticket before another change.');if(saved)onSaved();}}
  }catch{if(live())setNotice('Exact vendor engagement is unavailable. Refresh before continuing.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 const current=view?.engagement??row;
 return <article className="pds-card pds-form" aria-label={'Vendor engagement '+vendorName+' '+row.id.slice(-6)}><strong>{vendorName}</strong><span>Status: {current.status}</span><small>{current.referenceCode?'Reference: '+current.referenceCode:'No reference recorded'} | {current.expectedAt?'Expected '+new Date(current.expectedAt).toLocaleString():'No expected time recorded'}</small>
 <button type="button" className="pds-secondary" disabled={busy||running} onClick={()=>void run()}>Review this exact vendor engagement</button>
 {exact&&<><label>Observed vendor status<select aria-label="Observed vendor status" value={status} onChange={e=>{setStatus(e.target.value as Status);setConfirmed(false);}}>{statuses.map(v=><option key={v}>{v}</option>)}</select></label>
 <label>Vendor reference (operational only)<input aria-label="Vendor reference update" value={reference} maxLength={120} onChange={e=>{setReference(e.target.value);setConfirmed(false);}}/></label>
 <label>Expected follow-up (UTC, optional)<input aria-label="Expected follow-up UTC" type="datetime-local" step={1} value={eta} onChange={e=>{setEta(e.target.value);setConfirmed(false);}}/></label>
 <label className="pds-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this actual vendor update. No clinical information or patient identifiers.</label>
 <button type="button" disabled={busy||running||!confirmed||!changed||!validEta} onClick={()=>void run(true)}>Save actual vendor update</button></>}
 {view&&!exact&&<p>Current engagement or ticket changed. Refresh before editing.</p>}{notice&&<p role="status">{notice}</p>}</article>;
}
export function PulseDeskVendorFollowThrough({tenantKey,ticket,records,vendors,busy,onSaved}:{tenantKey:string;ticket:PulseDeskServiceTicket;records:Record<string,unknown>[];vendors:DirectoryOrganization[];busy:boolean;onSaved:()=>void}){
 if(ticket.archivedAt||getActiveTenantId()!==tenantKey||!records.length)return null;
 const rows=records.filter(r=>valid(r,tenantKey,ticket.id)) as unknown as Engagement[];
 if(rows.length!==records.length||new Set(rows.map(r=>r.id)).size!==rows.length)return <p role="status">Current vendor engagement identities could not be verified. Refresh this ticket.</p>;
 return <section aria-label="Existing vendor follow-through" className="pds-stack"><h4>Existing vendor follow-through ({rows.length})</h4><p>Record actual status, reference and expected time on the existing engagement, rather than adding duplicates. This is internal coordination only; no vendor is contacted and no ticket is resolved.</p>
 {rows.map(row=><VendorCard key={tenantKey+':'+ticket.id+':'+row.id+':'+row.version} tenantKey={tenantKey} ticket={ticket} row={row} vendorName={vendors.find(v=>v.id===row.vendorOrganizationId)?.name??'Existing vendor '+row.vendorOrganizationId.slice(-6)} busy={busy} onSaved={onSaved}/>)}</section>;
}
