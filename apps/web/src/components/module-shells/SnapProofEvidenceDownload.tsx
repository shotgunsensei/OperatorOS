'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {Download,ShieldCheck} from 'lucide-react';
export type StoredProofFile={id:string;caseId:string;attachmentId:string;attachmentSha256:string;sizeBytes:number|string;detectedMimeType:string;originalName:string;scanStatus:string;deletedAt:null};
const byteCount=(v:unknown)=>typeof v==='number'?v:typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v)?Number(v):NaN;
export function exactStoredProofFile(value:Record<string,unknown>,jobId:string):value is StoredProofFile&Record<string,unknown>{
 const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
 return value.caseId===jobId&&uuid(value.id)&&uuid(value.attachmentId)&&typeof value.attachmentSha256==='string'&&/^[a-f0-9]{64}$/.test(value.attachmentSha256)&&
  Number.isSafeInteger(byteCount(value.sizeBytes))&&byteCount(value.sizeBytes)>0&&typeof value.detectedMimeType==='string'&&/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(value.detectedMimeType)&&
  typeof value.originalName==='string'&&value.originalName.length>0&&value.originalName.length<=255&&!/[\x00-\x1f\x7f\/\\]/.test(value.originalName)&&value.deletedAt===null&&value.scanStatus==='clean';
}
export function SnapProofEvidenceDownload({file,jobId,bindOwner,download,style,refreshFile,previewOnly=false,onPreviewFailure}:{file:Record<string,unknown>;jobId:string;bindOwner:()=>()=>boolean;download:(id:string)=>Promise<Blob>;style:CSSProperties;refreshFile?:(id:string,signal:AbortSignal)=>Promise<Record<string,unknown>>;previewOnly?:boolean;onPreviewFailure?:(message:string)=>void}){
 const exact=exactStoredProofFile(file,jobId)?file:null;
 const scope=exact?JSON.stringify([jobId,exact.id,exact.attachmentId,exact.attachmentSha256,exact.sizeBytes,exact.detectedMimeType,exact.originalName,exact.version]):'';
 const active=useRef(scope);active.current=scope;
 const generation=useRef(0),operation=useRef(false),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState('');
 const [preview,setPreview]=useState<{scope:string;url:string}>(),urlRef=useRef<string>(),timer=useRef<ReturnType<typeof setTimeout>>(),previewRequest=useRef<AbortController>();
 const canPreview=!!exact&&!!refreshFile&&Number.isSafeInteger(exact.version)&&Number(exact.version)>0&&['image/jpeg','image/png','image/webp'].includes(exact.detectedMimeType)&&byteCount(exact.sizeBytes)<=8*1024*1024;
 function revoke(){previewRequest.current?.abort();previewRequest.current=undefined;if(timer.current){clearTimeout(timer.current);timer.current=undefined;}if(urlRef.current){URL.revokeObjectURL(urlRef.current);urlRef.current=undefined;}}
 function closePreview(){generation.current++;operation.current=false;revoke();setPreview(undefined);setBusy(false);setStatus('');}
 useEffect(()=>{generation.current++;operation.current=false;revoke();setPreview(undefined);setBusy(false);setStatus('');setError('');
  const hide=()=>{if(document.hidden)closePreview();},withdraw=()=>closePreview();
  window.addEventListener('offline',withdraw);window.addEventListener('pagehide',withdraw);window.addEventListener('storage',withdraw);document.addEventListener('visibilitychange',hide);
  return()=>{generation.current++;revoke();window.removeEventListener('offline',withdraw);window.removeEventListener('pagehide',withdraw);window.removeEventListener('storage',withdraw);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 async function showPreview(){
  if(!exact||!canPreview||!refreshFile||operation.current||document.hidden||navigator.onLine===false)return;
  const owns=bindOwner();if(!owns())return;revoke();setPreview(undefined);
  const c=new AbortController();previewRequest.current=c;
  const run=++generation.current,current=()=>generation.current===run&&active.current===scope&&owns()&&!c.signal.aborted&&!document.hidden&&navigator.onLine!==false;
  operation.current=true;setBusy(true);setError('');setStatus('');
  try{
   const blob=await download(exact.id);if(!current())return;
   if(blob.size!==byteCount(exact.sizeBytes)||blob.type.split(';',1)[0].trim().toLowerCase()!==exact.detectedMimeType.toLowerCase())throw Error('The returned image differs from the exact stored size or type.');
   const bytes=new Uint8Array(await blob.arrayBuffer());let digest:string;
   try{digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');}finally{bytes.fill(0);}
   if(!current())return;if(digest!==exact.attachmentSha256)throw Error('The stored image checksum did not match.');
   const now=await refreshFile(exact.id,c.signal);
   if(!current())return;
   if(!exactStoredProofFile(now,jobId)||now.id!==exact.id||now.version!==exact.version||now.attachmentId!==exact.attachmentId||now.attachmentSha256!==exact.attachmentSha256||byteCount(now.sizeBytes)!==byteCount(exact.sizeBytes)||now.detectedMimeType!==exact.detectedMimeType||now.originalName!==exact.originalName)throw Error('Current evidence or access changed. Reload the job before viewing.');
   const url=URL.createObjectURL(blob);if(!current()){URL.revokeObjectURL(url);return;}
   urlRef.current=url;setPreview({scope,url});setStatus('Exact stored image verified for an attended review. Not downloaded or approved.');
   timer.current=setTimeout(()=>{closePreview();setStatus('Image review expired. Review current evidence again.');},60_000);
  }catch(e){if(current()){revoke();setPreview(undefined);const message=e instanceof Error?e.message:'Stored image could not be verified.';setError(message);onPreviewFailure?.(message);}}
  finally{if(generation.current===run){operation.current=false;setBusy(false);}}
 }

 async function save(){
  if(!exact||operation.current||previewOnly)return;
  const owns=bindOwner();if(!owns())return;revoke();setPreview(undefined);
  const run=++generation.current,current=()=>generation.current===run&&active.current===scope&&owns();
  operation.current=true;setBusy(true);setError('');setStatus('');
  try{
   const blob=await download(exact.id);if(!current())return;
   if(blob.size!==byteCount(exact.sizeBytes)||blob.type.split(';',1)[0].trim().toLowerCase()!==exact.detectedMimeType.toLowerCase())throw Error('The returned content type or size does not match the stored evidence. No file was saved.');
   const bytes=await blob.arrayBuffer();if(!current())return;
   const digest=await crypto.subtle.digest('SHA-256',bytes);if(!current())return;
   const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
   if(hex!==exact.attachmentSha256)throw Error('The returned content does not match the stored evidence checksum. No file was saved.');
   const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=exact.originalName;link.hidden=true;document.body.append(link);
   try{if(!current())return;link.click();setStatus('Downloaded exact stored evidence. File size, type and SHA-256 verified.');}
   finally{link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }catch(e){if(current())setError(e instanceof Error?e.message:'Stored evidence could not be downloaded or verified.');}
  finally{if(generation.current===run){operation.current=false;setBusy(false);}}
 }
 return <div style={{display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere'}}>
  {!previewOnly&&<button type="button" style={style} disabled={!exact||busy} onClick={()=>void save()}><Download size={14}/>{busy?'Verifying file...':'Download'}</button>}
  {exact?<details><summary><ShieldCheck size={14} aria-hidden="true"/> Stored evidence fingerprint</summary><small>SHA-256: {exact.attachmentSha256}<br/>{byteCount(exact.sizeBytes).toLocaleString()} bytes / {exact.detectedMimeType}<br/>Stored privacy-processed evidence, not necessarily original device bytes.</small></details>:<small>{file.scanStatus==='clean'?'Exact stored file metadata unavailable. Reload this job; no download is enabled.':'Clean scan required before download.'}</small>}
  {previewOnly&&!canPreview&&<small>Attended photo preview is unavailable for this file. Review its original through the authorized Capture workspace.</small>}
  {canPreview&&<button type="button" style={style} disabled={busy} onClick={()=>void showPreview()}>Preview current stored photo</button>}
  {preview?.scope===scope&&<section aria-label="Verified private stored image" style={{display:'grid',gap:8,minWidth:0}}>
   <img src={preview.url} alt="Verified stored field evidence photo" style={{display:'block',maxWidth:'100%',width:'100%',maxHeight:420,objectFit:'contain'}} onError={()=>{closePreview();setError('Verified bytes could not be displayed as a supported photo.');onPreviewFailure?.('Verified bytes could not be displayed as a supported photo.');}}/>
   <small>Private attended review / stored version {String(exact?.version)}. No finding, report or proof was approved.</small><button type="button" style={style} onClick={closePreview}>Close stored photo preview</button>
  </section>}
  {status&&<p role="status">{status}</p>}{error&&<p role="alert">{error}</p>}
 </div>;
}
