'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';
const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
type Owner={id:string;membershipId:string;name:string};
type Source={workId:string;workVersion:number;unitId:string;unitVersion:number;newScheduledDate?:string};
type Reviewed=Source&{title:string;property:string;unit:string;scheduledDate:string;priority:string;currentAssignee:string;previousStatus?:'reported'|'assigned';dueDate?:string};
type Review={tenantId:string;ownerUserId:string;ownerMembershipId:string;ownerName:string;selected:Reviewed[];digest:string};
type Input={ownerUserId:string;ownerMembershipId:string;orders:Source[]};
type Pending=Input&{requestId:string;expectedDigest:string;internalStaffOnlyConfirmed:true};
type Receipt={id:string;requestId:string;ownerUserId:string;assigned:{workId:string;unitId:string;workVersion:number;taskId:string;taskVersion:number;receiptId:string;scheduledDate?:string;previousStatus?:'reported'}[]};
const style={minHeight:44,width:'100%',boxSizing:'border-box' as const};
export default function PropertyInternalMaintenanceBatch({tenantId,visits,units,disabled,onChanged}:{tenantId:string;visits:Row[];units:Row[];disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();
 const [workday,setWorkday]=useState('');
 const [email,setEmail]=useState(''),[owner,setOwner]=useState<Owner>(),[chosen,setChosen]=useState<string[]>([]),[review,setReview]=useState<Review>(),[pending,setPending]=useState<Pending>(),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[receipt,setReceipt]=useState<Receipt>();
 const running=useRef<AbortController|null>(null);
 const [receiptRequest,setReceiptRequest]=useState('');
 const eligible=visits.filter(w=>w.tenantId===tenantId&&['reported','assigned','scheduled'].includes(w.status)&&units.some(u=>u.tenantId===tenantId&&u.id===w.data.unitId&&u.status==='active'));
 const unitFor=(w:Row)=>units.find(u=>u.id===w.data.unitId);
 const sourceFor=(w:Row)=>({workId:w.id,workVersion:w.version,unitId:unitFor(w)!.id,unitVersion:unitFor(w)!.version,...(w.status!=='scheduled'?{newScheduledDate:workday}:{})});
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setOwner(undefined);setChosen([]);setEmail('');setWorkday('');setReview(undefined);setPending(undefined);setChecked(false);setBusy(false);setReceipt(undefined);setReceiptRequest('');setMessage('');};clear();
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[tenantId,user]);
 function resetReview(){setReview(undefined);setChecked(false);setReceipt(undefined);}
 async function guarded(fn:(request:<T>(path:string,body?:object)=>Promise<T>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController();running.current=c;const identity=captureIdentity(user);
  const current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  setBusy(true);setMessage('');
  async function request<T>(path:string,body?:object):Promise<T>{
   if(!current())throw Error();
   const res=await fetch(base+path,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!current()||!res.headers.get('cache-control')?.includes('no-store'))throw Error();
   if(!res.ok)throw Object.assign(Error('The exact request was refused.'),{status:res.status});
   return await res.json() as T;
  }
  try{await fn(request,current);}catch{if(current())setMessage('Exact work could not be confirmed. Check the original receipt if an assignment was submitted; otherwise refresh the orders and review again.');}
  finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 function prepare(){void guarded(async(request,current)=>{
  if(!owner)return;
  const orders=eligible.filter(w=>chosen.includes(w.id)).map(sourceFor);
  if(orders.length!==chosen.length||orders.length<2||orders.length>20||orders.some(o=>o.newScheduledDate===''))throw Error();
  const input={ownerUserId:owner.id,ownerMembershipId:owner.membershipId,orders};
  const result=await request<{review:Review}>('/batch-review',input);
  const r=result.review;
  if(r.tenantId!==tenantId||r.ownerUserId!==owner.id||r.ownerMembershipId!==owner.membershipId||r.selected.length!==orders.length||!/^[a-f0-9]{64}$/.test(r.digest)||!orders.every(o=>r.selected.some(s=>s.workId===o.workId&&s.workVersion===o.workVersion&&s.unitId===o.unitId&&s.unitVersion===o.unitVersion&&s.newScheduledDate===o.newScheduledDate&&(!o.newScheduledDate||s.scheduledDate===o.newScheduledDate)&&((eligible.find(w=>w.id===o.workId)?.status==='reported')===(s.previousStatus==='reported')))))throw Error();
  if(current()){setReview(r);setChecked(false);}
 });}
 function apply(){void guarded(async(request,current)=>{
  if(!review&&!pending)return;
  const cmd=pending??{ownerUserId:review!.ownerUserId,ownerMembershipId:review!.ownerMembershipId,
    orders:review!.selected.map(({workId,workVersion,unitId,unitVersion,newScheduledDate})=>({workId,workVersion,unitId,unitVersion,...(newScheduledDate?{newScheduledDate}:{})})),requestId:crypto.randomUUID(),expectedDigest:review!.digest,internalStaffOnlyConfirmed:true as const};
  if(!pending){if(!checked)return;setPending(cmd);setReceiptRequest(cmd.requestId);try{await request('/batch-bind',cmd);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(undefined);setReview(undefined);setChecked(false);}throw e;} /* independently check original retained receipt; never repeat write */}}
  const {receipt:r}=await request<{receipt:Receipt}>('/batch-receipts/'+cmd.requestId);
  if(r.requestId!==cmd.requestId||r.ownerUserId!==cmd.ownerUserId||r.assigned.length!==cmd.orders.length||!cmd.orders.every(o=>r.assigned.some(x=>x.workId===o.workId&&x.unitId===o.unitId&&x.workVersion===o.workVersion+(review?.selected.find(w=>w.workId===o.workId)?.previousStatus==='reported'?2:1)&&((x.previousStatus==='reported')===(review?.selected.find(w=>w.workId===o.workId)?.previousStatus==='reported'))&&x.taskVersion===1&&x.taskId&&x.receiptId&&(!o.newScheduledDate||x.scheduledDate===o.newScheduledDate))))throw Error();
  if(current()){setReceipt(r);setPending(undefined);setReview(undefined);setChecked(false);setChosen([]);setMessage(cmd.orders.some(o=>o.newScheduledDate)?'Selected native orders scheduled and assigned to verified staff. Previously scheduled dates are unchanged.':'All selected native orders assigned to verified internal staff. Visit dates are unchanged.');}
 });}
 return <details><summary>Assign an internal maintenance workload</summary>
  <section aria-label="Internal maintenance workload assignment" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
   <p>Schedule and assign two to twenty ordinary internal orders across active units to one verified worker. Newly reported and assigned orders without a work date use the chosen workday; previously scheduled orders keep their native dates and individual acknowledgement, completion and independent acceptance. No vendor or resident dispatch.</p>
   {message&&<p role="status">{message}</p>}
   <fieldset disabled={busy||disabled||!!pending} style={{display:'grid',gap:8,minWidth:0}}>
    <label>Internal worker account email<input type="email" value={email} onChange={e=>{setEmail(e.target.value);setOwner(undefined);resetReview();}} style={style}/></label>
    <button type="button" disabled={!email.trim()} style={style} onClick={()=>void guarded(async(request,current)=>{const o=await request<Owner>('/owner-lookup',{email:email.trim()});if(!o.id||!o.membershipId||o.id===user?.id)throw Error();if(current()){setOwner(o);resetReview();}})}>Verify workload staff account</button>
    {owner&&<p>Verified worker: {owner.name}</p>}
    {eligible.some(w=>w.status!=='scheduled')&&<label>Workday for selected unscheduled orders<input type="date" value={workday} max="2099-12-31" onChange={e=>{setWorkday(e.target.value);resetReview();}} style={style}/></label>}
    {eligible.map(w=><label key={w.id}><input type="checkbox" checked={chosen.includes(w.id)} disabled={!chosen.includes(w.id)&&chosen.length>=20} onChange={e=>{setChosen(v=>e.target.checked?[...v,w.id]:v.filter(id=>id!==w.id));resetReview();}}/> {w.title} / {String(unitFor(w)?.data.propertyName)} - {String(unitFor(w)?.data.unitCode)} / {w.status!=='scheduled'?(w.status==='reported'?'New report · ':'')+'Needs work date · due '+String(w.data.dueDate):String(w.data.scheduledDate)}</label>)}
    <button type="button" style={style} disabled={!owner||chosen.length<2||(!workday&&eligible.some(w=>w.status!=='scheduled'&&chosen.includes(w.id)))} onClick={prepare}>Review selected workload</button>
   </fieldset>
   {review&&<div aria-label="Exact internal workload review"><h4>{review.ownerName}: {review.selected.length} scheduled visits</h4>
    {review.selected.map(r=><p key={r.workId}>{r.title} / {r.property} - {r.unit} / {r.scheduledDate} {r.newScheduledDate?'('+(r.previousStatus==='reported'?'new assignment and ':'')+'new work date; deadline '+r.dueDate+')':''} / {r.priority} / prior assignment {r.currentAssignee||'none'}</p>)}
    {!pending&&<label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I verified every order is ordinary internal staff work, not vendor or private resident concern work.</label>}
   </div>}
   {(review||pending)&&<button type="button" style={style} disabled={busy||disabled||(!pending&&!checked)} onClick={apply}>{pending?'Check original workload receipt':'Assign all reviewed native orders'}</button>}
   {pending&&<p>Original request: {pending.requestId}. Only a read-only receipt check is available.</p>}
   {!pending&&<><label>Original workload request ID<input style={style} value={receiptRequest} onChange={e=>setReceiptRequest(e.target.value)}/></label>
    <button type="button" style={style} disabled={busy||disabled||!receiptRequest.trim()} onClick={()=>void guarded(async(request,current)=>{const {receipt:r}=await request<{receipt:Receipt}>('/batch-receipts/'+encodeURIComponent(receiptRequest.trim()));if(r.requestId!==receiptRequest.trim()||!r.id||!Array.isArray(r.assigned))throw Error();if(current())setReceipt(r);})}>Load previous workload receipt</button></>}
   {receipt&&<><p>Verified workload receipt: {receipt.id}; {receipt.assigned.length} native assignments recorded.</p><button type="button" style={style} disabled={busy||disabled} onClick={onChanged}>Refresh current visit agenda</button></>}
  </section>
 </details>;
}
