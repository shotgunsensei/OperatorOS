'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
const base='/api/modules/church-ops/industry-operations/public-directory/review';
type Listing={id:string;version:number;sourceId:string;sourceKind:string;sourceVersion:number;publicTitle:string;expiresAt:string;status:'pending'|'approved'|'withdrawn';requestId:string;approvalRequest:string|null;withdrawRequest:string|null;publicAvailable:boolean;canApprove:boolean};
type View={tenantId:string;sourceId:string;publishEnabled:boolean;listings:Listing[]};
type Command={action:'propose';sourceId:string;sourceKind:string;sourceVersion:number;requestId:string;publicTitle:string;publicConfirmed:true}|{action:'approve';listingId:string;listingVersion:number;requestId:string;publicConfirmed:true}|{action:'withdraw';listingId:string;listingVersion:number;requestId:string;confirmed:true};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export default function ChurchPublicDirectoryReview({source,disabled}:{source:IndustryRecord;disabled:boolean}){
 const [view,setView]=useState<View|null>(null),[title,setTitle]=useState(''),[checked,setChecked]=useState(false),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null),pending=useRef<Command|null>(null);
 useEffect(()=>{const reset=()=>{active.current?.abort();active.current=null;setView(null);setTitle('');setChecked(false);setBusy(false);setNotice('Reload the exact source review.');};
 const hide=()=>{if(document.visibilityState!=='visible')reset();};const timer=window.setInterval(()=>{if(getActiveTenantId()!==source.tenantId)reset();},1000);
 window.addEventListener('storage',reset);window.addEventListener('offline',reset);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();window.clearInterval(timer);window.removeEventListener('storage',reset);window.removeEventListener('offline',reset);document.removeEventListener('visibilitychange',hide);};},[source.tenantId,source.id,source.version]);
 async function run(cmd?:Command){
  if(active.current||disabled||getActiveTenantId()!==source.tenantId||document.visibilityState!=='visible'||!navigator.onLine)return;
  const c=new AbortController();active.current=c;const timer=window.setTimeout(()=>c.abort(),12000);setBusy(true);setChecked(false);setView(null);setNotice('');
  async function call(body?:Command){const r=await fetch(base+(body?'':'?sourceId='+encodeURIComponent(source.id)+'&sourceKind='+encodeURIComponent(source.kind)),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,method:body?'POST':'GET',headers:{'X-Tenant-Id':source.tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||c.signal.aborted||getActiveTenantId()!==source.tenantId)throw Error();const result=await r.json();if(c.signal.aborted||getActiveTenantId()!==source.tenantId)throw Error();return result;}
  try{if(cmd){pending.current=cmd;try{await call(cmd);}catch{/* never repeat unclear publication decision */}}
   const v:View=await call();if(v.tenantId!==source.tenantId||v.sourceId!==source.id||typeof v.publishEnabled!=='boolean'||!Array.isArray(v.listings)||v.listings.length>50||
    v.listings.some(l=>!uuid(l.id)||l.sourceId!==source.id||l.sourceKind!==source.kind||typeof l.publicTitle!=='string'||!Number.isInteger(l.version)||!Number.isInteger(l.sourceVersion)||!Number.isFinite(Date.parse(l.expiresAt))||typeof l.canApprove!=='boolean'||typeof l.publicAvailable!=='boolean'||!['pending','approved','withdrawn'].includes(l.status)))throw Error();
   setView(v);const p=pending.current;if(p){const exact=v.listings.find(l=>p.action==='propose'?l.requestId===p.requestId&&l.sourceVersion===p.sourceVersion&&l.publicTitle===p.publicTitle:
    l.id===p.listingId&&(p.action==='approve'?l.approvalRequest===p.requestId:l.withdrawRequest===p.requestId)&&l.version>=p.listingVersion+1);
    if(exact){pending.current=null;setTitle('');setNotice('Exact review receipt verified: '+exact.status+'. '+(exact.publicAvailable?'Currently available in public directory.':'Not currently public.'));}
    else setNotice('Original decision not confirmed. Check current review; do not submit another decision.');}
  }catch{if(active.current===c)setNotice('Directory review pilot is unavailable or current scope could not be verified.');}
  finally{window.clearTimeout(timer);if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <details style={{border:'1px solid currentColor',borderRadius:10,padding:10,marginBlock:8}}><summary>Review a public-safe listing</summary>
  <p>Separate public directory review. Publish only a neutral, non-personal title and event calendar date (if applicable). No names, affiliations of individual members, location, time, capacity or attendance. An independent coordinator must approve. Listings expire after seven days and stop when exact source changes.</p>
  <button type="button" disabled={busy||disabled} onClick={()=>void run()}>{pending.current?'Check exact decision':'Load listing review'}</button>
  {notice&&<p role="status">{notice}</p>}
  {view&&<><p>{view.publishEnabled?'Public output is enabled for independently approved exact listings.':'Review-only pilot; public output is disabled.'}</p>
   <label>Public-safe title <input value={title} maxLength={80} placeholder="Community event" disabled={disabled||busy||!!pending.current} onChange={e=>{setTitle(e.target.value);setChecked(false);}}/></label>
   <label style={{display:'block'}}><input type="checkbox" checked={checked} disabled={disabled||busy||!!pending.current} onChange={e=>setChecked(e.target.checked)}/> I reviewed the exact public wording, know it is intended for anonymous viewing, and confirm this decision. Do not include private details.</label>
   <button type="button" disabled={disabled||busy||!!pending.current||!checked||title.trim().length<3||!(source.status==='open'||source.status==='active')} onClick={()=>void run({action:'propose',sourceId:source.id,sourceKind:source.kind,sourceVersion:source.version,requestId:crypto.randomUUID(),publicTitle:title.trim(),publicConfirmed:true})}>Submit for independent review</button>
   <ul>{view.listings.map(l=><li key={l.id}><strong>{l.publicTitle}</strong> · {l.status} · exact source v{l.sourceVersion} · {l.publicAvailable?'public':'not public'} · expires {new Date(l.expiresAt).toLocaleString()}
    {l.canApprove&&l.sourceVersion===source.version&&<button type="button" disabled={disabled||busy||!checked||!!pending.current} onClick={()=>void run({action:'approve',listingId:l.id,listingVersion:l.version,requestId:crypto.randomUUID(),publicConfirmed:true})}>Independently approve exact listing</button>}
    {l.status!=='withdrawn'&&<button type="button" disabled={disabled||busy||!checked||!!pending.current} onClick={()=>void run({action:'withdraw',listingId:l.id,listingVersion:l.version,requestId:crypto.randomUUID(),confirmed:true})}>Withdraw listing</button>}
   </li>)}</ul>
   {view.publishEnabled&&<a href="/church-directory" target="_blank" rel="noreferrer">View public-safe directory</a>}
  </>}
 </details>;
}
