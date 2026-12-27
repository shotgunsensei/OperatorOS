'use client';
import {useState,useRef} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Entry={name:string;path:string;commit:string;contentSha256:string;license:string;reviewReference:string;manifestDigest:string};
export function ScriptOpsReviewedCatalog({canAdopt,onAdopted}:{canAdopt:boolean;onAdopted:()=>void}){
 const [rows,setRows]=useState<{tenantId:string;entries:Entry[]}|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [confirmed,setConfirmed]=useState<string|null>(null);const operation=useRef(false);
 async function load(){const tenant=getActiveTenantId();if(!tenant||operation.current)return;operation.current=true;setBusy(true);setRows(null);setConfirmed(null);setNotice('');
  try{const response=await moduleShellApi.ninjamation.reviewedCatalog(tenant) as {tenantId:string;entries:Entry[]};
   if(getActiveTenantId()!==tenant||response.tenantId!==tenant||!Array.isArray(response.entries))throw Error();setRows(response);
  }catch{if(getActiveTenantId()===tenant)setNotice('Could not verify the current reviewed catalog. Try loading again.');}
  finally{operation.current=false;setBusy(false);}}
 async function adopt(entry:Entry){const tenant=getActiveTenantId();if(!canAdopt||!tenant||rows?.tenantId!==tenant||operation.current||confirmed!==entry.manifestDigest)return;
  operation.current=true;setBusy(true);setNotice('');
  try{const result=await moduleShellApi.ninjamation.adoptReviewedCatalog(tenant,entry.manifestDigest) as {tenantId:string;manifestDigest:string;scriptId:string;created:boolean};
   if(getActiveTenantId()!==tenant||result.tenantId!==tenant||result.manifestDigest!==entry.manifestDigest||!/^[0-9a-f-]{36}$/i.test(result.scriptId))throw Error();
   setNotice('Exact reviewed edition is available in this organization. Open it from ready AutomationPacks.');setConfirmed(null);onAdopted();
  }catch{if(getActiveTenantId()===tenant)setNotice('Adoption could not be confirmed. Retry the same exact edition; existing scripts will not be replaced.');}
  finally{operation.current=false;setBusy(false);}}
 const visible=rows?.tenantId===getActiveTenantId()?rows:null;
 return <section style={{...cardStyle,display:'grid',gap:12}} aria-label="Platform-reviewed AutomationPacks">
  <h3 style={{margin:0}}>Platform-reviewed AutomationPacks</h3><p style={{margin:0,color:semantic.textMuted}}>Reviewed first-party editions can be adopted by an organization administrator without repeating the submission queue. Nothing runs on your devices.</p>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void load()}>Load reviewed editions</button>
  {visible?.entries.length===0&&<p>No platform-reviewed editions are available.</p>}
  {visible?.entries.map(entry=><article key={entry.manifestDigest} style={{...cardStyle,overflowWrap:'anywhere'}}><strong>{entry.name}</strong><p>{entry.path}</p>
   <p>License: {entry.license} · Review: {entry.reviewReference}</p><details><summary>Exact edition evidence</summary><p>Commit: {entry.commit}</p><p>SHA-256: {entry.contentSha256}</p></details>
   {canAdopt?<><label style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" checked={confirmed===entry.manifestDigest} onChange={e=>setConfirmed(e.target.checked?entry.manifestDigest:null)}/> Adopt this exact reviewed edition for this organization.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||confirmed!==entry.manifestDigest} onClick={()=>void adopt(entry)}>Adopt reviewed edition</button></>:<p>Ask your organization administrator to adopt this edition.</p>}
  </article>)}{notice&&<p role="status">{notice}</p>}
 </section>;
}
