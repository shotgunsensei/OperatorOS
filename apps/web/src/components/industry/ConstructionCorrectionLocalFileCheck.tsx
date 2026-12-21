'use client';

import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {checkLocalCorrectionBatch,compareLocalCorrectionFingerprint} from './construction-local-correction-file';

export function ConstructionCorrectionLocalFileCheck({tenantId}:{tenantId:string}){
  const generation=useRef(0);
  const sourceImages=useRef(new Map<number,File>());
  const activeUrl=useRef('');
  const [preview,setPreview]=useState<{number:number;url:string}|null>(null);
  const [previewFailed,setPreviewFailed]=useState(false);
  const [checks,setChecks]=useState<Awaited<ReturnType<typeof checkLocalCorrectionBatch>>>([]);
  const [message,setMessage]=useState('');
  const [reference,setReference]=useState('');
  const oneFile=checks.length===1&&checks[0].status==='unique'?checks[0].check:null;
  const comparison=oneFile&&reference.trim()&&getActiveTenantId()===tenantId
    ?compareLocalCorrectionFingerprint(oneFile,reference):null;
  function closePreview(){
    if(activeUrl.current)URL.revokeObjectURL(activeUrl.current);
    activeUrl.current='';setPreview(null);setPreviewFailed(false);
  }
  function clear(){
    generation.current++;sourceImages.current.clear();closePreview();setChecks([]);setMessage('');setReference('');
  }
  useEffect(()=>{
    const images=sourceImages.current;
    return ()=>{generation.current++;images.clear();if(activeUrl.current)URL.revokeObjectURL(activeUrl.current);activeUrl.current='';};
  },[tenantId]);
  function openPreview(number:number){
    const image=sourceImages.current.get(number);
    if(!image||getActiveTenantId()!==tenantId)return;
    closePreview();
    try{
      const url=URL.createObjectURL(image);
      activeUrl.current=url;setPreview({number,url});
    }catch{setPreviewFailed(true);}
  }
  function previewAction(number:number,kind:string){
    return kind!=='PDF'&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}}
      onClick={()=>openPreview(number)}>Preview photo {number}</button>;
  }
  async function choose(event:ChangeEvent<HTMLInputElement>){
    const files=Array.from(event.currentTarget.files??[]);
    event.currentTarget.value='';
    clear();
    if(!files.length||getActiveTenantId()!==tenantId)return;
    const current=generation.current;
    const stillActive=()=>current===generation.current&&getActiveTenantId()===tenantId;
    setMessage('Checking files on this device…');
    try{
      const results=await checkLocalCorrectionBatch(files,stillActive);
      if(!stillActive())return;
      for(const row of results)
        if(row.status==='unique'&&row.check.kind!=='PDF')sourceImages.current.set(row.number,files[row.number-1]);
      const [first]=results;
      setChecks(results);
      if(results.length===1)setMessage(first.status==='invalid'?first.message:'Local format check passed. Nothing was uploaded or saved.');
      else{
        const unique=results.filter(row=>row.status==='unique').length;
        const duplicates=results.filter(row=>row.status==='duplicate').length;
        setMessage(`Unique supported: ${unique} · Duplicates: ${duplicates} · Not verified: ${results.length-unique-duplicates}. Nothing was uploaded or saved.`);
      }
    }catch(err){
      if(!stillActive())return;
      setMessage(err instanceof Error?err.message:'These files could not be checked on this device.');
    }
  }
  return <details onToggle={e=>{if(!e.currentTarget.open)clear();}}>
    <summary>Check a repair file on this device</summary>
    <div style={{display:'grid',gap:space.sm}}>
      <p>Check the format and fingerprint. Preview a supported photo here to confirm you picked the right one. Nothing is uploaded, scanned for threats, attached as evidence, or saved.</p>
      <label>Local repair files (up to four PNG, JPEG or PDF files; 5 MiB each)
        <input type="file" multiple accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf" onChange={e=>void choose(e)} style={{display:'block',maxWidth:'100%'}}/>
      </label>
      {message&&<p role="status">{message}</p>}
      {checks.length>0&&<div style={{overflowWrap:'anywhere'}}>
        {oneFile?<>
          <p>{oneFile.kind} · {oneFile.size.toLocaleString()} bytes</p>
          <p>SHA-256: <code>{oneFile.sha256}</code></p>
          {previewAction(1,oneFile.kind)}
          <label style={{display:'grid',gap:space.xs,marginTop:space.sm}}>Compare with a known SHA-256 (optional)
            <input type="text" value={reference} onChange={e=>setReference(e.currentTarget.value)}
              autoComplete="off" spellCheck={false} autoCapitalize="off" style={{width:'100%',maxWidth:'32rem',minHeight:44}}/>
          </label>
          <p>Use a fingerprint from the original sender or another source you trust. This checks file contents, not who sent the file or whether it is safe.</p>
          <p aria-live="polite">{comparison==='match'?'Matches the fingerprint you entered. Nothing was uploaded or saved.':
            comparison==='different'?'Does not match. Select the original file or confirm the reference before using it.':
              comparison==='invalid'?'Enter all 64 hexadecimal characters.':''}</p>
        </>:checks.length>1&&<ol aria-label="Local repair file results">
          {checks.map(row=><li key={row.number}>File {row.number}: {row.status==='invalid'?row.message:
            row.status==='duplicate'?`Same contents as file ${row.sameAs}. Remove the duplicate from your evidence packet.`:
              <>{row.check.kind} · {row.check.size.toLocaleString()} bytes · SHA-256: <code>{row.check.sha256}</code>{' '}{previewAction(row.number,row.check.kind)}</>}</li>)}
        </ol>}
        {preview&&!previewFailed&&getActiveTenantId()===tenantId&&<figure style={{margin:'0.5rem 0'}}>
          {/* A selected local Blob URL is not fetched or optimized by the server. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img key={preview.url} src={preview.url} alt={'Local preview of repair photo '+preview.number}
            style={{display:'block',maxWidth:'100%',maxHeight:'18rem',objectFit:'contain'}}
            onError={()=>{if(activeUrl.current===preview.url){closePreview();setPreviewFailed(true);}}}/>
          <figcaption>Photo {preview.number}. On this device only.</figcaption>
          <button type="button" onClick={closePreview} style={{...buttonStyles.secondary,minHeight:44}}>Close photo preview</button>
        </figure>}
        {previewFailed&&<p role="alert">This photo could not be displayed. Nothing was uploaded.</p>}
        <button type="button" onClick={clear} style={buttonStyles.secondary}>Clear local result</button>
      </div>}
    </div>
  </details>;
}
