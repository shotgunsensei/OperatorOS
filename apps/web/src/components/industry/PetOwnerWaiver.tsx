'use client';

import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
import PetHouseholdEntry from './PetHouseholdEntry';
import {PetWaiverAgreement} from './PetWaiverAgreement';

const endpoint='/api/modules/pet-service-manager/industry-operations/owner-waiver';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
type Preview={edition:number;service:string;pets:string[];terms:string};
type Receipt={id:string;recordedAt:string};
type OwnerGrant={grantId:string;sourceDigest:string;expiresAt:string;preview:Preview;receipt:Receipt|null};
type Pair={householdId:string;householdVersion:number;intakeId:string;intakeVersion:number;waiverId:string;waiverVersion:number;recipientId:string};
type ManagerView=Pair&{tenantId:string;state:'available'|'released'|'expired'|'revoked'|'stale';canRelease:boolean;
 grant:{id:string;version:number;expiresAt:string;sourceDigest:string;receipt:Receipt|null}|null;
 recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};sourceDigest?:string;preview?:Preview;priorGrantId?:string|null};
const panel={...cardStyle,padding:12,display:'grid',gap:9,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7,padding:8,boxSizing:'border-box'} as const;
const secondary={...buttonStyles.secondary,minHeight:44};
function preview(v:unknown):v is Preview{
 const x=v as Preview|null;
 return !!x&&Object.keys(x).length===4&&Number.isSafeInteger(x.edition)&&x.edition>=1&&['Private training','Group classes','In-home visits'].includes(x.service)&&
 Array.isArray(x.pets)&&x.pets.length>=1&&x.pets.length<=12&&x.pets.every(n=>text(n,160))&&text(x.terms,6000);
}
function receipt(v:unknown):v is Receipt|null{
 if(v===null)return true;const r=v as Receipt|null;return !!r&&Object.keys(r).length===2&&uuid(r.id)&&iso(r.recordedAt);
}
function ownerGrant(v:unknown):v is OwnerGrant{
 const x=v as OwnerGrant|null;return !!x&&Object.keys(x).length===5&&uuid(x.grantId)&&digest(x.sourceDigest)&&iso(x.expiresAt)&&preview(x.preview)&&receipt(x.receipt);
}
function samePair(p:Pair,v:ManagerView){return (Object.keys(p) as Array<keyof Pair>).every(k=>v?.[k]===p[k]);}
function validManager(v:unknown,p:Pair,tenant:string):ManagerView|null{
 const x=v as ManagerView|null;
 if(!x||x.tenantId!==tenant||!samePair(p,x)||!['available','released','expired','revoked','stale'].includes(x.state)||typeof x.canRelease!=='boolean')return null;
 const g=x.grant;
 if(g!==null&&(!g||!uuid(g.id)||![1,2].includes(g.version)||!iso(g.expiresAt)||!digest(g.sourceDigest)||!receipt(g.receipt)))return null;
 if(x.state==='stale')return g&&!x.canRelease?x:null;
 if(x.state==='released'&&(!g||g.version!==1||x.canRelease)||x.state!=='released'&&!x.canRelease)return null;
 return x.recipient?.userId===p.recipientId&&uuid(x.recipient.membershipId)&&uuid(x.recipient.accessId)&&text(x.recipient.name,200)&&text(x.recipient.email,320)&&
  digest(x.sourceDigest)&&preview(x.preview)&&(x.priorGrantId===null||uuid(x.priorGrantId))?x:null;
}
async function api(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(getActiveTenantId()!==tenant||signal.aborted)throw Error();
 const res=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||signal.aborted||getActiveTenantId()!==tenant||!res.headers.get('cache-control')?.includes('no-store'))throw Error();
 const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenant)throw Error();return data;
}
function Terms({value}:{value:Preview}){
 return <><strong>Waiver edition {value.edition} · {value.service}</strong>
  <p style={{margin:0}}>Pets: {value.pets.join(', ')}</p>
  <div style={{...panel,whiteSpace:'pre-wrap'}}>{value.terms}</div>
  <p style={{margin:0}}>This records that an authenticated household account read this exact edition. It is not a legal electronic signature, acceptance of liability, booking clearance or payment.</p></>;
}
export function PetWaiverRelease({household,intake,waiver,ready}:{
 household:IndustryRecord;intake:IndustryRecord;waiver:IndustryRecord;ready:boolean;
}){
 const tenant=intake.tenantId,{user,captureIdentity}=useAuth();
 const [enabled,setEnabled]=useState(false),[recipient,setRecipient]=useState(''),[review,setReview]=useState<ManagerView|null>(null);
 const [busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const pair:Pair|null=uuid(recipient.trim())?{householdId:household.id,householdVersion:household.version,intakeId:intake.id,intakeVersion:intake.version,
  waiverId:waiver.id,waiverVersion:waiver.version,recipientId:recipient.trim()}:null;
 const scope=JSON.stringify([tenant,user?.id,pair,ready]);const latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  setEnabled(false);if(!user||!ready||getActiveTenantId()!==tenant)return;
  const ctl=new AbortController(),current=captureIdentity(user);
  void api(tenant,'/admin/availability',ctl.signal).then(v=>{if(current()&&!ctl.signal.aborted&&v.tenantId===tenant&&v.enabled===true)setEnabled(true);}).catch(()=>{});
  return ()=>ctl.abort();
 },[tenant,user,ready,captureIdentity]);
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setReview(null);setConfirmed(false);setBusy(false);setMessage('');}
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);
   running.current?.abort();running.current=null;};
 },[scope,user]);
 const v=pair&&review&&samePair(pair,review)?review:null;
 async function run(action:'review'|'release'|'revoke'){
  if(!enabled||!ready||!pair||!user||running.current||getActiveTenantId()!==tenant)return;
  if(action==='release'&&(!confirmed||!v?.canRelease||!v.recipient||!v.sourceDigest))return;
  if(action==='revoke'&&(!confirmed||!v?.grant||v.grant.version!==1))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctl;
  setBusy(true);setMessage('');setReview(null);setConfirmed(false);
  const current=()=>identity()&&!ctl.signal.aborted&&latest.current===original&&getActiveTenantId()===tenant;
  const query='?'+new URLSearchParams(Object.entries(pair).map(([k,val])=>[k,String(val)]));
  try{
   if(action==='release')try{await api(tenant,'/admin',ctl.signal,{...pair,action,membershipId:v!.recipient!.membershipId,accessId:v!.recipient!.accessId,
    sourceDigest:v!.sourceDigest,priorGrantId:v!.priorGrantId,confirmed:true});}catch{/* exact read below, no automatic retry */}
   if(action==='revoke')try{await api(tenant,'/admin',ctl.signal,{action,grantId:v!.grant!.id,intakeId:pair.intakeId,recipientId:pair.recipientId,
    expectedVersion:v!.grant!.version,confirmed:true});}catch{/* exact read below */}
   const result=validManager(await api(tenant,'/admin'+query,ctl.signal),pair,tenant);
   if(!current())return;if(!result)throw Error();
   setReview(result);
   if(action==='release')setMessage(result.state==='released'&&result.grant?.sourceDigest===v?.sourceDigest?'Exact waiver reading authorization released. Nothing was sent.':'Release not confirmed. Recheck before another action.');
   else if(action==='revoke')setMessage(result.grant?.id===v?.grant?.id&&result.grant?.version===2?'Exact waiver reading access revoked.':'Revocation not confirmed. Recheck before another action.');
   else if(result.state==='stale')setMessage('The prior authorization is stale. No current waiver terms are available from it.');
  }catch{if(current())setMessage('This exact waiver and recipient could not be verified. No action confirmed.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 if(!enabled)return null;
 return <section aria-label="Private household waiver reading authorization" style={panel}>
  <h4 style={{margin:0}}>Household waiver reading</h4>
  <p>Give one existing verified household member access to read the exact pending intake edition for seven days. This does not create an account, send a message, sign a waiver or clear intake.</p>
  <label>Existing household account user ID<input style={field} value={recipient} maxLength={36} autoComplete="off" disabled={busy||!ready}
   onChange={e=>{setRecipient(e.target.value);setReview(null);setConfirmed(false);}}/></label>
  <button type="button" style={secondary} disabled={busy||!ready||!pair} onClick={()=>void run('review')}>Check recipient and waiver edition</button>
  {v&&<>
   {v.recipient&&v.preview&&<><p>Recipient: {v.recipient.name} · {v.recipient.email}</p><Terms value={v.preview}/></>}
   {v.grant&&<p>Reading authorization: {v.state} · Expires {v.grant.expiresAt}</p>}
   {v.state==='released'&&v.grant&&<PetWaiverAgreement key={v.grant.id+v.grant.sourceDigest} tenantId={tenant} grantId={v.grant.id} sourceDigest={v.grant.sourceDigest} manager/>}
   {v.grant?.receipt&&<p>Authenticated household account read this exact edition on {v.grant.receipt.recordedAt}. Receipt {v.grant.receipt.id}. Intake status remains separate.</p>}
   {v.canRelease&&<><label><input type="checkbox" checked={confirmed} disabled={busy||!ready} onChange={e=>setConfirmed(e.target.checked)}/>
    I verified this account belongs to this exact household and approve sharing only these terms and pets.</label>
    <button type="button" style={buttonStyles.primary} disabled={!confirmed||busy||!ready} onClick={()=>void run('release')}>Release exact waiver reading</button></>}
   {!v.canRelease&&v.grant?.version===1&&<><label><input type="checkbox" checked={confirmed} disabled={busy||!ready} onChange={e=>setConfirmed(e.target.checked)}/>
    I confirm withdrawing this exact reading authorization.</label>
    <button type="button" style={secondary} disabled={!confirmed||busy||!ready} onClick={()=>void run('revoke')}>Revoke exact waiver reading</button></>}
  </>}
  {message&&<p role="status">{message}</p>}
 </section>;
}

export default function PetOwnerWaiver(){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading,tenants,switchTenant}=useTenant();
 const tenant=activeTenant?.id??'';
 const [saved,setSaved]=useState<{grants:OwnerGrant[];current:()=>boolean;expires:number}|null>(null);
 const [checked,setChecked]=useState<string|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const running=useRef<AbortController|null>(null);
 const scope=JSON.stringify([tenant,user?.id,activeRole]);const latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setSaved(null);setChecked(null);setBusy(false);setMessage('');}
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.expires?old:null),1000);
  return ()=>{window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);
   running.current?.abort();running.current=null;};
 },[scope,user]);
 const shown=saved&&saved.current()&&Date.now()<saved.expires&&activeRole==='viewer'&&getActiveTenantId()===tenant?
  saved.grants.filter(g=>Date.parse(g.expiresAt)>Date.now()):null;
 async function load(row?:OwnerGrant){
  if(!user||!tenant||activeRole!=='viewer'||running.current||getActiveTenantId()!==tenant)return;
  if(row&&(checked!==row.grantId||row.receipt||!shown?.some(x=>x.grantId===row.grantId&&x.sourceDigest===row.sourceDigest)))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctl;
  setBusy(true);setSaved(null);setChecked(null);setMessage('');
  const current=()=>identity()&&!ctl.signal.aborted&&latest.current===original&&getActiveTenantId()===tenant;
  try{
   if(row)try{await api(tenant,'/acknowledge',ctl.signal,{grantId:row.grantId,sourceDigest:row.sourceDigest,confirmed:true});}catch{/* exact read only */}
   const r=await api(tenant,'',ctl.signal);
   if(!r||r.tenantId!==tenant||r.recipientId!==user.id||!Array.isArray(r.grants)||r.grants.length>200||
    !r.grants.every(ownerGrant)||new Set(r.grants.map((x:OwnerGrant)=>x.grantId)).size!==r.grants.length)throw Error();
   if(!current())return;
   setSaved({grants:r.grants,current,expires:Date.now()+60_000});
   if(row)setMessage(r.grants.some((x:OwnerGrant)=>x.grantId===row.grantId&&x.sourceDigest===row.sourceDigest&&x.receipt)?
    'Exact waiver reading acknowledgment recorded. Intake is not cleared.':'Acknowledgment not confirmed. Recheck the exact reading before trying again.');
  }catch{if(current())setMessage('No current waiver reading authorization could be verified. Check the selected organization or ask the business to review access.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 return <main style={{maxWidth:'42rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:14,minWidth:0}}>
  <h1 style={{margin:0}}>My household waiver readings</h1>
  <p>Only terms explicitly shared to your verified household account appear here. Reading acknowledgment is not a legal electronic signature or approval of intake.</p>
  {user&&<label>Organization<select style={field} value={tenant} disabled={loading||busy} onChange={e=>{setSaved(null);setChecked(null);void switchTenant(e.target.value);}}>
   <option value="">Choose organization</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  <button type="button" style={buttonStyles.primary} disabled={loading||authLoading||!user||activeRole!=='viewer'||!tenant||busy} onClick={()=>void load()}>Load my waiver readings</button>
  {message&&<p role="status">{message}</p>}
  {!shown&&<p style={{color:semantic.textMuted}}>Check current access. Readings clear after one minute, disconnect or organization change.</p>}
  {shown?.length===0&&<p>No current waiver readings are available for this account.</p>}
  {shown?.map(row=><article key={row.grantId} aria-label={'Waiver reading for '+row.preview.pets.join(', ')} style={panel}>
   <Terms value={row.preview}/><p>Authorization expires: {row.expiresAt}</p>
   {row.receipt?<p>Reading acknowledgment recorded on {row.receipt.recordedAt}. Receipt {row.receipt.id}.</p>:<>
    <label><input type="checkbox" disabled={busy} checked={checked===row.grantId} onChange={e=>setChecked(e.target.checked?row.grantId:null)}/>
     I read these exact terms for these pets using my signed household account.</label>
    <button type="button" style={secondary} disabled={busy||checked!==row.grantId} onClick={()=>void load(row)}>Acknowledge reading</button></>}
   <PetWaiverAgreement key={row.grantId+row.sourceDigest} tenantId={tenant} grantId={row.grantId} sourceDigest={row.sourceDigest} manager={false}/>
  </article>)}
  <PetHouseholdEntry exclude="waiver"/><Link href="/app">Return to OperatorOS</Link>
 </main>;
}
