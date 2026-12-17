'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

export default function ConsignmentIntakeReceiptDownload({receipt}:{receipt:IndustryRecord}){
 const [error,setError]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function download(){
   if(active.current)return;
   const ctl=new AbortController();active.current=ctl;setBusy(true);setError('');setStatus('');
   try{
     const {tenantId,id,version}=receipt;
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before downloading its original receipt.');
     const response=await fetch('/api/modules/consignment/industry-operations/intake-receipt/'+encodeURIComponent(id)+'?version='+version,{
       headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal,
     });
     const result=await response.json();
     if(ctl.signal.aborted)return;
     if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Nothing was downloaded.');
     if(!response.ok)throw new Error(typeof result?.error==='string'?result.error:'Original intake receipt could not be checked.');
     if(result?.format!=='consignment-intake-receipt-v1'||result.receiptId!==id||result.receiptVersion!==version||
       result.receivedOn!==receipt.data.receivedOn||result.itemCount!==receipt.data.itemCount||!Array.isArray(result.items)||
       result.items.length!==result.itemCount||!Number.isInteger(result.itemCount)||result.itemCount<1||result.itemCount>8)
       throw new Error('The response did not match this original intake receipt. Nothing was downloaded.');
     const items=(result.items as unknown[]).map(line=>{
       if(!line||typeof line!=='object')throw new Error('Invalid original intake line. Nothing was downloaded.');
       const {sku,askingCents,condition}=line as Record<string,unknown>;
       if(typeof sku!=='string'||!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(sku)||typeof askingCents!=='number'||
         !Number.isSafeInteger(askingCents)||askingCents<1||askingCents>99_999_999||
         !['new','excellent','good','fair','needs_review'].some(value=>value===condition))
         throw new Error('Invalid original intake line. Nothing was downloaded.');
       return {sku,askingCents,condition};
     });
     if(new Set(items.map(line=>line.sku)).size!==items.length)throw new Error('Conflicting intake tags. Nothing was downloaded.');
     const json=JSON.stringify({format:result.format,receiptId:id,receiptVersion:version,receivedOn:result.receivedOn,itemCount:items.length,items},null,2);
     const href=URL.createObjectURL(new Blob([json+'\n'],{type:'application/json'}));
     const a=document.createElement('a');a.href=href;a.download='consignment-intake-receipt-'+id+'.json';
     document.body.append(a);try{a.click();}finally{a.remove();window.setTimeout(()=>URL.revokeObjectURL(href),1000);}
     setStatus('Original intake receipt sent to browser downloads.');
   }catch(err){if(!ctl.signal.aborted)setError(err instanceof Error?err.message:'Original intake receipt could not be checked.');}
   finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <>
   <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void download()}>Download original intake receipt (JSON)</button>
   <p>Sealed intake quantities, tags, condition and asking prices only. No current inventory, liability, or payment evidence.</p>
   {error&&<p role="alert">{error}</p>}
   {status&&<p role="status">{status}</p>}
 </>;
}
