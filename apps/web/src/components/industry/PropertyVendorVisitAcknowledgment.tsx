'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Window={proposalHash:string;revision:number;zone:string;localStart:string;localEnd:string};
type Receipt={id:string;proposalHash:string;receiptHash:string;recordedAt:string};
type Detail={current:Window|null;acknowledgment:Receipt|null};
const hash=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const local=(value:unknown)=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value);
const validWindow=(value:Window|null|undefined):value is Window=>!!value&&hash(value.proposalHash)&&
 Number.isSafeInteger(value.revision)&&value.revision>0&&typeof value.zone==='string'&&!!value.zone&&
 local(value.localStart)&&local(value.localEnd);
const validReceipt=(value:Receipt|null|undefined,window:Window):value is Receipt=>!!value&&
 typeof value.id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.id)&&
 value.proposalHash===window.proposalHash&&hash(value.receiptHash)&&typeof value.recordedAt==='string'&&Number.isFinite(Date.parse(value.recordedAt));
const sameWindow=(a:Window,b:Window)=>a.proposalHash===b.proposalHash&&a.revision===b.revision&&
 a.zone===b.zone&&a.localStart===b.localStart&&a.localEnd===b.localEnd;
function validDetail(value:Detail|null|undefined):value is Detail{
 if(!value)return false;
 if(value.current===null)return value.acknowledgment===null;
 return validWindow(value.current)&&(value.acknowledgment===null||validReceipt(value.acknowledgment,value.current));
}
export default function PropertyVendorVisitAcknowledgment({tenantId,jobId}:{tenantId:string;jobId:string}){
 const base='/api/modules/hoa-property-management/vendor-visit-proposals/'+encodeURIComponent(jobId)+'/vendor-window';
 const [detail,setDetail]=useState<Detail|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [receiptSource,setReceiptSource]=useState<'this'|'other'|'existing'>('existing');
 const [declinePending,setDeclinePending]=useState<{proposalHash:string;revision:number;reason:string;requestId:string;internalOnlyConfirmed:true}|null>(null);
 const [declined,setDeclined]=useState(false);
 const active=useRef<AbortController|null>(null);
 const retry=useRef<{id:string;window:Window}|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(event?:FormEvent<HTMLFormElement>){
  event?.preventDefault();
  if(active.current)return;
  const target=event&&detail?.current;
  if(event&&(!target||detail?.acknowledgment||new FormData(event.currentTarget).get('internal')!=='on'))return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setReceiptSource('existing');
  if(!event)setDetail(null);
  async function send<T>(proposal?:Window,id?:string):Promise<T>{
   if(getActiveTenantId()!==tenantId)throw 403;
   const response=await fetch(base+(proposal?'/'+id:''),{
    method:proposal?'PUT':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenantId,...(proposal?{'Content-Type':'application/json'}:{})},
    ...(proposal?{body:JSON.stringify({proposalHash:proposal.proposalHash,internalOnlyConfirmed:true})}:{}),
   });
   if(getActiveTenantId()!==tenantId)throw 403;
   if(!response.ok)throw response.status;
   const result=await response.json() as T;
   if(getActiveTenantId()!==tenantId)throw 403;
   return result;
  }
  async function read(){
   const next=await send<Detail>();
   if(!validDetail(next))throw 409;
   return next;
  }
  try{
   if(target){
    if(!retry.current||!sameWindow(retry.current.window,target))retry.current={id:crypto.randomUUID(),window:target};
    const {id}=retry.current;
    let receipt:Receipt;
    try{
     receipt=await send<Receipt>(target,id);
     // A success envelope for a different window or request is as ambiguous as a dropped response.
     if(!validReceipt(receipt,target)||receipt.id!==id)throw new Error('The acknowledgment reply did not match.');
    }catch(cause){
     if(c.signal.aborted)return;
     if(typeof cause==='number'&&cause!==408&&cause<500)throw cause;
     // The write may have committed. Check only the existing scoped record.
     const next=await read();
     if(c.signal.aborted)return;
     if(!next.current||!sameWindow(next.current,target))throw 409;
     setDetail(next);
     if(next.acknowledgment){
      setReceiptSource(next.acknowledgment.id===id?'this':'other');
      retry.current=null;
     }else{
      setError('No acknowledgment was found for this exact request. You can retry it without booking a visit.');
     }
     return;
    }
    if(c.signal.aborted)return;
    retry.current=null;setReceiptSource('this');setDetail({current:target,acknowledgment:receipt});
   }else{
    const next=await read();
    if(c.signal.aborted)return;
    if(!next.current||!retry.current||!sameWindow(retry.current.window,next.current)||next.acknowledgment)retry.current=null;
    setDetail(next);
   }
  }catch(cause){
   if(c.signal.aborted)return;
   setDetail(null);
   if(cause===400||cause===401||cause===403||cause===404||cause===409)retry.current=null;
   setError(cause===409?'The window changed. Load the current proposal before acknowledging.':
    cause===401||cause===404||cause===403?'No scoped visit window is available.':'Could not confirm the window. Load the current proposal before retrying. No visit was booked.');
  }finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function decline(event?:FormEvent<HTMLFormElement>){
  event?.preventDefault();if(active.current)return;
  const window=detail?.current;
  const form=event?new FormData(event.currentTarget):null;
  const reason=String(form?.get('reason')??'').trim();
  if(event&&(!window||reason.length<8||reason.length>500||form?.get('declineInternal')!=='on'))return;
  const input=event&&window?{proposalHash:window.proposalHash,revision:window.revision,reason,requestId:crypto.randomUUID(),internalOnlyConfirmed:true as const}:declinePending;
  if(!input)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setDeclined(false);setDeclinePending(input);
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   const r=await fetch(base+'/decline'+(event?'':'/recover'),{method:event?'PUT':'POST',cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(input)});
   if(getActiveTenantId()!==tenantId)throw 403;
   if(!r.ok)throw r.status;
   const saved=await r.json();
   if(getActiveTenantId()!==tenantId||saved.jobId!==jobId||saved.requestId!==input.requestId||saved.proposalHash!==input.proposalHash||saved.revision!==input.revision||saved.reason!==input.reason||saved.vendorDeclined!==true)throw new Error('Reply did not match');
   if(c.signal.aborted)return;
   setDeclinePending(null);setDetail({current:null,acknowledgment:null});setDeclined(true);retry.current=null;
  }catch(cause){
   if(c.signal.aborted)return;
   if(typeof cause==='number'&&[400,401,403,404,409].includes(cause)){setDeclinePending(null);setDetail(null);}
   setError(typeof cause==='number'&&[400,401,403,404,409].includes(cause)?'This exact decline was not confirmed. Load the current proposal before taking another action.':'Reply not confirmed. Check the exact saved decline without submitting it again.');
  }finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section aria-label="My proposed visit window" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <div><button type="button" disabled={busy||!!declinePending} onClick={()=>{setDeclined(false);void run();}}>Load proposed visit window</button></div>
  {busy&&!detail&&<p role="status">Checking the current proposed windowâ€¦</p>}
  {error&&<p role="alert">{error}</p>}{detail&&!detail.current&&<p>No current future visit window is available.</p>}
  {detail?.current&&<p>Version {detail.current.revision}: {detail.current.localStart} to {detail.current.localEnd} ({detail.current.zone}). Internal coordination only.</p>}
  {detail?.current&&!detail.acknowledgment&&!declinePending&&<form key={detail.current.proposalHash} onSubmit={event=>void run(event)}>
   <label><input type="checkbox" name="internal" required/> I acknowledge this exact proposed window. This does not book the visit.</label>
   <div><button type="submit" disabled={busy}>Acknowledge visit window</button></div>
  </form>}
  {detail?.acknowledgment&&<p role="status">{receiptSource==='other'?'This exact window was acknowledged from another request.':receiptSource==='this'?'Visit window acknowledgment saved.':'Existing acknowledgment verified.'}{' '}
   No visit was booked. Receipt {detail.acknowledgment.receiptHash}.</p>}
  {detail?.current&&!declinePending&&<details><summary>Cannot make this proposed window?</summary>
   <form key={detail.current.proposalHash} onSubmit={event=>void decline(event)} style={{display:'grid',gap:8,minWidth:0}}>
    <label>Reason for unavailable window<textarea name="reason" required minLength={8} maxLength={500} rows={3} style={{width:'100%',boxSizing:'border-box'}}/></label>
    <label><input name="declineInternal" type="checkbox" required/> Decline this exact window only. My accepted work assignment remains active.</label>
    <button disabled={busy} type="submit">Decline proposed window</button>
   </form></details>}
  {declinePending&&<button disabled={busy} type="button" onClick={()=>void decline()}>Check saved window decline</button>}
  {declined&&<p role="status">Window declined. Your work assignment remains active; no visit was booked or notice sent.</p>}
 </section>;
}
