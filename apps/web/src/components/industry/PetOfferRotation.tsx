'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/offer-rotation';
const panel={...cardStyle,padding:10,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
type Offer={entryId:string;version:number;position:number};type Elapsed=Offer&{deadline:string};
type View={tenantId:string;classId:string;classVersion:number;classLabel:string;classDate:string;expired:(Elapsed&{petLabel:string})[];next:Offer&{petLabel:string};offerMinutes:number;reviewDigest:string};
type Receipt={receiptId:string;commandId:string;classId:string;classVersion:number;reviewDigest:string;expired:Elapsed[];offered:Elapsed&{currentStatus:string;currentVersion:number};recordedAt:string};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const stamp=(x:unknown)=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const pos=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const valid=(x:Offer)=>!!x&&uuid(x.entryId)&&pos(x.version)&&pos(x.position);
const same=(x:Offer,y:Offer)=>x.entryId===y.entryId&&x.version===y.version&&x.position===y.position;
export function PetOfferRotation({tenantId,session,ready,reload}:{tenantId:string;session:IndustryRecord;ready:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth(),scope=JSON.stringify([user?.id,tenantId,session.id,session.version]),latest=useRef(scope);latest.current=scope;
 const [saved,setSaved]=useState<{v:View;live:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;live:()=>boolean;expires:number}|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),intent=useRef<{v:View;commandId:string}|null>(null);
 const visible=!!user&&getActiveTenantId()===tenantId&&session.tenantId===tenantId&&session.status==='open',current=visible&&saved?.live()&&saved.expires>Date.now()?saved.v:null,result=visible&&receipt?.live()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;intent.current=null;setSaved(null);setReceipt(null);setBusy(false);setConfirmed(false);setMessage('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const interval=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();window.clearInterval(interval);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!ready||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setConfirmed(false);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const res=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const x=await res.json() as {error?:unknown};
   if(!res.ok||!live()||!res.headers.get('cache-control')?.includes('no-store'))throw Error(typeof x.error==='string'&&x.error.length<300?x.error:'Exact offer rotation unavailable.');return x;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Exact offer rotation unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function preview(){void run(async(call,live)=>{const v=await call('/preview',{classId:session.id,classVersion:session.version}) as View;
  if(!v||v.tenantId!==tenantId||v.classId!==session.id||v.classVersion!==session.version||!(/^[a-f0-9]{64}$/.test(v.reviewDigest))||v.offerMinutes!==15||typeof v.classLabel!=='string'||v.classDate!==session.data.date||!valid(v.next)||typeof v.next.petLabel!=='string'||
   !Array.isArray(v.expired)||v.expired.length<1||v.expired.length>12||new Set(v.expired.map(x=>x.entryId)).size!==v.expired.length||v.expired.some(x=>!valid(x)||x.entryId===v.next.entryId||!stamp(x.deadline)||typeof x.petLabel!=='string'))throw Error('Exact queue evidence did not match the open class.');
  if(live())setSaved({v,live,expires:Date.now()+120000});});}
 function submit(){if(!current||!confirmed||intent.current)return;intent.current={v:current,commandId:crypto.randomUUID()};void recover(true);}
 async function recover(write=false){const p=intent.current;if(!p)return;
  await run(async(call,live)=>{if(write){try{await call('',{classId:p.v.classId,classVersion:p.v.classVersion,reviewDigest:p.v.reviewDigest,commandId:p.commandId,confirmed:true});}catch{/* Exact receipt only. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact rotation receipt found; review the current queue again.');}return;}
   if(v.tenantId!==tenantId||!r||!uuid(r.receiptId)||r.commandId!==p.commandId||r.classId!==p.v.classId||r.classVersion!==p.v.classVersion||r.reviewDigest!==p.v.reviewDigest||!stamp(r.recordedAt)||
    !Array.isArray(r.expired)||r.expired.length!==p.v.expired.length||r.expired.some((x,i)=>!same(x,p.v.expired[i])||x.deadline!==p.v.expired[i].deadline)||!same(r.offered,p.v.next)||!stamp(r.offered.deadline)||!pos(r.offered.currentVersion)||r.offered.currentVersion<r.offered.version+1)throw Error('Exact offer rotation unconfirmed. Recover the original receipt.');
   if(live()){setReceipt({v:r,live,expires:Date.now()+120000});intent.current=null;setMessage('Recorded '+r.expired.length+' elapsed offer(s) and one new native 15-minute hold. No reservation or notice created.');reload();}
  });
 }
 if(!visible)return null;
 return <details aria-label="Rotate expired offers to next queued pet" style={panel}><summary>Rotate expired offers to next queued pet</summary><p>Review the elapsed offers and the original first queued pet. Confirm to close expired holds and create one native 15-minute offer atomically; no household message or seat reservation is created.</p>
  <button type="button" style={button} disabled={!ready||busy||!!intent.current} onClick={preview}>Review next waitlist offer</button>
  {current&&<section aria-label="Reviewed queue rotation" style={panel}><p>{current.expired.length} elapsed offers:</p>{current.expired.map(x=><p key={x.entryId}>#{x.position} {x.petLabel} · expired {x.deadline}</p>)}<strong>Next offer: #{current.next.position} {current.next.petLabel}</strong>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm these exact expiries and the next queued pet.</label><button type="button" style={button} disabled={!ready||busy||!confirmed} onClick={submit}>Record expiry and offer next seat</button></section>}
  {result&&<section aria-label="Recorded waitlist offer rotation" style={panel}><p>Receipt {result.receiptId}; {result.expired.length} expired.</p><p>Offer #{result.offered.position} expires {result.offered.deadline}; current state {result.offered.currentStatus}.</p></section>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original offer rotation receipt</button>}{message&&<p role="status">{message}</p>}
 </details>;
}
