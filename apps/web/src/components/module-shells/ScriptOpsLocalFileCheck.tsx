'use client';
import {useEffect,useRef,useState} from 'react';
import {FileCheck2,FileWarning,ShieldCheck} from 'lucide-react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {verifyReviewedScriptHandoff} from '@/lib/scriptops-reviewed-download';
type Edition={id:string;expectedVersion:number;expectedSha256:string};
type Result={scope:string;name:string;bytes:number;sha:string;match:boolean;packageSource?:string};
const maxBytes=16*1024*1024;
export function ScriptOpsLocalFileCheck({edition}:{edition:Edition}){
 const {user,captureIdentity}=useAuth(),tenant=getActiveTenantId();
 const scope=JSON.stringify([tenant,user?.id,edition.id,edition.expectedVersion,edition.expectedSha256]);
 const current=useRef(scope);current.current=scope;
 const generation=useRef(0),input=useRef<HTMLInputElement>(null),packageInput=useRef<HTMLInputElement>(null),[busy,setBusy]=useState(false),[result,setResult]=useState<Result|null>(null),[error,setError]=useState('');
 function clear(){generation.current++;setResult(null);setError('');setBusy(false);if(input.current)input.current.value='';if(packageInput.current)packageInput.current.value='';}
 useEffect(()=>{
  const hide=()=>{if(document.visibilityState!=='visible')clear();};clear();window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{generation.current++;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[scope,user]);
 async function verify(file:File|null){
  const n=++generation.current;setResult(null);setError('');setBusy(false);if(packageInput.current)packageInput.current.value='';
  if(!file)return;
  if(!user||!tenant||getActiveTenantId()!==tenant||!Number.isSafeInteger(edition.expectedVersion)||edition.expectedVersion<1||!/^[a-f0-9]{64}$/i.test(edition.expectedSha256)){setError('Reopen the reviewed edition before checking a file.');return;}
  if(file.size<1||file.size>maxBytes){setError('Choose a non-empty local script file no larger than 16 MB. Nothing was uploaded.');return;}
  const identity=captureIdentity(user),owned=()=>generation.current===n&&identity()&&current.current===scope&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  setBusy(true);
  try{
   const raw=await file.arrayBuffer();if(!owned())return;
   const digest=await crypto.subtle.digest('SHA-256',raw);if(!owned())return;
   const sha=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
   setResult({scope,name:file.name,bytes:file.size,sha,match:sha===edition.expectedSha256.toLowerCase()});
  }catch{if(owned())setError('The local file could not be checked. Nothing was uploaded.');}
  finally{if(owned())setBusy(false);}
 }
 async function verifyPackage(file:File|null){
  const n=++generation.current;setResult(null);setError('');setBusy(false);if(input.current)input.current.value='';
  if(!file)return;
  if(!user||!tenant||getActiveTenantId()!==tenant||!Number.isSafeInteger(edition.expectedVersion)||edition.expectedVersion<1||!/^[a-f0-9]{64}$/i.test(edition.expectedSha256)){setError('Reopen the reviewed edition before checking a package.');return;}
  const identity=captureIdentity(user),owned=()=>generation.current===n&&identity()&&current.current===scope&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  setBusy(true);
  try{const exact=await verifyReviewedScriptHandoff(file,edition);if(!owned())return;setResult({scope,name:file.name,bytes:exact.sourceBytes,sha:exact.sha256,match:true,packageSource:exact.sourceFile});}
  catch(e){if(owned())setError((e instanceof Error?e.message:'The local source package could not be verified.')+' Nothing was uploaded or executed.');}
  finally{if(owned())setBusy(false);}
 }
 const visible=result?.scope===scope&&getActiveTenantId()===tenant?result:null;
 return <section aria-label="Check a local script file" style={{...cardStyle,minWidth:0,display:'grid',gap:12,overflowWrap:'anywhere'}}>
  <div style={{display:'flex',alignItems:'center',gap:12,minWidth:0}}><span aria-hidden="true" style={{background:'#143453',color:'#7dd3fc',borderRadius:9,width:44,height:44,flexShrink:0,display:'grid',placeItems:'center'}}><ShieldCheck size={24}/></span><div style={{minWidth:0}}><h3 style={{margin:0}}>Check a local script file</h3><p style={{margin:'4px 0 0',color:semantic.textMuted}}>Verify a script staged for your approved tools before handing it to a technician.</p></div></div>
  <div style={{border:'1px solid currentColor',borderRadius:8,padding:10,minWidth:0}}><strong>Displayed reviewed edition v{edition.expectedVersion}</strong><p style={{margin:'6px 0 0',fontFamily:'monospace',overflowWrap:'anywhere'}}>SHA-256: {edition.expectedSha256}</p></div>
  <label style={{display:'grid',gap:6,minWidth:0}}>Select the local script to compare<input ref={input} aria-label="Select the local script to compare" type="file" disabled={!user||!tenant||busy} style={{width:'100%',minWidth:0,minHeight:44}} onChange={e=>void verify(e.target.files?.[0]??null)}/></label>
  <label style={{display:'grid',gap:6,minWidth:0}}>Check the complete local offline package (ZIP)<input ref={packageInput} aria-label="Check the complete local offline package (ZIP)" type="file" accept=".zip,application/zip" disabled={!user||!tenant||busy} style={{width:'100%',minWidth:0,minHeight:44}} onChange={e=>void verifyPackage(e.target.files?.[0]??null)}/></label>
  <small>Package verification checks exact source, manifest, checksum list and README against the displayed edition. No archive is extracted or executed.</small>
  <p style={{margin:0,color:semantic.textMuted,fontSize:13}}>Only the local browser reads the selected file. No upload, execution, download quota, or approval change. A match checks exact bytes against this displayed edition, not current server approval or endpoint safety.</p>
  {busy&&<p role="status">Checking local bytes...</p>}{error&&<p role="alert">{error}</p>}
  {visible&&<div role="status" style={{display:'grid',gap:6,border:'1px solid '+(visible.match?'#34d399':'#fca5a5'),borderRadius:8,padding:12,background:visible.match?'#064e3b33':'#7f1d1d33'}}>
    <strong style={{display:'flex',alignItems:'center',gap:8,color:visible.match?'#34d399':'#fca5a5'}}>{visible.match?<FileCheck2 size={20}/>:<FileWarning size={20}/>} {visible.packageSource?'Exact offline package matches':visible.match?'Exact file bytes match':'File does not match the reviewed edition'}</strong>
    <span>{visible.name} ({visible.bytes.toLocaleString()} {visible.packageSource?'source bytes':'bytes'})</span>{visible.packageSource&&<span>Verified package source: {visible.packageSource}</span>}<span style={{fontFamily:'monospace',overflowWrap:'anywhere'}}>Local SHA-256: {visible.sha}</span>
    <span>{visible.match?'Continue only within your approved technician procedure.':'Do not substitute this file for the reviewed version. Obtain the correct edition and compare again.'}</span>
  </div>}
  {(visible||error||busy)&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} onClick={clear}>Clear local comparison</button>}
 </section>;
}
