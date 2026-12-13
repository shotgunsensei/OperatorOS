'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Row={dueOn:string;workOrderId:string;workState?:string};
type Review={status:string;sourceDigest:string|null;receipt:Row|null;workState:string|null;canCreate:boolean};
type Archive={receipts:Row[];more:boolean};
const labels:Record<string,string>={eligible:'Exact occurrence is due','unit-unavailable':'Managed unit no longer available',
 'occurrence-changed':'The schedule moved to another occurrence','not-due':'This occurrence is not due yet',
 'internal-review-hold':'A future internal review hold is still active'};
export default function PropertyPreventiveWorkOrderDesk({tenantId,planId,dueOn}:{tenantId:string;planId:string;dueOn:string}){
 const root='/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId);
 const suffix='/occurrences/'+encodeURIComponent(dueOn);
 const [review,setReview]=useState<Review|null>(null),[archive,setArchive]=useState<Archive|null>(null);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 async function request<T>(signal:AbortSignal,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(root+path,{signal,method:body?'PUT':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  return await response.json() as T;
 }
 async function run(digest?:string){
  active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setNotice('');setError('');
  try{
   if(digest)await request(c.signal,suffix,{sourceDigest:digest,internalOrderConfirmed:true});
   const view=await request<Review>(c.signal,suffix);
   const history=await request<Archive>(c.signal,'/history');
   if(!c.signal.aborted){setReview(view);setArchive(history);if(digest)setNotice('Internal work order recorded. Not assigned or dispatched.');}
  }catch(status){
   if(c.signal.aborted)return;
   setReview(null);setArchive(null);
   setError(status===409?'The occurrence or hold changed. Refresh this exact schedule.':'The scoped work order could not be confirmed.');
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{void run();return()=>active.current?.abort();},[tenantId,planId,dueOn]);
 function confirm(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(review?.canCreate&&review.sourceDigest&&new FormData(event.currentTarget).get('confirmed')==='on')void run(review.sourceDigest);
 }
 return <section aria-label="Preventive occurrence work order" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Internal work order for {dueOn}</h3>
  <p>Creates an unassigned native work order. It does not complete the inspection, dispatch a vendor, or notify anyone.</p>
  <div><button type="button" disabled={busy} onClick={()=>void run()}>Refresh work order evidence</button></div>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {review&&<p>{labels[review.status]??'Occurrence not verified'}.</p>}
  {review?.canCreate&&<form onSubmit={confirm}>
   <label><input type="checkbox" name="confirmed" required/> I verified this exact current scheduled occurrence.</label>
   <div><button type="submit" disabled={busy}>Record one internal work order</button></div>
  </form>}
  {review?.receipt&&<p>Current receipt: {review.receipt.workOrderId}. Native work state: {review.workState}.</p>}
  {!!archive?.receipts.length&&<details><summary>Work order receipt history</summary><ul>
   {archive.receipts.map(row=><li key={row.workOrderId}>{row.dueOn}: {row.workOrderId} ({row.workState})</li>)}
  </ul>{archive.more&&<p>Showing the most recent 100 receipts.</p>}</details>}
 </section>;
}
