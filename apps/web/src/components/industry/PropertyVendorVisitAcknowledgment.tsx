'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Window={proposalHash:string;revision:number;zone:string;localStart:string;localEnd:string};
type Receipt={proposalHash:string;receiptHash:string;recordedAt:string};
type Detail={current:Window|null;acknowledgment:Receipt|null};
export default function PropertyVendorVisitAcknowledgment({tenantId,jobId}:{tenantId:string;jobId:string}){
 const base='/api/modules/hoa-property-management/vendor-visit-proposals/'+encodeURIComponent(jobId)+'/vendor-window';
 const [detail,setDetail]=useState<Detail|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);
 const retry=useRef<{id:string;proposalHash:string}|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(event?:FormEvent<HTMLFormElement>){
  event?.preventDefault();
  if(active.current)return;
  const target=event&&detail?.current;
  if(event&&(!target||detail?.acknowledgment||new FormData(event.currentTarget).get('internal')!=='on'))return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   if(target&&retry.current?.proposalHash!==target.proposalHash)retry.current={id:crypto.randomUUID(),proposalHash:target.proposalHash};
   const response=await fetch(base+(target?'/'+retry.current!.id:''),{
    method:target?'PUT':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenantId,...(target?{'Content-Type':'application/json'}:{})},
    ...(target?{body:JSON.stringify({proposalHash:target.proposalHash,internalOnlyConfirmed:true})}:{}),
   });
   if(c.signal.aborted)return;
   if(getActiveTenantId()!==tenantId)throw 403;
   if(!response.ok)throw response.status;
   if(target){
    const receipt=await response.json() as Receipt;
    if(c.signal.aborted)return;
    if(receipt.proposalHash!==target.proposalHash||getActiveTenantId()!==tenantId)throw 409;
    retry.current=null;setDetail({current:target,acknowledgment:receipt});
   }else{
    const next=await response.json() as Detail;
    if(c.signal.aborted)return;
    if(getActiveTenantId()!==tenantId)throw 403;
    setDetail(next);
   }
  }catch(cause){
   if(c.signal.aborted)return;
   if(cause===401||cause===403||cause===404||cause===409){setDetail(null);retry.current=null;}
   setError(cause===409?'The window changed. Load the current proposal before acknowledging.':
    cause===404||cause===403?'No scoped visit window is available.':'Could not confirm the window. No visit was booked.');
  }finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section aria-label="My proposed visit window" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <div><button type="button" disabled={busy} onClick={()=>void run()}>Load proposed visit window</button></div>
  {error&&<p role="alert">{error}</p>}{detail&&!detail.current&&<p>No current future visit window is available.</p>}
  {detail?.current&&<p>Version {detail.current.revision}: {detail.current.localStart} to {detail.current.localEnd} ({detail.current.zone}). Internal coordination only.</p>}
  {detail?.current&&!detail.acknowledgment&&<form key={detail.current.proposalHash} onSubmit={event=>void run(event)}>
   <label><input type="checkbox" name="internal" required/> I acknowledge this exact proposed window. This does not book the visit.</label>
   <div><button type="submit" disabled={busy}>Acknowledge visit window</button></div>
  </form>}
  {detail?.acknowledgment&&<p role="status">Visit window acknowledgment saved. No visit was booked. Receipt {detail.acknowledgment.receiptHash}.</p>}
 </section>;
}
