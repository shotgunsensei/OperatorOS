'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';

const transitions={
 requested:{status:'approved',label:'Record separately approved request',confirm:'I verified this exact item and quantity were already approved through our separate procurement process.'},
 approved:{status:'ordered',label:'Record existing order',confirm:'I verified this exact full quantity has already been ordered outside PulseDesk.'},
 ordered:{status:'received',label:'Record actual full receipt',confirm:'I physically verified all requested units were received. Partial or discrepant deliveries must remain open for separate review.'}
} as const;
type Status='requested'|'approved'|'ordered'|'received'|'cancelled';
type Supply={id:string;tenantId:string;itemName:string;quantity:number;urgency:string;status:Status;version:number;ticketId:string|null;departmentId:string|null;updatedByUserId?:string};
function valid(value:unknown,t:string):value is Supply{const r=value as Supply;return !!r&&typeof r.id==='string'&&r.tenantId===t&&typeof r.itemName==='string'&&Number.isInteger(r.quantity)&&r.quantity>=1&&r.quantity<=100000&&['requested','approved','ordered','received','cancelled'].includes(r.status)&&Number.isSafeInteger(r.version)&&r.version>0&&typeof r.urgency==='string'&&(r.ticketId===null||typeof r.ticketId==='string')&&(r.departmentId===null||typeof r.departmentId==='string');}
export function PulseDeskSupplyFollowThrough({tenantKey,records,busy,onSaved}:{tenantKey:string;records:Record<string,unknown>[];busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[review,setReview]=useState<Supply|null>(null),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setReview(null);setConfirmed(false);setNotice('');setRunning(false);};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const rows=records.filter(row=>valid(row,tenantKey)) as unknown as Supply[];
 const current=review&&rows.find(row=>row.id===review.id),exact=!!review&&!!current&&current.version===review.version&&current.status===review.status&&current.quantity===review.quantity&&current.itemName===review.itemName&&current.ticketId===review.ticketId&&current.departmentId===review.departmentId&&current.urgency===review.urgency;
 const next=review&&Object.hasOwn(transitions,review.status)?transitions[review.status as keyof typeof transitions]:null;
 async function save(){
  if(!review||!next||!exact||!confirmed||!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible')return;
  const original=review,ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setConfirmed(false);setNotice('');
  try{
   const response=await fetch('/api/modules/pulsedesk/supply-requests/'+encodeURIComponent(original.id),{method:'PATCH',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:original.version,status:next.status})});
   if(!live())return;
   if(!response.ok)throw Error('Supply status not confirmed. Refresh and review the exact current request before continuing.');
   const saved=await response.json();
   if(!valid(saved,tenantKey)||saved.id!==original.id||saved.version!==original.version+1||saved.status!==next.status||saved.itemName!==original.itemName||saved.quantity!==original.quantity||saved.urgency!==original.urgency||saved.ticketId!==original.ticketId||saved.departmentId!==original.departmentId||saved.updatedByUserId!==user.id)throw Error('Exact saved supply state could not be verified. Refresh before continuing.');
   if(live()){setReview(null);setNotice('Recorded exact existing supply state: '+saved.status+'. No order, payment, message, or ticket change was made.');onSaved();}
  }catch(e){if(live()){setReview(null);setNotice(e instanceof Error?e.message:'Supply status not confirmed. Refresh before continuing.');onSaved();}}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey)return null;
 return <section className="pds-list" aria-label="Supply request follow-through"><p>Track actual separately authorized procurement milestones, including confirmed full receipt. PulseDesk does not approve spending, order stock, or contact suppliers here.</p>
 {rows.length?rows.slice(0,20).map(row=><article className="pds-row" key={row.id}><strong>{row.quantity} × {row.itemName}</strong><small>{row.status} | {row.urgency} | v{row.version}{row.ticketId?' | Linked ticket stays separate':''}</small>{Object.hasOwn(transitions,row.status)&&<button type="button" className="pds-secondary" disabled={busy||running||!!review} onClick={()=>{setReview(row);setConfirmed(false);setNotice('');}}>Review exact supply request: {row.itemName}</button>}</article>):<p>No current supply requests.</p>}
 {rows.length>20&&<p>Showing first 20 loaded requests.</p>}
 {review&&next&&<section className="pds-card pds-form" aria-label="Confirm actual supply milestone"><h4>{review.quantity} × {review.itemName}</h4><p>{review.status} → {next.status} (version {review.version})</p><p>No ordering, financial approval or payment is performed. No ticket or requester notification changes.</p>{!exact&&<p role="alert">The request changed. Close this review and reopen the current record.</p>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={running||!exact} onChange={e=>setConfirmed(e.target.checked)}/>{next.confirm}</label>
 <button type="button" disabled={busy||running||!exact||!confirmed} onClick={()=>void save()}>{next.label}</button><button className="pds-secondary" type="button" disabled={running} onClick={()=>{setReview(null);setConfirmed(false);}}>Close unsaved supply review</button></section>}
 {notice&&<p role="status">{notice}</p>}</section>
}

