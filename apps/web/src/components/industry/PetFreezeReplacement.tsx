'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/freeze-replacement';
const box={...cardStyle,padding:10,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:8} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Pin={packageId:string;packageVersion:number;freezeId:string;freezeVersion:number;from:string;through:string;reason:string};
type Preview=Pin&{tenantId:string;oldFrom:string;oldThrough:string;oldReason:string;validFrom:string;validThrough:string;reviewDigest:string};
type Receipt=Pin&{receiptId:string;oldFrom:string;oldThrough:string;oldReason:string;reviewDigest:string;newFreezeId:string;newFreezeVersion:number;currentReplacementStatus:string;currentReplacementVersion:number;recordedAt:string};
function samePin(pin:Pin,b:Pin){return (Object.keys(pin) as Array<keyof Pin>).every(k=>pin[k]===b[k]);}
export function PetFreezeReplacement({tenantId,pack,freeze,ready,reload}:{tenantId:string;pack:IndustryRecord;freeze:IndustryRecord;ready:boolean;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth();
 const [from,setFrom]=useState(''),[through,setThrough]=useState(''),[reason,setReason]=useState('client_pause'),[plan,setPlan]=useState<Preview|null>(null),
  [confirmed,setConfirmed]=useState(false),[receipt,setReceipt]=useState<Receipt|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const running=useRef<AbortController|null>(null);
 const scope=JSON.stringify([tenantId,user?.id,pack.id,pack.version,freeze.id,freeze.version]),latest=useRef(scope);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const reset=()=>{setPlan(null);setConfirmed(false);setReceipt(null);setMessage('');};
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setBusy(false);setPlan(null);setConfirmed(false);setReceipt(null);setMessage('');setFrom('');setThrough('');}
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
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
   const value=await r.json() as {error?:unknown};
   if(!current()||!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof value.error==='string'?value.error:'Exact replacement unavailable.');
   return value;
  };
  try{await work(call,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'Exact replacement unavailable.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 function verify(raw:unknown,exact?:Preview){
  const p=raw as {tenantId:string;receipt:Receipt|null},r=p?.receipt;
  if(p.tenantId!==tenantId||!r||r.packageId!==pack.id||r.packageVersion!==pack.version||r.freezeId!==freeze.id||
    !uuid(r.newFreezeId)||!uuid(r.receiptId)||!hex(r.reviewDigest)||!date(r.from)||!date(r.through)||r.from>r.through||
    !['client_pause','operating_pause'].includes(r.reason)||r.oldFrom!==freeze.data.from||r.oldThrough!==freeze.data.through||r.oldReason!==freeze.data.reason||
    r.newFreezeVersion!==2||!['active','thawed'].includes(r.currentReplacementStatus)||!Number.isFinite(Date.parse(r.recordedAt))||
    exact&&(!samePin({packageId:exact.packageId,packageVersion:exact.packageVersion,freezeId:exact.freezeId,freezeVersion:exact.freezeVersion,from:exact.from,through:exact.through,reason:exact.reason},r)||r.reviewDigest!==exact.reviewDigest))throw Error('Exact replacement receipt was not verified.');
  return r;
 }
 function preview(){
  if(!ready||freeze.status!=='active'||!date(from)||!date(through)||from>through)return;
  const pin:Pin={packageId:pack.id,packageVersion:pack.version,freezeId:freeze.id,freezeVersion:freeze.version,from,through,reason};
  reset();void run(async(call,current)=>{
   const v=await call('/preview',pin) as Preview;
   if(v?.tenantId!==tenantId||!samePin(pin,v)||v.oldFrom!==freeze.data.from||v.oldThrough!==freeze.data.through||v.oldReason!==freeze.data.reason||
    v.validFrom!==pack.data.validFrom||v.validThrough!==pack.data.validThrough||!hex(v.reviewDigest))throw Error('Review did not match the exact freeze and proposed dates.');
   if(current()){setPlan(v);setMessage('Current schedule checked. Confirm this exact replacement.');}
  });
 }
 function commit(){
  if(!ready||!confirmed||!plan)return;const exact=plan;setPlan(null);setConfirmed(false);
  void run(async(call,current)=>{
   const pin:Pin={packageId:exact.packageId,packageVersion:exact.packageVersion,freezeId:exact.freezeId,freezeVersion:exact.freezeVersion,from:exact.from,through:exact.through,reason:exact.reason};
   let r:Receipt;
   try{r=verify(await call('/commit',{...pin,reviewDigest:exact.reviewDigest,confirmed:true}),exact);}
   catch{if(!current())return;r=verify(await call('/receipt?freezeId='+freeze.id),exact);}
   if(current()){setReceipt(r);setMessage('Exact future freeze replaced. Original package credits, expiry and all visits preserved.');}
  });
 }
 if(!visible||!pack.data.serviceType||!['active','thawed'].includes(freeze.status))return null;
 return <details aria-label="Exact future freeze replacement" style={box}><summary>Replace future freeze dates</summary>
  <p>Replace one not-yet-started pause atomically. Existing package terms, bookings and credits stay intact. Both windows must be definitely future and inside the original package expiry.</p>
  {freeze.status==='active'&&!receipt&&<>
   <label>Replacement from<input type="date" value={from} min={String(pack.data.validFrom)} max={String(pack.data.validThrough)} disabled={busy} style={field}
    onChange={e=>{setFrom(e.target.value);reset();}}/></label>
   <label>Replacement through<input type="date" value={through} min={from||String(pack.data.validFrom)} max={String(pack.data.validThrough)} disabled={busy} style={field}
    onChange={e=>{setThrough(e.target.value);reset();}}/></label>
   <label>Replacement reason<select value={reason} disabled={busy} style={field} onChange={e=>{setReason(e.target.value);reset();}}>
    <option value="client_pause">Customer requested pause</option><option value="operating_pause">Business scheduling pause</option></select></label>
   <button type="button" style={button} disabled={!ready||busy||!date(from)||!date(through)||from>through} onClick={preview}>Review exact replacement dates</button>
  </>}
  {plan&&<section style={box} aria-label="Reviewed freeze replacement"><p>Current: {plan.oldFrom} through {plan.oldThrough}</p><p>Replacement: {plan.from} through {plan.through}</p>
   <p>Original service dates: {plan.validFrom} through {plan.validThrough}</p>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Replace only this future freeze; no credit, expiry or booking changes.</label>
   <button type="button" style={buttonStyles.primary} disabled={!ready||busy||!confirmed} onClick={commit}>Apply reviewed freeze replacement</button>
  </section>}
  <button type="button" style={button} disabled={busy} onClick={()=>{reset();void run(async(call,current)=>{const v=await call('/receipt?freezeId='+freeze.id) as {receipt:Receipt|null};
   if(!v.receipt){if(current())setMessage('No replacement receipt recorded for this freeze.');return;}
   const r=verify(v);if(current()){setReceipt(r);setMessage('Exact historical replacement receipt reopened.');}});}}>Reopen replacement receipt</button>
  {message&&<p role="status">{message}</p>}
  {receipt&&<section style={box} aria-label="Recorded freeze replacement"><strong>Replacement recorded</strong><p>{receipt.oldFrom} through {receipt.oldThrough} replaced by {receipt.from} through {receipt.through}.</p>
   <p>Receipt: <code>{receipt.receiptId}</code></p><p>Replacement freeze: <code>{receipt.newFreezeId}</code> | Current {receipt.currentReplacementStatus}</p>
   <button type="button" style={button} disabled={busy} onClick={reload}>Refresh package and freeze records</button>
  </section>}
 </details>;
}
