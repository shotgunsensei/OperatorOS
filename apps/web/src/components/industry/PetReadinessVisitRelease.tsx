'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/readiness-visit-release';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44},field={width:'100%',minHeight:44,boxSizing:'border-box'} as const;
const reasons={hold_unresolved:'Explicit unresolved eligibility hold',documents_expired:'Eligibility record expires before the visit'} as const;
type Reason=keyof typeof reasons;type Pin={visitId:string;visitVersion:number;proof:string;reviewDigest:string};
type Entry=Pin&{pet:string;date:string;time:string;reason:Reason};
type View={tenantId:string;from:string;through:string;entries:Entry[];otherReview:number;checked:number};
type Receipt={receiptId:string;commandId:string;from:string;through:string;recordedAt:string;entries:(Pin&{date:string;time:string;reason:Reason;cancelledVersion:number})[]};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const day=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const hex=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const validPin=(x:Pin)=>!!x&&uuid(x.visitId)&&x.visitVersion===1&&hex(x.proof)&&hex(x.reviewDigest);
const matches=(x:Pin,y:Pin)=>x.visitId===y.visitId&&x.visitVersion===y.visitVersion&&x.proof===y.proof&&x.reviewDigest===y.reviewDigest;
const validFact=(x:{date:string;time:string;reason:Reason},p:{from:string;through:string})=>day(x.date)&&x.date>=p.from&&x.date<=p.through&&/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time)&&Object.hasOwn(reasons,x.reason);
export function PetReadinessVisitRelease({tenantId,ready,defaultDay,reload}:{tenantId:string;ready:boolean;defaultDay:string;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[saved,setSaved]=useState<{v:View;valid:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;valid:()=>boolean;expires:number}|null>(null);
 const [from,setFrom]=useState(defaultDay),[through,setThrough]=useState(defaultDay),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [selected,setSelected]=useState<string[]>([]),[confirm,setConfirm]=useState(false);
 const intent=useRef<{commandId:string;from:string;through:string;selected:Pin[]}|null>(null);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId,current=visible&&saved?.valid()&&saved.expires>Date.now()?saved.v:null,recovered=visible&&receipt?.valid()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setConfirm(false);intent.current=null;};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setConfirm(false);
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.json() as {error?:unknown};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=300?raw.error:'Safety release unavailable. Reopen exact records.');return raw;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Safety release unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function open(event:FormEvent){event.preventDefault();if(!day(from)||!day(through)||from>through||(Date.parse(through)-Date.parse(from))/86400000>29){setMessage('Choose 1-30 service dates.');return;}
  const p={from,through};void run(async(call,live)=>{const v=await call('?'+new URLSearchParams(p)) as View;
   if(!v||v.tenantId!==tenantId||v.from!==p.from||v.through!==p.through||!Array.isArray(v.entries)||v.entries.length>80||new Set(v.entries.map(r=>r.visitId)).size!==v.entries.length||
    !Number.isSafeInteger(v.checked)||v.checked<0||v.checked>80||!Number.isSafeInteger(v.otherReview)||v.otherReview<0||v.entries.length+v.otherReview>v.checked||
    v.entries.some(r=>!validPin(r)||!validFact(r,p)||typeof r.pet!=='string'||!r.pet.trim()))throw Error('The safety review did not match the exact selected dates.');
   if(live())setSaved({v,valid:live,expires:Date.now()+120000});});
 }
 function submit(){
  if(!current||!confirm||!selected.length||selected.length>12||intent.current)return;
  const chosen=current.entries.filter(r=>selected.includes(r.visitId)).map(r=>({visitId:r.visitId,visitVersion:r.visitVersion,proof:r.proof,reviewDigest:r.reviewDigest}));
  if(chosen.length!==selected.length)return;
  intent.current={commandId:crypto.randomUUID(),from:current.from,through:current.through,selected:chosen};void recover(true);
 }
 async function recover(write=false){
  const p=intent.current;if(!p)return;
  await run(async(call,live)=>{if(write){try{await call('',{...p,confirmed:true});}catch{/* Exact receipt read only. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact release receipt found. Reopen current records before selecting another batch.');}return;}
   if(v.tenantId!==tenantId||!r||!uuid(r.receiptId)||r.commandId!==p.commandId||r.from!==p.from||r.through!==p.through||!Number.isFinite(Date.parse(r.recordedAt))||
    !Array.isArray(r.entries)||r.entries.length!==p.selected.length||r.entries.some((x,i)=>!matches(x,p.selected[i])||!validFact(x,p)||x.cancelledVersion!==x.visitVersion+1))throw Error('Exact release not confirmed; recover the original receipt.');
   if(live()){setReceipt({v:r,valid:live,expires:Date.now()+120000});intent.current=null;setMessage(r.entries.length+' exact safety-blocked appointments cancelled. No credits, customer notices, other visits or clearance records changed.');reload();}
  });
 }
 if(!visible)return null;
 return <details aria-label="Release safety-blocked standalone visits" style={panel}><summary>Release safety-blocked standalone visits</summary>
  <p>Review explicit unresolved holds or expired clearance for ordinary untouched appointments far enough in the future. Cancel only explicitly selected standalone uncredited visits. Linked requests, package credits, recurring series and near-term appointments require their own workflow.</p>
  <form aria-label="Safety release date range" onSubmit={open} style={panel}>
   <label>First service date<input type="date" style={field} required value={from} onChange={e=>{setFrom(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <label>Last service date<input type="date" style={field} required min={from} value={through} onChange={e=>{setThrough(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <button type="submit" style={button} disabled={!ready||busy||!!intent.current}>Review exact blocked visits</button></form>
  {current&&<><p>{current.checked} booked visits scanned. {current.entries.length} eligible explicit safety blocks; {current.otherReview} require separate review.</p>
   {current.entries.length>0&&<div role="group" aria-label="Selected safety-blocked visits" style={panel}>
    <button type="button" style={button} onClick={()=>{setSelected(current.entries.slice(0,12).map(r=>r.visitId));setConfirm(false);}}>Select first 12 eligible blocked visits</button>
    <button type="button" style={button} onClick={()=>{setSelected([]);setConfirm(false);}}>Clear selection</button><p>{selected.length} selected. All must still have exact unresolved current safety evidence.</p>
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I confirm cancellation of these exact uncredited booked visits. No replacement will be booked or customer contacted.</label>
    <button type="button" style={button} disabled={!ready||busy||!confirm||!selected.length||!!intent.current} onClick={submit}>Cancel selected safety-blocked visits</button></div>}
   {current.entries.map(r=><article key={r.visitId} aria-label={'Blocked visit '+r.pet} style={panel}><strong>{r.pet} | {r.date} {r.time} local</strong><p>{reasons[r.reason]}</p>
    <label><input type="checkbox" checked={selected.includes(r.visitId)} disabled={selected.length>=12&&!selected.includes(r.visitId)} onChange={()=>{setSelected(old=>old.includes(r.visitId)?old.filter(x=>x!==r.visitId):[...old,r.visitId]);setConfirm(false);}}/> Include this exact appointment</label></article>)}
  </>}
  {recovered&&<section role="region" aria-label="Recorded safety release batch" style={panel}><p>Receipt {recovered.receiptId}; {recovered.entries.length} cancelled.</p>{recovered.entries.map(r=><p key={r.visitId}>{r.date} {r.time} local: {reasons[r.reason]} | Visit ending {r.visitId.slice(-8)}</p>)}</section>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original safety release receipt</button>}
  {message&&<p role="status">{message}</p>}
 </details>;
}
