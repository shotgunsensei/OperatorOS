'use client';

import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {checkLocalCorrectionFile} from './construction-local-correction-file';

export function ConstructionCorrectionLocalFileCheck({tenantId}:{tenantId:string}){
  const generation=useRef(0);
  const [check,setCheck]=useState<Awaited<ReturnType<typeof checkLocalCorrectionFile>>>();
  const [message,setMessage]=useState('');
  function clear(){generation.current++;setCheck(undefined);setMessage('');}
  useEffect(()=>()=>{generation.current++;},[]);
  async function choose(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0];
    event.currentTarget.value='';
    clear();
    if(!file||getActiveTenantId()!==tenantId)return;
    const current=generation.current;
    setMessage('Checking this file on this device…');
    try{
      const result=await checkLocalCorrectionFile(file);
      if(current!==generation.current||getActiveTenantId()!==tenantId)return;
      setCheck(result);setMessage('Local format check passed. Nothing was uploaded or saved.');
    }catch(err){
      if(current!==generation.current||getActiveTenantId()!==tenantId)return;
      setMessage(err instanceof Error?err.message:'This file could not be checked on this device.');
    }
  }
  return <details onToggle={e=>{if(!e.currentTarget.open)clear();}}>
    <summary>Check a repair file on this device</summary>
    <div style={{display:'grid',gap:space.sm}}>
      <p>Optional format and fingerprint check only. This does not upload, scan for threats, create evidence, or keep a copy.</p>
      <label>Local repair file (PNG, JPEG or PDF; up to 5 MiB)
        <input type="file" accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf" onChange={e=>void choose(e)} style={{display:'block',maxWidth:'100%'}}/>
      </label>
      {message&&<p role="status">{message}</p>}
      {check&&<div style={{overflowWrap:'anywhere'}}>
        <p>{check.kind} · {check.size.toLocaleString()} bytes</p>
        <p>SHA-256: <code>{check.sha256}</code></p>
        <button type="button" onClick={clear} style={buttonStyles.secondary}>Clear local result</button>
      </div>}
    </div>
  </details>;
}
