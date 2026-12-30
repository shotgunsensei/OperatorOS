'use client';
import {useEffect,useState,useRef} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {ShieldCheck, FileCode2} from 'lucide-react';
import workflow from './ScriptOpsWorkflow.module.css';
type Entry={name:string;path:string;commit:string;contentSha256:string;license:string;reviewReference:string;manifestDigest:string;adoptionState?:'available'|'adopted'|'conflict';adoptedScriptId?:string};
type Source={tenantId:string;manifestDigest:string;contentSha256:string;commit:string;path:string;license:string;reviewReference:string;fileName:string;
 content:string;executionEnabled:false;organizationAdoptionRequiredForRunbook:true};
const hash=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const exactContent=async(content:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content))),v=>v.toString(16).padStart(2,'0')).join('');
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function ScriptOpsReviewedCatalog({canAdopt,onAdopted,onOpen}:{canAdopt:boolean;onAdopted:()=>void;onOpen?:(id:string)=>void}){
 const [rows,setRows]=useState<{tenantId:string;entries:Entry[]}|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [confirmed,setConfirmed]=useState<string|null>(null);const operation=useRef(false);
 const [source,setSource]=useState<Source|null>(null),[sourceBusy,setSourceBusy]=useState(false),sourceRequest=useRef<AbortController|null>(null);
 const clearSource=()=>{sourceRequest.current?.abort();sourceRequest.current=null;setSource(null);setSourceBusy(false);};
 useEffect(()=>{const clear=()=>clearSource(),hidden=()=>{if(document.hidden)clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{sourceRequest.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[]);
 async function readSource(entry:Entry,download=false){
   const tenant=getActiveTenantId();if(!tenant||rows?.tenantId!==tenant||sourceRequest.current||!navigator.onLine||document.hidden||!hash(entry.manifestDigest))return;
   if(download&&source?.manifestDigest!==entry.manifestDigest)return;
   const c=new AbortController();sourceRequest.current=c;setSourceBusy(true);setNotice('');
   if(!download)setSource(null);
   try{
     const response=await fetch('/api/modules/ninjamation/product/reviewed-catalog/'+encodeURIComponent(entry.manifestDigest)+'/source',
       {headers:{'X-Tenant-Id':tenant},credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal});
     const v=await response.json() as Source;
     if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||v.tenantId!==tenant||v.manifestDigest!==entry.manifestDigest||
       v.contentSha256!==entry.contentSha256||v.commit!==entry.commit||v.path!==entry.path||v.license!==entry.license||v.reviewReference!==entry.reviewReference||
       !/^[A-Za-z0-9_.-]{1,120}$/.test(v.fileName)||typeof v.content!=='string'||v.content.length>500000||v.executionEnabled!==false||
       v.organizationAdoptionRequiredForRunbook!==true||await exactContent(v.content)!==entry.contentSha256)throw Error();
     if(c.signal.aborted||sourceRequest.current!==c||getActiveTenantId()!==tenant||document.hidden||!navigator.onLine)return;
     if(download){const url=URL.createObjectURL(new Blob([v.content],{type:'application/octet-stream'})),link=document.createElement('a');
       try{link.href=url;link.download=v.fileName;document.body.append(link);link.click();setNotice('Exact reviewed source checked and downloaded. Nothing was executed.');}
       finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}}
     else setSource(v);
   }catch{if(!c.signal.aborted&&getActiveTenantId()===tenant)setNotice('Exact reviewed bytes could not be verified. No source was downloaded.');}
   finally{if(sourceRequest.current===c){sourceRequest.current=null;setSourceBusy(false);}}
 }

 async function load(){const tenant=getActiveTenantId();if(!tenant||operation.current)return;operation.current=true;setBusy(true);clearSource();setRows(null);setConfirmed(null);setNotice('');
  try{const response=await moduleShellApi.ninjamation.reviewedCatalog(tenant) as {tenantId:string;entries:Entry[]};
   if(getActiveTenantId()!==tenant||response.tenantId!==tenant||!Array.isArray(response.entries)||response.entries.some(e=>e.adoptionState==='adopted'?!uuid(e.adoptedScriptId):e.adoptedScriptId!==undefined))throw Error();setRows(response);
  }catch{if(getActiveTenantId()===tenant)setNotice('Could not verify the current reviewed catalog. Try loading again.');}
  finally{operation.current=false;setBusy(false);}}
 async function adopt(entry:Entry){const tenant=getActiveTenantId();if(!canAdopt||!tenant||rows?.tenantId!==tenant||operation.current||confirmed!==entry.manifestDigest||entry.adoptionState==='adopted'||entry.adoptionState==='conflict')return;
  operation.current=true;setBusy(true);setNotice('');
  try{const result=await moduleShellApi.ninjamation.adoptReviewedCatalog(tenant,entry.manifestDigest) as {tenantId:string;manifestDigest:string;scriptId:string;created:boolean};
   if(getActiveTenantId()!==tenant||result.tenantId!==tenant||result.manifestDigest!==entry.manifestDigest||!uuid(result.scriptId))throw Error();
   setRows(old=>old?.tenantId===tenant?{...old,entries:old.entries.map(e=>e.manifestDigest===entry.manifestDigest?{...e,adoptionState:'adopted',adoptedScriptId:result.scriptId}:e)}:old);
   setNotice('Exact reviewed edition is available in this organization. Open the saved script directly.');setConfirmed(null);onAdopted();
  }catch{if(getActiveTenantId()===tenant)setNotice('Adoption could not be confirmed. Retry the same exact edition; existing scripts will not be replaced.');}
  finally{operation.current=false;setBusy(false);}}
 const visible=rows?.tenantId===getActiveTenantId()?rows:null;
 return <section className={workflow.catalogDesk} aria-label="Platform-reviewed AutomationPacks">
  <div className={workflow.libraryTitle}><span className={workflow.titleMark}><ShieldCheck size={23} aria-hidden="true"/></span><div><span className={workflow.kicker}>First-party reviewed catalog</span><h3>Platform-reviewed AutomationPacks</h3><p>Read or download approved first-party editions immediately. Organization administrators may adopt them for native runbook and library workflows without repeating the submission queue. Nothing runs on your devices.</p></div></div>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void load()}><FileCode2 size={16} aria-hidden="true"/>Load reviewed editions</button>
  {visible?.entries.length===0&&<p>No platform-reviewed editions are available.</p>}
  {visible?.entries.map(entry=><article key={entry.manifestDigest} className={workflow.catalogEntry} data-state={entry.adoptionState??'available'}><span className={workflow.catalogBadge}>{entry.adoptionState==='adopted'?'Ready in organization':entry.adoptionState==='conflict'?'Current edition needs review':'Reviewed first-party source'}</span><strong>{entry.name}</strong><p>{entry.path}</p>
   <p>License: {entry.license} · Review: {entry.reviewReference}</p><details><summary>Exact edition evidence</summary><p>Commit: {entry.commit}</p><p>SHA-256: {entry.contentSha256}</p></details>
   <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||sourceBusy} onClick={()=>void readSource(entry)}>Read exact reviewed source</button>
   {source?.manifestDigest===entry.manifestDigest&&source.tenantId===visible?.tenantId&&<section aria-label="Exact reviewed catalog source" style={{display:'grid',gap:8,minWidth:0}}>
    <strong>Verified SHA-256 source · {source.fileName}</strong><p>Read/download is available without resubmission or organization adoption. Native runbook creation still uses an adopted script record and separate TechDeck review.</p>
    <pre style={{maxHeight:360,overflow:'auto',whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:0}}>{source.content}</pre>
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={sourceBusy||busy} onClick={()=>void readSource(entry,true)}>Recheck and download original source</button>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44}} onClick={clearSource}>Close source preview</button>
   </section>}
   {entry.adoptionState==='adopted'&&uuid(entry.adoptedScriptId)?<><p><strong>Ready in this organization</strong> — no additional review needed to access the approved edition.</p>
    {onOpen?<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy} onClick={()=>{if(getActiveTenantId()===visible?.tenantId&&uuid(entry.adoptedScriptId))onOpen(entry.adoptedScriptId);}}>Open reviewed script</button>:
      <a style={{...buttonStyles.primary,minHeight:44}} href={'/modules/ninjamation/scripts/'+entry.adoptedScriptId}>Open reviewed script</a>}</>:
    entry.adoptionState==='conflict'?<p role="status">A different or unavailable native edition exists. Ask your administrator to review its current source; nothing was changed.</p>:
    canAdopt?<><label style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" checked={confirmed===entry.manifestDigest} onChange={e=>setConfirmed(e.target.checked?entry.manifestDigest:null)}/> Adopt this exact reviewed edition for this organization.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||confirmed!==entry.manifestDigest} onClick={()=>void adopt(entry)}>Adopt reviewed edition</button></>:<p>Ask your organization administrator to adopt this edition.</p>}
  </article>)}{notice&&<p role="status">{notice}</p>}
 </section>;
}
