'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {EvidenceFile,FileAnnotation,PermitEvidenceTransport} from './construction-permit-evidence-transport';

function Annotations({file,transport,canWrite}:{file:EvidenceFile;transport:PermitEvidenceTransport;canWrite:boolean}){
  const [opened,setOpened]=useState(false),[rows,setRows]=useState<FileAnnotation[]>();
  const [error,setError]=useState(''),[status,setStatus]=useState(''),[working,setWorking]=useState(false),[seq,setSeq]=useState(0);
  const controller=useRef<AbortController>(),busy=useRef(false),pending=useRef<{key:string;id:string}>();
  useEffect(()=>{
    if(!opened)return;
    const abort=new AbortController();controller.current=abort;setRows(undefined);setError('');setWorking(false);busy.current=false;
    void transport.listAnnotations(file,abort.signal).then(result=>{if(!abort.signal.aborted)setRows(result);})
      .catch(err=>{if(!abort.signal.aborted)setError(err instanceof Error?err.message:'The annotation history could not load.');});
    return ()=>abort.abort();
  },[transport,file,opened,seq]);
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const signal=controller.current?.signal;const form=e.currentTarget;
    if(!canWrite||busy.current||!rows||!signal||signal.aborted)return;
    const text=String(new FormData(form).get('annotation')??'').trim(),previousAnnotationId=rows[0]?.id??null;
    const key=JSON.stringify([text,previousAnnotationId]);
    if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    busy.current=true;setWorking(true);setError('');setStatus('');
    try{
      const saved=await transport.annotate(file,{text,previousAnnotationId,requestId:pending.current.id},signal);
      if(signal.aborted)return;
      pending.current=undefined;form.reset();setStatus('Annotation '+saved.edition+' recorded. Original bytes are unchanged.');
      setSeq(n=>n+1);
    }catch(err){if(!signal.aborted)setError(err instanceof Error?err.message:'The annotation request was not confirmed.');}
    finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  return <details onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>Scoped test annotations for {file.fileName}</summary>
    <p>Annotations describe this exact verified file. They never replace or edit its bytes.</p>
    {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
    {opened&&!rows&&!error&&<p>Checking exact annotation history…</p>}
    {opened&&<button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>setSeq(n=>n+1)}>Reload file annotations</button>}
    {rows&&(!rows.length?<p>No annotations on this exact file.</p>:
      <ol>{rows.map((r,i)=><li key={r.id}>{i?'Previous':'Current'} annotation {r.edition} · {r.recordedAt} · {r.text}</li>)}</ol>)}
    {canWrite&&rows&&<form style={{display:'grid',gap:space.sm}} onSubmit={e=>void save(e)}>
      <label>{rows.length?'Annotation revision':'Technician annotation'} <textarea name="annotation" minLength={4} maxLength={1000} required/></label>
      <button style={buttonStyles.primary} disabled={working}>{rows.length?'Record annotation revision':'Record technician annotation'}</button>
    </form>}
  </details>;
}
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
      <Annotations key={scopeKey+':'+file.id+':'+file.version} file={file} transport={transport} canWrite={canUpload}/>
    </li>)}</ul>}
  </section>;
}
