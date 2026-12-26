'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const root='/api/modules/pet-service-manager/industry-operations/owner-timing';
const panel={...cardStyle,padding:12,display:'grid',gap:9,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const time=(v:unknown)=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
type Doc={petName:string;originalDate:string;originalTime:string;newDate:string;newTime:string;movedAt:string;state:'moved'};
type Released={id:string;expiresAt:string;document:Doc};
type Desk={tenantId:string;staffIntakeId:string;linked:boolean;grantId:string;visitId:string;recipientId:string;recipientName:string;recipientEmail:string;expiresAt:string;
 result:{requestId:string;moveReceiptId:string;proofDigest:string;document:Doc}|null;release:{id:string;recordedAt:string;exactByMe:boolean}|null};
const validDoc=(v:Doc)=>!!v&&Object.keys(v).length===7&&typeof v.petName==='string'&&v.petName.trim().length>0&&v.petName.length<=160&&date(v.originalDate)&&date(v.newDate)&&time(v.originalTime)&&time(v.newTime)&&Number.isFinite(Date.parse(v.movedAt))&&v.state==='moved'&&(v.originalDate!==v.newDate||v.originalTime!==v.newTime);
const validRelease=(v:Released)=>!!v&&Object.keys(v).length===3&&uuid(v.id)&&Number.isFinite(Date.parse(v.expiresAt))&&Date.parse(v.expiresAt)>Date.now()&&validDoc(v.document);
async function api(t:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==t)throw Error();
 const r=await fetch(root+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
   headers:{'X-Tenant-Id':t,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||signal.aborted||getActiveTenantId()!==t||!r.headers.get('cache-control')?.includes('no-store'))throw Error();
 return await r.json();
}
function Move({doc}:{doc:Doc}){return <article style={panel}><h4>{doc.petName}: recorded appointment move</h4>
 <p>Previous booked slot: {doc.originalDate} at {doc.originalTime}</p><p><strong>Recorded current booked slot: {doc.newDate} at {doc.newTime}</strong></p>
 <small>Office moved the existing appointment. This is not a new booking, payment or confirmation of household acceptance. No notice was sent.</small></article>;}
export function PetTimingOutcomeDesk({tenantId,staffIntakeId,receiptKey}:{tenantId:string;staffIntakeId:string;receiptKey:string}){
 const {user,captureIdentity}=useAuth();
 const [data,setData]=useState<Desk|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const current=useRef<AbortController|null>(null);
 const clear=useCallback(()=>{current.current?.abort();current.current=null;setData(null);setChecked(false);setBusy(false);setMessage('');},[]);
 const query='?'+new URLSearchParams({staffIntakeId});
 const load=useCallback(async()=>{
  if(!user||current.current||!navigator.onLine||document.visibilityState!=='visible'||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user);current.current=c;
  try{const v:Desk=await api(tenantId,'/admin/outcome'+query,c.signal);
   if(!c.signal.aborted&&identity()&&v.tenantId===tenantId&&v.staffIntakeId===staffIntakeId&&v.linked===true&&uuid(v.grantId)&&uuid(v.recipientId)&&
     (!v.result||uuid(v.result.moveReceiptId)&&uuid(v.result.requestId)&&digest(v.result.proofDigest)&&validDoc(v.result.document)))setData(v);
   else if(!c.signal.aborted)setData(null);
  }catch{if(!c.signal.aborted)setData(null);}finally{if(current.current===c)current.current=null;}
 },[tenantId,staffIntakeId,query,user,captureIdentity]);
 useEffect(()=>{clear();void load();const hide=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)clear();else void load();};
  document.addEventListener('visibilitychange',hide);window.addEventListener('offline',hide);window.addEventListener('online',hide);window.addEventListener('storage',clear);
  return()=>{clear();document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',hide);window.removeEventListener('online',hide);window.removeEventListener('storage',clear);};
 },[load,clear,receiptKey]);
 async function release(){
  if(!user||!data?.result||data.release||!checked||current.current||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),proof=data.result,commandId=crypto.randomUUID();current.current=c;setBusy(true);setChecked(false);setMessage('');
  const ok=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
  try{
   try{await api(tenantId,'/admin/outcome',c.signal,{staffIntakeId,grantId:data.grantId,requestId:proof.requestId,moveReceiptId:proof.moveReceiptId,proofDigest:proof.proofDigest,commandId,confirmed:true});}catch{/* exact GET only; do not resend */}
   const v:Desk=await api(tenantId,'/admin/outcome'+query,c.signal);
   if(!ok()||v.tenantId!==tenantId||v.staffIntakeId!==staffIntakeId||v.grantId!==data.grantId||v.recipientId!==data.recipientId||v.result?.proofDigest!==proof.proofDigest||!validDoc(v.result.document))throw Error();
   setData(v);setMessage(v.release?.id===commandId&&v.release.exactByMe?'Exact recorded appointment move released. Nothing was sent.':'Release not confirmed. Recheck before acting.');
  }catch{if(ok()){setData(null);setMessage('Could not verify this exact result. Recheck before another action.');}}finally{if(current.current===c){current.current=null;setBusy(false);}}
 }
 if(!data)return null;
 return <section aria-label="Private household timing result release" style={panel}><h4>Household timing result</h4><p>Release only the exact recorded native move to the existing verified household recipient. The original timing authorization expiry and revocation still apply.</p>
  <button type="button" style={button} disabled={busy} onClick={()=>{setChecked(false);void load();}}>Recheck recorded timing outcome</button>
  <p>Verified household recipient: {data.recipientName} ({data.recipientEmail})</p>
  {data.result?<><Move doc={data.result.document}/>{data.release?<p>Exact outcome released. Recipient may reopen while timing authorization and booked slot remain current.</p>:<>
   <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact recorded appointment move and authorize only its safe date and time for this recipient.</label>
   <button type="button" style={buttonStyles.primary} disabled={!checked||busy} onClick={()=>void release()}>Release exact recorded move</button>
  </>}</>:<p>No exact native appointment move has been recorded for this request yet.</p>}{message&&<p role="status">{message}</p>}
 </section>;
}
export function PetTimingOutcomeOwner({tenantId}:{tenantId:string}){
 const {user,captureIdentity}=useAuth();const [rows,setRows]=useState<{values:Released[];current:()=>boolean}|null>(null);
 const current=useRef<AbortController|null>(null);
 const clear=useCallback(()=>{current.current?.abort();current.current=null;setRows(null);},[]);
 const load=useCallback(async()=>{
  if(!user||current.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController(),identity=captureIdentity(user);current.current=c;
  try{const v=await api(tenantId,'/outcomes',c.signal);
   if(!c.signal.aborted&&identity()&&v.tenantId===tenantId&&v.recipientId===user.id&&Array.isArray(v.results)&&v.results.length<=200&&v.results.every(validRelease))setRows({values:v.results,current:identity});
   else if(!c.signal.aborted)setRows(null);
  }catch{if(!c.signal.aborted)setRows(null);}finally{if(current.current===c)current.current=null;}
 },[tenantId,user,captureIdentity]);
 useEffect(()=>{clear();void load();const hide=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)clear();else void load();};const timer=setInterval(()=>void load(),10000);
  document.addEventListener('visibilitychange',hide);window.addEventListener('offline',hide);window.addEventListener('online',hide);window.addEventListener('storage',clear);
  return()=>{clearInterval(timer);clear();document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',hide);window.removeEventListener('online',hide);window.removeEventListener('storage',clear);};
 },[load,clear]);
 const visible=rows?.current()&&getActiveTenantId()===tenantId?rows.values.filter(r=>Date.parse(r.expiresAt)>Date.now()):[];
 if(!visible.length)return null;
 return <section aria-label="My recorded appointment moves" style={panel}><h3>Recorded timing results</h3>
  <button type="button" style={button} onClick={()=>void load()}>Refresh recorded timing results</button>
  {visible.map(r=><Move key={r.id} doc={r.document}/>)}
 </section>;
}
