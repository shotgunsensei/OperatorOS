'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Packet={projectId:string;claimId:string;claimVersion:number;visitCount:number;closureCount:number;content:string;sha256:string};
type HistoryVisit={visitId:string;version:number;status:string;scheduledFrom?:string;scheduledTo?:string;repairReference?:string|null;repairSummary?:string|null;acknowledgmentReference?:string|null;recurrenceReference?:string|null;closure?:{id:string;claimVersion:number}|null};
type History={format:string;projectId:string;claimId:string;claimVersion:number;claimStatus:string;visits:HistoryVisit[]};

export function ConstructionWarrantyServiceHistory({tenantId,projectId,claimId,claimVersion,disabled}:{tenantId:string;projectId:string;claimId:string;claimVersion:number;disabled:boolean}){
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState<{packet:Packet;history:History}>();
 const active=useRef<AbortController>();
 useEffect(()=>()=>active.current?.abort(),[]);
 async function load(download:boolean){
  if(active.current||disabled)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setResult(undefined);
  const scope=()=>{if(getActiveTenantId()!==tenantId||c.signal.aborted)throw new Error('Organization changed. Reopen this callback.');};
  try{
   scope();
   const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty/'+encodeURIComponent(claimId)+'/service-dispatch/private-history?expectedClaimVersion='+claimVersion;
   const response=await fetch(url,{signal:c.signal,credentials:'include',cache:'no-store',headers:{'X-Tenant-Id':tenantId}});
   const packet=await response.json() as Packet&{error?:string};
   scope();
   if(!response.ok)throw new Error(typeof packet.error==='string'?packet.error:'Private service history unavailable.');
   if(packet.projectId!==projectId||packet.claimId!==claimId||packet.claimVersion!==claimVersion||typeof packet.content!=='string'||!/^[a-f0-9]{64}$/.test(packet.sha256))throw new Error('The returned history does not match this callback.');
   const bytes=new TextEncoder().encode(packet.content);
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
   const history=JSON.parse(packet.content) as History;
   scope();
   if(digest!==packet.sha256||history.format!=='permit-warranty-private-service-history-v1'||history.projectId!==projectId||history.claimId!==claimId||history.claimVersion!==claimVersion||!Array.isArray(history.visits)||history.visits.length!==packet.visitCount||history.visits.filter(v=>!!v.closure).length!==packet.closureCount)throw new Error('The exact returned history could not be verified.');
   setResult({packet,history});
   if(download){
    const link=document.createElement('a'),objectUrl=URL.createObjectURL(new Blob([bytes],{type:'application/json'}));
    link.href=objectUrl;link.download='private-warranty-history-'+claimId+'-v'+claimVersion+'.json';
    document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
   }
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Private service history unavailable.');}
  finally{if(!c.signal.aborted){active.current=undefined;setBusy(false);}}
 }
 return <section aria-label="Private warranty service history" style={{...cardStyle,display:'grid',gap:space.sm,padding:space.md,overflowWrap:'anywhere'}}>
  <h5>Private service history &amp; closure record</h5>
  <p>Assemble current dispatch, repair and actual acknowledgment history, including verified prior closure receipts. Internal managers only; references are not file verification, coverage or customer signatures.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>void load(false)}>{busy?'Checking current native records…':'Review private service history'}</button>
  {error&&<p role="alert">{error}</p>}
  {result&&<div style={{display:'grid',gap:space.sm}} aria-live="polite">
   <strong>{result.packet.visitCount} visits · {result.packet.closureCount} verified native closure receipts</strong>
   <small>Callback version {result.history.claimVersion} · {result.history.claimStatus}. Export is checked again before download.</small>
   {result.history.visits.map(v=><article key={v.visitId} style={{borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{v.status.replaceAll('_',' ')} · visit version {v.version}</strong>
    <p>{v.scheduledFrom??'Window unavailable'} to {v.scheduledTo??'Window unavailable'}</p>
    {v.repairSummary&&<p>{v.repairSummary}</p>}{v.repairReference&&<p>Repair reference: {v.repairReference}</p>}
    {v.acknowledgmentReference&&<p>Recorded response: {v.acknowledgmentReference}</p>}
    {v.recurrenceReference&&<p>Recurring report: {v.recurrenceReference}</p>}
    {v.closure&&<p>Native closure verified: {v.closure.id} · callback version {v.closure.claimVersion}</p>}
   </article>)}
   <button type="button" style={buttonStyles.primary} disabled={busy||disabled} onClick={()=>void load(true)}>Download verified private history (JSON)</button>
   <small>Contains private internal operational detail. Keep in approved storage; no email, shared link or outside access is created.</small>
  </div>}
 </section>;
}
