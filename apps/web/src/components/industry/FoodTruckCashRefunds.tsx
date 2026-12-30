'use client';

import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { foodRegisterApi as api, getActiveTenantId, type FoodRegisterRefund, type FoodRegisterRefundInput, type FoodRegisterRefundPage } from '@/lib/auth';
import FoodTruckRefundRequest from './FoodTruckRefundRequest';
import FoodTruckRefundSplit from './FoodTruckRefundSplit';
import {formatFoodRefundAcknowledgment} from '@/lib/food-refund-acknowledgment';
import { buttonStyles, semantic } from '@/lib/design-tokens';

const control={width:'100%',boxSizing:'border-box',minHeight:44,padding:8,border:'1px solid '+semantic.border,
  borderRadius:6,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46} satisfies CSSProperties;
const usd=(amount:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(amount/100);
const known=new Set([
  'REGISTER_INVALID_REFUND','REGISTER_REFUND_NOT_FOUND','REGISTER_REFUND_MANAGER_REQUIRED','REGISTER_REFUND_CONFLICT',
  'REGISTER_REFUND_REQUEST_PENDING','REGISTER_REFUND_EXCEEDS_RECEIPT','REGISTER_REFUND_EXCEEDS_DRAWER_CASH','REGISTER_DRAWER_CLOSED','REGISTER_DRAWER_OFFLINE_PENDING',
]);
type Pending={id:string; command:FoodRegisterRefundInput};
function errorCode(error:unknown) {
  return typeof error==='object'&&error!==null&&'code' in error?String(error.code):'';
}
function details(error:unknown,fallback:string) {
  return typeof error==='object'&&error!==null&&'error' in error&&typeof error.error==='string'?error.error:fallback;
}
function loadPending(key:string):Pending|null {
  const raw=sessionStorage.getItem(key);
  if(raw===null)return null;
  const data=JSON.parse(raw) as Pending;
  if(!data||!data.command||!/^[a-f0-9-]{36}$/.test(data.id)||
    !Number.isInteger(data.command.amountCents)||data.command.amountCents<=0||data.command.amountCents>999_999_999||
    typeof data.command.reason!=='string'||!data.command.reason.trim()||data.command.reason.length>240){
    throw new Error('Refund draft could not be checked.');
  }
  return data;
}

export default function FoodTruckCashRefunds({tenant,station,drawer,receipt,manager,onRecorded}:{
  tenant:string;station:string;drawer:string;receipt:string;manager:boolean;onRecorded?:(receiptId:string)=>void;
}) {
  const draftKey='food-register-refund-v1:'+tenant+':'+drawer+':'+receipt;
  const [requestBlocked,setRequestBlocked]=useState(false);
  const [page,setPage]=useState<FoodRegisterRefundPage|null>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [storageOk,setStorageOk]=useState(false);
  const [amount,setAmount]=useState('');
  const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [problem,setProblem]=useState('');
  const running=useRef(false);
  const [document,setDocument]=useState<{id:string;text:string;scope:string}|null>(null);
  const ackRequest=useRef<AbortController|null>(null);
  const activeScope=tenant+':'+station+':'+drawer+':'+receipt;
  useEffect(()=>()=>{ackRequest.current?.abort();},[activeScope]);
  async function prepareAcknowledgment(refund:FoodRegisterRefundPage['refunds'][number]) {
    ackRequest.current?.abort();setDocument(null);setProblem('');
    if(refund.receiptId!==receipt){setProblem('This event does not match the selected receipt. Refresh refund history.');return;}
    const ac=new AbortController();ackRequest.current=ac;
    try{
      const record=await api.refundAcknowledgment(tenant,station,drawer,receipt,refund.id,ac.signal);
      if(ac.signal.aborted)return;
      const text=formatFoodRefundAcknowledgment(record,{stationId:station,drawerId:drawer,receiptId:receipt,
        refundId:refund.id,amountCents:refund.amountCents,recordedAt:refund.recordedAt});
      setDocument({id:refund.id,text,scope:activeScope});
    }catch(error){if(!ac.signal.aborted)setProblem(details(error,'This exact recorded refund cannot be verified.'));}
  }
  function downloadAcknowledgment(file:NonNullable<typeof document>){
    if(file.scope!==activeScope)return;
    const link=window.document.createElement('a');
    const url=URL.createObjectURL(new Blob([file.text],{type:'text/plain;charset=utf-8'}));
    link.href=url;link.download='cash-refund-'+file.id+'.txt';window.document.body.appendChild(link);
    try{link.click();}finally{link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60_000);}
  }

  async function load(after?:string) {
    if(running.current)return;
    running.current=true;setBusy(true);setProblem('');
    if(!after){ackRequest.current?.abort();setDocument(null);}
    try {
      const result=await api.receiptRefunds(tenant,drawer,receipt,after);
      setPage(previous=>({...result,refunds:after?[...(previous?.refunds??[]),...result.refunds]:result.refunds}));
      if(manager){
        try{setPending(loadPending(draftKey));setStorageOk(true);}
        catch{setStorageOk(false);setProblem('This tab cannot verify a previous refund attempt. Check the refund history before recording another.');}
      }
    }catch(error){setProblem(details(error,'Could not load the refund record. Try again.'));}
    finally{running.current=false;setBusy(false);}
  }

  function exactRefund(refund:FoodRegisterRefund,entry:Pending){return getActiveTenantId()===tenant&&refund.id===entry.id&&refund.receiptId===receipt&&refund.amountCents===entry.command.amountCents&&refund.reason===entry.command.reason&&typeof refund.recordedBy==='string'&&typeof refund.recordedAt==='string'&&Number.isFinite(Date.parse(refund.recordedAt));}
  async function checkSavedRefund(){
    if(!manager||!pending||!storageOk||running.current||getActiveTenantId()!==tenant)return;
    const entry=pending;running.current=true;setBusy(true);setProblem('');setStatus('');
    try{const saved=await api.savedReceiptRefund(tenant,drawer,receipt,entry.id);
      if(!exactRefund(saved,entry))throw Error('Receipt mismatch');
      const original=loadPending(draftKey);if(!original||JSON.stringify(original)!==JSON.stringify(entry))throw Error('Retry reference changed');
      sessionStorage.removeItem(draftKey);setPending(null);setPage(null);setAmount('');setReason('');setStatus('Original cash refund confirmed: '+usd(saved.amountCents)+'. No new refund was recorded or sent.');
      try{onRecorded?.(receipt);}catch{/* Already settled. */}
    }catch{setProblem('Original refund could not be confirmed. Keep the same reference and do not hand out cash again.');}
    finally{running.current=false;setBusy(false);}
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!manager||!storageOk||running.current||requestBlocked)return;
    const wasPending=Boolean(pending);
    let entry=pending;
    if(!entry){
      if(!page?.canRecord)return;
      const match=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(amount.trim());
      const amountCents=match?Number(match[1])*100+Number((match[2]??'').padEnd(2,'0')):0;
      const cleanReason=reason.trim();
      if(amountCents<=0||amountCents>page.remainingRefundableCents||!cleanReason){
        setProblem('Enter a positive amount within the refundable balance and give a reason.');return;
      }
      try {
        entry={id:crypto.randomUUID(),command:{amountCents,reason:cleanReason}};
        sessionStorage.setItem(draftKey,JSON.stringify(entry));
      }catch{setStorageOk(false);setProblem('Could not save the retry reference. No refund request was sent.');return;}
    }
    running.current=true;setBusy(true);setPending(entry);setProblem('');setStatus('');
    ackRequest.current?.abort();setDocument(null);
    try {
      const refund=await api.recordReceiptRefund(tenant,drawer,receipt,entry.id,entry.command);
      if(!exactRefund(refund,entry))throw Error('Original refund receipt could not be verified.');
      // Never open another entry against a stale summary after a confirmed write.
      setPage(null);setAmount('');setReason('');
      setStatus('Cash refund recorded: '+usd(refund.amountCents)+'. This did not send money.');
      try{sessionStorage.removeItem(draftKey);setPending(null);}
      catch{setStorageOk(false);setProblem('Refund recorded but this tab could not clear its retry reference. Check the refund history.');}
      // Readback is separate from the confirmed write: never request another refund because a refresh failed.
      try{onRecorded?.(receipt);}catch{/* The recorded entry and retry state are already settled. */}
    }catch(error){
      if(!wasPending&&known.has(errorCode(error))&&errorCode(error)!=='REGISTER_REFUND_CONFLICT'){
        setProblem(details(error,'No new cash refund was recorded.'));
        try{sessionStorage.removeItem(draftKey);setPending(null);}
        catch{setStorageOk(false);}
        setPage(null);
      }else{setProblem('Could not confirm the ledger entry. Retry the saved reference. Do not hand out cash again.');}
    }finally{running.current=false;setBusy(false);}
  }

  return <section aria-label="Cash refund record" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
    {status&&<p role="status">{status}</p>}
    {problem&&<p role="alert">{problem}</p>}
    <button type="button" style={button} disabled={busy} onClick={()=>void load()}>
      {page?'Refresh cash refunds':'View cash refunds'}
    </button>
    {page&&<>
      <p>Cash refunded {usd(page.totalRefundedCents)} · Receipt balance eligible for refund {usd(page.remainingRefundableCents)}</p>
      {page.refunds.length===0&&<p>No cash refunds recorded.</p>}
      <ul>{page.refunds.map(refund=><li key={refund.id}>
        <strong>{usd(refund.amountCents)}</strong> · {refund.reason} · <time dateTime={refund.recordedAt}>{new Date(refund.recordedAt).toLocaleString()}</time>
        <button type="button" style={button} disabled={busy} onClick={()=>void prepareAcknowledgment(refund)}>Prepare acknowledgment for {usd(refund.amountCents)}</button>
        {manager&&page.splitEvidenceAvailable===true&&refund.receiptId===receipt&&<FoodTruckRefundSplit tenant={tenant}
          station={station} drawer={drawer} receipt={receipt} refund={refund.id} amount={refund.amountCents}/>}
      </li>)}</ul>
      {document?.scope===activeScope&&<section aria-label="Cash refund acknowledgment" style={{display:'grid',gap:8}}>
        <pre style={{margin:0,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{document.text}</pre>
        <button type="button" style={button} onClick={()=>downloadAcknowledgment(document)}>Download cash refund acknowledgment</button>
      </section>}
      {page.nextCursor&&<button type="button" style={button} disabled={busy} onClick={()=>void load(page.nextCursor??undefined)}>More refunds</button>}
    </>}
    {manager&&storageOk&&pending&&<button type="button" style={button} disabled={busy} onClick={()=>void checkSavedRefund()}>Check original cash refund receipt</button>}
    <FoodTruckRefundRequest tenant={tenant} station={station} drawer={drawer} receipt={receipt} disabled={busy||!!pending} onState={setRequestBlocked} onRecorded={()=>{setPage(null);onRecorded?.(receipt);}}/>
    {manager&&storageOk&&!requestBlocked&&(page?.canRecord||pending)&&<form aria-label="Record cash refund" style={{display:'grid',gap:8}} onSubmit={e=>void submit(e)}>
      <p>Log cash already returned from the original open drawer. This does not send money or change the original receipt.</p>
      {pending?<p>Saved reference for {usd(pending.command.amountCents)}: {pending.command.reason}. Do not hand out cash again.</p>:<>
        <label>Cash returned<input style={control} inputMode="decimal" value={amount} maxLength={10}
          onChange={e=>setAmount(e.currentTarget.value)} required disabled={busy}/></label>
        <label>Refund reason<textarea style={control} rows={2} value={reason} maxLength={240}
          onChange={e=>setReason(e.currentTarget.value)} required disabled={busy} placeholder="Do not enter personal details"/></label>
      </>}
      <button type="submit" style={button} disabled={busy}>{pending?'Retry original refund record':'Record cash refund'}</button>
    </form>}
  </section>;
}
