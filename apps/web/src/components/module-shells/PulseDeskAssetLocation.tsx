'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';

type Asset={id:string;tenantId:string;assetTag:string;name:string;equipmentType:string;status:string;version:number;locationLabel:string|null;directoryOrganizationId:string|null;directorySiteId:string|null;departmentId:string|null;updatedByUserId?:string};
function valid(value:unknown,tenant:string):value is Asset{
 const a=value as Asset;return !!a&&typeof a.id==='string'&&a.tenantId===tenant&&typeof a.assetTag==='string'&&typeof a.name==='string'&&typeof a.equipmentType==='string'&&['active','maintenance','out_of_service','retired'].includes(a.status)&&Number.isSafeInteger(a.version)&&a.version>0&&[a.locationLabel,a.directoryOrganizationId,a.directorySiteId,a.departmentId].every(x=>x===null||typeof x==='string');
}
export function PulseDeskAssetLocation({tenantKey,records,canManage,busy,issueHref,onSaved}:{tenantKey:string;records:Record<string,unknown>[];canManage:boolean;busy:boolean;issueHref:(id:string)=>string;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[review,setReview]=useState<Asset|null>(null),[location,setLocation]=useState(''),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id,canManage]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setReview(null);setLocation('');setConfirmed(false);setNotice('');setRunning(false);};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const rows=records.filter(row=>valid(row,tenantKey)) as unknown as Asset[];
 const norm=location.trim().replace(/\s+/g,' '),matching=review&&rows.find(r=>r.id===review.id),exact=!!review&&!!matching&&matching.version===review.version&&matching.status===review.status&&matching.locationLabel===review.locationLabel&&matching.assetTag===review.assetTag&&matching.name===review.name&&matching.directoryOrganizationId===review.directoryOrganizationId&&matching.directorySiteId===review.directorySiteId&&matching.departmentId===review.departmentId;
 async function save(){
  if(!review||!exact||!user||!canManage||!confirmed||busy||pending.current||!norm||norm.length>120||norm===review.locationLabel||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible')return;
  const original=review,ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setConfirmed(false);setNotice('');
  try{
   const res=await fetch('/api/modules/pulsedesk/assets/'+encodeURIComponent(original.id),{method:'PATCH',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:original.version,locationLabel:norm,phiAcknowledged:true})});
   if(!live())return;if(!res.ok)throw Error('Location not confirmed. Refresh the exact current equipment before continuing.');
   const saved=await res.json();
   if(!valid(saved,tenantKey)||saved.id!==original.id||saved.version!==original.version+1||saved.assetTag!==original.assetTag||saved.name!==original.name||saved.equipmentType!==original.equipmentType||saved.status!==original.status||saved.directoryOrganizationId!==original.directoryOrganizationId||saved.directorySiteId!==original.directorySiteId||saved.departmentId!==original.departmentId||saved.locationLabel!==norm||saved.updatedByUserId!==user.id)throw Error('Could not verify the exact saved location. Refresh before continuing.');
   if(live()){setReview(null);setLocation('');setNotice('Exact observed equipment location recorded. Status and directory assignment unchanged.');onSaved();}
  }catch(e){if(live()){setNotice(e instanceof Error?e.message:'Location not confirmed. Refresh before continuing.');onSaved();}}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey)return null;
 return <section className="pds-list" aria-label="Operational equipment follow-through"><p>Find actual equipment by asset tag. Record its verified physical location within the existing directory assignment, or open the existing issue-report workflow.</p>
 {rows.length?rows.slice(0,20).map(a=><article className="pds-row" key={a.id}><strong>{a.assetTag} | {a.name}</strong><small>{a.equipmentType} | {a.status} | {a.locationLabel||'No location recorded'}</small>
 {a.status!=='retired'&&<><a href={issueHref(a.id)} className="pds-secondary">Report issue for {a.assetTag}</a>{canManage&&<button type="button" className="pds-secondary" disabled={busy||running||!!review} onClick={()=>{setReview(a);setLocation(a.locationLabel||'');setConfirmed(false);setNotice('');}}>Review exact location: {a.assetTag}</button>}</>}</article>):<p>No current equipment.</p>}
 {rows.length>20&&<p>First 20 loaded equipment records shown.</p>}
 {review&&canManage&&<section className="pds-card pds-form" aria-label="Review observed equipment location"><h4>{review.assetTag} | {review.name}</h4><p>Current physical location: {review.locationLabel||'Not recorded'} (version {review.version})</p><p>Only update the physical location within the existing organization, facility and department. This is inventory tracking, not clinical clearance or a change in assignment.</p>
 {!exact&&<p role="alert">The equipment record changed. Close this unsaved review and reopen the current record.</p>}
 <label>Observed physical location<input maxLength={120} value={location} onChange={e=>{setLocation(e.target.value);setConfirmed(false);}} disabled={running||!exact}/></label>
 <label className="pds-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={running||!exact||!norm||norm===review.locationLabel}/> I verified this exact asset tag and physical location; no patient details or directory transfer.</label>
 <button type="button" disabled={busy||running||!exact||!confirmed||!norm||norm===review.locationLabel} onClick={()=>void save()}>Record verified equipment location</button><button className="pds-secondary" type="button" disabled={running} onClick={()=>{setReview(null);setConfirmed(false);}}>Close unsaved location review</button></section>}
 {notice&&<p role="status">{notice}</p>}</section>;
}
