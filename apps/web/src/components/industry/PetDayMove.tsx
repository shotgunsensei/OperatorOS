'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/day-move';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44},field={width:'100%',minHeight:44,boxSizing:'border-box'} as const;
type Dates={from:string;to:string;timeZone:string;minutes?:number;packageId?:string;packageVersion?:number};type Pin={visitId:string;visitVersion:number;reviewDigest:string};
type Entry=Pin&{pet:string;worker:string;room:string|null;sourceDate:string;targetDate:string;startTime:string;targetStartTime?:string;duration:number;turnaround:number;sourceUtc:string;targetUtc:string};
type Balance={issued:number;unallocated:number;reserved:number;consumed:number;released:number};
type View=Dates&{tenantId:string;entries:Entry[];excluded:number;packageBalance?:Balance};
type Receipt=Dates&{packageBalance?:Balance;receiptId:string;commandId:string;recordedAt:string;entries:(Pin&{date:string;startTime:string;originalStartTime?:string;currentStartTime?:string;duration:number;movedVersion:number;currentDate:string;currentStatus:string;currentVersion:number})[]};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const day=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const validPin=(x:Pin)=>!!x&&uuid(x.visitId)&&x.visitVersion===1&&/^[a-f0-9]{64}$/.test(x.reviewDigest);
const matches=(x:Pin,y:Pin)=>x.visitId===y.visitId&&x.visitVersion===y.visitVersion&&x.reviewDigest===y.reviewDigest;
const clock=(x:string)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(x);
const shift=(t:string,n:number)=>{const [h,m]=t.split(':').map(Number),v=h*60+m+n;return v>=0&&v<1440?String(Math.floor(v/60)).padStart(2,'0')+':'+String(v%60).padStart(2,'0'):null;};
const int=(x:unknown,min:number,max:number)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max;
const balanceValid=(x:Balance|undefined)=>!!x&&Object.keys(x).length===5&&int(x.issued,1,1000)&&[x.unallocated,x.reserved,x.consumed,x.released].every(n=>int(n,0,10000));
const sameBalance=(a:Balance|undefined,b:Balance|undefined)=>!!a&&!!b&&['issued','unallocated','reserved','consumed','released'].every(k=>a[k as keyof Balance]===b[k as keyof Balance]);
export function PetDayMove({tenantId,ready,defaultDay,reload,packages=[]}:{tenantId:string;ready:boolean;defaultDay:string;reload:()=>void;packages?:IndustryRecord[]}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[saved,setSaved]=useState<{v:View;valid:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;valid:()=>boolean;expires:number}|null>(null);
 const [from,setFrom]=useState(defaultDay),[to,setTo]=useState(defaultDay),[timeZone,setTimeZone]=useState(''),[adjustment,setAdjustment]=useState('0'),[packageKey,setPackageKey]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [selected,setSelected]=useState<string[]>([]),[confirm,setConfirm]=useState(false);
 const intent=useRef<(Dates&{commandId:string;selected:Pin[];packageBalance?:Balance})|null>(null);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId,current=visible&&saved?.valid()&&saved.expires>Date.now()?saved.v:null,recovered=visible&&receipt?.valid()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setConfirm(false);setPackageKey('');intent.current=null;};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setConfirm(false);
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.json() as {error?:unknown};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=300?raw.error:'Day move unavailable. Reopen exact records.');return raw;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Day move unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function open(event:FormEvent){event.preventDefault();
  const minutes=Number(adjustment);
  if(!day(from)||!day(to)||(!minutes&&from===to)||!timeZone.trim()||!int(minutes,-180,180)||minutes%5!==0){setMessage('Choose distinct dates or a nonzero time adjustment, and enter the actual appointment calendar IANA time zone.');return;}
  const pack=packages.find(x=>x.tenantId===tenantId&&x.status==='issued'&&x.id+':'+x.version===packageKey&&typeof x.data.serviceType==='string');
  if(packageKey&&!pack){setMessage('Selected package changed. Choose its exact current version again.');return;}
  const p:Dates={from,to,timeZone:timeZone.trim(),...(minutes?{minutes}:{}),...(pack?{packageId:pack.id,packageVersion:pack.version}:{})};void run(async(call,live)=>{const v=await call('?'+new URLSearchParams({from:p.from,to:p.to,timeZone:p.timeZone,...(p.minutes?{minutes:String(p.minutes)}:{}),...(p.packageId?{packageId:p.packageId,packageVersion:String(p.packageVersion)}:{})})) as View;
   if(!v||v.tenantId!==tenantId||v.from!==p.from||v.to!==p.to||v.timeZone!==p.timeZone||v.minutes!==p.minutes||v.packageId!==p.packageId||v.packageVersion!==p.packageVersion||(p.packageId?!balanceValid(v.packageBalance):v.packageBalance!==undefined)||!Array.isArray(v.entries)||v.entries.length>80||new Set(v.entries.map(r=>r.visitId)).size!==v.entries.length||
    !int(v.excluded,0,80)||v.entries.length+v.excluded>80||v.entries.some(r=>!validPin(r)||r.sourceDate!==p.from||r.targetDate!==p.to||!clock(r.startTime)||(p.minutes?r.targetStartTime!==shift(r.startTime,p.minutes)||!r.targetStartTime:r.targetStartTime!==undefined)||!int(r.duration,5,480)||!int(r.turnaround,0,60)||
     typeof r.pet!=='string'||typeof r.worker!=='string'||(r.room!==null&&typeof r.room!=='string')||!Number.isFinite(Date.parse(r.sourceUtc))||!Number.isFinite(Date.parse(r.targetUtc))))throw Error('The proposed slots do not match the selected dates and calendar.');
   if(live())setSaved({v,valid:live,expires:Date.now()+120000});});
 }
 function submit(){
  if(!current||!confirm||!selected.length||selected.length>12||intent.current)return;
  const chosen=current.entries.filter(r=>selected.includes(r.visitId)).map(r=>({visitId:r.visitId,visitVersion:r.visitVersion,reviewDigest:r.reviewDigest}));
  if(chosen.length!==selected.length)return;
  intent.current={commandId:crypto.randomUUID(),from:current.from,to:current.to,timeZone:current.timeZone,...(current.minutes?{minutes:current.minutes}:{}),...(current.packageId?{packageId:current.packageId,packageVersion:current.packageVersion,packageBalance:current.packageBalance}:{}),selected:chosen};void recover(true);
 }
 async function recover(write=false){
  const p=intent.current;if(!p)return;const {packageBalance,...command}=p;
  await run(async(call,live)=>{if(write){try{await call('',{...command,confirmed:true});}catch{/* Exact original command read only. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact day move receipt found. Reopen current appointments before a fresh review.');}return;}
   if(v.tenantId!==tenantId||!r||!uuid(r.receiptId)||r.commandId!==p.commandId||r.from!==p.from||r.to!==p.to||r.timeZone!==p.timeZone||r.minutes!==p.minutes||r.packageId!==p.packageId||r.packageVersion!==p.packageVersion||(p.packageId?(!balanceValid(r.packageBalance)||!sameBalance(r.packageBalance,packageBalance)):r.packageBalance!==undefined)||!Number.isFinite(Date.parse(r.recordedAt))||
    !Array.isArray(r.entries)||r.entries.length!==p.selected.length||r.entries.some((x,i)=>!matches(x,p.selected[i])||x.date!==p.to||!clock(x.startTime)||(p.minutes?(!x.originalStartTime||!clock(x.originalStartTime)||shift(x.originalStartTime,p.minutes)!==x.startTime):x.originalStartTime!==undefined)||!int(x.duration,5,480)||x.movedVersion!==x.visitVersion+1||
     !day(x.currentDate)||!int(x.currentVersion,x.movedVersion,2147483647)||!['booked','arrived','completed','cancelled','no_show'].includes(x.currentStatus)))throw Error('Exact move unconfirmed; recover the original receipt.');
   if(live()){setReceipt({v:r,valid:live,expires:Date.now()+120000});intent.current=null;setMessage(r.entries.length+' exact booked appointments moved to '+p.to+(p.minutes?'. Adjusted by '+p.minutes+' minutes; same assigned workers and rooms; no credits or messages changed.':'. Same local times, assigned workers and rooms; no credits or messages changed.'));reload();}
  });
 }
 if(!visible)return null;
 return <details aria-label="Move selected standalone appointments to another day" style={panel}><summary>Move selected standalone appointments to another day</summary>
  <p>Review moving selected future standalone appointments (uncredited or one explicitly selected dated package, keeping its exact reserved credit) to a different date or adjust their start times by up to three hours, while keeping duration, assigned worker, room and service. Linked requests and recurring or changed appointments require their own workflow.</p>
  <form aria-label="Source and destination appointment dates" style={panel} onSubmit={open}>
   {packages.some(x=>x.tenantId===tenantId&&x.status==='issued'&&typeof x.data.serviceType==='string')&&<label>Appointment entitlement selection<select style={field} value={packageKey} onChange={e=>{setPackageKey(e.target.value);setSaved(null);setConfirm(false);}}><option value="">Uncredited appointments only</option>{packages.filter(x=>x.tenantId===tenantId&&x.status==='issued'&&typeof x.data.serviceType==='string').map(x=><option key={x.id} value={x.id+':'+x.version}>{x.title} · {x.data.serviceType} · through {x.data.validThrough} · {x.id.slice(-8)}</option>)}</select></label>}
   <label>Original service date<input type="date" style={field} required value={from} onChange={e=>{setFrom(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <label>Destination service date<input type="date" style={field} required value={to} onChange={e=>{setTo(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <label>Optional start-time adjustment in minutes (negative is earlier)<input type="number" style={field} min={-180} max={180} step={5} required value={adjustment} onChange={e=>{setAdjustment(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <label>Appointment calendar IANA time zone<input style={field} required maxLength={100} placeholder="America/New_York" value={timeZone} onChange={e=>{setTimeZone(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <button type="button" style={button} onClick={()=>{setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);setSaved(null);setConfirm(false);}}>Use this device's time zone</button>
   <button type="submit" style={button} disabled={!ready||busy||!!intent.current}>Review destination slots</button></form>
  {current&&<>{current.packageBalance&&<p>Exact reserved package balance: {current.packageBalance.unallocated} unallocated, {current.packageBalance.reserved} reserved, {current.packageBalance.consumed} consumed. Same package and credit reservations retained.</p>}<p>{current.entries.length} individually checked destination slots; {current.excluded} appointments require individual review. Combined capacity and worker conflicts are rechecked before the whole batch commits.</p>
   {current.entries.length>0&&<div role="group" aria-label="Selected appointment day moves" style={panel}>
    <button type="button" style={button} onClick={()=>{setSelected(current.entries.slice(0,12).map(r=>r.visitId));setConfirm(false);}}>Select first 12 eligible appointments</button>
    <button type="button" style={button} onClick={()=>{setSelected([]);setConfirm(false);}}>Clear selection</button><p>{selected.length} selected</p>
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm the selected schedule changes{current.minutes?' ('+current.minutes+' minutes)':''} and appointment calendar time zone {current.timeZone}. No customer notice is sent.</label>
    <button type="button" style={button} disabled={!ready||busy||!confirm||!selected.length||!!intent.current} onClick={submit}>Move selected appointments</button></div>}
   {current.entries.map(r=><article key={r.visitId} aria-label={'Move appointment '+r.pet} style={panel}><strong>{r.pet} | {r.worker}</strong><p>{r.sourceDate} to {r.targetDate} at {r.startTime}{r.targetStartTime?' to '+r.targetStartTime:''} local ({r.duration} minutes). {r.room??'No managed room'}{r.turnaround?' + '+r.turnaround+' min turnaround':''}.</p>
    <label><input type="checkbox" checked={selected.includes(r.visitId)} disabled={selected.length>=12&&!selected.includes(r.visitId)} onChange={()=>{setSelected(old=>old.includes(r.visitId)?old.filter(x=>x!==r.visitId):[...old,r.visitId]);setConfirm(false);}}/> Include this exact appointment</label></article>)}
  </>}
  {recovered&&<section role="region" aria-label="Recorded appointment day move" style={panel}><p>Receipt {recovered.receiptId}; {recovered.entries.length} moved.</p>{recovered.packageBalance&&<p>Original verified package reservation balance unchanged at move: {recovered.packageBalance.reserved} reserved, {recovered.packageBalance.unallocated} unallocated.</p>}{recovered.entries.map(r=><p key={r.visitId}>Appointment ending {r.visitId.slice(-8)}: recorded {r.date} {r.startTime}; current {r.currentDate}{r.currentStartTime?' '+r.currentStartTime:''} ({r.currentStatus}).</p>)}</section>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original appointment day move receipt</button>}
  {message&&<p role="status">{message}</p>}
 </details>;
}
