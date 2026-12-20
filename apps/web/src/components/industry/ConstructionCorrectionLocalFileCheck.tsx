'use client';

import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {checkLocalCorrectionBatch} from './construction-local-correction-file';

export function ConstructionCorrectionLocalFileCheck({tenantId}:{tenantId:string}){
  const generation=useRef(0);
  const [checks,setChecks]=useState<Awaited<ReturnType<typeof checkLocalCorrectionBatch>>>([]);
  const [message,setMessage]=useState('');
  function clear(){generation.current++;setChecks([]);setMessage('');}
  useEffect(()=>()=>{generation.current++;},[]);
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
      <p>Optional format and fingerprint check only. This does not upload, scan for threats, create evidence, or keep a copy.</p>
      <label>Local repair files (up to four PNG, JPEG or PDF files; 5 MiB each)
        <input type="file" multiple accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf" onChange={e=>void choose(e)} style={{display:'block',maxWidth:'100%'}}/>
      </label>
      {message&&<p role="status">{message}</p>}
      {checks.length>0&&<div style={{overflowWrap:'anywhere'}}>
        {checks.length===1&&checks[0].status==='unique'?<>
          <p>{checks[0].check.kind} · {checks[0].check.size.toLocaleString()} bytes</p>
          <p>SHA-256: <code>{checks[0].check.sha256}</code></p>
        </>:checks.length>1&&<ol aria-label="Local repair file results">
          {checks.map(row=><li key={row.number}>File {row.number}: {row.status==='invalid'?row.message:
            row.status==='duplicate'?`Same contents as file ${row.sameAs}. Remove the duplicate from your evidence packet.`:
              <>{row.check.kind} · {row.check.size.toLocaleString()} bytes · SHA-256: <code>{row.check.sha256}</code></>}</li>)}
        </ol>}
        <button type="button" onClick={clear} style={buttonStyles.secondary}>Clear local result</button>
      </div>}
    </div>
  </details>;
}
