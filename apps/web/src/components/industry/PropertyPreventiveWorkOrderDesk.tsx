'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
export type PreventiveNativeOrder={workOrderId:string;unitId:string};
type Row=PreventiveNativeOrder&{dueOn:string;sourceDigest:string;workState?:string};
type Review={status:string;sourceDigest:string|null;receipt:Row|null;workState:string|null;canCreate:boolean};
type Archive={receipts:Row[];more:boolean};
const labels:Record<string,string>={eligible:'Exact occurrence is due','unit-unavailable':'Managed unit no longer available',
 'occurrence-changed':'The schedule moved to another occurrence','not-due':'This occurrence is not due yet',
 'internal-review-hold':'A future internal review hold is still active'};
export default function PropertyPreventiveWorkOrderDesk({tenantId,planId,dueOn,onOpenOrder}:{tenantId:string;planId:string;dueOn:string;onOpenOrder?:(order:PreventiveNativeOrder)=>void}){
 const root='/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId);
 const suffix='/occurrences/'+encodeURIComponent(dueOn);
 const [review,setReview]=useState<Review|null>(null),[archive,setArchive]=useState<Archive|null>(null);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [archiveDate,setArchiveDate]=useState(''),[archiveError,setArchiveError]=useState(''),[archiveBusy,setArchiveBusy]=useState(false);
 const archiveScope=JSON.stringify([tenantId,planId,dueOn]);
 const currentArchiveScope=useRef(archiveScope);currentArchiveScope.current=archiveScope;
 const archivedRequest=useRef<AbortController|null>(null);
 useEffect(()=>{
  setArchiveDate('');setArchiveError('');setArchiveBusy(false);
  return ()=>{archivedRequest.current?.abort();archivedRequest.current=null;};
 },[tenantId,planId,dueOn]);
 async function findArchived(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(busy||archivedRequest.current)return;
  const chosen=archiveDate;
  const stamp=new Date(chosen+'T00:00:00Z');
  if(!onOpenOrder||!/^20\d{2}-\d{2}-\d{2}$/.test(chosen)||!Number.isFinite(+stamp)||stamp.toISOString().slice(0,10)!==chosen)return;
  const c=new AbortController();archivedRequest.current=c;
  setArchiveError('');setArchiveBusy(true);
  try{
   const fresh=await request<Review>(c.signal,'/occurrences/'+encodeURIComponent(chosen));
   if(c.signal.aborted||currentArchiveScope.current!==archiveScope||getActiveTenantId()!==tenantId)return;
   const r=fresh?.receipt,uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
   if(!r||r.dueOn!==chosen||!['eligible','occurrence-changed'].includes(fresh.status)||fresh.canCreate!==false||
      typeof r.workOrderId!=='string'||!uuid.test(r.workOrderId)||typeof r.unitId!=='string'||!uuid.test(r.unitId)||
      typeof r.sourceDigest!=='string'||!(/^[a-f0-9]{64}$/).test(r.sourceDigest)||
      (fresh.status==='eligible'&&fresh.sourceDigest!==r.sourceDigest)||
      !['reported','assigned','scheduled','awaiting_acceptance','accepted'].includes(fresh.workState??''))throw 404;
   onOpenOrder({workOrderId:r.workOrderId,unitId:r.unitId});
  }catch{if(!c.signal.aborted)setArchiveError('No verified native work order is available for that exact date.');}
  finally{if(archivedRequest.current===c){archivedRequest.current=null;setArchiveBusy(false);}}
 }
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
 async function openExact(row:Row){
  if(!onOpenOrder||busy||archivedRequest.current)return;
  active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setNotice('');setError('');
  try{
   const fresh=await request<Review>(c.signal,'/occurrences/'+encodeURIComponent(row.dueOn));
   if(c.signal.aborted)return;
   const receipt=fresh.receipt;
   if(!receipt||receipt.workOrderId!==row.workOrderId||receipt.unitId!==row.unitId||
      receipt.sourceDigest!==row.sourceDigest||receipt.dueOn!==row.dueOn||
      !fresh.workState||fresh.workState==='work-order-unavailable')throw 404;
   onOpenOrder({workOrderId:receipt.workOrderId,unitId:receipt.unitId});
  }catch{
   if(!c.signal.aborted){setReview(null);setArchive(null);setError('This exact native work order is no longer available. Refresh the preventive plan.');}
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 const mayOpen=(state:string|null|undefined)=>Boolean(onOpenOrder&&state&&state!=='work-order-unavailable');
 function confirm(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(!busy&&!archivedRequest.current&&review?.canCreate&&review.sourceDigest&&new FormData(event.currentTarget).get('confirmed')==='on')void run(review.sourceDigest);
 }
 return <section aria-label="Preventive occurrence work order" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Internal work order for {dueOn}</h3>
  <p>Creates an unassigned native work order. It does not complete the inspection, dispatch a vendor, or notify anyone.</p>
  <div><button type="button" disabled={busy||archiveBusy} onClick={()=>void run()}>Refresh work order evidence</button></div>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {review&&<p>{labels[review.status]??'Occurrence not verified'}.</p>}
  {review?.canCreate&&<form onSubmit={confirm}>
   <label><input type="checkbox" name="confirmed" required/> I verified this exact current scheduled occurrence.</label>
   <div><button type="submit" disabled={busy||archiveBusy}>Record one internal work order</button></div>
  </form>}
  {review?.receipt&&<div><p>Current receipt: {review.receipt.workOrderId}. Native work state: {review.workState}.</p>
    {mayOpen(review.workState)&&<button type="button" disabled={busy||archiveBusy} onClick={()=>void openExact(review.receipt!)}>Open linked work order</button>}
  </div>}
  {archive&&<details><summary>Work order receipt history</summary>
   {onOpenOrder&&<form aria-label="Find archived preventive work order" onSubmit={findArchived}>
    <label>Original due date (UTC) <input type="date" value={archiveDate} required onChange={e=>{
     archivedRequest.current?.abort();archivedRequest.current=null;setArchiveBusy(false);setArchiveError('');setArchiveDate(e.target.value);
    }}/></label>
    <div><button type="submit" disabled={busy||archiveBusy||!archiveDate}>Find and open archived work order</button></div>
    {archiveBusy&&<p role="status">Checking the original due date…</p>}
    {archiveError&&<p role="alert">{archiveError}</p>}
   </form>}
   <ul>
   {archive.receipts.map(row=><li key={row.workOrderId}>{row.dueOn}: {row.workOrderId} ({row.workState})
    {mayOpen(row.workState)&&row.workOrderId!==review?.receipt?.workOrderId&&<button type="button" disabled={busy||archiveBusy}
      onClick={()=>void openExact(row)}>Open linked work order for {row.dueOn}</button>}</li>)}
  </ul>{archive.more&&<p>Showing the most recent 100 receipts.</p>}</details>}
 </section>;
}
