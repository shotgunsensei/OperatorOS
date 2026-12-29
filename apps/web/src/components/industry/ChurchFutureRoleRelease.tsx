'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import type {IndustryRecord} from './useIndustryRecords';
const base='/api/modules/church-ops/industry-operations/future-role-release';
type Entry={coverageId:string;coverageVersion:number;status:string;title:string;serviceId:string;serviceVersion:number;service:string;date:string;time:string;
 campus:string|null;eligible:boolean;reason:string|null};
type Review={volunteerId:string;volunteerVersion:number;name:string;digest:string;entries:Entry[]};
type Receipt={receiptId:string;requestId:string;digest:string;entries:{coverageId:string;coverageVersion:number;resultVersion:number;serviceId:string;receiptId:string;title:string}[]};
type Command={volunteerId:string;volunteerVersion:number;digest:string;requestId:string;selected:string[];reason:string;confirmed:true};
export default function ChurchFutureRoleRelease({tenantId,records,disabled,reload}:{tenantId:string;records:readonly IndustryRecord[];disabled:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth(),busyRef=useRef(false);
 const [volunteer,setVolunteer]=useState(''),[review,setReview]=useState<Review|null>(null),[selected,setSelected]=useState<string[]>([]);
 const [reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [pending,setPending]=useState<Command|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null);
 const generation=useRef(0);
 const roster=records.filter(r=>r.tenantId===tenantId&&r.kind==='volunteer'&&['active','inactive'].includes(r.status));
 useEffect(()=>{const clear=()=>{generation.current++;setVolunteer('');setReview(null);setSelected([]);setPending(null);setReceipt(null);setReason('');setConfirmed(false);setNotice('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{generation.current++;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenantId,user]);
 async function run(action:(post:<T>(path:string,body:object)=>Promise<T>,current:()=>boolean)=>Promise<void>){
  if(disabled||busyRef.current||!user||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  busyRef.current=true;setBusy(true);setNotice('');const identity=captureIdentity(user),epoch=generation.current,current=()=>identity()&&epoch===generation.current&&getActiveTenantId()===tenantId;
  async function post<T>(path:string,body:object):Promise<T>{
   if(!current())throw Error('Organization changed.');
   const response=await fetch(base+path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},
    cache:'no-store',redirect:'error',body:JSON.stringify(body)});
   const saved=await response.json();if(!current())throw Error('Organization changed.');
   if(!response.ok)throw Error(saved.error||'Could not verify this release.');return saved;
  }
  try{await action(post,current);}catch(e){if(current())setNotice(e instanceof Error?e.message:'Review could not be verified.');}
  finally{busyRef.current=false;setBusy(false);}
 }
 function clear(){setReview(null);setSelected([]);setReason('');setConfirmed(false);setReceipt(null);setNotice('');}
 function prepare(){const person=roster.find(r=>r.id===volunteer);if(!person)return;clear();void run(async(post,current)=>{
  const v=await post<Review>('/review',{volunteerId:person.id,volunteerVersion:person.version});
  if(v.volunteerId!==person.id||v.volunteerVersion!==person.version||!Array.isArray(v.entries)||!/^[a-f0-9]{64}$/.test(v.digest))throw Error('The returned review did not match the selected roster adult.');
  if(current())setReview(v);
 });}
 function save(){const cmd=pending??(review&&selected.length&&confirmed&&reason?{volunteerId:review.volunteerId,volunteerVersion:review.volunteerVersion,digest:review.digest,
  requestId:crypto.randomUUID(),selected,reason,confirmed:true as const}:null);
  if(!cmd||!review)return;setPending(cmd);void run(async(post,current)=>{
   const v=await post<Receipt>('/confirm',cmd);
   if(!v.receiptId||v.requestId!==cmd.requestId||v.digest!==cmd.digest||!Array.isArray(v.entries)||
    v.entries.map(e=>e.coverageId).sort().join()!==[...cmd.selected].sort().join()||
    !v.entries.every(e=>review.entries.some(r=>r.coverageId===e.coverageId&&r.coverageVersion===e.coverageVersion&&e.resultVersion===r.coverageVersion+1&&e.serviceId===r.serviceId)&&!!e.receiptId))
    throw Error('Exact release receipt not confirmed. Retry only the same reviewed request.');
   if(current()){setPending(null);clear();setReceipt(v);setNotice('Selected future roles reopened. Use coverage reconciliation to choose replacements.');reload();}
  });
 }
 const locked=disabled||busy||!!pending;
 return <details><summary>Release future adult service assignments</summary><section aria-label="Future adult role release" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
  <p>When an adult can no longer serve, review existing future assignments across campuses and explicitly open only selected roles. Roster membership, past attendance and active substitutions are not changed.</p>
  <label>Exact roster adult <select value={volunteer} disabled={locked} onChange={e=>{clear();setVolunteer(e.target.value);}} style={{maxWidth:'100%',minHeight:44}}>
   <option value="">Choose roster adult</option>{roster.map(r=><option key={r.id} value={r.id}>{r.title} ({r.status})</option>)}</select></label>
  <button type="button" disabled={locked||!volunteer} onClick={prepare}>Review future assigned roles</button>
  {review&&!pending&&<><h4>{review.name}: planned role release</h4>{review.entries.length===0&&<p>No upcoming assigned roles found.</p>}
   {review.entries.map(e=><article key={e.coverageId}><strong>{e.title} - {e.service}</strong><p>{e.campus??'Campus unverified'} · {e.date} {e.time} · {e.status}</p>
    {e.eligible?<label><input type="checkbox" disabled={locked||!selected.includes(e.coverageId)&&selected.length>=12} checked={selected.includes(e.coverageId)}
      onChange={event=>{setConfirmed(false);setSelected(old=>event.target.checked?[...old,e.coverageId]:old.filter(id=>id!==e.coverageId));}}/> Open {e.title} in {e.service}</label>:<p>{e.reason}</p>}</article>)}
   <label>Reason for release <select value={reason} disabled={locked} onChange={e=>{setConfirmed(false);setReason(e.target.value);}}>
    <option value="">Choose reason</option><option value="adult-unavailable">Adult unavailable</option><option value="assignment-ended">Assignment ended</option><option value="staffing-change">Staffing change</option></select></label>
   <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> Confirm only these {selected.length} future roles reopened, with no replacement or notification.</label>
   <button type="button" disabled={locked||!selected.length||!reason||!confirmed} onClick={save}>Release selected future roles</button></>}
  {pending&&<><p>Review reference {pending.requestId}. Retry the same request to verify the saved result.</p>
   <button type="button" disabled={disabled||busy} onClick={save}>Check exact release request</button>
   <button type="button" disabled={busy} onClick={()=>{setPending(null);clear();reload();}}>Close uncertain review and reload assignments</button></>}
  {receipt&&<p>Receipt {receipt.receiptId} · {receipt.entries.length} roles opened.</p>}
  {notice&&<p role="status">{notice}</p>}
 </section></details>;
}
