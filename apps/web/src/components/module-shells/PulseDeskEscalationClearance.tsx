'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskServiceTicket} from '@/lib/auth';
const blockers={missing_access:'Required access unavailable',requires_specialist:'Specialist support required',capacity_conflict:'Conflicting workload',missing_operational_information:'Operational information missing'} as const;
type Reason=keyof typeof blockers;
type Clearance={id:string;escalationId:string;commandId:string|null;expectedVersion:number;reviewedVersion:number;reason:Reason;recordedAt:string};
type View={tenantId:string;ticketId:string;currentVersion:number;currentStatus:string;escalation:{id:string;reason:Reason;recordedAt:string}|null;clearance:Clearance|null};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export function PulseDeskEscalationClearance({tenantKey,ticket,busy,onSaved}:{tenantKey:string;ticket:Pick<PulseDeskServiceTicket,'id'|'version'|'status'|'humanId'|'assignedToUserId'>;busy:boolean;onSaved:()=>void}){
 const [view,setView]=useState<View|null>(null),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,ticket.id,ticket.version,ticket.status,ticket.assignedToUserId]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setConfirmed(false);setNotice('');setRunning(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const exact=view?.currentVersion===ticket.version&&view.currentStatus===ticket.status&&ticket.status==='escalated'&&view.escalation;
 async function run(write=false){
  if(busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||write&&(!confirmed||!exact))return;
  const body=write&&exact?{expectedVersion:ticket.version,escalationId:exact.id,commandId:crypto.randomUUID(),confirmed:true}:undefined;
  const ctl=new AbortController(),live=()=>!ctl.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setView(null);setRunning(true);setNotice('');setConfirmed(false);
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/escalation-clearance';
  async function read(payload?:object){if(!live())throw Error();const r=await fetch(path,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<View>;}
  const valid=(e:View['escalation'])=>e===null||!!e&&uuid(e.id)&&Object.hasOwn(blockers,e.reason)&&Number.isFinite(Date.parse(e.recordedAt));
  try{if(body)try{await read(body);}catch{/* Verify exact read back; never retry write. */}
   const v=await read();
   if(v.tenantId!==tenantKey||v.ticketId!==ticket.id||!Number.isInteger(v.currentVersion)||v.currentVersion<ticket.version||typeof v.currentStatus!=='string'||!valid(v.escalation)||v.escalation&&v.currentStatus!=='escalated'||v.clearance!==null&&(!valid(v.clearance)||!uuid(v.clearance.escalationId)||v.clearance.commandId!==null&&!uuid(v.clearance.commandId)||!Number.isInteger(v.clearance.expectedVersion)||v.clearance.reviewedVersion!==v.clearance.expectedVersion+1||v.clearance.reviewedVersion>v.currentVersion))throw Error();
   if(live()){setView(v);if(body){const saved=v.clearance?.commandId===body.commandId&&v.clearance.escalationId===body.escalationId&&v.clearance.expectedVersion===body.expectedVersion;setNotice(saved?'Exact escalation clearance recorded. The original operator can start work again. No message sent.':'Clearance not confirmed. Refresh the ticket.');if(saved)onSaved();}}
  }catch{if(live())setNotice('Exact escalation review unavailable. Refresh the ticket.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 if(!ticket.assignedToUserId||!['assigned','escalated'].includes(ticket.status))return null;
 return <details className="pds-card pds-form" aria-label="Manager escalation clearance"><summary style={{fontWeight:800,minHeight:44,cursor:'pointer'}}>Resolve assigned work blocker</summary><p>Independently verify the actual blocker has been addressed. Returning the same operator to the assigned stage preserves the queue, assignment, priority and SLA; the operator must start work separately. If a new operator is needed, use the normal assignment workflow.</p>
 <button className="pds-secondary" type="button" disabled={busy||running} onClick={()=>void run()}>Check exact escalation</button>
 {view&&<>{view.clearance&&<section aria-label="Recorded manager clearance"><strong>Original operator returned to assigned work</strong><p>{blockers[view.clearance.reason]} | {new Date(view.clearance.recordedAt).toLocaleString()}</p>{view.currentVersion!==view.clearance.reviewedVersion&&<p>Historical clearance; the ticket has changed.</p>}</section>}
 {exact&&<><strong>Recorded blocker: {blockers[exact.reason]}</strong><small>Reported {new Date(exact.recordedAt).toLocaleString()}</small><label className="pds-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I independently verified that this exact blocker on {ticket.humanId} has been addressed and the same operator can resume.</label><button type="button" disabled={busy||running||!confirmed} onClick={()=>void run(true)}>Confirm clearance and return to assigned</button></>}
 {!exact&&!view.clearance&&<p>No exact current operator escalation suitable for this action. Review the ticket and its assignment.</p>}</>}{notice&&<p role="status">{notice}</p>}</details>;
}
