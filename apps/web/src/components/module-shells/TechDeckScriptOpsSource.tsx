'use client';
import {useEffect,useRef,useState} from 'react';
import {ScriptOpsLocalFileCheck} from './ScriptOpsLocalFileCheck';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
type Source={scriptId:string;scriptPath:string;version:number;sha:string;evidencePath:string};
export default function TechDeckScriptOpsSource({runbookId}:{runbookId:string}){
 const {user,captureIdentity}=useAuth(),tenant=getActiveTenantId(),scope=JSON.stringify([user?.id,tenant,runbookId]);
 const currentScope=useRef(scope);currentScope.current=scope;
 const active=useRef<AbortController|null>(null),[source,setSource]=useState<Source|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 useEffect(()=>{
  const clear=()=>{active.current?.abort();active.current=null;setSource(null);setBusy(false);setNotice('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();active.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[scope,user]);
 async function find(){
  if(!user||!tenant||getActiveTenantId()!==tenant||active.current||!navigator.onLine||!uuid(runbookId))return;
  const controller=new AbortController(),identity=captureIdentity(user),current=()=>!controller.signal.aborted&&identity()&&currentScope.current===scope&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  active.current=controller;setBusy(true);setSource(null);setNotice('');
  try{
   const r=await fetch('/api/modules/techdeck/runbooks/'+encodeURIComponent(runbookId)+'/scriptops-source',{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{'X-Tenant-Id':tenant}});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Error();
   const v=await r.json(),receipt=v.receipt;
   if(v.tenantId!==tenant||!uuid(v.scriptId)||v.scriptPath!=='/modules/ninjamation/scripts/'+v.scriptId||
     !Number.isSafeInteger(v.expectedVersion)||v.expectedVersion<1||typeof v.expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(v.expectedSha256)||
     !receipt||!uuid(receipt.runId)||receipt.runbookId!==runbookId||receipt.runbookPath!=='/modules/techdeck/runbooks/'+runbookId||
     !uuid(receipt.evidenceId)||receipt.evidencePath!=='/modules/techdeck/evidence/'+receipt.evidenceId)throw Error();
   if(current()){setSource({scriptId:v.scriptId,scriptPath:v.scriptPath,version:v.expectedVersion,sha:v.expectedSha256,evidencePath:receipt.evidencePath});setNotice('Exact current approved source and original imported revision verified.');}
  }catch{if(current())setNotice('No authorized exact current approved source could be confirmed. The saved runbook may refer to an older or unavailable edition. Review it as documentation only.');}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Original Script Ops source" style={{...cardStyle,display:'grid',gap:8,marginBottom:12,overflowWrap:'anywhere',minWidth:0}}>
  <h3 style={{margin:0}}>Original Script Ops source</h3>
  <p style={{margin:0,color:semantic.textMuted}}>Return directly to the reviewed script from this imported runbook. The server checks the saved package, checksum and your access to both modules. Nothing is approved or executed here.</p>
  <button type="button" style={{...buttonStyles.primary,minHeight:44,whiteSpace:'normal'}} disabled={!user||!tenant||busy} onClick={()=>void find()}>{source?'Recheck approved source':'Find exact approved Script Ops source'}</button>
  {notice&&<p role="status">{notice}</p>}
  {source&&<><strong>Approved source version {source.version}</strong><small>SHA-256: {source.sha}</small>
   <a style={{...buttonStyles.primary,minHeight:44,whiteSpace:'normal'}} href={source.scriptPath}>Open exact Script Ops script</a>
   <a style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}} href={source.evidencePath}>Open original checksum evidence</a>
   <ScriptOpsLocalFileCheck key={source.scriptId+':'+source.version+':'+source.sha} edition={{id:source.scriptId,expectedVersion:source.version,expectedSha256:source.sha}}/>
   <small>The destination runbook remains documentation. Current runbook edits and approval are separate.</small></>}
 </section>;
}
