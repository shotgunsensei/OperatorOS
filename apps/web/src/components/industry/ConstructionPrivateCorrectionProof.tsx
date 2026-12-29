'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {ConstructionPrivateProofMarkup} from './ConstructionPrivateProofMarkup';
import {ConstructionPrivateDraftVault} from './ConstructionPrivateDraftVault';
import {preparePrivateRepairFile,privateFileStatusPath,readPrivateFileReceipt,privateFileListPath,readSavedPrivateRepairFiles,matchingSavedFiles,
  readSubmittedPrivateFileReceipt,type PrivateFileDraft,type PrivateFileReceipt,type PrivateFileSelection} from './construction-correction-private-file';

type ScopedApi=<T>(path?:string,init?:RequestInit)=>Promise<T>;
export type PrivateFileChoice={selected:boolean;clean?:PrivateFileSelection};
const button={...buttonStyles.secondary,minHeight:44};
const files='.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
const scanText={pending:'Uploaded privately. Waiting for the file scan. Check scan status before submitting.',
  clean:'File scan passed. The file will be attached when you submit the repair proof.',
  infected:'The file did not pass the scan. Do not submit it.',
  unavailable:'The scanner could not run. This file cannot be submitted.',
  error:'The scan could not be confirmed. This file cannot be submitted.'};
const failure='The exact private file could not be confirmed. Retry this file or remove it from this submission.';
const receiptText=(file:PrivateFileReceipt)=>file.scanRetryAvailable
  ?'The scanner could not finish. This saved file is blocked. Retry its safety check without uploading again.'
  :scanText[file.scanStatus];

export function ConstructionPrivateCorrectionUpload({tenantId,correctionId,version,disabled,api,onChoice}:{
  tenantId:string;correctionId:string;version:number;disabled:boolean;api:ScopedApi;onChoice:(v:PrivateFileChoice)=>void;
}){
  const [draft,setDraft]=useState<PrivateFileDraft>();
  const [receipt,setReceipt]=useState<PrivateFileReceipt>();
  const [savedFiles,setSavedFiles]=useState<PrivateFileReceipt[]>();
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [uploadAttempted,setUploadAttempted]=useState(false);
  const operation=useRef<AbortController>();
  const retainedDraft=useRef<PrivateFileDraft>();
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>()=>operation.current?.abort(),[tenantId,correctionId,version]);
  const inScope=(ctrl:AbortController)=>operation.current===ctrl&&!ctrl.signal.aborted&&getActiveTenantId()===tenantId;
  function start(){
    operation.current?.abort();
    const ctrl=new AbortController();
    operation.current=ctrl;setBusy(true);return ctrl;
  }
  async function choose(file?:File){
    if(disabled||!file||getActiveTenantId()!==tenantId)return;
    const ctrl=start();
    retainedDraft.current=undefined;setDraft(undefined);setReceipt(undefined);setSavedFiles(undefined);onChoice({selected:true});
    setMessage('Checking the file on this device…');
    try{
      const value=await preparePrivateRepairFile(file,version);
      if(!inScope(ctrl))return;
      retainedDraft.current=value;setDraft(value);
      setMessage('Checked on this device. Nothing has been uploaded.');
    }catch(e){
      if(inScope(ctrl))setMessage(e instanceof Error?e.message:'That file could not be checked on this device.');
    }finally{if(inScope(ctrl))setBusy(false);}
  }
  function clear(){
    operation.current?.abort();operation.current=undefined;retainedDraft.current=undefined;
    setBusy(false);setDraft(undefined);setReceipt(undefined);setSavedFiles(undefined);setMessage('');
    onChoice({selected:false});input.current?.focus();
  }
  async function loadSaved(){
    if(disabled||busy||getActiveTenantId()!==tenantId)return;
    const ctrl=start();setMessage('Checking the current staged files…');setSavedFiles(undefined);
    if(receipt||retainedDraft.current)onChoice({selected:true});
    try{
      const result=await api<unknown>(privateFileListPath(correctionId,version),{signal:ctrl.signal});
      if(!inScope(ctrl))return;
      const files=readSavedPrivateRepairFiles(result,version);
      if(!files)throw new Error(failure);
      setSavedFiles(files);
      setMessage(files.length?'Choose the exact saved file. No bytes were downloaded.':'No current staged files were found.');
    }catch{if(inScope(ctrl))setMessage(failure);}
    finally{if(inScope(ctrl))setBusy(false);}
  }
  async function restore(saved:PrivateFileReceipt){
    if(disabled||busy||getActiveTenantId()!==tenantId||!savedFiles?.some(item=>item.id===saved.id&&item.sha256===saved.sha256&&item.attachmentVersion===saved.attachmentVersion))return;
    const ctrl=start();retainedDraft.current=undefined;setDraft(undefined);setReceipt(undefined);
    onChoice({selected:true});setMessage('Confirming the chosen saved file…');
    try{
      const result=await api<{file:unknown}>(privateFileStatusPath(correctionId,saved,version,'status'),{signal:ctrl.signal});
      if(!inScope(ctrl))return;
      const exact=readPrivateFileReceipt(result.file,{expectedVersion:version,sha256:saved.sha256,mimeType:saved.mimeType,sizeBytes:saved.sizeBytes},saved);
      if(!exact)throw new Error(failure);
      setReceipt(exact);setSavedFiles(undefined);setMessage(receiptText(exact));
      onChoice({selected:true,clean:exact.scanStatus==='clean'?{id:exact.id,attachmentVersion:exact.attachmentVersion,sha256:exact.sha256}:undefined});
    }catch{if(inScope(ctrl))setMessage(failure);}
    finally{if(inScope(ctrl))setBusy(false);}
  }
  async function action(refresh:boolean){
    const current=retainedDraft.current,prior=receipt;
    if(disabled||busy||getActiveTenantId()!==tenantId||(refresh?!prior:!current))return;
    const ctrl=start();
    let uploadStarted=false;
    onChoice({selected:true});setMessage(refresh?'Checking the saved scan…':'Checking for the exact file in your current staged files…');
    try{
      const basis=refresh&&prior?{expectedVersion:version,sha256:prior.sha256,mimeType:prior.mimeType,sizeBytes:prior.sizeBytes}:current;
      if(!basis)throw new Error(failure);
      if(!refresh&&current){
        const listed=await api<unknown>(privateFileListPath(correctionId,version),{signal:ctrl.signal});
        if(!inScope(ctrl))return;
        const matches=matchingSavedFiles(listed,current);
        if(!matches)throw new Error(failure);
        if(matches.length){
          retainedDraft.current=undefined;setDraft(undefined);setReceipt(undefined);setSavedFiles(matches);
          setMessage('The exact file is already staged. Select the saved file without uploading another copy.');
          return;
        }
        setUploadAttempted(true);uploadStarted=true;setMessage('Uploading the selected file privately…');
      }
      const command=!refresh&&current?{requestId:current.requestId,expectedVersion:current.expectedVersion,sha256:current.sha256,
        mimeType:current.mimeType,contentBase64:current.contentBase64}:undefined;
      const result=await api<{file:unknown}>(refresh&&prior?
        privateFileStatusPath(correctionId,prior,version,'status'):'/'+encodeURIComponent(correctionId)+'/private-files',
        refresh?{signal:ctrl.signal}:{signal:ctrl.signal,method:'POST',body:JSON.stringify(command)});
      if(!inScope(ctrl))return;
      const exact=readPrivateFileReceipt(result.file,basis,prior);
      if(!exact)throw new Error(failure);
      // Once exact metadata confirms the stored copy, release both local
      // references to its encoded bytes. Scan refresh uses the receipt only.
      retainedDraft.current=undefined;setDraft(undefined);
      setReceipt(exact);setSavedFiles(undefined);setMessage(receiptText(exact));
      onChoice({selected:true,clean:exact.scanStatus==='clean'?
        {id:exact.id,attachmentVersion:exact.attachmentVersion,sha256:exact.sha256}:undefined});
    }catch{
      if(!inScope(ctrl))return;
      if(uploadStarted&&current){
        // A failed transport or mismatched response may follow a successful
        // upload. Read the current exact index once, never replay a POST here.
        try{
          const listed=await api<unknown>(privateFileListPath(correctionId,version),{signal:ctrl.signal});
          if(!inScope(ctrl))return;
          const matches=matchingSavedFiles(listed,current);
          if(matches?.length){
            retainedDraft.current=undefined;setDraft(undefined);setReceipt(undefined);setSavedFiles(matches);
            setMessage('The exact file is already staged. Select the saved file without uploading another copy.');
            return;
          }
        }catch{/* Keep the original request available; confirmation failed. */}
      }
      if(inScope(ctrl))setMessage(failure);
    }
    finally{if(inScope(ctrl))setBusy(false);}
  }
  async function retrySafetyCheck(){
    const prior=receipt;
    if(disabled||busy||getActiveTenantId()!==tenantId||!prior?.scanRetryAvailable)return;
    const ctrl=start();
    const basis={expectedVersion:version,sha256:prior.sha256,mimeType:prior.mimeType,sizeBytes:prior.sizeBytes};
    onChoice({selected:true});setMessage('Requesting a new safety check for the exact saved file…');
    const applyReceipt=(exact:PrivateFileReceipt)=>{
      setReceipt(exact);setSavedFiles(undefined);setMessage(receiptText(exact));
      onChoice({selected:true,clean:exact.scanStatus==='clean'?
        {id:exact.id,attachmentVersion:exact.attachmentVersion,sha256:exact.sha256}:undefined});
    };
    try{
      const result=await api<{file:unknown}>(privateFileStatusPath(correctionId,prior,version,'retry-scan'),
        {method:'POST',signal:ctrl.signal,body:JSON.stringify({attachmentVersion:prior.attachmentVersion})});
      if(!inScope(ctrl))return;
      const exact=readPrivateFileReceipt(result.file,basis,prior);
      if(!exact||exact.attachmentVersion!==prior.attachmentVersion+1||exact.scanStatus!=='pending'||exact.scanRetryAvailable)
        throw new Error(failure);
      applyReceipt(exact);
    }catch{
      if(!inScope(ctrl))return;
      // A lost retry response must never cause a second POST. Recover the
      // current exact metadata once; require authoritative newer evidence
      // before describing a new safety check as queued or complete.
      try{
        const result=await api<{file:unknown}>(privateFileStatusPath(correctionId,prior,version,'status'),{signal:ctrl.signal});
        if(!inScope(ctrl))return;
        const exact=readPrivateFileReceipt(result.file,basis,prior);
        if(exact){
          applyReceipt(exact);
          if(exact.attachmentVersion===prior.attachmentVersion)
            setMessage('The retry could not be confirmed. Check the saved scan or retry after the safety service is restored.');
          return;
        }
      }catch{/* Keep the exact receipt; no mutation was confirmed. */}
      if(inScope(ctrl))setMessage('The safety check retry could not be confirmed. Check the saved scan before trying again.');
    }finally{if(inScope(ctrl))setBusy(false);}
  }
  return <section aria-label="Private repair file" style={{display:'grid',gap:space.xs,minWidth:0}}>
    <strong>Attach a private repair file (optional)</strong>
    <small>One PDF, PNG or JPEG, up to 2 MiB. You choose when to upload it. Only a file that passes the scan can be submitted.</small>
    <label>Choose a private repair file
      <input ref={input} type="file" accept={files} disabled={disabled} style={{display:'block',maxWidth:'100%',minHeight:44}}
        onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';void choose(f);}}/>
    </label>
    {message&&<p role="status">{message}</p>}
    <ConstructionPrivateDraftVault tenantId={tenantId} correctionId={correctionId} version={version} draft={draft} disabled={disabled||busy} canRestore={!draft&&!receipt&&!retainedDraft.current}
      onRestore={value=>{if(disabled||busy||getActiveTenantId()!==tenantId||value.expectedVersion!==version||retainedDraft.current||receipt)return false;retainedDraft.current=value;setDraft(value);setSavedFiles(undefined);onChoice({selected:true});return true;}}/>
    <button type="button" style={button} disabled={disabled||busy} onClick={()=>void loadSaved()}>Find my saved private files</button>
    {savedFiles?.map(file=><div key={file.id} style={{display:'grid',gap:space.xs,minWidth:0,border:'1px solid currentColor',padding:space.xs,borderRadius:8}}>
      <small>{file.mimeType} · {file.sizeBytes} bytes · SHA-256 {file.sha256.slice(0,12)}… · {file.scanRetryAvailable?'Scan retry available':file.scanStatus}</small>
      <button type="button" style={button} disabled={disabled||busy} onClick={()=>void restore(file)}>Use saved file {file.id.slice(-8)}</button>
    </div>)}
    {uploadAttempted&&<small>If the upload reached the server, continuing without the file does not delete the stored copy.</small>}
    <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
      {draft&&!receipt&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>void action(false)}>Upload selected file privately</button>}
      {receipt&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>void action(true)}>Check scan status</button>}
      {receipt?.scanRetryAvailable&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>void retrySafetyCheck()}>Retry saved file scan</button>}
      {message&&<button type="button" style={button} disabled={disabled} onClick={clear}>Continue without a file</button>}
    </div>
  </section>;
}

const filenames:Record<string,string>={'application/pdf':'inspection-proof.pdf','image/png':'inspection-proof.png','image/jpeg':'inspection-proof.jpg'};
type ReviewedFile={scope:string;receipt:PrivateFileReceipt;url?:string};
export function ConstructionPrivateCorrectionDownload({tenantId,projectId,correctionId,version,file,disabled}:{
  tenantId:string;projectId:string;correctionId:string;version:number;file:PrivateFileSelection;disabled:boolean;
}){
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [reviewed,setReviewed]=useState<ReviewedFile>();
  const operation=useRef<AbortController>();
  const previewUrl=useRef<string>();
  const reviewTimer=useRef<ReturnType<typeof setTimeout>>();
  const scope=[tenantId,projectId,correctionId,version,file.id,file.sha256,file.attachmentVersion].join(':');
  function revokePreview(){
    if(reviewTimer.current){clearTimeout(reviewTimer.current);reviewTimer.current=undefined;}
    if(previewUrl.current){URL.revokeObjectURL(previewUrl.current);previewUrl.current=undefined;}
  }
  function clearReview(){
    operation.current?.abort();operation.current=undefined;
    revokePreview();setReviewed(undefined);setBusy(false);setMessage('');
  }
  useEffect(()=>{
    // A preview is an attended, short-lived review of the exact current pin.
    // Scope changes, return/reassignment/working state, a hidden tab or an
    // offline transition all withdraw the local view. Never keep a fallback.
    clearReview();
    const hide=()=>{if(document.hidden)clearReview();};
    const storage=()=>{if(getActiveTenantId()!==tenantId)clearReview();};
    window.addEventListener('offline',clearReview);
    window.addEventListener('pagehide',clearReview);
    window.addEventListener('storage',storage);
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      operation.current?.abort();operation.current=undefined;revokePreview();
      window.removeEventListener('offline',clearReview);
      window.removeEventListener('pagehide',clearReview);
      window.removeEventListener('storage',storage);
      document.removeEventListener('visibilitychange',hide);
    };
  },[scope,disabled]);
  const endpoint=(mode:'status'|'download')=>'/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspection-corrections'+
    privateFileStatusPath(correctionId,file,version,mode);
  function expireReview(){
    reviewTimer.current=setTimeout(()=>{clearReview();setMessage('Private review expired. Review again to confirm current access.');},60_000);
  }
  async function review(){
    if(busy||disabled||getActiveTenantId()!==tenantId||document.hidden)return;
    if(navigator.onLine===false){clearReview();setMessage('Reconnect before reviewing the current private proof.');return;}
    revokePreview();setReviewed(undefined);
    const ctrl=new AbortController();operation.current=ctrl;setBusy(true);setMessage('Checking the exact submitted file…');
    const active=()=>operation.current===ctrl&&!ctrl.signal.aborted&&getActiveTenantId()===tenantId&&navigator.onLine!==false&&!document.hidden;
    const read=async(mode:'status'|'download')=>{
      const path=endpoint(mode);
      const res=await fetch(path,{credentials:'include',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
        signal:ctrl.signal,headers:{'X-Tenant-Id':tenantId}});
      if(!active()||!res.ok||res.redirected||res.url!==new URL(path,location.origin).href||
        !/\bno-store\b/i.test(res.headers.get('cache-control')??''))throw new Error(failure);
      return res;
    };
    const exactReceipt=async()=>{
      const res=await read('status');
      if(!/^application\/json(?:;|$)/i.test(res.headers.get('content-type')??''))throw new Error(failure);
      const receipt=readSubmittedPrivateFileReceipt(await res.json(),file,version);
      if(!active()||!receipt)throw new Error(failure);
      return receipt;
    };
    try{
      const receipt=await exactReceipt();
      if(receipt.mimeType==='application/pdf'){
        // No PDF iframe or active PDF content. Download remains explicit.
        setReviewed({scope,receipt});expireReview();
        setMessage('Exact PDF receipt verified. Use the download button to review the document.');
        return;
      }
      const res=await read('download');
      if(res.headers.get('content-type')?.split(';')[0]!==receipt.mimeType||
        res.headers.get('x-content-type-options')?.toLowerCase()!=='nosniff')throw new Error(failure);
      const blob=await res.blob();
      if(!active()||blob.size!==receipt.sizeBytes||blob.size<1||blob.size>2*1024*1024)throw new Error(failure);
      const scratch=new Uint8Array(await blob.arrayBuffer());
      let digest:string;
      try{digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',scratch)),b=>b.toString(16).padStart(2,'0')).join('');}
      finally{scratch.fill(0);}
      if(!active()||digest!==receipt.sha256)throw new Error(failure);
      // A return, reassignment, changed source, policy withdrawal or expiry
      // during transfer must deny the subsequent exact review. No old bytes
      // are promoted merely because their hash matches an earlier receipt.
      const current=await exactReceipt();
      if(!active()||current.mimeType!==receipt.mimeType||current.sizeBytes!==receipt.sizeBytes)throw new Error(failure);
      const url=URL.createObjectURL(blob);
      if(!active()){URL.revokeObjectURL(url);return;}
      previewUrl.current=url;setReviewed({scope,receipt:current,url});expireReview();
      setMessage('Verified private image. This attended review expires after one minute.');
    }catch{if(active()){revokePreview();setReviewed(undefined);setMessage('The current file could not be verified. Refresh the correction before trying again.');}}
    finally{if(active())setBusy(false);}
  }
  async function download(){
    if(busy||disabled||getActiveTenantId()!==tenantId)return;
    revokePreview();setReviewed(undefined);
    const ctrl=new AbortController();operation.current=ctrl;setBusy(true);setMessage('');
    const active=()=>operation.current===ctrl&&!ctrl.signal.aborted&&getActiveTenantId()===tenantId;
    try{
      const res=await fetch(endpoint('download'),{credentials:'include',cache:'no-store',signal:ctrl.signal,
          headers:{'X-Tenant-Id':tenantId}});
      const type=res.headers.get('content-type')?.split(';')[0]??'';
      if(!active()||!res.ok||!Object.hasOwn(filenames,type))throw new Error(failure);
      const blob=await res.blob();
      if(!active()||!blob.size||blob.size>2*1024*1024)throw new Error(failure);
      // Verify the saved bytes again before handing them to the browser.
      const checksum=new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));
      if(!active()||Array.from(checksum,b=>b.toString(16).padStart(2,'0')).join('')!==file.sha256)throw new Error(failure);
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download=filenames[type];
      try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
      if(active())setMessage('Verified file sent to your browser downloads.');
    }catch{if(active())setMessage('The current file could not be verified. Refresh the correction before trying again.');}
    finally{if(active())setBusy(false);}
  }
  const visible=!disabled&&reviewed?.scope===scope?reviewed:undefined;
  async function authorizeMarkup(url:string,receipt:PrivateFileReceipt){
    const ctrl=operation.current,active=()=>!!ctrl&&operation.current===ctrl&&!ctrl.signal.aborted&&previewUrl.current===url&&getActiveTenantId()===tenantId&&navigator.onLine!==false&&!document.hidden&&!disabled;
    if(!active()){if(previewUrl.current===url){clearReview();setMessage('Current access could not be verified. Annotated copy was not saved.');}return false;}
    try{
      const path=endpoint('status'),res=await fetch(path,{credentials:'include',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:ctrl!.signal,headers:{'X-Tenant-Id':tenantId}});
      if(!active()||!res.ok||res.redirected||res.url!==new URL(path,location.origin).href||!/\bno-store\b/i.test(res.headers.get('cache-control')??'')||!/^application\/json(?:;|$)/i.test(res.headers.get('content-type')??''))throw Error(failure);
      const current=readSubmittedPrivateFileReceipt(await res.json(),file,version);
      if(!active()||!current||current.sha256!==receipt.sha256||current.mimeType!==receipt.mimeType||current.sizeBytes!==receipt.sizeBytes)throw Error(failure);
      return true;
    }catch{if(active()){clearReview();setMessage('Current access could not be verified. Annotated copy was not saved.');}return false;}
  }

  return <div style={{display:'grid',gap:space.xs,minWidth:0}}>
    <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
      <button type="button" style={button} disabled={busy||disabled} onClick={()=>void review()}>Review submitted private proof</button>
      <button type="button" style={button} disabled={busy||disabled} onClick={()=>void download()}>Download submitted private proof</button>
    </div>
    {message&&<p role="status">{message}</p>}
    {visible&&<section aria-label="Verified private proof review" style={{display:'grid',gap:space.xs,minWidth:0}}>
      <small>{visible.receipt.mimeType} · {visible.receipt.sizeBytes} bytes · SHA-256 {visible.receipt.sha256.slice(0,12)}…</small>
      {visible.url&&<ConstructionPrivateProofMarkup key={visible.url} url={visible.url} hash={visible.receipt.sha256} authorize={()=>authorizeMarkup(visible.url!,visible.receipt)} onImageError={()=>{clearReview();setMessage('The verified bytes could not be displayed as an image. Refresh the correction before trying again.');}}/>}
      <button type="button" style={button} onClick={clearReview}>Close private proof review</button>
    </section>}
  </div>;
}
