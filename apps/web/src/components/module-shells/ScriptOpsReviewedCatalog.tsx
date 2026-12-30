'use client';
import {useState,useRef} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {ShieldCheck, FileCode2} from 'lucide-react';
import workflow from './ScriptOpsWorkflow.module.css';
type Entry={name:string;path:string;commit:string;contentSha256:string;license:string;reviewReference:string;manifestDigest:string;adoptionState?:'available'|'adopted'|'conflict';adoptedScriptId?:string};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function ScriptOpsReviewedCatalog({canAdopt,onAdopted,onOpen}:{canAdopt:boolean;onAdopted:()=>void;onOpen?:(id:string)=>void}){
 const [rows,setRows]=useState<{tenantId:string;entries:Entry[]}|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [confirmed,setConfirmed]=useState<string|null>(null);const operation=useRef(false);
 async function load(){const tenant=getActiveTenantId();if(!tenant||operation.current)return;operation.current=true;setBusy(true);setRows(null);setConfirmed(null);setNotice('');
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
  <div className={workflow.libraryTitle}><span className={workflow.titleMark}><ShieldCheck size={23} aria-hidden="true"/></span><div><span className={workflow.kicker}>First-party reviewed catalog</span><h3>Platform-reviewed AutomationPacks</h3><p>Approved first-party editions can be adopted by an organization administrator without repeating the submission queue. Nothing runs on your devices.</p></div></div>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void load()}><FileCode2 size={16} aria-hidden="true"/>Load reviewed editions</button>
  {visible?.entries.length===0&&<p>No platform-reviewed editions are available.</p>}
  {visible?.entries.map(entry=><article key={entry.manifestDigest} className={workflow.catalogEntry} data-state={entry.adoptionState??'available'}><span className={workflow.catalogBadge}>{entry.adoptionState==='adopted'?'Ready in organization':entry.adoptionState==='conflict'?'Current edition needs review':'Reviewed first-party source'}</span><strong>{entry.name}</strong><p>{entry.path}</p>
   <p>License: {entry.license} · Review: {entry.reviewReference}</p><details><summary>Exact edition evidence</summary><p>Commit: {entry.commit}</p><p>SHA-256: {entry.contentSha256}</p></details>
   {entry.adoptionState==='adopted'&&uuid(entry.adoptedScriptId)?<><p><strong>Ready in this organization</strong> — no additional review needed to access the approved edition.</p>
    {onOpen?<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy} onClick={()=>{if(getActiveTenantId()===visible?.tenantId&&uuid(entry.adoptedScriptId))onOpen(entry.adoptedScriptId);}}>Open reviewed script</button>:
      <a style={{...buttonStyles.primary,minHeight:44}} href={'/modules/ninjamation/scripts/'+entry.adoptedScriptId}>Open reviewed script</a>}</>:
    entry.adoptionState==='conflict'?<p role="status">A different or unavailable native edition exists. Ask your administrator to review its current source; nothing was changed.</p>:
    canAdopt?<><label style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" checked={confirmed===entry.manifestDigest} onChange={e=>setConfirmed(e.target.checked?entry.manifestDigest:null)}/> Adopt this exact reviewed edition for this organization.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||confirmed!==entry.manifestDigest} onClick={()=>void adopt(entry)}>Adopt reviewed edition</button></>:<p>Ask your organization administrator to adopt this edition.</p>}
  </article>)}{notice&&<p role="status">{notice}</p>}
 </section>;
}
