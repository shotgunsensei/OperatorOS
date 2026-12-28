'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
type Edition={id:string;expectedVersion:number;expectedSha256:string};
type Receipt={runId:string;runbookId:string;evidenceId:string;runbookPath:string;evidencePath:string};
export function ScriptOpsRunbookReceipt({edition}:{edition:Edition}){
 const {user,captureIdentity}=useAuth(),tenant=getActiveTenantId(),scope=JSON.stringify([user?.id,tenant,edition.id,edition.expectedVersion,edition.expectedSha256]);
 const currentScope=useRef(scope);currentScope.current=scope;
 const active=useRef<AbortController|null>(null),[busy,setBusy]=useState(false),[receipt,setReceipt]=useState<Receipt|null>(null),[status,setStatus]=useState('');
 useEffect(()=>{
  const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setReceipt(null);setStatus('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();active.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[scope,user]);
 async function find(){
  if(!user||!tenant||getActiveTenantId()!==tenant||active.current||!navigator.onLine)return;
  const controller=new AbortController(),identity=captureIdentity(user),current=()=>!controller.signal.aborted&&identity()&&currentScope.current===scope&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  active.current=controller;setBusy(true);setReceipt(null);setStatus('');
  try{
   const q=new URLSearchParams({expectedVersion:String(edition.expectedVersion),expectedSha256:edition.expectedSha256});
   const r=await fetch('/api/modules/ninjamation/scripts/'+encodeURIComponent(edition.id)+'/techdeck-package?'+q,{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    signal:controller.signal,headers:{'X-Tenant-Id':tenant}});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Error();
   const v=await r.json(),p=v.receipt;
   if(v.tenantId!==tenant||v.scriptId!==edition.id||v.expectedVersion!==edition.expectedVersion||v.expectedSha256!==edition.expectedSha256)throw Error();
   if(p===null){if(current())setStatus('No completed package was found for this exact current reviewed edition. Checking did not create anything.');return;}
   if(!p||!uuid(p.runId)||!uuid(p.runbookId)||!uuid(p.evidenceId)||p.runbookPath!=='/modules/techdeck/runbooks/'+p.runbookId||
     p.evidencePath!=='/modules/techdeck/evidence/'+p.evidenceId)throw Error();
   if(current()){setReceipt(p);setStatus('Found the original saved package for this reviewed edition. Nothing was created or executed.');}
  }catch{if(current())setStatus('The exact authorized package could not be confirmed. Reload the script and check again.');}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Existing TechDeck package" style={{...cardStyle,display:'grid',gap:8,overflowWrap:'anywhere',minWidth:0}}>
  <h3 style={{margin:0}}>Reopen an existing TechDeck package</h3>
  <p style={{margin:0,color:semantic.textMuted}}>Find the original documentation package on another device or after closing your browser. This checks the exact current reviewed version and checksum, never creates or runs a script.</p>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}} disabled={!user||!tenant||busy} onClick={()=>void find()}>Find existing TechDeck package</button>
  {status&&<p role="status">{status}</p>}
  {receipt&&<><p>Original package receipt: {receipt.runId}</p><a href={receipt.runbookPath} style={{...buttonStyles.primary,minHeight:44,whiteSpace:'normal'}}>Open saved TechDeck runbook</a>
   <a href={receipt.evidencePath} style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}}>Open checksum evidence</a>
   <small>Original imported revision was verified, not any later edits or approval state. Review the current runbook normally.</small></>}
 </section>;
}
