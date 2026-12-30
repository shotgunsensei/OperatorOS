'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/class-readiness-release';
const box={...cardStyle,padding:10,display:'grid',gap:8,width:'100%',boxSizing:'border-box',minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const labels={eligibility_not_clear:'Dated eligibility or required intake is not clear',prior_attendance_missing:'Required prior class attendance is missing'} as const;
type Reason=keyof typeof labels;
const validReasons=(v:unknown):v is Reason[]=>Array.isArray(v)&&v.length>0&&v.length<=2&&new Set(v).size===v.length&&v.every(r=>typeof r==='string'&&Object.hasOwn(labels,r));
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Pin={classId:string;classVersion:number;reservationId:string;reservationVersion:number};
type Review=Pin&{tenantId:string;petId:string;petLabel:string;classLabel:string;classDate:string;reasons:Reason[];reviewDigest:string};
type Receipt=Omit<Review,'tenantId'>&{receiptId:string;releasedVersion:number;recordedAt:string};
const same=(p:Pin,r:Pin)=>p.classId===r.classId&&p.classVersion===r.classVersion&&p.reservationId===r.reservationId&&p.reservationVersion===r.reservationVersion;
export function PetClassReadinessRelease({tenantId,session,seat,ready,reload}:{tenantId:string;session:IndustryRecord;seat:IndustryRecord;ready:boolean;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth();
 const [review,setReview]=useState<Review|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const scope=JSON.stringify([tenantId,user?.id,session.id,session.version,seat.id,seat.version]),latest=useRef(scope);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const pin:Pin={classId:session.id,classVersion:session.version,reservationId:seat.id,reservationVersion:seat.version};
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setBusy(false);setReview(null);setConfirmed(false);setReceipt(null);setMessage('');}
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 async function run(work:(call:(path:string,body?:object)=>Promise<unknown>,current:()=>boolean)=>Promise<void>){
  if(!visible||!user||running.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),current=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  running.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{
   if(!current())throw Error('Current organization changed.');
   const r=await fetch(endpoint+path,{credentials:'same-origin',redirect:'error',cache:'no-store',method:body?'POST':'GET',signal:ctl.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const value=await r.json() as {error?:unknown};if(!current()||!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof value.error==='string'?value.error:'Exact readiness release unavailable.');return value;
  };
  try{await work(call,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'Exact readiness release unavailable.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 function check(raw:unknown,exact?:Review){
  const p=raw as {tenantId:string;receipt:Receipt|null},r=p?.receipt;
  if(p?.tenantId!==tenantId||!r||r.classId!==session.id||r.reservationId!==seat.id||r.petId!==seat.data.petId||!uuid(r.receiptId)||
    !hex(r.reviewDigest)||!validReasons(r.reasons)||r.releasedVersion!==r.reservationVersion+1||!Number.isFinite(Date.parse(r.recordedAt))||
    exact&&(!same(exact,r)||r.reviewDigest!==exact.reviewDigest||r.classDate!==exact.classDate||JSON.stringify(r.reasons)!==JSON.stringify(exact.reasons)))throw Error('Exact readiness release receipt not verified.');
  return r;
 }
 function preview(){
  if(!ready||seat.status!=='reserved')return;setReview(null);setConfirmed(false);setReceipt(null);
  void run(async(call,current)=>{const p=await call('/preview',pin) as Review;
    if(p?.tenantId!==tenantId||!same(pin,p)||p.petId!==seat.data.petId||p.classDate!==session.data.date||!hex(p.reviewDigest)||!validReasons(p.reasons))
      throw Error('Review did not match the exact reservation and verified readiness block.');
    if(current()){setReview(p);setMessage('Current block verified. Confirm only if releasing this reservation.');}
  });
 }
 function commit(){
  if(!ready||!review||!confirmed)return;const exact=review;setReview(null);setConfirmed(false);
  void run(async(call,current)=>{let r:Receipt;try{r=check(await call('/commit',{...pin,reviewDigest:exact.reviewDigest,confirmed:true}),exact);}
    catch{if(!current())return;r=check(await call('/receipt?reservationId='+seat.id),exact);}
    if(current()){setReceipt(r);setMessage('Exact blocked reservation released. No attendance, new seat or eligibility change recorded.');}
  });
 }
 if(!visible||!['reserved','cancelled'].includes(seat.status))return null;
 return <details style={box} aria-label="Resolve verified blocked class reservation"><summary>Release with readiness evidence</summary>
  <p>Recheck this ordinary future reservation against current readiness. Release only the one verified blocked reservation. This is not attendance, a clearance change or a new reservation.</p>
  {seat.status==='reserved'&&!receipt&&<button type="button" style={button} disabled={!ready||busy} onClick={preview}>Recheck exact readiness block</button>}
  {review&&<section aria-label="Reviewed readiness release" style={box}><strong>{review.petLabel} | {review.classLabel} | {review.classDate}</strong>
   <ul>{review.reasons.map(r=><li key={r}>{labels[r]}</li>)}</ul>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Release this exact ordinary reservation due to the verified block. Do not clear eligibility or reserve another pet.</label>
   <button type="button" style={buttonStyles.primary} disabled={!ready||busy||!confirmed} onClick={commit}>Release reviewed blocked reservation</button>
  </section>}
  <button type="button" style={button} disabled={busy} onClick={()=>{setReview(null);setConfirmed(false);setReceipt(null);void run(async(call,current)=>{
    const p=await call('/receipt?reservationId='+seat.id) as {receipt:Receipt|null};if(!p.receipt){if(current())setMessage('No readiness release receipt recorded for this reservation.');return;}
    const r=check(p);if(current()){setReceipt(r);setMessage('Exact historical readiness release receipt reopened.');}
  });}}>Reopen readiness release receipt</button>
  {message&&<p role="status">{message}</p>}
  {receipt&&<section style={box} aria-label="Recorded readiness release"><strong>Reservation released</strong><p>{receipt.petLabel} | {receipt.classDate}</p>
   <ul>{receipt.reasons.map(r=><li key={r}>{labels[r]}</li>)}</ul><p>Receipt: <code>{receipt.receiptId}</code></p>
   <button type="button" style={button} disabled={busy} onClick={reload}>Refresh native class roster</button>
  </section>}
 </details>;
}
