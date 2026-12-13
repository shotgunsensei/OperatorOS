'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {EvidenceFile,PermitEvidenceTransport} from './construction-permit-evidence-transport';

/** Never mounted by OperatorOS. A disposable harness must explicitly provide its scoped transport. */
export function ConstructionPrivateEvidenceStage({transport,canUpload=false,scopeKey}:{
  transport?:PermitEvidenceTransport;canUpload?:boolean;scopeKey:string;
}){
  const [files,setFiles]=useState<EvidenceFile[]>();
  const [running,setRunning]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [generation,setGeneration]=useState(0);
  const controller=useRef<AbortController>();
  const busy=useRef(false);
  useEffect(()=>{
    const ctrl=new AbortController();controller.current=ctrl;busy.current=false;setRunning(false);setFiles(undefined);setError('');
    if(transport)void transport.list(ctrl.signal).then(result=>{if(!ctrl.signal.aborted)setFiles(result);})
      .catch(err=>{if(!ctrl.signal.aborted)setError(err instanceof Error?err.message:'The private workspace could not be loaded.');});
    return ()=>ctrl.abort();
  },[transport,scopeKey,generation]);
  useEffect(()=>{setMessage('');},[scopeKey]);
  if(!transport)return null;
  async function run(task:(signal:AbortSignal)=>Promise<void>){
    const signal=controller.current?.signal;if(!signal||signal.aborted||busy.current)return;
    busy.current=true;setRunning(true);setError('');setMessage('');
    try{await task(signal);}
    catch(err){if(!signal.aborted)setError(err instanceof Error?err.message:'The private file request failed.');}
    finally{if(!signal.aborted){busy.current=false;setRunning(false);}}
  }
  async function upload(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!transport||!canUpload||!files)return;
    const form=e.currentTarget,file=new FormData(form).get('privateEvidence');
    if(!(file instanceof File))return;
    await run(async signal=>{
      const {file:saved,replayed}=await transport.upload(file,signal);if(signal.aborted)return;
      setFiles(old=>[saved,...(old??[]).filter(existing=>existing.id!==saved.id)]);
      form.reset();setMessage(replayed?'Identical verified bytes are already attached to this correction.':'Verified test file attached to this correction.');
    });
  }
  async function download(file:EvidenceFile){
    if(!transport)return;
    await run(async signal=>{
      const blob=await transport.download(file,signal);if(signal.aborted)return;
      const handle=URL.createObjectURL(blob),anchor=document.createElement('a');
      anchor.href=handle;anchor.download=file.fileName;anchor.rel='noopener noreferrer';
      document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(handle),1500);
      setMessage('Verified test file downloaded.');
    });
  }
  return <section style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}}>
    <h3>Disposable evidence workspace</h3>
    <p>For test files only. Verified originals are private to this assigned correction. No link is generated or shared.</p>
    <button type="button" style={buttonStyles.secondary} disabled={running} onClick={()=>setGeneration(n=>n+1)}>Reload private files</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {!files&&!error&&<p>Checking private test storage…</p>}
    {canUpload&&files&&<form style={{display:'grid',gap:space.sm}} onSubmit={e=>void upload(e)}>
      <label>Private test PDF, JPEG or PNG <input name="privateEvidence" type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" required /></label>
      <button style={buttonStyles.primary} disabled={running}>Attach and verify test file</button>
    </form>}
    {!files?.length&&files&&<p>No verified test files.</p>}
    {!!files?.length&&<ul>{files.map(file=><li key={file.id}>
      <p><strong>{file.fileName}</strong> · {file.sizeBytes} bytes · SHA-256 {file.sha256}</p>
      <button type="button" style={buttonStyles.secondary} disabled={running} onClick={()=>void download(file)}>Download verified {file.fileName}</button>
    </li>)}</ul>}
  </section>;
}
