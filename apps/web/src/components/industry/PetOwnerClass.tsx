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
type Grant={grantId:string;expiresAt:string;preview:Preview;request:RequestView|null};
type ManagerView=Pair&{tenantId:string;state:'available'|'granted'|'stale';grant:{id:string;version:number;expiresAt:string;classId:string;recipientId:string}|null;
 recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};preview?:Preview;sourceDigest?:string;request?:RequestView|null};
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
function validGrant(v:unknown):v is Grant{
 const g=v as Grant|null;return !!g&&Object.keys(g).length===4&&uuid(g.grantId)&&iso(g.expiresAt)&&isPreview(g.preview)&&isRequest(g.request);
}
function managerView(v:unknown,p:Pair,tenantId:string):ManagerView{
 const r=v as ManagerView|null;
 if(!r||r.tenantId!==tenantId||!(Object.keys(p) as (keyof Pair)[]).every(k=>r[k]===p[k])||!['available','granted','stale'].includes(r.state))throw Error();
 const g=r.grant,valid=!!g&&uuid(g.id)&&g.version===1&&iso(g.expiresAt)&&g.classId===p.classId&&g.recipientId===p.recipientId;
 if(r.state==='stale'){if(!valid)throw Error();return r;}
 if((r.state==='available'?g!==null:!valid)||r.recipient?.userId!==p.recipientId||!uuid(r.recipient.membershipId)||!uuid(r.recipient.accessId)||
  typeof r.recipient.name!=='string'||typeof r.recipient.email!=='string'||!hex(r.sourceDigest)||!isPreview(r.preview)||!isRequest(r.request,true))throw Error();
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
function RequestResult({request}:{request:RequestView}){
 const rec=request.receipt;
 return <div><p>{!rec?'Pending staff review. No seat, waitlist place, credit or payment is confirmed.':
  rec.decision==='waitlist'?'Staff recorded a waitlist entry. Current stage: '+rec.currentStage+'. This is not confirmed enrollment.':
  'Staff recorded a native class reservation. Current stage: '+rec.currentStage+'. No credit or payment confirmed.'}</p>
  <p>Request receipt: {request.id}</p>{rec&&<p>Review receipt: {rec.id}</p>}</div>;
}
export function PetOwnerClassDesk({tenantId,session,records,ready,reload}:{tenantId:string;session:Row;records:Row[];ready:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth();
 const [available,setAvailable]=useState(false),[petId,setPetId]=useState(''),[recipientId,setRecipientId]=useState(''),[checked,setChecked]=useState(false);
 const pets=records.filter(r=>r.tenantId===tenantId&&r.kind==='pet_profile'&&r.status==='active'&&records.some(h=>h.tenantId===tenantId&&h.id===r.data.householdId&&h.kind==='household'&&h.status==='active'));
 const pet=pets.find(r=>r.id===petId),household=records.find(h=>h.tenantId===tenantId&&h.id===pet?.data.householdId&&h.kind==='household'&&h.status==='active');
 const pair:Pair|null=pet&&household&&uuid(recipientId)&&session.tenantId===tenantId&&session.status==='open'&&!!session.data.seriesId?
  {householdId:household.id,householdVersion:household.version,petId:pet.id,petVersion:pet.version,classId:session.id,classVersion:session.version,recipientId}:null;
 const selection=JSON.stringify(pair),proof=useScopedProof<ManagerView|null>(tenantId,selection+':'+String(ready));
 const view=proof.shown&&ready?proof.shown:null;
 useEffect(()=>{setAvailable(false);if(!user||!tenantId)return;const c=new AbortController(),current=captureIdentity(user);
  void api(tenantId,'/admin/availability',c.signal).then(v=>{const x=v as {tenantId:string;enabled:boolean};
   if(!c.signal.aborted&&current()&&getActiveTenantId()===tenantId&&x.tenantId===tenantId)setAvailable(x.enabled===true);}).catch(()=>{});
  return ()=>c.abort();},[tenantId,user,captureIdentity]);
 useEffect(()=>setChecked(false),[selection,view?.state,view?.request?.id,view?.request?.state]);
 if(!available)return null;
 function load(action?:'grant'|'revoke'|'seat'|'waitlist'){
  if(!pair||!ready)return;if(action&&(!checked||!view))return;
  const q='?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)]));
  const command=action==='grant'&&view?.state==='available'?{action,...pair,membershipId:view.recipient!.membershipId,accessId:view.recipient!.accessId,sourceDigest:view.sourceDigest,confirmed:true}:
    action==='revoke'&&view?.grant?{action,grantId:view.grant.id,classId:view.grant.classId,recipientId:view.grant.recipientId,expectedVersion:view.grant.version,confirmed:true}:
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
   {view.request&&<RequestResult request={view.request}/>}
   {view.request?.receipt&&<button style={button} onClick={reload}>Refresh native class roster</button>}
   {view.grant&&<p>Authorization expires: {view.grant.expiresAt}</p>}
   <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> Confirm exact selected class, pet, viewer and action</label>
   {view.state==='available'&&<button style={button} disabled={!checked||proof.busy} onClick={()=>load('grant')}>Release private class request access</button>}
   {view.grant&&<button style={button} disabled={!checked||proof.busy} onClick={()=>load('revoke')}>Revoke class request access</button>}
   {view.state==='granted'&&view.request?.state==='pending'&&<>
    <button style={button} disabled={!checked||proof.busy} onClick={()=>load('seat')}>Review and reserve native class seat</button>
    <button style={button} disabled={!checked||proof.busy} onClick={()=>load('waitlist')}>Review and add to native waitlist</button>
   </>}
  </div>}
 </section>;
}
function OwnerCard({grant,busy,submit}:{grant:Grant;busy:boolean;submit:()=>void}){
 const [confirmed,setConfirmed]=useState(false);
 return <article aria-label={'Class request for '+grant.preview.petName} style={panel}><Details preview={grant.preview}/>
  <p>Authorization expires: {grant.expiresAt}</p>{grant.request?<RequestResult request={grant.request}/>:<>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Request this class for the exact pet. I understand it is not booked.</label>
   <button style={button} disabled={!confirmed||busy} onClick={submit}>Submit exact class enrollment request</button>
  </>}</article>;
}
export default function PetOwnerClassPortal(){
 const {user,loading:authLoading}=useAuth(),{activeTenant,activeRole,loading,tenants,switchTenant}=useTenant(),tenantId=activeTenant?.id??'';
 const proof=useScopedProof<{tenantId:string;recipientId:string;grants:Grant[]}>(tenantId,String(activeRole));
 const shown=proof.shown&&activeRole==='viewer'&&proof.shown.recipientId===user?.id?proof.shown.grants.filter(g=>Date.parse(g.expiresAt)>Date.now()):null;
 function load(grantId?:string){
  if(!tenantId||!user||activeRole!=='viewer'||grantId&&!shown?.some(g=>g.grantId===grantId&&!g.request))return;
  void proof.run(async signal=>{
   if(grantId)try{await api(tenantId,'',signal,{grantId,confirmed:true});}catch{/* read exact receipt; no retry */}
   const r=await api(tenantId,'',signal) as {tenantId:string;recipientId:string;grants:Grant[]};
   if(!r||r.tenantId!==tenantId||r.recipientId!==user.id||!Array.isArray(r.grants)||r.grants.length>200||!r.grants.every(validGrant)||
    new Set(r.grants.map(g=>g.grantId)).size!==r.grants.length)throw Error();
   return {value:r,message:grantId?(r.grants.some(g=>g.grantId===grantId&&g.request)?'Exact request receipt recorded. No seat or payment confirmed.':'Submission could not be confirmed. Reopen the current authorization.'):undefined};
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
  {shown?.map(grant=><OwnerCard key={grant.grantId+':'+grant.request?.id} grant={grant} busy={proof.busy} submit={()=>load(grant.grantId)}/>)}
  <PetHouseholdEntry exclude="class"/><Link href="/app">Return to OperatorOS</Link>
 </main>;
}
