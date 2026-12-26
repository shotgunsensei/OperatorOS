'use client';
import {useEffect,useRef,useState,useCallback} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const base='/api/modules/hoa-property-management/resident-visit-availability';
const panel={...cardStyle,display:'grid',gap:9,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7,padding:8,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
type Choice='available'|'not_available'|'different_window';
type Disposition='reviewed'|'seek_new_window';
type Window={revision:number;localStart:string;localEnd:string;zone:string};
type Response={id:string;choice:Choice;recordedAt:string};
type Request={id:string;version:number;window:Window;expiresAt:string;purpose:'Maintenance visit availability';response:Response|null;disposition:Disposition|null};
type Management={tenantId:string;jobId:string;recipientId:string;source:{sourceDigest:string;window:Window;unitId:string;unitLabel:string;recipientName:string}|null;
 priorId:string|null;canRelease:boolean;grant:{id:string;version:number;state:'current'|'stale'|'revoked';exactByMe:boolean;revokedByMe:boolean;response:Response|null;review:{id:string;disposition:Disposition;actorId:string;reviewedAt:string}|null}|null};
const labels={available:'Available',not_available:'Not available',different_window:'Need a different window'};
const decisions={reviewed:'Availability reviewed',seek_new_window:'Manager will seek a new proposed window'};
const validWindow=(w:Window)=>!!w&&Number.isSafeInteger(w.revision)&&w.revision>0&&[w.localStart,w.localEnd].every(x=>typeof x==='string'&&/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(x))&&w.localEnd>w.localStart&&typeof w.zone==='string'&&w.zone.length>0&&w.zone.length<=100;
const validResponse=(v:Response|null)=>v===null||!!v&&uuid(v.id)&&Object.hasOwn(labels,v.choice)&&Number.isFinite(Date.parse(v.recordedAt));
const validRequest=(v:Request)=>!!v&&uuid(v.id)&&Number.isSafeInteger(v.version)&&v.version>=1&&v.version<=3&&validWindow(v.window)&&Number.isFinite(Date.parse(v.expiresAt))&&Date.parse(v.expiresAt)>Date.now()&&v.purpose==='Maintenance visit availability'&&validResponse(v.response)&&(v.disposition===null||Object.hasOwn(decisions,v.disposition));
async function api(t:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==t)throw Error();
 const r=await fetch(base+path,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal,headers:{'X-Tenant-Id':t,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==t)throw Error();
 return await r.json();
}
function WindowView({w}:{w:Window}){return <p>Proposed maintenance window: {w.localStart} to {w.localEnd} ({w.zone}). This is not a booking, dispatch or consent to enter.</p>;}
export function PropertyResidentAvailabilityManager({tenantId,jobId}:{tenantId:string;jobId:string}){
 return <Manager key={tenantId+'/'+jobId} tenantId={tenantId} jobId={jobId}/>;
}
function Manager({tenantId,jobId}:{tenantId:string;jobId:string}){
 const {user,captureIdentity}=useAuth();const [enabled,setEnabled]=useState(false),[person,setPerson]=useState(''),[data,setData]=useState<Management|null>(null),[busy,setBusy]=useState(false),[confirm,setConfirm]=useState(false),[decision,setDecision]=useState<Disposition>('reviewed'),[message,setMessage]=useState('');
 const current=useRef<AbortController|null>(null);const clear=useCallback(()=>{current.current?.abort();current.current=null;setData(null);setBusy(false);setConfirm(false);setMessage('');},[]);
 useEffect(()=>{clear();setEnabled(false);if(!user)return;const c=new AbortController(),identity=captureIdentity(user);void api(tenantId,'/admin/availability',c.signal).then(v=>{if(!c.signal.aborted&&identity()&&v.enabled===true)setEnabled(true);}).catch(()=>{});
  const conceal=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)clear();};document.addEventListener('visibilitychange',conceal);window.addEventListener('offline',conceal);window.addEventListener('storage',clear);
  return()=>{c.abort();clear();document.removeEventListener('visibilitychange',conceal);window.removeEventListener('offline',conceal);window.removeEventListener('storage',clear);};
 },[tenantId,user,captureIdentity,clear]);
 async function run(action:'load'|'release'|'review'|'revoke'){
  if(!user||busy||!uuid(person.trim())||!navigator.onLine||document.visibilityState!=='visible')return;
  current.current?.abort();const c=new AbortController(),identity=captureIdentity(user);current.current=c;setBusy(true);setMessage('');
  const ok=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&navigator.onLine&&document.visibilityState==='visible';
  const pair={jobId,recipientId:person.trim()},query='?'+new URLSearchParams(pair);let commandId:string|undefined;
  try{
   if(action!=='load'){
    if(!data||!confirm)throw Error();const g=data.grant;
    const payload=action==='release'&&data.canRelease&&data.source?{...pair,action,grantId:commandId=crypto.randomUUID(),sourceDigest:data.source.sourceDigest,priorId:data.priorId,confirmed:true}:
     action==='review'&&g?.response&&!g.review&&g.state==='current'?{...pair,action,grantId:g.id,expectedVersion:g.version,responseId:g.response.id,reviewId:commandId=crypto.randomUUID(),disposition:decision,confirmed:true}:
     action==='revoke'&&g&&g.state!=='revoked'?{...pair,action,grantId:g.id,expectedVersion:g.version,confirmed:true}:null;
    if(!payload)throw Error();
    try{await api(tenantId,'/admin',c.signal,payload);}catch{/* recover exclusively from readback */}
   }
   const v:Management=await api(tenantId,'/admin'+query,c.signal);if(!ok()||v.tenantId!==tenantId||v.jobId!==jobId||v.recipientId!==pair.recipientId||typeof v.canRelease!=='boolean'||v.source&&!validWindow(v.source.window)||v.grant&&!uuid(v.grant.id))throw Error();
   setData(v);setConfirm(false);
   if(action==='release')setMessage(v.grant?.id===commandId&&v.grant?.exactByMe&&v.grant.state==='current'&&v.source?.sourceDigest===data?.source?.sourceDigest?'Exact availability request released. Nothing was booked or sent.':'Release not confirmed. Recheck before another action.');
   if(action==='review')setMessage(v.grant?.id===data?.grant?.id&&v.grant?.review?.id===commandId&&v.grant?.review?.actorId===user.id&&v.grant?.review?.disposition===decision?'Exact availability response reviewed. No visit was booked.':'Review not confirmed. Recheck before another action.');
   if(action==='revoke')setMessage(v.grant?.id===data?.grant?.id&&v.grant?.revokedByMe&&v.grant?.state==='revoked'?'Exact availability authorization revoked.':'Revocation not confirmed.');
  }catch{if(ok()){setData(null);setConfirm(false);setMessage('Could not verify this exact proposal or resident. Recheck.');}}finally{if(current.current===c){current.current=null;setBusy(false);}}
 }
 if(!enabled)return null;
 return <section aria-label="Resident visit availability release" style={panel}><h3>Request resident availability</h3><p>Share only the current vendor-acknowledged maintenance window with an exact authorized resident. No booking, notice or entry authorization.</p>
  <label>Verified resident account ID<input value={person} style={field} disabled={busy} onChange={e=>{setPerson(e.target.value);clear();}}/></label>
  <button style={button} disabled={busy||!uuid(person.trim())} onClick={()=>void run('load')}>Review exact resident and window</button>
  {data&&<>{data.source?<><p>Verified resident: {data.source.recipientName} ({data.source.unitLabel})</p><WindowView w={data.source.window}/></>:<p>No exact current vendor-acknowledged window for this authorized resident.</p>}
   {data.grant&&<p>Authorization: {data.grant.state}</p>}{data.grant?.response&&<p>Resident response: {labels[data.grant.response.choice]}</p>}{data.grant?.review&&<p>{decisions[data.grant.review.disposition]}</p>}
   {data.canRelease&&<><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I reviewed this exact recipient and window.</label><button style={button} disabled={!confirm||busy} onClick={()=>void run('release')}>Release availability request</button></>}
   {!data.canRelease&&data.grant&&data.grant.state!=='revoked'&&<>{data.grant.state==='current'&&data.grant.response&&!data.grant.review&&<label>Review disposition<select style={field} value={decision} onChange={e=>{setDecision(e.target.value as Disposition);setConfirm(false);}}><option value="reviewed">Availability reviewed</option><option value="seek_new_window">Seek a new proposed window</option></select></label>}
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm exact availability action only.</label>
    {data.grant.state==='current'&&data.grant.response&&!data.grant.review&&<button style={button} disabled={!confirm||busy} onClick={()=>void run('review')}>Record availability review</button>}
    <button style={button} disabled={!confirm||busy} onClick={()=>void run('revoke')}>Revoke availability access</button></>}
  </>}{message&&<p role="status">{message}</p>}</section>;
}
export function PropertyResidentAvailability({tenantId}:{tenantId:string}){
 const {user,captureIdentity}=useAuth();const [requests,setRequests]=useState<Request[]|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [choices,setChoices]=useState<Record<string,Choice>>({});const [checked,setChecked]=useState<Record<string,boolean>>({});
 const current=useRef<AbortController|null>(null);const clear=useCallback(()=>{current.current?.abort();current.current=null;setRequests(null);setBusy(false);setMessage('');setChoices({});setChecked({});},[]);
 const run=useCallback(async(answer?:{request:Request;choice:Choice})=>{
  if(!user||current.current||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!navigator.onLine)return;
  const c=new AbortController(),identity=captureIdentity(user);current.current=c;if(answer)setBusy(true);
  const ok=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&navigator.onLine&&document.visibilityState==='visible';
  let commandId:string|undefined;try{
   if(answer){commandId=crypto.randomUUID();try{await api(tenantId,'/mine',c.signal,{grantId:answer.request.id,expectedVersion:1,responseId:commandId,choice:answer.choice,confirmed:true});}catch{/* read-only exact recovery */}}
   const v=await api(tenantId,'/mine',c.signal);if(!ok()||v.tenantId!==tenantId||v.recipientId!==user.id||!Array.isArray(v.requests)||v.requests.length>20||!v.requests.every(validRequest))throw Error();
   setRequests(v.requests);if(answer){setChecked({});const found=v.requests.find((r:Request)=>r.id===answer.request.id&&r.response?.id===commandId&&r.response?.choice===answer.choice);
    setMessage(found?'Exact availability response received. No visit was booked.':'Response not confirmed. Recheck without resubmitting.');}
  }catch{if(ok())setRequests(null);}finally{if(current.current===c){current.current=null;setBusy(false);}}
 },[tenantId,user,captureIdentity]);
 useEffect(()=>{clear();void run();const change=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)clear();else void run();};const timer=setInterval(()=>void run(),10000);
  document.addEventListener('visibilitychange',change);window.addEventListener('offline',change);window.addEventListener('online',change);window.addEventListener('storage',clear);
  return()=>{clearInterval(timer);clear();document.removeEventListener('visibilitychange',change);window.removeEventListener('offline',change);window.removeEventListener('online',change);window.removeEventListener('storage',clear);};
 },[run,clear]);
 const visible=requests?.filter(r=>Date.parse(r.expiresAt)>Date.now())??[];
 if(!visible.length)return null;
 return <section aria-label="My maintenance availability" style={panel}><h3>Maintenance visit availability</h3>
  <button style={button} onClick={()=>void run()} disabled={busy}>Refresh availability requests</button>
  {visible.map(r=><article key={r.id} style={panel}><WindowView w={r.window}/>{r.response?<><p>Your response: {labels[r.response.choice]}</p>{r.disposition&&<p>{decisions[r.disposition]}</p>}</>:
   <><label>Your availability<select style={field} value={choices[r.id]??'available'} onChange={e=>{setChoices(prior=>({...prior,[r.id]:e.target.value as Choice}));setChecked(prior=>({...prior,[r.id]:false}));}}><option value="available">Available</option><option value="not_available">Not available</option><option value="different_window">Need a different window</option></select></label>
   <label><input type="checkbox" checked={!!checked[r.id]} onChange={e=>setChecked(prior=>({...prior,[r.id]:e.target.checked}))}/> Confirm my availability for this exact window, not entry permission.</label>
   <button style={button} disabled={busy||!checked[r.id]} onClick={()=>void run({request:r,choice:choices[r.id]??'available'})}>Submit availability response</button></>}
  </article>)}{message&&<p role="status">{message}</p>}</section>;
}
