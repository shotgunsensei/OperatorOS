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
export function SnapProofEvidenceDownload({file,jobId,bindOwner,download,style}:{file:Record<string,unknown>;jobId:string;bindOwner:()=>()=>boolean;download:(id:string)=>Promise<Blob>;style:CSSProperties}){
 const exact=exactStoredProofFile(file,jobId)?file:null;
 const scope=exact?JSON.stringify([jobId,exact.id,exact.attachmentId,exact.attachmentSha256,exact.sizeBytes,exact.detectedMimeType,exact.originalName]):'';
 const active=useRef(scope);active.current=scope;
 const generation=useRef(0),operation=useRef(false),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState('');
 useEffect(()=>{generation.current++;operation.current=false;setBusy(false);setStatus('');setError('');return()=>{generation.current++;};},[scope]);
 async function save(){
  if(!exact||operation.current)return;
  const owns=bindOwner();if(!owns())return;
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
  <button type="button" style={style} disabled={!exact||busy} onClick={()=>void save()}><Download size={14}/>{busy?'Verifying file...':'Download'}</button>
  {exact?<details><summary><ShieldCheck size={14} aria-hidden="true"/> Stored evidence fingerprint</summary><small>SHA-256: {exact.attachmentSha256}<br/>{byteCount(exact.sizeBytes).toLocaleString()} bytes / {exact.detectedMimeType}<br/>Stored privacy-processed evidence, not necessarily original device bytes.</small></details>:<small>{file.scanStatus==='clean'?'Exact stored file metadata unavailable. Reload this job; no download is enabled.':'Clean scan required before download.'}</small>}
  {status&&<p role="status">{status}</p>}{error&&<p role="alert">{error}</p>}
 </div>;
}
