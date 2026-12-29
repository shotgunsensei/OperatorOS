'use client';

import Link from 'next/link';
import PetHouseholdEntry from './PetHouseholdEntry';
import {PetTimingOutcomeOwner} from './PetOwnerTimingOutcome';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/owner-timing';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const windows={morning:'Morning',afternoon:'Afternoon',evening:'Evening',any:'Any time'} as const;
type Window=keyof typeof windows;
const declineReasons={requested_window_unavailable:'Requested time window unavailable',original_visit_needed:'Original appointment remains necessary',contact_office_for_options:'Contact the office for other options'} as const;
type DeclineReason=keyof typeof declineReasons;
const isWindow=(v:unknown):v is Window=>typeof v==='string'&&Object.hasOwn(windows,v);
type Preview={petName:string;bookingDate:string;bookingTime:string};
type RequestView={id:string;digest:string;preferredDate:string;preferredWindow:Window;recordedAt:string;
 state:'pending'|'verified_for_staff'|'withdrawn'|'declined';decline?:{id:string;reason:DeclineReason;recordedAt:string};correction?:{id:string;priorDate:string;priorWindow:Window;recordedAt:string};withdrawal?:{id:string;recordedAt:string};verification:{id:string;recordedAt:string;staffIntakeId?:string}|null};
type Grant={grantId:string;expiresAt:string;preview:Preview;request:RequestView|null};
type Pair={householdId:string;householdVersion:number;petId:string;petVersion:number;visitId:string;visitVersion:number;recipientId:string};
type ManagerView=Pair&{tenantId:string;state:'available'|'granted'|'stale';
 grant:{id:string;version:number;expiresAt:string}|null;recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};
 preview?:Preview;sourceDigest?:string;request?:RequestView|null};
const card={...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const label={display:'grid',gap:4,minWidth:0} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:8,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const day=86_400_000;
const bound=(value:string,days:number)=>new Date(Date.parse(value+'T00:00:00Z')+days*day).toISOString().slice(0,10);
function preview(v:unknown):v is Preview{
 const p=v as Preview|null;
 return !!p&&Object.keys(p).length===3&&typeof p.petName==='string'&&p.petName.trim().length>0&&p.petName.length<=160&&
  date(p.bookingDate)&&typeof p.bookingTime==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(p.bookingTime);
}
function reqView(v:unknown,manager=false):v is RequestView|null{
 if(v===null)return true;
 const r=v as RequestView|null;
 if(!r||Object.keys(r).length!==((['withdrawn','declined'].includes(r.state)?8:7)+(r.correction?1:0))||!uuid(r.id)||!hex(r.digest)||!date(r.preferredDate)||!isWindow(r.preferredWindow)||
   !iso(r.recordedAt)||!['pending','verified_for_staff','withdrawn','declined'].includes(r.state))return false;
 if(r.correction&&(!uuid(r.correction.id)||Object.keys(r.correction).length!==4||!date(r.correction.priorDate)||!isWindow(r.correction.priorWindow)||!iso(r.correction.recordedAt)||r.correction.recordedAt<r.recordedAt||
  r.correction.priorDate===r.preferredDate&&r.correction.priorWindow===r.preferredWindow))return false;
 if(r.state==='declined')return r.verification===null&&!r.withdrawal&&!!r.decline&&Object.keys(r.decline).length===3&&uuid(r.decline.id)&&iso(r.decline.recordedAt)&&Object.hasOwn(declineReasons,r.decline.reason);
 if(r.decline!==undefined)return false;
 if(r.state==='withdrawn')return r.verification===null&&!!r.withdrawal&&Object.keys(r.withdrawal).length===2&&uuid(r.withdrawal.id)&&iso(r.withdrawal.recordedAt);
 if(r.withdrawal!==undefined)return false;
 return r.state==='pending'?r.verification===null:!!r.verification&&uuid(r.verification.id)&&iso(r.verification.recordedAt)&&
   (manager?uuid(r.verification.staffIntakeId):Object.keys(r.verification).length===2);
}
function validGrant(v:unknown):v is Grant{
 const g=v as Grant|null;return !!g&&Object.keys(g).length===4&&uuid(g.grantId)&&iso(g.expiresAt)&&preview(g.preview)&&reqView(g.request);
}
function samePair(p:Pair,v:ManagerView){return (Object.keys(p) as Array<keyof Pair>).every(k=>v?.[k]===p[k]);}
function exactView(v:unknown,p:Pair,t:string):ManagerView|null{
 const r=v as ManagerView;
 if(!r||r.tenantId!==t||!samePair(p,r)||!['available','granted','stale'].includes(r.state))return null;
 const grant=!!r.grant&&uuid(r.grant.id)&&r.grant.version===1&&iso(r.grant.expiresAt);
 if(r.state==='stale')return grant?r:null;
 if(r.state==='granted'?!grant:r.grant!==null)return null;
 return r.recipient?.userId===p.recipientId&&uuid(r.recipient.membershipId)&&uuid(r.recipient.accessId)&&
  typeof r.recipient.name==='string'&&typeof r.recipient.email==='string'&&hex(r.sourceDigest)&&preview(r.preview)&&reqView(r.request,true)?r:null;
}
async function api(tenantId:string,path:string,signal:AbortSignal,body?:object):Promise<unknown>{
 if(getActiveTenantId()!==tenantId||signal.aborted)throw Error();
 const res=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||signal.aborted||getActiveTenantId()!==tenantId)throw Error();
 const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error();return data;
}
function Slot({value}:{value:Preview}){
 return <p style={{margin:0}}><strong>{value.petName}</strong> · Current booked visit: {value.bookingDate} at {value.bookingTime}</p>;
}
function RequestSummary({value}:{value:RequestView}){
 return <div><p>Preferred date: {value.preferredDate} · {windows[value.preferredWindow]}</p>
  <p>{value.state==='pending'?'Submitted, pending staff verification. No appointment changed.':value.state==='withdrawn'?'Withdrawn before staff verification. The original appointment is unchanged.':value.state==='declined'?'Declined before staff verification. Your original appointment remains unchanged.':'Verified into staff intake. No new booking or time has been confirmed.'}</p>
  <p>Request receipt: {value.id}</p>{value.correction&&<p>Corrected from {value.correction.priorDate} · {windows[value.correction.priorWindow]} on {value.correction.recordedAt}. Original preference retained in history.</p>}{value.withdrawal&&<p>Withdrawal receipt: {value.withdrawal.id} at {value.withdrawal.recordedAt}</p>}{value.decline&&<p>Reason: {declineReasons[value.decline.reason]}. Decision receipt: {value.decline.id} at {value.decline.recordedAt}</p>}</div>;
}

export function PetOwnerTimingDesk({tenantId,records,ready,reload}:{
 tenantId:string;records:IndustryRecord[];ready:boolean;reload:()=>void;
}){
 const {user,captureIdentity}=useAuth();
 const [enabled,setEnabled]=useState(false),[selected,setSelected]=useState(''),[recipient,setRecipient]=useState('');
 const [review,setReview]=useState<ManagerView|null>(null),[confirmation,setConfirmation]=useState<'grant'|'revoke'|'verify'|'decline'|null>(null);
 const [declineReason,setDeclineReason]=useState<DeclineReason|''>('');
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const options=records.filter(v=>v.tenantId===tenantId&&v.kind==='service_booking'&&v.status==='booked')
   .flatMap(visit=>{
    const pet=records.find(p=>p.tenantId===tenantId&&p.kind==='pet_profile'&&p.status==='active'&&p.id===visit.data.petId);
    const house=pet&&records.find(h=>h.tenantId===tenantId&&h.kind==='household'&&h.status==='active'&&h.id===pet.data.householdId);
    return pet&&house?[{visit,pet,house}]:[];
   });
 const hasBookings=options.length>0,selection=options.find(o=>o.visit.id===selected);
 const pair:Pair|null=selection&&uuid(recipient.trim())?{householdId:selection.house.id,householdVersion:selection.house.version,
   petId:selection.pet.id,petVersion:selection.pet.version,visitId:selection.visit.id,visitVersion:selection.visit.version,recipientId:recipient.trim()}:null;
 const context=JSON.stringify([tenantId,user?.id,pair,ready]);const latest=useRef(context);latest.current=context;
 const currentReview=pair&&review&&samePair(pair,review)?review:null;
 useEffect(()=>{
  setEnabled(false);
  if(!user||!ready||!hasBookings||getActiveTenantId()!==tenantId)return;
  const ctl=new AbortController(),identity=captureIdentity(user);
  void api(tenantId,'/admin/availability',ctl.signal).then(v=>{
   const x=v as {enabled?:boolean;tenantId?:string};if(!ctl.signal.aborted&&identity()&&x.enabled===true&&x.tenantId===tenantId)setEnabled(true);
  }).catch(()=>{});
  return ()=>ctl.abort();
 },[tenantId,user,ready,hasBookings,captureIdentity]);
 useEffect(()=>{
  setReview(null);setConfirmation(null);setDeclineReason('');setBusy(false);setMessage('');
  return ()=>{running.current?.abort();running.current=null;};
 },[context,user]);
 async function run(action:'review'|'grant'|'revoke'|'verify'|'decline'){
  if(!enabled||!user||!ready||!pair||running.current||getActiveTenantId()!==tenantId)return;
  if(action!=='review'&&confirmation!==action)return;
  if(action==='grant'&&(currentReview?.state!=='available'||!currentReview.recipient||!currentReview.sourceDigest))return;
  if(action==='revoke'&&!currentReview?.grant)return;
  if((action==='verify'||action==='decline')&&(currentReview?.state!=='granted'||!currentReview.grant||currentReview.request?.state!=='pending'))return;
  if(action==='decline'&&!declineReason)return;
  const ctl=new AbortController(),identity=captureIdentity(user),scope=context;
  running.current=ctl;setBusy(true);setMessage('');setConfirmation(null);setReview(null);
  const current=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId;
  const query='?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)]));
  try{
   if(action==='grant')try{await api(tenantId,'/admin',ctl.signal,{action,...pair,membershipId:currentReview!.recipient!.membershipId,
    accessId:currentReview!.recipient!.accessId,sourceDigest:currentReview!.sourceDigest,confirmed:true});}catch{}
   if(action==='revoke')try{await api(tenantId,'/admin',ctl.signal,{action,grantId:currentReview!.grant!.id,visitId:pair.visitId,
    recipientId:pair.recipientId,expectedVersion:currentReview!.grant!.version,confirmed:true});}catch{}
   if(action==='verify')try{await api(tenantId,'/admin',ctl.signal,{action,grantId:currentReview!.grant!.id,requestId:currentReview!.request!.id,
    requestDigest:currentReview!.request!.digest,confirmed:true});}catch{}
   if(action==='decline')try{await api(tenantId,'/admin',ctl.signal,{action,grantId:currentReview!.grant!.id,requestId:currentReview!.request!.id,requestDigest:currentReview!.request!.digest,reason:declineReason,confirmed:true});}catch{}
   // Always recover the original exact read; never repeat a write automatically.
   const result=exactView(await api(tenantId,'/admin'+query,ctl.signal),pair,tenantId);
   if(!current())return;if(!result)throw Error();
   setReview(result);
   if(action==='grant')setMessage(result.state==='granted'&&result.sourceDigest===currentReview!.sourceDigest?'Exact timing authorization granted. Nothing sent.':'Grant not confirmed. Review again.');
   else if(action==='revoke')setMessage(result.state==='available'?'Exact authorization revoked.':'Revocation could not be confirmed from the current selection.');
   else if(action==='verify')setMessage(result.request?.id===currentReview!.request!.id&&result.request.digest===currentReview!.request!.digest&&
     result.request.state==='verified_for_staff'&&result.request.verification?.staffIntakeId?
     'Exact request verified into existing staff intake. No appointment changed.':'Staff verification not confirmed. Review this exact request before another action.');
   else if(action==='decline')setMessage(result.request?.id===currentReview!.request!.id&&result.request.digest===currentReview!.request!.digest&&result.request.state==='declined'&&result.request.decline?.reason===declineReason?'Exact timing request declined. Original appointment unchanged.':'Decline not confirmed. Review before retrying.');
   else setMessage(result.state==='stale'?'The previous authorization expired or changed. Revoke it before regranting.':
    result.state==='granted'?'Current timing authorization verified.':'Review the account and exact booking before granting.');
  }catch{if(current())setMessage('Could not confirm the exact result. Check this selection again before another action.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 if(!enabled||!hasBookings)return null;
 return <section aria-label="Private household timing authorization" style={card}>
  <h3 style={{margin:0}}>Household timing requests</h3>
  <p>Authorize an existing verified household account for one exact booked visit, for up to seven days. A report release does not grant timing access. Requests are not bookings.</p>
  <label style={label}>Exact booked visit<select style={field} value={selected} disabled={busy||!ready} onChange={e=>{setSelected(e.target.value);setReview(null);setConfirmation(null);}}>
    <option value="">Choose booked visit</option>{options.map(({visit,pet,house})=><option key={visit.id} value={visit.id}>
     {pet.title} · {house.title} · {String(visit.data.date)} {String(visit.data.startTime)} · {visit.id.slice(0,8)}</option>)}
  </select></label>
  <label style={label}>Existing household account user ID<input style={field} value={recipient} maxLength={36} disabled={busy||!ready}
   autoComplete="off" onChange={e=>{setRecipient(e.target.value);setReview(null);setConfirmation(null);}}/></label>
  <button type="button" style={button} disabled={!pair||busy||!ready} onClick={()=>void run('review')}>Check recipient and booking</button>
  {currentReview&&<>
   {currentReview.recipient&&currentReview.preview&&<><p>Recipient: {currentReview.recipient.name} · {currentReview.recipient.email}</p><Slot value={currentReview.preview}/></>}
   {currentReview.grant&&<p>Authorization expires: {currentReview.grant.expiresAt}</p>}
   {currentReview.request&&<RequestSummary value={currentReview.request}/>}
   {currentReview.state==='available'&&<>
    <label><input type="checkbox" checked={confirmation==='grant'} disabled={busy||!ready} onChange={e=>setConfirmation(e.target.checked?'grant':null)}/>
     I verified this account belongs to the exact household and authorize a timing request for this exact booking only.</label>
    <button type="button" style={buttonStyles.primary} disabled={confirmation!=='grant'||busy||!ready} onClick={()=>void run('grant')}>Grant exact timing access</button>
   </>}
   {currentReview.state==='granted'&&currentReview.request?.state==='pending'&&<>
    <label><input type="checkbox" checked={confirmation==='verify'} disabled={busy||!ready} onChange={e=>setConfirmation(e.target.checked?'verify':null)}/>
     I independently verified this exact household request and its current booking; record it as pending staff intake.</label>
    <button type="button" style={buttonStyles.primary} disabled={confirmation!=='verify'||busy||!ready} onClick={()=>void run('verify')}>Verify into staff intake</button>
    <label style={label}>Customer-safe decline reason<select style={field} value={declineReason} disabled={busy||!ready} onChange={e=>{setDeclineReason(e.target.value as DeclineReason|'');setConfirmation(null);}}><option value="">Choose reason</option>{Object.entries(declineReasons).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
    <label><input type="checkbox" checked={confirmation==='decline'} disabled={busy||!ready||!declineReason} onChange={e=>setConfirmation(e.target.checked?'decline':null)}/> Decline this exact pending request and keep the original appointment unchanged.</label>
    <button type="button" style={button} disabled={confirmation!=='decline'||!declineReason||busy||!ready} onClick={()=>void run('decline')}>Decline pending timing request</button>
   </>}
   {currentReview.request?.state==='verified_for_staff'&&<button type="button" style={button} disabled={busy} onClick={reload}>Refresh staff intake queue</button>}
   {currentReview.grant&&<>
    <label><input type="checkbox" checked={confirmation==='revoke'} disabled={busy||!ready} onChange={e=>setConfirmation(e.target.checked?'revoke':null)}/>
     Withdraw this exact timing authorization.</label>
    <button type="button" style={button} disabled={confirmation!=='revoke'||busy||!ready} onClick={()=>void run('revoke')}>Revoke timing access</button>
   </>}
  </>}
  <p role="status" style={{margin:0}}>{message}</p>
  <Link href="/app/pet-timing-requests">Household timing portal</Link>
 </section>;
}

function TimingForm({grant,busy,submit,correct=false}:{grant:Grant;busy:boolean;correct?:boolean;submit:(grant:Grant,d:string,w:Window)=>void}){
 function send(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const f=new FormData(e.currentTarget),d=f.get('date'),w=f.get('window');
  if(!busy&&f.get('confirmed')&&date(d)&&isWindow(w)&&d>=bound(grant.preview.bookingDate,-14)&&d<=bound(grant.preview.bookingDate,14))submit(grant,d,w);
 }
 return <form style={{display:'grid',gap:10,minWidth:0}} aria-label={correct?'Correct pending timing request':'Request alternate timing'} onSubmit={send}>
  <label style={label}>Preferred date<input name="date" type="date" required style={field} defaultValue={correct?grant.request?.preferredDate:undefined} min={bound(grant.preview.bookingDate,-14)} max={bound(grant.preview.bookingDate,14)} disabled={busy}/></label>
  <label style={label}>Preferred time window<select name="window" style={field} defaultValue={correct?grant.request?.preferredWindow??'any':'any'} disabled={busy}>
   {Object.entries(windows).map(([key,caption])=><option key={key} value={key}>{caption}</option>)}</select></label>
  <label><input type="checkbox" name="confirmed" required disabled={busy}/> {correct?'I confirm the corrected preference; my original booked visit stays unchanged.':'I am requesting a different time, not confirming a new appointment.'}</label>
  <button type="submit" style={buttonStyles.primary} disabled={busy}>{correct?'Correct pending timing preference':'Submit pending timing request'}</button>
 </form>;
}
function WithdrawTiming({request,busy,submit}:{request:RequestView;busy:boolean;submit:()=>void}){
 return <form aria-label="Withdraw pending timing request" style={{display:'grid',gap:10,minWidth:0}}
   onSubmit={e=>{e.preventDefault();if(!busy&&new FormData(e.currentTarget).get('confirmed'))submit();}}>
   <label><input type="checkbox" name="confirmed" required disabled={busy}/> I want to withdraw this exact timing request. Keep my original appointment unchanged.</label>
   <button type="submit" style={button} disabled={busy||request.state!=='pending'}>Withdraw timing request</button>
 </form>;
}
type OwnerCommand={grantId:string;preferredDate:string;preferredWindow:Window}|{grantId:string;requestId:string;requestDigest:string;action:'withdraw'}|{grantId:string;requestId:string;requestDigest:string;action:'correct';preferredDate:string;preferredWindow:Window};
export default function PetOwnerTimingPortal(){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading,tenants,switchTenant}=useTenant();
 const tenantId=activeTenant?.id??'';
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
    !r.grants.every(validGrant)||new Set(r.grants.map(g=>g.grantId)).size!==r.grants.length)throw Error();
  return r;
 }
 async function load(command?:OwnerCommand){
  if(!user||!tenantId||activeRole!=='viewer'||running.current||getActiveTenantId()!==tenantId)return;
  if(command&&!shown?.some(g=>g.grantId===command.grantId&&('action' in command?g.request?.state==='pending'&&
    g.request.id===command.requestId&&g.request.digest===command.requestDigest&&(command.action!=='correct'||!g.request.correction):!g.request)))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;
  running.current=ctl;setBusy(true);setMessage('');setSaved(null);
  const current=()=>identity()&&!ctl.signal.aborted&&getActiveTenantId()===tenantId&&latest.current===original;
  try{
   if(command)try{
    if('action' in command){const {action,...fields}=command;await api(tenantId,'/'+action,ctl.signal,{...fields,confirmed:true});}
    else await api(tenantId,'',ctl.signal,{...command,confirmed:true});
   }catch{/* exact read-only recovery below */}
   const result=parse(await api(tenantId,'',ctl.signal));
   if(!current())return;
   setSaved({...result,current,expires:Date.now()+60_000});
   if(command&&'action' in command&&command.action==='correct')setMessage(result.grants.some(g=>g.grantId===command.grantId&&g.request?.id===command.requestId&&g.request.digest!==command.requestDigest&&g.request.state==='pending'&&!!g.request.correction&&g.request.preferredDate===command.preferredDate&&g.request.preferredWindow===command.preferredWindow)?'Exact corrected timing preference recorded. No appointment changed.':'Correction could not be confirmed. Review the exact request before retrying.');
   else if(command&&'action' in command)setMessage(result.grants.some(g=>g.grantId===command.grantId&&g.request?.id===command.requestId&&
     g.request.digest===command.requestDigest&&g.request.state==='withdrawn'&&!!g.request.withdrawal)?
     'Exact withdrawal receipt recorded. The original appointment is unchanged.':'Withdrawal could not be confirmed. Review the exact receipt before trying another action.');
   else if(command)setMessage(result.grants.some(g=>g.grantId===command.grantId&&g.request?.preferredDate===command.preferredDate&&
     g.request.preferredWindow===command.preferredWindow)?'Exact timing request receipt recorded. No appointment changed.':
     'Submission could not be confirmed. Review the exact receipt before trying another action.');
  }catch{if(current())setMessage('No current timing authorizations could be verified. Check the selected organization or ask the business to review access.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 return <main style={{maxWidth:'42rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:16,minWidth:0}}>
  <h1 style={{margin:0}}>My pet visit timing requests</h1>
  <p>Sign in and choose the organization that granted timing request access to your exact booked visit. This does not reserve availability, change the appointment, initiate a payment or change a credit.</p>
  {user&&<label style={label}>Organization<select style={field} value={tenantId} disabled={loading||busy} onChange={e=>{setSaved(null);void switchTenant(e.target.value);}}>
   <option value="">Choose organization</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  <button type="button" style={buttonStyles.primary} disabled={authLoading||loading||!user||activeRole!=='viewer'||!tenantId||busy} onClick={()=>void load()}>Load my timing authorizations</button>
  {message&&<p role="status">{message}</p>}
  {!shown&&<p style={{color:semantic.textMuted}}>Load to check current access. This view clears after one minute, disconnect or organization change.</p>}
  {shown?.length===0&&<p>No current timing authorizations are available for this account.</p>}
  {shown?.map(grant=><article key={grant.grantId} aria-label={'Timing request for '+grant.preview.petName} style={card}>
   <Slot value={grant.preview}/><p>Authorization expires: {grant.expiresAt}</p>
   {grant.request?<><RequestSummary value={grant.request}/>{grant.request.state==='pending'&&!grant.request.correction&&<TimingForm grant={grant} correct busy={busy}
    submit={(g,d,w)=>void load({action:'correct',grantId:g.grantId,requestId:g.request!.id,requestDigest:g.request!.digest,preferredDate:d,preferredWindow:w})}/>}
    {grant.request.state==='pending'&&<WithdrawTiming request={grant.request}
     busy={busy} submit={()=>void load({action:'withdraw',grantId:grant.grantId,requestId:grant.request!.id,requestDigest:grant.request!.digest})}/>}</>:<TimingForm grant={grant} busy={busy}
    submit={(g,d,w)=>void load({grantId:g.grantId,preferredDate:d,preferredWindow:w})}/>}
  </article>)}
  {user&&tenantId&&activeRole==='viewer'&&<PetTimingOutcomeOwner key={tenantId+'/'+user.id} tenantId={tenantId}/>}
  <PetHouseholdEntry exclude="timing"/>
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
