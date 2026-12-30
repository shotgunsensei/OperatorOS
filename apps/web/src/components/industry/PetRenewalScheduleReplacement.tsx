'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/renewal-schedule-replacement';
const panel={...cardStyle,padding:10,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,boxSizing:'border-box'} as const,button={...buttonStyles.secondary,minHeight:44};
type Pin={packageId:string;packageVersion:number;renewalId:string;renewalVersion:number;validFrom:string;validThrough:string;reason:string};
type View=Pin&{tenantId:string;packageLabel:string;petLabel:string;oldStatus:string;oldFrom:string;oldThrough:string;credits:number;successorLabel:string;remaining:number;reserved:number;consumed:number;reviewDigest:string};
type Receipt=Pin&{receiptId:string;commandId:string;reviewDigest:string;newRenewalId:string;oldStatus:string;oldFrom:string;oldThrough:string;credits:number;newVersion:number;currentReplacementStatus:string;currentReplacementVersion:number};
const uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const day=(x:unknown)=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const count=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
const exact=(a:Pin,b:Pin)=>a.packageId===b.packageId&&a.packageVersion===b.packageVersion&&a.renewalId===b.renewalId&&a.renewalVersion===b.renewalVersion&&a.validFrom===b.validFrom&&a.validThrough===b.validThrough&&a.reason===b.reason;
export function PetRenewalScheduleReplacement({pack,row,ready,reload}:{pack:IndustryRecord;row:IndustryRecord;ready:boolean;reload:()=>void}){
 const tenantId=pack.tenantId,{user,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,pack.id,row.id]),latest=useRef(scope);latest.current=scope;
 const [from,setFrom]=useState(String(row.data.validFrom??'')),[through,setThrough]=useState(String(row.data.validThrough??'')),[reason,setReason]=useState('date_entry_correction'),[saved,setSaved]=useState<{v:View;live:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;live:()=>boolean;expires:number}|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),intent=useRef<{v:View;commandId:string}|null>(null);
 const visible=!!user&&getActiveTenantId()===tenantId&&row.tenantId===tenantId,revisable=['draft','paused'].includes(row.status)&&row.data.successorPackageId===undefined;
 const current=visible&&revisable&&saved?.live()&&saved.expires>Date.now()&&saved.v.renewalVersion===row.version&&saved.v.packageVersion===pack.version?saved.v:null,result=visible&&receipt?.live()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;intent.current=null;setSaved(null);setReceipt(null);setBusy(false);setConfirmed(false);setMessage('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const t=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();window.clearInterval(t);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const reset=()=>{setSaved(null);setConfirmed(false);setMessage('');};
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!ready||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setConfirmed(false);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const v=await r.json() as {error?:unknown};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof v.error==='string'&&v.error.length<300?v.error:'Renewal schedule unavailable.');return v;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Renewal schedule unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function preview(e:FormEvent){e.preventDefault();if(!revisable||intent.current||!day(from)||!day(through)||from>through)return;
  const p={packageId:pack.id,packageVersion:pack.version,renewalId:row.id,renewalVersion:row.version,validFrom:from,validThrough:through,reason};
  void run(async(call,live)=>{const v=await call('/preview',p) as View;
   if(!v||v.tenantId!==tenantId||!exact(p,v)||v.oldStatus!==row.status||v.oldFrom!==row.data.validFrom||v.oldThrough!==row.data.validThrough||v.credits!==row.data.credits||v.successorLabel!==row.data.successorLabel||!count(v.remaining)||!count(v.reserved)||!count(v.consumed)||!(/^[a-f0-9]{64}$/.test(v.reviewDigest)))throw Error('The exact original draft or reviewed source balance does not match.');
   if(live())setSaved({v,live,expires:Date.now()+120000});});
 }
 function submit(){if(!current||!confirmed||intent.current)return;intent.current={v:current,commandId:crypto.randomUUID()};void recover(true);}
 async function recover(write=false){const p=intent.current;if(!p)return;const v=p.v,pin={packageId:v.packageId,packageVersion:v.packageVersion,renewalId:v.renewalId,renewalVersion:v.renewalVersion,validFrom:v.validFrom,validThrough:v.validThrough,reason:v.reason};
  await run(async(call,live)=>{if(write){try{await call('',{...pin,reviewDigest:v.reviewDigest,commandId:p.commandId,confirmed:true});}catch{/* Read exact original receipt only. */}}
   const result=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=result.receipt;
   if(result.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact replacement receipt found. Review current renewal again.');}return;}
   if(result.tenantId!==tenantId||!r||!exact(r,pin)||r.commandId!==p.commandId||r.reviewDigest!==v.reviewDigest||!uuid(r.receiptId)||!uuid(r.newRenewalId)||r.oldStatus!==v.oldStatus||r.oldFrom!==v.oldFrom||r.oldThrough!==v.oldThrough||r.credits!==v.credits||r.newVersion!==(v.oldStatus==='paused'?2:1)||!count(r.currentReplacementVersion)||r.currentReplacementVersion<r.newVersion||!['draft','paused','approved','voided'].includes(r.currentReplacementStatus))throw Error('Exact renewal replacement unconfirmed; recover original receipt.');
   if(live()){setReceipt({v:r,live,expires:Date.now()+120000});intent.current=null;setMessage('Original renewal voided; corrected dates saved in new '+v.oldStatus+' proposal. No credits issued or moved.');reload();}
  });
 }
 if(!visible||!revisable&&!result&&!intent.current)return null;
 return <details aria-label="Correct unissued renewal schedule" style={panel}><summary>Correct unissued renewal schedule</summary><p>Void and replace this exact unissued proposal together. The proposed number of credits, service and policy stay unchanged; a paused renewal remains paused. Nothing is issued or billed.</p>
  {revisable&&<form style={panel} onSubmit={preview}><fieldset style={{display:'grid',gap:8,minWidth:0,border:0,padding:0}} disabled={busy||!!intent.current}>
   <label>Corrected renewal start<input required type="date" value={from} style={field} onChange={e=>{setFrom(e.target.value);reset();}}/></label>
   <label>Corrected renewal end<input required type="date" value={through} style={field} onChange={e=>{setThrough(e.target.value);reset();}}/></label>
   <label>Schedule correction reason<select style={field} value={reason} onChange={e=>{setReason(e.target.value);reset();}}><option value="date_entry_correction">Date entry correction</option><option value="customer_schedule_changed">Customer schedule changed</option><option value="operating_schedule_changed">Operating schedule changed</option></select></label>
   <button type="submit" style={button} disabled={!ready}>Review corrected renewal dates</button></fieldset></form>}
  {current&&<section aria-label="Reviewed renewal schedule correction" style={panel}><strong>{current.petLabel} · {current.successorLabel}</strong><p>Original {current.oldFrom} through {current.oldThrough}; corrected {current.validFrom} through {current.validThrough}. {current.credits} proposed credits unchanged, {current.oldStatus} stays {current.oldStatus}.</p><p>Verified original balance: {current.remaining} unallocated, {current.reserved} reserved, {current.consumed} consumed.</p>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm the exact corrected dates and unchanged unissued proposal.</label><button type="button" style={button} disabled={!confirmed||busy||!ready} onClick={submit}>Replace unissued renewal schedule</button></section>}
  {result&&<section aria-label="Recorded renewal schedule replacement" style={panel}><p>Receipt {result.receiptId}; replacement {result.newRenewalId}, current {result.currentReplacementStatus}.</p></section>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original renewal schedule receipt</button>}{message&&<p role="status">{message}</p>}
 </details>;
}
