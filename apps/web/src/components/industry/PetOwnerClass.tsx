'use client';

import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord as Row} from './useIndustryRecords';
import PetHouseholdEntry from './PetHouseholdEntry';

const endpoint='/api/modules/pet-service-manager/industry-operations/owner-class';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
type Pair={householdId:string;householdVersion:number;petId:string;petVersion:number;classId:string;classVersion:number;recipientId:string};
type Preview={petName:string;className:string;date:string;time:string;timeZone:string;duration:number;startsAtUtc:string};
type Receipt={id:string;decision:'seat'|'waitlist';currentStage:string;recordedAt:string;nativeId?:string};
type RequestView={id:string;digest:string;recordedAt:string;state:'pending'|'reviewed';receipt:Receipt|null};
type Offer={state:'available'|'released'|'unavailable';offerId:string|null;offerDigest:string;expiresAt:string}|{state:'accepted'|'declined';offerId:string;offerDigest:string;expiresAt:string;receiptId:string;recordedAt:string;enrollmentStage:string|null};
type Grant={grantId:string;expiresAt:string;preview:Preview;request:RequestView|null;offer?:Offer|null};
type ManagerView=Pair&{tenantId:string;state:'available'|'granted'|'stale';grant:{id:string;version:number;expiresAt:string;classId:string;recipientId:string}|null;
 recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};preview?:Preview;sourceDigest?:string;request?:RequestView|null;offer?:Offer|null};
const panel={...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const label={display:'grid',gap:4,minWidth:0} as const;
const field={width:'100%',minHeight:44,boxSizing:'border-box',padding:8} as const;
const button={...buttonStyles.secondary,minHeight:44};
function isPreview(v:unknown):v is Preview{
 const p=v as Preview|null;return !!p&&Object.keys(p).length===7&&typeof p.petName==='string'&&p.petName.length<=160&&typeof p.className==='string'&&p.className.length<=100&&
 /^\d{4}-\d{2}-\d{2}$/.test(p.date)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(p.time)&&typeof p.timeZone==='string'&&p.timeZone.length<=100&&Number.isInteger(p.duration)&&p.duration>=5&&p.duration<=480&&iso(p.startsAtUtc);
}
function isRequest(v:unknown,manager=false):v is RequestView|null{
 if(v===null)return true;const r=v as RequestView|null;
 if(!r||Object.keys(r).length!==5||!uuid(r.id)||!hex(r.digest)||!iso(r.recordedAt))return false;
 if(r.state==='pending')return r.receipt===null;
 const rec=r.receipt;return r.state==='reviewed'&&!!rec&&uuid(rec.id)&&iso(rec.recordedAt)&&
 ((rec.decision==='seat'&&['reserved','attended','no_show','cancelled'].includes(rec.currentStage))||
 (rec.decision==='waitlist'&&['queued','offered','accepted','withdrawn','expired','deferred'].includes(rec.currentStage)))&&
 (manager?uuid(rec.nativeId)&&Object.keys(rec).length===5:Object.keys(rec).length===4);
}
function isOffer(v:unknown,manager=false):v is Offer|null|undefined{
 if(v===undefined||v===null)return true;
 const o=v as Offer;
 if(!o||typeof o!=='object'||!hex(o.offerDigest)||!iso(o.expiresAt))return false;
 if(o.state==='available')return manager&&o.offerId===null&&Object.keys(o).length===4;
 if(!uuid(o.offerId))return false;
 if(o.state==='released'||o.state==='unavailable')return Object.keys(o).length===4;
 if(o.state!=='accepted'&&o.state!=='declined')return false;
 return Object.keys(o).length===7&&uuid(o.receiptId)&&iso(o.recordedAt)&&
  (o.state==='accepted'?['reserved','attended','no_show','cancelled'].includes(o.enrollmentStage??''):o.enrollmentStage===null);
}
function validGrant(v:unknown):v is Grant{
 const g=v as Grant|null;return !!g&&Object.keys(g).length===(Object.hasOwn(g,'offer')?5:4)&&uuid(g.grantId)&&iso(g.expiresAt)&&isPreview(g.preview)&&isRequest(g.request)&&isOffer(g.offer)&&(!g.offer||g.request?.receipt?.decision==='waitlist');
}
function managerView(v:unknown,p:Pair,tenantId:string):ManagerView{
 const r=v as ManagerView|null;
 if(!r||r.tenantId!==tenantId||!(Object.keys(p) as (keyof Pair)[]).every(k=>r[k]===p[k])||!['available','granted','stale'].includes(r.state))throw Error();
 const g=r.grant,valid=!!g&&uuid(g.id)&&g.version===1&&iso(g.expiresAt)&&g.classId===p.classId&&g.recipientId===p.recipientId;
 if(r.state==='stale'){if(!valid)throw Error();return r;}
 if((r.state==='available'?g!==null:!valid)||r.recipient?.userId!==p.recipientId||!uuid(r.recipient.membershipId)||!uuid(r.recipient.accessId)||
  typeof r.recipient.name!=='string'||typeof r.recipient.email!=='string'||!hex(r.sourceDigest)||!isPreview(r.preview)||!isRequest(r.request,true)||!isOffer(r.offer,true)||r.offer&&r.request?.receipt?.decision!=='waitlist')throw Error();
 return r;
}
async function api(tenantId:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenantId)throw Error();
 const response=await fetch(endpoint+path,{method:body?'POST':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',
  headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenantId)throw Error();
 return await response.json() as unknown;
}
// Every visible preview is short-lived and scoped to the current account,
// active tenant, exact source selection, and current browser lifetime.
function useScopedProof<T>(tenantId:string,sourceScope:string){
 const {user,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,sourceScope]);
 const latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [saved,setSaved]=useState<{scope:string;value:T;expires:number;current:()=>boolean}|null>(null);
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setSaved(null);setBusy(false);setMessage('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.expires?old:null),1000);
  return ()=>{window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);
   document.removeEventListener('visibilitychange',hidden);running.current?.abort();running.current=null;};
 },[scope,user]);
 const shown=saved&&saved.scope===scope&&saved.current()&&Date.now()<saved.expires?saved.value:null;
 async function run(work:(signal:AbortSignal)=>Promise<{value:T;message?:string}>){
  if(!user||!tenantId||running.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!ctl.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
  running.current=ctl;setBusy(true);setSaved(null);setMessage('');
  try{const result=await work(ctl.signal);if(current()){setSaved({scope,value:result.value,expires:Date.now()+60_000,current});setMessage(result.message??'');}}
  catch{if(current())setMessage('The exact current request could not be verified. Reload before another action.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 return {shown,busy,message,run};
}
function Details({preview}:{preview:Preview}){
 return <p><strong>{preview.petName}</strong> · {preview.className}<br/>{preview.date} at {preview.time} ({preview.timeZone}) · {preview.duration} minutes</p>;
}
function RequestResult({request,offer}:{request:RequestView;offer?:Offer|null}){
 const rec=request.receipt;
 return <div><p>{!rec?'Pending staff review. No seat, waitlist place, credit or payment is confirmed.':
  rec.decision==='waitlist'?'Staff recorded a waitlist entry. Current stage: '+rec.currentStage+(offer?.state==='accepted'?'. Exact household response below.':'. This is not confirmed enrollment.'):
  'Staff recorded a native class reservation. Current stage: '+rec.currentStage+'. No credit or payment confirmed.'}</p>
  <p>Request receipt: {request.id}</p>{rec&&<p>Review receipt: {rec.id}</p>}</div>;
}
export function PetOwnerClassDesk({tenantId,session,records,ready,reload}:{tenantId:string;session:Row;records:Row[];ready:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth();
 const [available,setAvailable]=useState(false),[petId,setPetId]=useState(''),[recipientId,setRecipientId]=useState(''),[checked,setChecked]=useState(false);
 const pets=records.filter(r=>r.tenantId===tenantId&&r.kind==='pet_profile'&&r.status==='active'&&records.some(h=>h.tenantId===tenantId&&h.id===r.data.householdId&&h.kind==='household'&&h.status==='active'));
 const pet=pets.find(r=>r.id===petId),household=records.find(h=>h.tenantId===tenantId&&h.id===pet?.data.householdId&&h.kind==='household'&&h.status==='active');
 const pair:Pair|null=pet&&household&&uuid(recipientId)&&session.tenantId===tenantId&&session.status==='open'&&(!!session.data.seriesId||!!session.data.timeZone&&!!session.data.startsAtUtc)?
  {householdId:household.id,householdVersion:household.version,petId:pet.id,petVersion:pet.version,classId:session.id,classVersion:session.version,recipientId}:null;
 const selection=JSON.stringify(pair),proof=useScopedProof<ManagerView|null>(tenantId,selection+':'+String(ready));
 const view=proof.shown&&ready?proof.shown:null;
 useEffect(()=>{setAvailable(false);if(!user||!tenantId)return;const c=new AbortController(),current=captureIdentity(user);
  void api(tenantId,'/admin/availability',c.signal).then(v=>{const x=v as {tenantId:string;enabled:boolean};
   if(!c.signal.aborted&&current()&&getActiveTenantId()===tenantId&&x.tenantId===tenantId)setAvailable(x.enabled===true);}).catch(()=>{});
  return ()=>c.abort();},[tenantId,user,captureIdentity]);
 useEffect(()=>setChecked(false),[selection,view?.state,view?.request?.id,view?.request?.state,view?.offer?.offerDigest,view?.offer?.state]);
 if(!available)return null;
 function load(action?:'grant'|'revoke'|'seat'|'waitlist'|'release_offer'){
  if(!pair||!ready)return;if(action&&(!checked||!view))return;
  const q='?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)]));
  const command=action==='grant'&&view?.state==='available'?{action,...pair,membershipId:view.recipient!.membershipId,accessId:view.recipient!.accessId,sourceDigest:view.sourceDigest,confirmed:true}:
    action==='revoke'&&view?.grant?{action,grantId:view.grant.id,classId:view.grant.classId,recipientId:view.grant.recipientId,expectedVersion:view.grant.version,confirmed:true}:
    action==='release_offer'&&view?.state==='granted'&&view.grant&&view.offer?.state==='available'?{action,grantId:view.grant.id,offerDigest:view.offer.offerDigest,confirmed:true}:
    (action==='seat'||action==='waitlist')&&view?.state==='granted'&&view.grant&&view.request?.state==='pending'?
      {action:'review',grantId:view.grant.id,requestId:view.request.id,requestDigest:view.request.digest,decision:action,confirmed:true}:null;
  if(action&&!command)return;setChecked(false);
  void proof.run(async signal=>{
   // A single mutation attempt. If its response is missing, the exact current
   // read verifies the original result; never automatically retry the write.
   if(command)try{await api(tenantId,'/admin',signal,command);}catch{/* exact read below */}
   if(action==='revoke'&&view?.grant){
    const g=view.grant,q='?'+new URLSearchParams({grantId:g.id,classId:g.classId,recipientId:g.recipientId,expectedVersion:String(g.version)});
    const v=await api(tenantId,'/admin/revocation'+q,signal) as {tenantId:string;grantId:string;classId:string;recipientId:string;version:number;state:string};
    if(v.tenantId!==tenantId||v.grantId!==g.id||v.classId!==g.classId||v.recipientId!==g.recipientId||v.version!==g.version+1||v.state!=='revoked')throw Error();
    return {value:null,message:'Exact class request authorization revoked. Existing seat or waitlist and payment records unchanged.'};
   }
   const result=managerView(await api(tenantId,'/admin'+q,signal),pair,tenantId);
   let message:string|undefined;
   if(action==='release_offer')message=result.offer?.state==='released'&&result.offer.offerDigest===view?.offer?.offerDigest?'Exact seat offer released privately. No message or payment sent.':'Offer release could not be confirmed; reload.';
   if(action==='grant')message=result.state==='granted'?'Exact class request authorization is present. No enrollment recorded.':'Grant could not be confirmed.';
   if(action==='seat'||action==='waitlist'){
    const matches=result.request?.id===view?.request?.id&&result.request?.digest===view?.request?.digest&&result.request?.receipt?.decision===action;
    message=matches?'Exact staff review receipt is present. No payment or credit confirmed.':'Review outcome could not be confirmed; inspect the current request before another action.';

   }
   return {value:result,message};
  });
 }
 return <section aria-label="Private owner class request" style={panel}>
  <h4>Private household class enrollment request</h4>
  <p>Release only this published class and one exact eligible pet to a verified household viewer. A request does not hold a seat or charge money.</p>
  <label style={label}>Pet and household<select style={field} value={petId} onChange={e=>setPetId(e.target.value)}><option value="">Choose active pet</option>
   {pets.map(p=><option key={p.id} value={p.id}>{p.title} · {records.find(h=>h.id===p.data.householdId)?.title}</option>)}</select></label>
  <label style={label}>Exact household viewer account ID<input style={field} value={recipientId} onChange={e=>setRecipientId(e.target.value)} maxLength={36}/></label>
  <button style={button} disabled={!pair||!ready||proof.busy} onClick={()=>load()}>Review exact class and household viewer</button>
  {proof.message&&<p role="status">{proof.message}</p>}
  {view&&<div style={{display:'grid',gap:8}}>
   {view.preview&&<Details preview={view.preview}/>}
   {view.recipient&&<p>Verified viewer: {view.recipient.name} ({view.recipient.email})</p>}
   {view.state==='stale'&&<p>Prior authorization is stale; revoke before releasing a new one.</p>}
   {view.request&&<RequestResult request={view.request} offer={view.offer}/>}
   {view.offer&&<OfferDetails offer={view.offer} manager/>}
   {view.request?.receipt&&<button style={button} onClick={reload}>Refresh native class roster</button>}
   {view.grant&&<p>Authorization expires: {view.grant.expiresAt}</p>}
   <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> Confirm exact selected class, pet, viewer and action</label>
   {view.offer?.state==='available'&&<button style={button} disabled={!checked||proof.busy} onClick={()=>load('release_offer')}>Release exact waitlist offer to this household</button>}
   {view.state==='available'&&<button style={button} disabled={!checked||proof.busy} onClick={()=>load('grant')}>Release private class request access</button>}
   {view.grant&&<button style={button} disabled={!checked||proof.busy} onClick={()=>load('revoke')}>Revoke class request access</button>}
   {view.state==='granted'&&view.request?.state==='pending'&&<>
    <button style={button} disabled={!checked||proof.busy} onClick={()=>load('seat')}>Review and reserve native class seat</button>
    <button style={button} disabled={!checked||proof.busy} onClick={()=>load('waitlist')}>Review and add to native waitlist</button>
   </>}
  </div>}
 </section>;
}

type AttendancePair=Pair&{enrollmentId:string;enrollmentVersion:number};
type AttendancePreview=Preview&{outcome:'attended'|'no_show'};
type AttendanceGrant={id:string;version:1;expiresAt:string;enrollmentId:string;recipientId:string};
type AttendanceView=AttendancePair&{tenantId:string;state:'available'|'granted'|'stale';grant:AttendanceGrant|null;
 recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};preview?:AttendancePreview;sourceDigest?:string};
type AttendanceReport={grantId:string;issuedAt:string;expiresAt:string;preview:AttendancePreview};
function isAttendancePreview(v:unknown):v is AttendancePreview{
 if(!v||typeof v!=='object')return false;
 const {outcome,...rest}=v as AttendancePreview;
 return (outcome==='attended'||outcome==='no_show')&&isPreview(rest);
}
function attendanceView(v:unknown,p:AttendancePair,tenantId:string):AttendanceView{
 const r=v as AttendanceView|null;
 if(!r||r.tenantId!==tenantId||!(Object.keys(p) as (keyof AttendancePair)[]).every(k=>r[k]===p[k])||!['available','granted','stale'].includes(r.state))throw Error();
 const g=r.grant,valid=!!g&&uuid(g.id)&&g.version===1&&iso(g.expiresAt)&&g.enrollmentId===p.enrollmentId&&g.recipientId===p.recipientId;
 if(r.state==='stale'){if(!valid)throw Error();return r;}
 if((r.state==='available'?g!==null:!valid)||r.recipient?.userId!==p.recipientId||!uuid(r.recipient.membershipId)||!uuid(r.recipient.accessId)||
  typeof r.recipient.name!=='string'||typeof r.recipient.email!=='string'||!hex(r.sourceDigest)||!isAttendancePreview(r.preview))throw Error();
 return r;
}
function AttendanceDetails({preview}:{preview:AttendancePreview}){
 return <div><Details preview={preview}/><p>Recorded attendance: <strong>{preview.outcome==='attended'?'Attended':'No-show'}</strong>. Class completed. This is not a credential, payment or credit receipt.</p></div>;
}
export function PetAttendanceReleaseDesk({tenantId,session,records,ready}:{tenantId:string;session:Row;records:Row[];ready:boolean}){
 const {user,captureIdentity}=useAuth(),[available,setAvailable]=useState(false),[enrollmentId,setEnrollmentId]=useState(''),
  [recipientId,setRecipientId]=useState(''),[checked,setChecked]=useState(false);
 const candidates=records.filter(e=>e.tenantId===tenantId&&e.kind==='class_enrollment'&&['attended','no_show'].includes(e.status)&&e.data.classId===session.id).flatMap(enrollment=>{
  const pet=records.find(r=>r.tenantId===tenantId&&r.kind==='pet_profile'&&r.status==='active'&&r.id===enrollment.data.petId);
  const house=records.find(r=>r.tenantId===tenantId&&r.kind==='household'&&r.status==='active'&&r.id===pet?.data.householdId);
  return pet&&house?[{enrollment,pet,house}]:[];
 });
 const selected=candidates.find(x=>x.enrollment.id===enrollmentId);
 const p:AttendancePair|null=selected&&uuid(recipientId)&&session.tenantId===tenantId&&session.status==='completed'&&(!!session.data.seriesId||!!session.data.timeZone&&!!session.data.startsAtUtc)?
  {householdId:selected.house.id,householdVersion:selected.house.version,petId:selected.pet.id,petVersion:selected.pet.version,
   classId:session.id,classVersion:session.version,enrollmentId:selected.enrollment.id,enrollmentVersion:selected.enrollment.version,recipientId}:null;
 const selection=JSON.stringify(p),proof=useScopedProof<AttendanceView|null>(tenantId,selection+':'+String(ready)),view=proof.shown&&ready?proof.shown:null;
 useEffect(()=>{setChecked(false);},[selection,ready,user]);
 useEffect(()=>{setAvailable(false);if(!user||!tenantId)return;const c=new AbortController(),current=captureIdentity(user);
  void api(tenantId,'/admin/availability',c.signal).then(v=>{const x=v as {tenantId:string;enabled:boolean};
   if(!c.signal.aborted&&current()&&x.tenantId===tenantId&&x.enabled===true)setAvailable(true);}).catch(()=>{});
  return ()=>c.abort();
 },[tenantId,user,captureIdentity]);
 function load(action?:'grant'|'revoke'){
  if(!p||!ready||!available||proof.busy||action&&!checked)return;
  const q='?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const command=action==='grant'&&view?.state==='available'&&view.recipient&&view.sourceDigest?
   {action,...p,membershipId:view.recipient.membershipId,accessId:view.recipient.accessId,sourceDigest:view.sourceDigest,confirmed:true}:
   action==='revoke'&&view?.grant?{action,grantId:view.grant.id,enrollmentId:view.grant.enrollmentId,recipientId:view.grant.recipientId,
    expectedVersion:view.grant.version,confirmed:true}:null;
  if(action&&!command)return;setChecked(false);
  void proof.run(async signal=>{
   if(command)try{await api(tenantId,'/attendance/admin',signal,command);}catch{/* read exact current receipt */}
   if(action==='revoke'&&view?.grant){
    const g=view.grant,r=await api(tenantId,'/attendance/admin/revocation?'+new URLSearchParams({grantId:g.id,enrollmentId:g.enrollmentId,recipientId:g.recipientId,expectedVersion:String(g.version)}),signal) as
     {tenantId:string;grantId:string;enrollmentId:string;recipientId:string;version:number;state:string};
    if(r.tenantId!==tenantId||r.grantId!==g.id||r.enrollmentId!==g.enrollmentId||r.recipientId!==g.recipientId||r.version!==g.version+1||r.state!=='revoked')throw Error();
    return {value:null,message:'Exact attendance report access revoked. Native attendance unchanged.'};
   }
   const result=attendanceView(await api(tenantId,'/attendance/admin'+q,signal),p,tenantId);
   return {value:result,message:action==='grant'?(result.state==='granted'&&result.sourceDigest===view?.sourceDigest?'Exact attendance report release is present. Nothing sent.':'Release not confirmed. Check current access.'):undefined};
  });
 }
 if(!available||session.status!=='completed'||(!session.data.seriesId&&(!session.data.timeZone||!session.data.startsAtUtc)))return null;
 return <section aria-label="Completed class attendance release" style={panel}>
  <h4>Release completed class attendance</h4><p>Authorize a verified household viewer to see one pet's completed class attendance for seven days. Earlier enrollment request access does not authorize this report.</p>
  <label style={label}>Exact completed reservation<select style={field} value={enrollmentId} disabled={!ready||proof.busy} onChange={e=>{setEnrollmentId(e.target.value);setChecked(false);}}>
   <option value="">Choose attended or no-show reservation</option>{candidates.map(({enrollment,pet,house})=><option key={enrollment.id} value={enrollment.id}>{pet.title} · {house.title} · {enrollment.status==='attended'?'Attended':'No-show'} · {enrollment.id.slice(0,8)}</option>)}</select></label>
  <label style={label}>Verified household viewer account ID<input style={field} value={recipientId} disabled={!ready||proof.busy} maxLength={36} onChange={e=>{setRecipientId(e.target.value);setChecked(false);}}/></label>
  <button style={button} disabled={!p||!ready||proof.busy} onClick={()=>load()}>Review exact completed attendance</button>
  {proof.message&&<p role="status">{proof.message}</p>}
  {view&&<>
   {view.preview&&<AttendanceDetails preview={view.preview}/>}
   {view.recipient&&<p>Verified viewer: {view.recipient.name} ({view.recipient.email})</p>}
   {view.state==='stale'&&<p>Prior release is stale; revoke it before releasing a current result.</p>}
   {view.grant&&<p>Release receipt: {view.grant.id}<br/>Expires: {view.grant.expiresAt}</p>}
   <label><input type="checkbox" checked={checked} disabled={proof.busy||!ready} onChange={e=>setChecked(e.target.checked)}/> Confirm the exact attendance, household viewer and selected access action</label>
   {view.state==='available'&&<button style={button} disabled={!checked||proof.busy||!ready} onClick={()=>load('grant')}>Release exact attendance report</button>}
   {view.grant&&<button style={button} disabled={!checked||proof.busy||!ready} onClick={()=>load('revoke')}>Revoke attendance report access</button>}
  </>}
 </section>;
}
function AttendanceReports({tenantId,activeRole,available}:{tenantId:string;activeRole:string|null|undefined;available:boolean}){
 const {user}=useAuth(),proof=useScopedProof<{tenantId:string;recipientId:string;reports:AttendanceReport[]}>(tenantId,String(activeRole));
 const shown=proof.shown&&activeRole==='viewer'&&proof.shown.recipientId===user?.id?proof.shown.reports.filter(r=>Date.parse(r.expiresAt)>Date.now()):null;
 function load(){
  if(!available||!user||activeRole!=='viewer'||!tenantId)return;
  void proof.run(async signal=>{
   const result=await api(tenantId,'/attendance',signal) as {tenantId:string;recipientId:string;reports:AttendanceReport[]};
   if(!result||result.tenantId!==tenantId||result.recipientId!==user.id||!Array.isArray(result.reports)||result.reports.length>200||
    result.reports.some(r=>!r||Object.keys(r).length!==4||!uuid(r.grantId)||!iso(r.issuedAt)||!iso(r.expiresAt)||!isAttendancePreview(r.preview))||
    new Set(result.reports.map(r=>r.grantId)).size!==result.reports.length)throw Error();
   return {value:result};
  });
 }
 return <section aria-label="My completed class attendance reports" style={panel}>
  <h2>Completed class attendance</h2><p>Only separately released results appear. This is independent of class enrollment request access.</p>
  <button style={button} disabled={!available||activeRole!=='viewer'||!tenantId||proof.busy} onClick={load}>Load my completed class reports</button>
  {proof.message&&<p role="status">{proof.message}</p>}
  {shown?.length===0&&<p>No current completed class reports are available for this account.</p>}
  {shown?.map(r=><article key={r.grantId} aria-label={'Completed class report for '+r.preview.petName} style={panel}>
   <AttendanceDetails preview={r.preview}/><p>Release receipt: {r.grantId}<br/>Released: {r.issuedAt}<br/>Expires: {r.expiresAt}</p>
  </article>)}
 </section>;
}
function OfferDetails({offer,manager=false}:{offer:Offer;manager?:boolean}){
 return <div aria-label="Exact waitlist seat offer" style={{display:'grid',gap:6}}>
  {offer.state==='available'&&manager&&<p>One native seat offer is open. Review the exact household and release before the deadline.</p>}
  {offer.state==='released'&&<p>Exact seat offer released. Acceptance requires the current offer, capacity and eligibility. No payment or credit confirmed.</p>}
  {offer.state==='unavailable'&&<p>This offer is no longer available. Do not submit another response.</p>}
  <p>Offer deadline (UTC): {offer.expiresAt}</p>
  {(offer.state==='accepted'||offer.state==='declined')&&<>
   <p>{offer.state==='accepted'?'Household accepted the seat. Native reservation stage: '+offer.enrollmentStage+'. No payment or credit confirmed.':'Household declined the offer. No seat reserved or payment confirmed.'}</p>
   <p>Response receipt: {offer.receiptId}<br/>Recorded: {offer.recordedAt}</p>
  </>}
 </div>;
}
function OwnerCard({grant,busy,submit,respond}:{grant:Grant;busy:boolean;submit:()=>void;respond:(decision:'accept'|'decline'|'withdraw_queue')=>void}){
 const [confirmed,setConfirmed]=useState(false),[offerConfirmed,setOfferConfirmed]=useState(false);
 const offer=grant.offer;
 useEffect(()=>setOfferConfirmed(false),[offer?.offerId,offer?.offerDigest,offer?.state]);
 return <article aria-label={'Class request for '+grant.preview.petName} style={panel}><Details preview={grant.preview}/>
  <p>Authorization expires: {grant.expiresAt}</p>{grant.request?<RequestResult request={grant.request} offer={offer}/>:<>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Request this class for the exact pet. I understand it is not booked.</label>
   <button style={button} disabled={!confirmed||busy} onClick={submit}>Submit exact class enrollment request</button>
  </>}
  {offer&&<OfferDetails offer={offer}/>}
  {Object.hasOwn(grant,'offer')&&grant.request?.receipt?.decision==='waitlist'&&grant.request.receipt.currentStage==='queued'&&!offer&&<><label><input type="checkbox" checked={offerConfirmed} disabled={busy} onChange={e=>setOfferConfirmed(e.target.checked)}/> Confirm withdrawal of this pet's exact queued waitlist entry.</label><button style={button} disabled={!offerConfirmed||busy} onClick={()=>respond('withdraw_queue')}>Withdraw from waitlist</button></>}

  {offer?.state==='released'&&<>
   <label><input type="checkbox" checked={offerConfirmed} disabled={busy} onChange={e=>setOfferConfirmed(e.target.checked)}/> Confirm response to this exact offer for this pet and class</label>
   <button style={button} disabled={!offerConfirmed||busy||Date.now()>=Date.parse(offer.expiresAt)} onClick={()=>respond('accept')}>Accept exact seat offer</button>
   <button style={button} disabled={!offerConfirmed||busy||Date.now()>=Date.parse(offer.expiresAt)} onClick={()=>respond('decline')}>Decline exact seat offer</button>
  </>}</article>;
}
export default function PetOwnerClassPortal(){
 const {user,loading:authLoading}=useAuth(),{activeTenant,activeRole,loading,tenants,switchTenant}=useTenant(),tenantId=activeTenant?.id??'';
 const proof=useScopedProof<{tenantId:string;recipientId:string;grants:Grant[]}>(tenantId,String(activeRole));
 const shown=proof.shown&&activeRole==='viewer'&&proof.shown.recipientId===user?.id?proof.shown.grants.filter(g=>Date.parse(g.expiresAt)>Date.now()):null;
 function load(grantId?:string,decision?:'accept'|'decline'|'withdraw_queue'){
  const grant=shown?.find(g=>g.grantId===grantId),offer=grant?.offer;
  if(!tenantId||!user||activeRole!=='viewer'||grantId&&!grant||decision==='withdraw_queue'&&(!grant?.request||grant.request.receipt?.decision!=='waitlist'||grant.request.receipt.currentStage!=='queued'||!!offer)||decision&&decision!=='withdraw_queue'&&(!grantId||offer?.state!=='released'||Date.now()>=Date.parse(offer.expiresAt))||!decision&&grant?.request)return;
  void proof.run(async signal=>{
   if(grantId)try{
    if(decision==='withdraw_queue'&&grant?.request)await api(tenantId,'/withdraw-queue',signal,{grantId,requestId:grant.request.id,requestDigest:grant.request.digest,confirmed:true});
    else if(decision&&offer?.state==='released')await api(tenantId,'/offer',signal,{grantId,offerId:offer.offerId,offerDigest:offer.offerDigest,decision,confirmed:true});
    else await api(tenantId,'',signal,{grantId,confirmed:true});
   }catch{/* read exact receipt; no retry */}
   const r=await api(tenantId,'',signal) as {tenantId:string;recipientId:string;grants:Grant[]};
   if(!r||r.tenantId!==tenantId||r.recipientId!==user.id||!Array.isArray(r.grants)||r.grants.length>200||!r.grants.every(validGrant)||
    new Set(r.grants.map(g=>g.grantId)).size!==r.grants.length)throw Error();
   const result=r.grants.find(g=>g.grantId===grantId)?.offer;
   const confirmedOffer=decision&&result?.offerId===offer?.offerId&&result?.offerDigest===offer?.offerDigest&&result?.state===(decision==='accept'?'accepted':'declined');
   return {value:r,message:decision==='withdraw_queue'?(r.grants.some(g=>g.grantId===grantId&&g.request?.receipt?.currentStage==='withdrawn')?'Exact queued waitlist withdrawal recorded; no seat or payment changed.':'Queue withdrawal could not be confirmed. Reopen current authorization.'):decision?(confirmedOffer?'Exact offer response receipt recorded. No credit or payment confirmed.':'Offer response could not be confirmed. Reopen current authorization before retrying.'):grantId?(r.grants.some(g=>g.grantId===grantId&&g.request)?'Exact request receipt recorded. No seat or payment confirmed.':'Submission could not be confirmed. Reopen the current authorization.'):undefined};
  });
 }
 return <main style={{maxWidth:'42rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:16,minWidth:0}}>
  <h1>My pet class requests</h1><p>Only separately released class authorizations appear here. No request automatically reserves a seat, consumes credit or charges you.</p>
  {user&&<label style={label}>Organization<select style={field} value={tenantId} disabled={loading||proof.busy} onChange={e=>void switchTenant(e.target.value)}>
   <option value="">Choose organization</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  <button style={buttonStyles.primary} disabled={authLoading||loading||!user||activeRole!=='viewer'||!tenantId||proof.busy} onClick={()=>load()}>Load my class authorizations</button>
  {proof.message&&<p role="status">{proof.message}</p>}
  {!shown&&<p style={{color:semantic.textMuted}}>Load to check current access. This view clears after one minute, disconnect or organization change.</p>}
  {shown?.length===0&&<p>No current class authorizations are available for this account.</p>}
  {shown?.map(grant=><OwnerCard key={grant.grantId+':'+grant.request?.id} grant={grant} busy={proof.busy} submit={()=>load(grant.grantId)} respond={decision=>load(grant.grantId,decision)}/>)}
  <AttendanceReports tenantId={tenantId} activeRole={activeRole} available={!authLoading&&!loading&&!!user}/><PetHouseholdEntry exclude="class"/><Link href="/app">Return to OperatorOS</Link>
 </main>;
}
