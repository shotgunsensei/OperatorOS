'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/day-move';
const panel={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44},field={width:'100%',minHeight:44,boxSizing:'border-box'} as const;
type Input={from:string;to:string;timeZone:string;sourceRoomId:string;sourceRoomVersion:number;replacementRoomId:string;replacementRoomVersion:number};
type Pin={visitId:string;visitVersion:number;reviewDigest:string};
type Entry=Pin&{pet:string;worker:string;room:string;replacementRoom:string;originalRoomId:string;replacementRoomId:string;sourceDate:string;targetDate:string;startTime:string;duration:number;turnaround:number;targetTurnaround:number};
type Review=Input&{tenantId:string;entries:Entry[];excluded:number};
type Intent=Input&{commandId:string;selected:Pin[]};
const same=(x:Input,y:Input)=>x.from===y.from&&x.to===y.to&&x.timeZone===y.timeZone&&x.sourceRoomId===y.sourceRoomId&&x.sourceRoomVersion===y.sourceRoomVersion&&x.replacementRoomId===y.replacementRoomId&&x.replacementRoomVersion===y.replacementRoomVersion;
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
export function PetRoomRelocation({tenantId,defaultDay,records,ready,reload}:{tenantId:string;defaultDay:string;records:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth(),[date,setDate]=useState(defaultDay),[zone,setZone]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState(''),[review,setReview]=useState<Review|null>(null),[selected,setSelected]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope);latest.current=scope;const controller=useRef<AbortController|null>(null),intent=useRef<Intent|null>(null);
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;intent.current=null;setReview(null);setSelected([]);setConfirmed(false);setBusy(false);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{controller.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const rooms=records.filter(r=>r.kind==='pet_room'&&r.status==='available'),source=rooms.find(r=>r.id+':'+r.version===from),target=rooms.find(r=>r.id+':'+r.version===to&&r.id!==source?.id);
 const input:Input|null=source&&target?{from:date,to:date,timeZone:zone.trim(),sourceRoomId:source.id,sourceRoomVersion:source.version,replacementRoomId:target.id,replacementRoomVersion:target.version}:null;
 const current=!!review&&!!input&&same(review,input);
 function reset(){setReview(null);setSelected([]);setConfirmed(false);setNotice('');}
 async function run(fn:(call:(suffix:string,body?:object)=>Promise<any>,live:()=>boolean)=>Promise<void>){
  if(!user||!ready||controller.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController(),identity=captureIdentity(user),live=()=>!c.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';controller.current=c;setBusy(true);setNotice('');setConfirmed(false);
  async function call(suffix:string,body?:object){const res=await fetch(endpoint+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const x=await res.json();if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!live())throw Error(x.error||'Exact room relocation unavailable.');return x;}
  try{await fn(call,live);}catch(e){if(live())setNotice(e instanceof Error?e.message:'Room relocation unavailable.');}finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 function open(e:FormEvent){e.preventDefault();if(!input||!source||!target||intent.current||!date||!zone.trim())return;reset();void run(async(call,live)=>{
  const v=await call('?'+new URLSearchParams(Object.entries(input).map(([k,x])=>[k,String(x)]))) as Review;
  if(v.tenantId!==tenantId||!same(v,input)||!Number.isInteger(v.excluded)||v.excluded<0||!Array.isArray(v.entries)||v.entries.length>80||new Set(v.entries.map(x=>x.visitId)).size!==v.entries.length||v.entries.some(x=>!uuid(x.visitId)||x.visitVersion!==1||! /^[a-f0-9]{64}$/.test(x.reviewDigest)||x.originalRoomId!==source.id||x.replacementRoomId!==target.id||x.room!==source.title||x.replacementRoom!==target.title||x.sourceDate!==date||x.targetDate!==date||! /^([01]\d|2[0-3]):[0-5]\d$/.test(x.startTime)))throw Error('Exact room review changed.');
  if(live())setReview(v);
 });}
 async function recover(write=false){const p=intent.current;if(!p)return;await run(async(call,live)=>{if(write)try{await call('',{...p,confirmed:true});}catch{/* Read original receipt only. */}
  const data=await call('/receipt?commandId='+p.commandId),r=data.receipt;
  if(data.tenantId===tenantId&&!r){if(live()){intent.current=null;reset();setNotice('No exact relocation is confirmed. Refresh the original appointments before reviewing again.');reload();}return;}
  if(data.tenantId!==tenantId||!r||r.commandId!==p.commandId||!uuid(r.receiptId)||!same(r,p)||!Array.isArray(r.entries)||r.entries.length!==p.selected.length||r.entries.some((x:any,i:number)=>x.visitId!==p.selected[i].visitId||x.visitVersion!==p.selected[i].visitVersion||x.reviewDigest!==p.selected[i].reviewDigest||x.originalRoomId!==p.sourceRoomId||x.replacementRoomId!==p.replacementRoomId||x.movedVersion!==x.visitVersion+1||x.currentVersion<x.movedVersion))throw Error('Exact relocation unconfirmed. Recheck the original receipt; do not repeat the write.');
  if(live()){intent.current=null;reset();setNotice(r.entries.length+' selected visits relocated. Pets, times and workers retained. No room closure, credit change or customer notice.');reload();}
 });}
 function submit(){if(!input||!review||!current||!confirmed||!selected.length||intent.current)return;intent.current={...input,commandId:crypto.randomUUID(),selected:review.entries.filter(e=>selected.includes(e.visitId)).map(({visitId,visitVersion,reviewDigest})=>({visitId,visitVersion,reviewDigest}))};void recover(true);}
 if(!user||getActiveTenantId()!==tenantId)return null;
 const locked=busy||!!intent.current||!ready;
 return <details style={panel} aria-label="Relocate selected managed room visits"><summary>Relocate selected managed room visits</summary><p>Review uncredited standalone bookings for the selected day. The same pet, worker and civil appointment time are retained. Destination capacity and turnaround are checked together on save.</p>
  <form style={panel} onSubmit={open}><label>Service date<input style={field} type="date" value={date} required disabled={locked} onChange={e=>{setDate(e.target.value);reset();}}/></label><label>Appointment calendar IANA time zone<input style={field} value={zone} placeholder="America/New_York" required disabled={locked} onChange={e=>{setZone(e.target.value);reset();}}/></label>
  <label>Original managed room<select style={field} value={from} disabled={locked} onChange={e=>{setFrom(e.target.value);setTo('');reset();}}><option value="">Choose original room</option>{rooms.map(r=><option key={r.id} value={r.id+':'+r.version}>{r.title} ({r.id.slice(-6)})</option>)}</select></label>
  <label>Replacement managed room<select style={field} value={to} disabled={locked} onChange={e=>{setTo(e.target.value);reset();}}><option value="">Choose replacement room</option>{rooms.filter(r=>r.id!==source?.id).map(r=><option key={r.id} value={r.id+':'+r.version}>{r.title} ({r.id.slice(-6)})</option>)}</select></label>
  <button style={button} type="submit" disabled={locked||!input}>Review room relocation</button></form>
  {review&&current&&<section style={panel} aria-label="Reviewed room relocation"><p>{review.entries.length} individually available visits; {review.excluded} excluded. Combined capacity still requires a successful atomic save.</p>{review.entries.map(r=><label key={r.visitId}><input type="checkbox" checked={selected.includes(r.visitId)} disabled={locked||selected.length>=12&&!selected.includes(r.visitId)} onChange={e=>{setSelected(old=>e.target.checked?[...old,r.visitId]:old.filter(x=>x!==r.visitId));setConfirmed(false);}}/> {r.startTime} - {r.pet} - {r.worker}; {r.room} to {r.replacementRoom} ({r.targetTurnaround} min turnaround)</label>)}<label><input type="checkbox" checked={confirmed} disabled={locked||!selected.length} onChange={e=>setConfirmed(e.target.checked)}/> Confirm these exact selected room changes without changing appointment times.</label><button style={button} type="button" disabled={locked||!confirmed||!selected.length} onClick={submit}>Relocate selected visits</button></section>}
  {intent.current&&<button style={button} type="button" disabled={busy||!ready} onClick={()=>void recover()}>Recover original room relocation</button>}{notice&&<p role="status">{notice}</p>}
 </details>;
}
