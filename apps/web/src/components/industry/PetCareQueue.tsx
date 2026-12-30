'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {PetCompletedCareHandoff} from './PetCompletedCareHandoff';

const endpoint='/api/modules/pet-service-manager/industry-operations/completed-care-handoff/queue';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:9,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const field={width:'100%',minHeight:44,boxSizing:'border-box'} as const;
type Source={visitId:string;visitVersion:number;date:string;observation:'water'|'condition'|'water_and_condition'};
type Entry=Source&{state:'not_opened'|'awaiting_worker'|'acknowledged';handoffId:string|null;acknowledgedAt:string|null;canOpen:boolean;canAcknowledge:boolean};
type View={tenantId:string;from:string;through:string;entries:Entry[];excluded:number};
type Receipt={receiptId:string;commandId:string;from:string;through:string;recordedAt:string;handoffs:(Source&{handoffId:string})[]};
const day=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const valid=(x:Source)=>!!x&&uuid(x.visitId)&&Number.isSafeInteger(x.visitVersion)&&x.visitVersion>0&&day(x.date)&&['water','condition','water_and_condition'].includes(x.observation);
const matches=(x:Source,y:Source)=>x.visitId===y.visitId&&x.visitVersion===y.visitVersion&&x.date===y.date&&x.observation===y.observation;
const facts={water:'Water follow-up',condition:'End-of-visit condition follow-up',water_and_condition:'Water and condition follow-up'};
const statuses={not_opened:'Not yet opened',awaiting_worker:'Waiting for staff acknowledgement',acknowledged:'Acknowledged; open the individual task to view follow-through'};
export function PetCareQueue({tenantId,manager,ready,defaultDay,visitLabels}:{tenantId:string;manager:boolean;ready:boolean;defaultDay:string;visitLabels:Record<string,string>}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,manager]),latest=useRef(scope);latest.current=scope;
 const ctlRef=useRef<AbortController|null>(null),[saved,setSaved]=useState<{v:View;valid:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;valid:()=>boolean;expires:number}|null>(null);
 const [from,setFrom]=useState(defaultDay),[through,setThrough]=useState(defaultDay),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [selected,setSelected]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false);
 const intent=useRef<{from:string;through:string;commandId:string;selected:Source[]}|null>(null);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const current=visible&&saved?.valid()&&saved.expires>Date.now()?saved.v:null;
 const recovered=visible&&receipt?.valid()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{ctlRef.current?.abort();ctlRef.current=null;setBusy(false);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setConfirmed(false);intent.current=null;};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{ctlRef.current?.abort();ctlRef.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||ctlRef.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  ctlRef.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setConfirmed(false);
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.json() as {error?:unknown};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=300?raw.error:'Care queue unavailable. Reopen exact records.');return raw;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Care queue unavailable.');}finally{if(ctlRef.current===ctl){ctlRef.current=null;setBusy(false);}}
 }
 function open(event?:FormEvent){event?.preventDefault();
  if(!day(from)||!day(through)||from>through||(Date.parse(through)-Date.parse(from))/86400000>13){setMessage('Choose 1-14 service dates.');return;}
  const p={from,through};
  void run(async(call,live)=>{const v=await call('?'+new URLSearchParams(p)) as View;
   if(!v||v.tenantId!==tenantId||v.from!==p.from||v.through!==p.through||!Array.isArray(v.entries)||v.entries.length>100||new Set(v.entries.map(r=>r.visitId)).size!==v.entries.length||
    !Number.isSafeInteger(v.excluded)||v.excluded<0||v.excluded+v.entries.length>100||
    v.entries.some(r=>!valid(r)||r.date<p.from||r.date>p.through||!Object.hasOwn(statuses,r.state)||typeof r.canOpen!=='boolean'||typeof r.canAcknowledge!=='boolean'||(!manager&&r.canOpen)||
     (r.canOpen&&r.state!=='not_opened')||(r.canAcknowledge&&r.state!=='awaiting_worker')||(r.state==='not_opened'?r.handoffId!==null:!uuid(r.handoffId))))throw Error('Queue evidence does not match the exact selected period.');
   if(live())setSaved({v,valid:live,expires:Date.now()+120000});});
 }
 const toggle=(id:string)=>{setConfirmed(false);setSelected(old=>old.includes(id)?old.filter(x=>x!==id):old.length<12?[...old,id]:old);};
 function send(){
  if(!manager||!current||!confirmed||!selected.length||selected.length>12)return;
  const chosen=current.entries.filter(r=>selected.includes(r.visitId)&&r.canOpen&&r.state==='not_opened').map(r=>({visitId:r.visitId,visitVersion:r.visitVersion,date:r.date,observation:r.observation}));
  if(chosen.length!==selected.length)return;
  const p={from:current.from,through:current.through,commandId:crypto.randomUUID(),selected:chosen};intent.current=p;
  void recover(true);
 }
 async function recover(write=false){
  const p=intent.current;if(!p)return;
  await run(async(call,live)=>{if(write){try{await call('/open',{...p,confirmed:true});}catch{/* Exact read only: no second write. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact batch receipt found. Reopen the current queue before selecting a fresh batch.');}return;}
   if(v.tenantId!==tenantId||!r||r.commandId!==p.commandId||r.from!==p.from||r.through!==p.through||!uuid(r.receiptId)||!Number.isFinite(Date.parse(r.recordedAt))||
    !Array.isArray(r.handoffs)||r.handoffs.length!==p.selected.length||r.handoffs.some((x,i)=>!valid(x)||!matches(x,p.selected[i])||!uuid(x.handoffId)))throw Error('Exact batch not confirmed. Check the original request receipt before preparing another batch.');
   if(live()){setReceipt({v:r,valid:live,expires:Date.now()+120000});intent.current=null;setMessage('Exact selected internal handoffs opened. Worker acknowledgment and follow-through are still required.');}
  });
 }
 if(!visible)return null;
 const label=(r:Source)=>visitLabels[r.visitId]??'Visit ending '+r.visitId.slice(-8);
 return <details aria-label="Completed care action queue" style={panel}><summary>Completed care action queue</summary>
  <p>Review completed visits that actually recorded a water or condition concern. This queue opens the same native staff handoff, not an owner report or clinical resolution.</p>
  <form aria-label="Care queue dates" onSubmit={open} style={panel}>
   <label>First service date<input style={field} type="date" value={from} required onChange={e=>{setFrom(e.target.value);setSaved(null);setConfirmed(false);}}/></label>
   <label>Last service date<input style={field} type="date" value={through} required min={from} onChange={e=>{setThrough(e.target.value);setSaved(null);setConfirmed(false);}}/></label>
   <button type="submit" style={button} disabled={busy||!ready||!!intent.current}>Review completed care queue</button>
  </form>
  {current&&<><p>{current.entries.length} current concern records. {current.excluded} unavailable or unverified excluded.</p>
   {manager&&current.entries.some(r=>r.canOpen)&&<div role="group" aria-label="Selected new care handoffs">
    <p>Select up to twelve exact unopened concerns. All selected records must still qualify; no partial batch opens.</p>
    <button type="button" style={button} onClick={()=>{setSelected(current.entries.filter(r=>r.canOpen).slice(0,12).map(r=>r.visitId));setConfirmed(false);}}>Select first 12 eligible concerns</button>
    <button type="button" style={button} onClick={()=>{setSelected([]);setConfirmed(false);}}>Clear selection</button>
    <p>{selected.length} selected</p>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm the selected concerns should open internal handoffs.</label>
    <button type="button" style={button} disabled={!ready||busy||!selected.length||!confirmed||!!intent.current} onClick={send}>Open selected care handoffs</button>
   </div>}
   {current.entries.map(r=><article key={r.visitId+':'+r.visitVersion} aria-label={'Care concern '+label(r)} style={panel}>
    <strong>{label(r)} | {r.date}</strong><p>{facts[r.observation]} | {statuses[r.state]}</p>
    {manager&&r.canOpen&&<label><input type="checkbox" checked={selected.includes(r.visitId)} disabled={selected.length>=12&&!selected.includes(r.visitId)} onChange={()=>toggle(r.visitId)}/> Include this concern</label>}
    <PetCompletedCareHandoff tenantId={tenantId} visitId={r.visitId} version={r.visitVersion} evidence={{date:r.date,observation:r.observation}} ready={ready&&!busy&&!intent.current}/>
   </article>)}</>}
  {recovered&&<div role="region" aria-label="Opened exact care batch"><p>{recovered.handoffs.length} native handoffs opened, receipt {recovered.receiptId}.</p>
   {recovered.handoffs.map(r=><article key={r.visitId} style={panel}><strong>{label(r)} | {r.date}</strong><PetCompletedCareHandoff tenantId={tenantId} visitId={r.visitId} version={r.visitVersion} evidence={{date:r.date,observation:r.observation}} ready={ready&&!busy}/></article>)}</div>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original care batch receipt</button>}
  {message&&<p role="status">{message}</p>}
 </details>;
}
