'use client';

import Link from 'next/link';
import PetHouseholdEntry from './PetHouseholdEntry';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/owner-new-visit';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const time=(v:unknown):v is string=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>0&&v<2147483647;
const services={training:'Private training',walking:'Dog walking',in_home:'In-home care'} as const;
type Service=keyof typeof services;
const isService=(v:unknown):v is Service=>typeof v==='string'&&Object.hasOwn(services,v);
type Preview={petName:string};
type Pair={householdId:string;householdVersion:number;petId:string;petVersion:number;recipientId:string};
type Preference={serviceType:Service;preferredDate:string;preferredTime:string};
type BookingDisposition={id:string;recordedAt:string;duration:number;state:'booked_as_requested'|'cancelled'|'booking_changed'};
const declineReasons={schedule_unavailable:'Requested schedule unavailable',service_unavailable:'Requested service unavailable',unable_to_accommodate:'Unable to accommodate the request'} as const;
type DeclineReason=keyof typeof declineReasons;
type Closure={id:string;reason:DeclineReason|'owner_withdrew';recordedAt:string;reviewId:string|null};
type CorrectionReceipt={id:string;commandId:string;previousDigest:string;previousServiceType:Service;previousDate:string;previousTime:string;recordedAt:string};
type RequestView=Preference&{id:string;digest:string;recordedAt:string;state:'pending'|'reviewed_for_draft'|'declined'|'withdrawn';review:{id:string;recordedAt:string}|null;booking:BookingDisposition|null;closure?:Closure;correction?:CorrectionReceipt};
type Withdrawal={grantId:string;requestId:string;requestDigest:string;reviewId:string|null};
type Correction=Preference&{grantId:string;requestId:string;requestDigest:string;commandId:string};
const isDeclineReason=(v:unknown):v is DeclineReason=>typeof v==='string'&&Object.hasOwn(declineReasons,v);
const canClose=(r:RequestView|null|undefined):r is RequestView=>!!r&&!r.booking&&(r.state==='pending'||r.state==='reviewed_for_draft');
type Grant={grantId:string;expiresAt:string;preview:Preview;request:RequestView|null};
type ManagerView=Pair&{tenantId:string;state:'available'|'granted'|'stale';
 grant:{id:string;version:number;expiresAt:string}|null;recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};
 preview?:Preview;sourceDigest?:string;request?:RequestView|null};
type QueueItem=Pair&{grantId:string;preview:Preview;request:RequestView};
export type NewVisitDraft=Omit<Pair,'recipientId'>&Preference&{tenantId:string;grantId:string;requestId:string;requestDigest:string;reviewId:string;state:'reviewed_for_draft'};
const card={...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const label={display:'grid',gap:4,minWidth:0} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:8,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const pairKeys=['householdId','householdVersion','petId','petVersion','recipientId'] as const;
const samePair=(p:Pair,v:Pair)=>pairKeys.every(k=>p[k]===v[k]);
function validPair(t:Pair){return !!t&&uuid(t.householdId)&&version(t.householdVersion)&&uuid(t.petId)&&version(t.petVersion)&&uuid(t.recipientId);}
function preview(v:unknown):v is Preview{
 const p=v as Preview|null;return !!p&&Object.keys(p).length===1&&typeof p.petName==='string'&&p.petName.trim().length>0&&p.petName.length<=160;
}
function bookingView(v:unknown):v is BookingDisposition|null{
 if(v===null)return true;const b=v as BookingDisposition|null;
 return !!b&&Object.keys(b).length===4&&uuid(b.id)&&iso(b.recordedAt)&&Number.isInteger(b.duration)&&b.duration>=5&&b.duration<=480&&
 ['booked_as_requested','cancelled','booking_changed'].includes(b.state);
}
const canCorrect=(r:RequestView|null|undefined):r is RequestView=>!!r&&r.state==='pending'&&!r.review&&!r.booking&&!r.correction;
function reqView(v:unknown):v is RequestView|null{
 if(v===null)return true;const r=v as RequestView|null;
 if(!r||!uuid(r.id)||!hex(r.digest)||!date(r.preferredDate)||!time(r.preferredTime)||!isService(r.serviceType)||!iso(r.recordedAt))return false;
 const validReview=r.review===null||!!r.review&&Object.keys(r.review).length===2&&uuid(r.review.id)&&iso(r.review.recordedAt);
 if(!validReview||!bookingView(r.booking))return false;
 const c=r.correction;
 if(c&&(!uuid(c.id)||!uuid(c.commandId)||!hex(c.previousDigest)||c.previousDigest===r.digest||!isService(c.previousServiceType)||!date(c.previousDate)||!time(c.previousTime)||
  !iso(c.recordedAt)||c.recordedAt!==r.recordedAt||Object.keys(c).length!==7))return false;
 if(r.state==='declined'||r.state==='withdrawn'){
  const c=r.closure;
  return Object.keys(r).length===10+(r.correction?1:0)&&r.booking===null&&!!c&&Object.keys(c).length===4&&uuid(c.id)&&iso(c.recordedAt)&&
   c.reviewId===(r.review?.id??null)&&c.recordedAt>=(r.review?.recordedAt??r.recordedAt)&&
   (r.state==='declined'?isDeclineReason(c.reason):c.reason==='owner_withdrew');
 }
 return Object.keys(r).length===9+(c?1:0)&&(r.state==='pending'?r.review===null&&r.booking===null:r.state==='reviewed_for_draft'&&!!r.review);
}
function validGrant(v:unknown):v is Grant{
 const g=v as Grant|null;return !!g&&Object.keys(g).length===4&&uuid(g.grantId)&&iso(g.expiresAt)&&preview(g.preview)&&reqView(g.request);
}
function exactView(v:unknown,p:Pair,t:string):ManagerView|null{
 const r=v as ManagerView;
 if(!r||r.tenantId!==t||!samePair(p,r)||!['available','granted','stale'].includes(r.state))return null;
 const grant=!!r.grant&&uuid(r.grant.id)&&r.grant.version===1&&iso(r.grant.expiresAt);
 if(r.state==='stale')return grant?r:null;
 if(r.state==='granted'?!grant:r.grant!==null)return null;
 return r.recipient?.userId===p.recipientId&&uuid(r.recipient.membershipId)&&uuid(r.recipient.accessId)&&
  typeof r.recipient.name==='string'&&typeof r.recipient.email==='string'&&hex(r.sourceDigest)&&preview(r.preview)&&reqView(r.request)?r:null;
}
async function api(tenantId:string,path:string,signal:AbortSignal,body?:object):Promise<unknown>{
 if(getActiveTenantId()!==tenantId||signal.aborted||!navigator.onLine)throw Error();
 const res=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenantId)throw Error();
 const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error();return data;
}
const draftKeys=['tenantId','grantId','requestId','requestDigest','reviewId','householdId','householdVersion','petId','petVersion','serviceType','preferredDate','preferredTime','state'] as const;
function draftMatches(v:unknown,d:NewVisitDraft):v is NewVisitDraft{
 const r=v as NewVisitDraft|null;return !!r&&Object.keys(r).length===draftKeys.length&&draftKeys.every(k=>r[k]===d[k]);
}
export async function recheckNewVisitDraft(d:NewVisitDraft,signal:AbortSignal){
 if(d.state!=='reviewed_for_draft'||!uuid(d.grantId)||!uuid(d.requestId)||!uuid(d.reviewId)||!hex(d.requestDigest))return false;
 const q=new URLSearchParams({grantId:d.grantId,requestId:d.requestId,requestDigest:d.requestDigest,reviewId:d.reviewId});
 try{return draftMatches(await api(d.tenantId,'/admin/draft?'+q,signal),d);}catch{return false;}
}
export async function saveReviewedNewVisit(d:NewVisitDraft,title:string,data:Record<string,unknown>,signal:AbortSignal){
 const q={grantId:d.grantId,requestId:d.requestId,requestDigest:d.requestDigest,reviewId:d.reviewId};
 const failure='The exact submitted booking could not be confirmed. Reopen the request to see its current disposition before another action.';
 if(getActiveTenantId()!==d.tenantId||signal.aborted||!navigator.onLine)throw Error(failure);
 // Random salt avoids exposing a guessable hash of private staff details.
 // The server hashes the same strictly parsed JSON command, and only the
 // original manager with this exact digest can recover its receipt.
 const commandNonce=crypto.randomUUID(),normalized=JSON.parse(JSON.stringify(data)) as Record<string,unknown>;
 const commandDigest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([
  commandNonce,title.trim(),Object.entries(normalized).sort(([a],[b])=>a<b?-1:a>b?1:0)
 ]))))).map(byte=>byte.toString(16).padStart(2,'0')).join('');
 if(getActiveTenantId()!==d.tenantId||signal.aborted||!navigator.onLine)throw Error(failure);
 let response:Response|null=null;
 // Submit exactly once. A definitive rejection is never a successful
 // recovery; an uncertain response only permits exact command-bound GET.
 try{
  response=await fetch(endpoint+'/admin/book',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':d.tenantId,'Content-Type':'application/json'},body:JSON.stringify({...q,commandNonce,confirmed:true,title,data:normalized})});
 }catch{}
 if(response&&response.status>=400&&response.status<500&&response.status!==408){
  let message='This booking submission was rejected. Reopen the request to check the current disposition.';
  try{const body=await response.json();if(typeof body.error==='string'&&body.error.length<=180)message=body.error;}catch{}
  throw Error(message);
 }
 try{
  const result=await api(d.tenantId,'/admin/book-receipt?'+new URLSearchParams({...q,commandDigest}),signal) as {tenantId:string;grantId:string;requestId:string;requestDigest:string;reviewId:string;commandDigest:string;booking:BookingDisposition|null};
  if(result.tenantId!==d.tenantId||result.grantId!==q.grantId||result.requestId!==q.requestId||result.requestDigest!==q.requestDigest||
    result.reviewId!==q.reviewId||result.commandDigest!==commandDigest||!bookingView(result.booking)||!result.booking)throw Error();
  return result.booking;
 }catch{throw Error(failure);}
}
function RequestSummary({value}:{value:RequestView}){
 return <div><p>{services[value.serviceType]} · Preferred local time: {value.preferredDate} at {value.preferredTime}</p>
 <p>{value.state==='declined'?'Staff declined this request: '+declineReasons[value.closure!.reason as DeclineReason]+'. No appointment reserved.':value.state==='withdrawn'?'The household withdrew this unbooked request. No appointment reserved.':value.booking?(value.booking.state==='booked_as_requested'?'Appointment booked for the requested preference · '+value.booking.duration+' minutes. No payment or credit is confirmed.':value.booking.state==='cancelled'?'The linked appointment is cancelled. Contact staff for a new request.':'A linked appointment was recorded but its current schedule or stage changed. Verify details with staff.'):value.state==='pending'?'Pending staff review. No appointment reserved.':'Reviewed for a staff booking draft. No appointment, credit or payment is confirmed.'}</p>
 {value.booking&&<p>Booking receipt: {value.booking.id}</p>}
 {value.closure&&<p>Closure receipt: {value.closure.id}</p>}
 {value.correction&&<p>Corrected preference; previous request was {services[value.correction.previousServiceType]} on {value.correction.previousDate} at {value.correction.previousTime}. Correction receipt: {value.correction.id}.</p>}
 <p>Request receipt: {value.id}</p>{value.review&&<p>Draft review receipt: {value.review.id}</p>}</div>;
}
export function PetNewVisitDesk({tenantId,records,ready,canPrefill,onPrefill}:{
 tenantId:string;records:IndustryRecord[];ready:boolean;canPrefill:boolean;onPrefill:(draft:NewVisitDraft)=>boolean
}){
 const {user,captureIdentity}=useAuth();
 const [enabled,setEnabled]=useState(false),[selected,setSelected]=useState(''),[recipient,setRecipient]=useState('');
 const [review,setReview]=useState<ManagerView|null>(null),[confirmation,setConfirmation]=useState<'grant'|'revoke'|'review'|'decline'|null>(null);
 const [reason,setReason]=useState<DeclineReason|''>('');
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[queue,setQueue]=useState<QueueItem[]|null>(null);
 const running=useRef<AbortController|null>(null);
 const options=records.filter(p=>p.tenantId===tenantId&&p.kind==='pet_profile'&&p.status==='active').flatMap(pet=>{
  const house=records.find(h=>h.tenantId===tenantId&&h.kind==='household'&&h.status==='active'&&h.id===pet.data.householdId);
  return house?[{pet,house}]:[];
 });
 const selection=options.find(o=>o.pet.id===selected),hasPets=options.length>0;
 const pair:Pair|null=selection&&uuid(recipient.trim())?{householdId:selection.house.id,householdVersion:selection.house.version,
  petId:selection.pet.id,petVersion:selection.pet.version,recipientId:recipient.trim()}:null;
 const context=JSON.stringify([tenantId,user?.id,pair,ready]);const latest=useRef(context);latest.current=context;
 const prefillRef=useRef({canPrefill,onPrefill});prefillRef.current={canPrefill,onPrefill};
 const currentReview=pair&&review&&samePair(pair,review)?review:null;
 useEffect(()=>{
  setEnabled(false);setQueue(null);
  if(!user||!ready||getActiveTenantId()!==tenantId)return;
  const ctl=new AbortController(),identity=captureIdentity(user);
  void api(tenantId,'/admin/availability',ctl.signal).then(v=>{
   const x=v as {enabled?:boolean;tenantId?:string};if(!ctl.signal.aborted&&identity()&&x.enabled===true&&x.tenantId===tenantId)setEnabled(true);
  }).catch(()=>{});
  return ()=>ctl.abort();
 },[tenantId,user,ready,captureIdentity]);
 useEffect(()=>{
  setReview(null);setConfirmation(null);setReason('');setBusy(false);setMessage('');
  function clear(){running.current?.abort();running.current=null;setQueue(null);setReview(null);setConfirmation(null);setReason('');setBusy(false);setMessage('');}
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[context,user]);
 useEffect(()=>{if(!queue)return;const expiry=window.setTimeout(()=>setQueue(null),30_000);return ()=>window.clearTimeout(expiry);},[queue]);
 useEffect(()=>{if(!review)return;const expiry=window.setTimeout(()=>{setReview(null);setConfirmation(null);},60_000);return ()=>window.clearTimeout(expiry);},[review]);
 async function run(action:'check'|'grant'|'revoke'|'review'|'decline'|'draft'|'queue'){
  if(!enabled||!user||!ready||running.current||getActiveTenantId()!==tenantId)return;
  if(action!=='queue'&&!pair)return;
  if((action==='grant'||action==='revoke'||action==='review'||action==='decline')&&confirmation!==action)return;
  if(action==='grant'&&(currentReview?.state!=='available'||!currentReview.recipient||!currentReview.sourceDigest))return;
  if(action==='revoke'&&!currentReview?.grant)return;
  if(action==='review'&&(currentReview?.state!=='granted'||!currentReview.grant||currentReview.request?.state!=='pending'))return;
  if(action==='decline'&&(currentReview?.state!=='granted'||!currentReview.grant||!canClose(currentReview.request)||!isDeclineReason(reason)))return;
  if(action==='draft'&&(!prefillRef.current.canPrefill||currentReview?.state!=='granted'||!currentReview.grant||
   currentReview.request?.state!=='reviewed_for_draft'||!currentReview.request.review||currentReview.request.booking))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=context;
  running.current=ctl;setBusy(true);setMessage('');setConfirmation(null);
  const current=()=>!ctl.signal.aborted&&identity()&&latest.current===original&&getActiveTenantId()===tenantId;
  try{
   if(action==='queue'){
    setQueue(null);const r=await api(tenantId,'/admin/queue',ctl.signal) as {tenantId:string;requests:QueueItem[]}|null;
    if(!r||r.tenantId!==tenantId||!Array.isArray(r.requests)||r.requests.length>200||
     !r.requests.every(x=>validPair(x)&&uuid(x.grantId)&&preview(x.preview)&&reqView(x.request)&&x.request!==null)||
     new Set(r.requests.map(x=>x.grantId)).size!==r.requests.length)throw Error();
    if(current())setQueue(r.requests);return;
   }
   if(!pair)return;
   if(action==='draft'){
    const r=currentReview!.request!,d:NewVisitDraft={tenantId,grantId:currentReview!.grant!.id,requestId:r.id,requestDigest:r.digest,reviewId:r.review!.id,
     householdId:pair.householdId,householdVersion:pair.householdVersion,petId:pair.petId,petVersion:pair.petVersion,
     serviceType:r.serviceType,preferredDate:r.preferredDate,preferredTime:r.preferredTime,state:'reviewed_for_draft'};
    if(!await recheckNewVisitDraft(d,ctl.signal)||!current()||!prefillRef.current.canPrefill||!prefillRef.current.onPrefill(d))throw Error();
    setMessage('Exact reviewed request opened in the ordinary booking draft. Review eligibility, availability and schedule; no appointment saved.');return;
   }
   const query='?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)]));
   setReview(null);setQueue(null);
   if(action==='grant')try{await api(tenantId,'/admin',ctl.signal,{action,...pair,membershipId:currentReview!.recipient!.membershipId,
    accessId:currentReview!.recipient!.accessId,sourceDigest:currentReview!.sourceDigest,confirmed:true});}catch{}
   if(action==='revoke')try{await api(tenantId,'/admin',ctl.signal,{action,grantId:currentReview!.grant!.id,petId:pair.petId,
    recipientId:pair.recipientId,expectedVersion:currentReview!.grant!.version,confirmed:true});}catch{}
   if(action==='review')try{await api(tenantId,'/admin',ctl.signal,{action,grantId:currentReview!.grant!.id,requestId:currentReview!.request!.id,
    requestDigest:currentReview!.request!.digest,confirmed:true});}catch{}
   let declineReceipt:Closure|null=null;
   if(action==='decline'){
    const request=currentReview!.request!,grantId=currentReview!.grant!.id,reviewId=request.review?.id??null;
    const proof={grantId,requestId:request.id,requestDigest:request.digest,reviewId,reason};
    try{await api(tenantId,'/admin',ctl.signal,{action,...proof,confirmed:true});}catch{}
    try{
     const exact=await api(tenantId,'/admin/closure-receipt?'+new URLSearchParams({...proof,reviewId:reviewId??''}),ctl.signal) as
      {tenantId:string;grantId:string;requestId:string;requestDigest:string;reviewId:string|null;reason:string;closure:Closure|null};
     if(exact.tenantId===tenantId&&exact.grantId===grantId&&exact.requestId===request.id&&exact.requestDigest===request.digest&&
      exact.reviewId===reviewId&&exact.reason===reason&&exact.closure?.reason===reason&&exact.closure.reviewId===reviewId&&
      uuid(exact.closure.id)&&iso(exact.closure.recordedAt))declineReceipt=exact.closure;
    }catch{}
   }
   const result=exactView(await api(tenantId,'/admin'+query,ctl.signal),pair,tenantId);
   if(!current())return;if(!result)throw Error();
   setReview(result);
   if(action==='grant')setMessage(result.state==='granted'&&result.sourceDigest===currentReview!.sourceDigest?'Exact new visit request authorization granted. Nothing sent.':'Grant not confirmed. Check again.');
   else if(action==='revoke')setMessage(result.state==='available'?'Exact authorization revoked.':'Revocation not confirmed. Check again.');
   else if(action==='review')setMessage(result.request?.id===currentReview!.request!.id&&result.request.digest===currentReview!.request!.digest&&result.request.state==='reviewed_for_draft'?
    'Exact reviewed draft receipt recorded. No appointment saved.':'Review not confirmed. Check again before another action.');
   else if(action==='decline')setMessage(result.grant?.id===currentReview!.grant!.id&&result.request?.id===currentReview!.request!.id&&
    result.request.digest===currentReview!.request!.digest&&result.request.state==='declined'&&result.request.closure?.reason===reason&&
    result.request.closure.reviewId===(currentReview!.request!.review?.id??null)&&result.request.closure.id===declineReceipt?.id&&
    result.request.closure.recordedAt===declineReceipt.recordedAt?'Exact decline receipt recorded. No appointment reserved.':'Your decline could not be confirmed. The current request disposition is shown.');
   else setMessage(result.state==='stale'?'Authorization expired or source changed. Revoke before granting again.':
    result.state==='granted'?'Current authorization checked.':'Review the account and pet before granting.');
  }catch{if(current())setMessage('Could not verify the exact result. Check the request again before another action.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 if(!enabled)return null;
 return <section aria-label="Household new visit request desk" style={card}>
  <h3 style={{margin:0}}>Household new visit requests</h3>
  <p>Authorize one current pet and an existing verified household account for a single request. Customers choose a preference, not a booking.</p>
  <button type="button" disabled={busy||!ready} style={button} onClick={()=>void run('queue')}>Load current new visit request queue</button>
  {queue&&<section aria-label="Current new visit requests" style={card}>{!queue.length&&<p>No current requests.</p>}{queue.map(item=><article key={item.grantId}>
   <strong>{item.preview.petName}</strong><RequestSummary value={item.request}/>
   <button type="button" style={button} disabled={busy||!ready||!options.some(o=>o.pet.id===item.petId&&o.pet.version===item.petVersion&&o.house.id===item.householdId&&o.house.version===item.householdVersion)}
    onClick={()=>{setSelected(item.petId);setRecipient(item.recipientId);setReview(null);setConfirmation(null);}}>Select this exact request</button>
  </article>)}</section>}
  <label style={label}>Exact household pet<select value={selected} style={field} disabled={busy||!ready||!hasPets} onChange={e=>{setSelected(e.target.value);setReview(null);setConfirmation(null);}}>
   <option value="">Choose active pet</option>{options.map(({pet,house})=><option key={pet.id} value={pet.id}>{pet.title} · {house.title} · {pet.id.slice(0,8)}</option>)}</select></label>
  <label style={label}>Existing household account ID for new visit<input style={field} value={recipient} maxLength={36} disabled={busy||!ready}
   autoComplete="off" onChange={e=>{setRecipient(e.target.value);setReview(null);setConfirmation(null);}}/></label>
  <button type="button" style={button} disabled={!pair||busy||!ready} onClick={()=>void run('check')}>Check recipient and pet</button>
  {currentReview&&<>
   {currentReview.recipient&&currentReview.preview&&<p>Recipient: {currentReview.recipient.name} · {currentReview.recipient.email} · Pet: {currentReview.preview.petName}</p>}
   {currentReview.grant&&<p>Authorization expires: {currentReview.grant.expiresAt}</p>}
   {currentReview.request&&<RequestSummary value={currentReview.request}/>}
   {currentReview.state==='available'&&<>
    <label><input type="checkbox" checked={confirmation==='grant'} disabled={busy||!ready} onChange={e=>setConfirmation(e.target.checked?'grant':null)}/>
     I independently verified this account belongs to this exact household pet and authorize one new visit request for seven days.</label>
    <button type="button" style={buttonStyles.primary} disabled={confirmation!=='grant'||busy||!ready} onClick={()=>void run('grant')}>Grant exact new visit access</button></>}
   {currentReview.state==='granted'&&currentReview.request?.state==='pending'&&<>
    <label><input type="checkbox" checked={confirmation==='review'} disabled={busy||!ready} onChange={e=>setConfirmation(e.target.checked?'review':null)}/>
     I reviewed the exact preference for a staff booking draft, not a confirmed appointment.</label>
    <button type="button" style={buttonStyles.primary} disabled={confirmation!=='review'||busy||!ready} onClick={()=>void run('review')}>Record draft review</button></>}
   {currentReview.state==='granted'&&currentReview.request?.state==='reviewed_for_draft'&&!currentReview.request.booking&&
    <button type="button" style={button} disabled={busy||!ready||!canPrefill} onClick={()=>void run('draft')}>Open exact reviewed booking draft</button>}
   {currentReview.state==='granted'&&canClose(currentReview.request)&&<>
    <label style={label}>Reason for declining this request<select style={field} value={reason} disabled={busy||!ready} onChange={e=>{setReason(isDeclineReason(e.target.value)?e.target.value:'');setConfirmation(null);}}>
     <option value="">Choose customer-safe reason</option>{Object.entries(declineReasons).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
    <label><input type="checkbox" checked={confirmation==='decline'} disabled={busy||!ready||!reason} onChange={e=>setConfirmation(e.target.checked?'decline':null)}/> Close this exact unbooked request as declined, without reserving or cancelling an appointment.</label>
    <button type="button" style={button} disabled={confirmation!=='decline'||!reason||busy||!ready} onClick={()=>void run('decline')}>Decline exact request</button></>}
   {currentReview.grant&&<>
    <label><input type="checkbox" checked={confirmation==='revoke'} disabled={busy||!ready} onChange={e=>setConfirmation(e.target.checked?'revoke':null)}/>Withdraw this exact new visit authorization.</label>
    <button type="button" style={button} disabled={confirmation!=='revoke'||busy||!ready} onClick={()=>void run('revoke')}>Revoke new visit access</button></>}
  </>}
  <p role="status" style={{margin:0}}>{message}</p>
  <Link href="/app/pet-new-visit-requests">Household new visit portal</Link>
 </section>;
}
function RequestForm({grant,busy,submit}:{grant:Grant;busy:boolean;submit:(grant:Grant,p:Preference)=>void}){
 function send(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const f=new FormData(e.currentTarget),d=f.get('date'),t=f.get('time'),s=f.get('service');
  if(!busy&&f.get('confirmed')&&date(d)&&time(t)&&isService(s))submit(grant,{serviceType:s,preferredDate:d,preferredTime:t});
 }
 return <form style={{display:'grid',gap:10,minWidth:0}} aria-label="Request new visit" onSubmit={send}>
  <label style={label}>Preferred service<select name="service" style={field} required defaultValue="" disabled={busy}><option value="" disabled>Choose category</option>
   {Object.entries(services).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
  <label style={label}>Preferred local date<input name="date" type="date" required style={field} disabled={busy}/></label>
  <label style={label}>Preferred local time<input name="time" type="time" required style={field} disabled={busy}/></label>
  <label><input name="confirmed" type="checkbox" required disabled={busy}/> I am requesting a visit preference, not reserving a time or agreeing to charges.</label>
  <button type="submit" style={buttonStyles.primary} disabled={busy}>Submit pending new visit request</button>
 </form>;
}
function CorrectRequest({grant,busy,submit}:{grant:Grant;busy:boolean;submit:(c:Correction)=>void}){
 const r=grant.request,[expanded,setExpanded]=useState(false);
 if(!canCorrect(r))return null;
 function send(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!r||busy)return;const f=new FormData(e.currentTarget),d=f.get('date'),t=f.get('time'),s=f.get('service');
  if(f.get('confirmed')&&date(d)&&time(t)&&isService(s)&&(s!==r.serviceType||d!==r.preferredDate||t!==r.preferredTime))
   submit({grantId:grant.grantId,requestId:r.id,requestDigest:r.digest,commandId:crypto.randomUUID(),serviceType:s,preferredDate:d,preferredTime:t});
 }
 return <div style={{display:'grid',gap:8}}>
  {!expanded?<button type="button" style={button} disabled={busy} onClick={()=>setExpanded(true)}>Correct pending visit preference</button>:
   <form aria-label="Correct exact pending visit preference" style={{display:'grid',gap:8}} onSubmit={send}>
    <p>One correction is permitted before staff review. The original request receipt remains in history. This is not an appointment reservation.</p>
    <label style={label}>Corrected preferred service<select name="service" style={field} defaultValue={r.serviceType} disabled={busy}>{Object.entries(services).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <label style={label}>Corrected preferred local date<input name="date" type="date" style={field} defaultValue={r.preferredDate} required disabled={busy}/></label>
    <label style={label}>Corrected preferred local time<input name="time" type="time" style={field} defaultValue={r.preferredTime} required disabled={busy}/></label>
    <label><input name="confirmed" type="checkbox" required disabled={busy}/> I confirm the changed preference; no appointment or payment is reserved.</label>
    <button type="submit" style={button} disabled={busy}>Save exact corrected preference</button>
    <button type="button" style={button} disabled={busy} onClick={()=>setExpanded(false)}>Cancel correction</button>
   </form>}
 </div>;
}
function WithdrawRequest({grant,busy,submit}:{grant:Grant;busy:boolean;submit:(c:Withdrawal)=>void}){
 const [confirmed,setConfirmed]=useState(false),r=grant.request;
 if(!canClose(r))return null;
 return <div style={{display:'grid',gap:8}}>
  <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I want to withdraw this unbooked request; this does not cancel an existing appointment.</label>
  <button type="button" style={button} disabled={!confirmed||busy} onClick={()=>submit({grantId:grant.grantId,requestId:r.id,requestDigest:r.digest,reviewId:r.review?.id??null})}>Withdraw exact request</button>
 </div>;
}
export default function PetNewVisitPortal(){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading,tenants,switchTenant}=useTenant(),tenantId=activeTenant?.id??'';
 const [saved,setSaved]=useState<{tenantId:string;recipientId:string;grants:Grant[];current:()=>boolean;expires:number}|null>(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const scope=JSON.stringify([tenantId,user?.id,activeRole]);const latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  setSaved(null);setMessage('');setBusy(false);
  function clear(){running.current?.abort();running.current=null;setSaved(null);setBusy(false);}
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.expires?old:null),1000);
  return ()=>{clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);
   document.removeEventListener('visibilitychange',hidden);running.current?.abort();running.current=null;};
 },[scope,user]);
 const shown=saved&&saved.tenantId===tenantId&&saved.recipientId===user?.id&&saved.current()&&Date.now()<saved.expires&&
  activeRole==='viewer'&&getActiveTenantId()===tenantId?saved.grants.filter(g=>Date.parse(g.expiresAt)>Date.now()):null;
 function parse(v:unknown){
  const r=v as {tenantId:string;recipientId:string;grants:Grant[]}|null;
  if(!r||r.tenantId!==tenantId||r.recipientId!==user?.id||!Array.isArray(r.grants)||r.grants.length>200||
   !r.grants.every(validGrant)||new Set(r.grants.map(g=>g.grantId)).size!==r.grants.length)throw Error();return r;
 }
 async function load(command?:(Preference&{grantId:string})|Withdrawal|Correction){
  if(!user||!tenantId||activeRole!=='viewer'||running.current||getActiveTenantId()!==tenantId)return;
  if(command&&!shown?.some(g=>g.grantId===command.grantId&&('commandId' in command?canCorrect(g.request)&&g.request.id===command.requestId&&g.request.digest===command.requestDigest:
   'requestId' in command?canClose(g.request)&&g.request.id===command.requestId&&g.request.digest===command.requestDigest&&(g.request.review?.id??null)===command.reviewId:!g.request)))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;
  running.current=ctl;setBusy(true);setMessage('');setSaved(null);
  const current=()=>identity()&&!ctl.signal.aborted&&getActiveTenantId()===tenantId&&latest.current===original;
  try{
   if(command)try{await api(tenantId,'commandId' in command?'/correct':'requestId' in command?'/withdraw':'',ctl.signal,{...command,confirmed:true});}catch{}
   const result=parse(await api(tenantId,'',ctl.signal));if(!current())return;
   setSaved({...result,current,expires:Date.now()+60_000});
   if(command&&'commandId' in command)setMessage(result.grants.some(g=>g.grantId===command.grantId&&g.request?.id===command.requestId&&g.request.correction?.commandId===command.commandId&&
    g.request.correction.previousDigest===command.requestDigest&&g.request.preferredDate===command.preferredDate&&g.request.preferredTime===command.preferredTime&&g.request.serviceType===command.serviceType)?
    'Exact corrected preference recorded. No appointment reserved.':'Correction not confirmed. Load current request before taking another action.');
   else if(command&&'requestId' in command)setMessage(result.grants.some(g=>g.grantId===command.grantId&&g.request?.id===command.requestId&&
    g.request.digest===command.requestDigest&&g.request.state==='withdrawn'&&g.request.closure?.reviewId===command.reviewId)?
    'Exact withdrawal receipt recorded. No appointment cancelled.':'Withdrawal not confirmed. Load the request to check its current disposition.');
   else if(command)setMessage(result.grants.some(g=>g.grantId===command.grantId&&g.request?.preferredDate===command.preferredDate&&
     g.request.preferredTime===command.preferredTime&&g.request.serviceType===command.serviceType)?'Exact new visit request receipt recorded. No appointment reserved.':
     'Submission could not be confirmed. Check the receipt before trying another action.');
  }catch{if(current())setMessage('No current new visit authorizations could be verified. Check the selected organization.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 return <main style={{maxWidth:'42rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:16,minWidth:0}}>
  <h1 style={{margin:0}}>My pet new visit requests</h1>
  <p>Request a new visit for a specifically authorized household pet. Staff review availability and service requirements; your request alone reserves nothing. An authorized staff member may later book it; view the recorded disposition here.</p>
  {user&&<label style={label}>Organization<select style={field} value={tenantId} disabled={loading||busy} onChange={e=>{setSaved(null);void switchTenant(e.target.value);}}>
   <option value="">Choose organization</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  <button type="button" style={buttonStyles.primary} disabled={authLoading||loading||!user||activeRole!=='viewer'||!tenantId||busy} onClick={()=>void load()}>Load my new visit authorizations</button>
  {message&&<p role="status">{message}</p>}
  {!shown&&<p style={{color:semantic.textMuted}}>Load to check current access. This private view clears after 60 seconds, disconnect or organization change.</p>}
  {shown?.length===0&&<p>No current new visit authorizations are available for this account.</p>}
  {shown?.map(grant=><article key={grant.grantId} aria-label={'New visit request for '+grant.preview.petName} style={card}>
   <strong>{grant.preview.petName}</strong><p>Authorization expires: {grant.expiresAt}</p>
   {grant.request?<><RequestSummary value={grant.request}/><CorrectRequest key={grant.request.id+':'+grant.request.digest} grant={grant} busy={busy} submit={c=>void load(c)}/><WithdrawRequest key={grant.request.id+':'+grant.request.digest+':'+(grant.request.review?.id??'pending')} grant={grant} busy={busy} submit={c=>void load(c)}/></>:<RequestForm grant={grant} busy={busy} submit={(g,p)=>void load({grantId:g.grantId,...p})}/>}
  </article>)}
  <PetHouseholdEntry exclude="new-visit"/>
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
