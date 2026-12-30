'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/class-schedule-correction';
const panel={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44};
type Terms={date:string;startTime:string;duration:number;capacity:number};
type Seat={seatId:string;seatVersion:number;petId:string;petVersion:number;householdId:string;householdVersion:number};
type Preview={tenantId:string;classId:string;classVersion:number;terms:Terms;prior:Terms;rosterDigest:string;roster:Seat[]};
const same=(a:Terms,b:Terms)=>a.date===b.date&&a.startTime===b.startTime&&a.duration===b.duration&&a.capacity===b.capacity;
const uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const hex=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
export function PetClassRosterMove({tenantId,session,roster,pets,ready,reload}:{tenantId:string;session:IndustryRecord;roster:IndustryRecord[];pets:IndustryRecord[];ready:boolean;reload:()=>unknown}){
 const current={date:String(session.data.date),startTime:String(session.data.startTime),duration:Number(session.data.duration),capacity:Number(session.data.capacity)},[draft,setDraft]=useState<Terms>(current),[review,setReview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{commandId:string;preview:Preview}|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const {user,captureIdentity}=useAuth(),active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,session.id,session.version,roster.map(r=>r.id+':'+r.version).sort()]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setDraft(current);setReview(null);setConfirmed(false);setPending(null);setBusy(false);setNotice('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const seats=roster.filter(r=>r.tenantId===tenantId&&r.data.classId===session.id&&r.status==='reserved'&&r.version===1);
 const valid=seats.length>0&&seats.length===roster.length&&!same(draft,current)&&/^\d{4}-\d{2}-\d{2}$/.test(draft.date)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.startTime)&&Number.isInteger(draft.duration)&&draft.duration>=5&&draft.duration<=480&&Number.isInteger(draft.capacity)&&draft.capacity>=seats.length&&draft.capacity<=20;
 function change(p:Partial<Terms>){setDraft(old=>({...old,...p}));setReview(null);setConfirmed(false);setNotice('');}
 const verifyRoster=(rows:Seat[])=>Array.isArray(rows)&&rows.length===seats.length&&new Set(rows.map(r=>r.seatId)).size===rows.length&&rows.every(r=>uuid(r.seatId)&&uuid(r.petId)&&uuid(r.householdId)&&Number.isInteger(r.petVersion)&&Number.isInteger(r.householdVersion)&&r.petVersion>0&&r.householdVersion>0&&seats.some(s=>s.id===r.seatId&&s.version===r.seatVersion&&s.data.petId===r.petId));
 async function run(action:'preview'|'commit'|'recover'){
  if(!user||!ready||getActiveTenantId()!==tenantId||active.current||!navigator.onLine||document.visibilityState!=='visible'||action==='preview'&&(!valid||!!pending)||action==='commit'&&(!valid||!confirmed||!review||!!pending)||action==='recover'&&!pending)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=ctl;setBusy(true);setConfirmed(false);setNotice('');
  const api=async(path:string,body?:object)=>{if(!live())throw Error();const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'?raw.error:'Exact roster move unavailable.');return raw;};
  try{
   if(action==='preview'){const p=await api('/roster-preview',{classId:session.id,classVersion:session.version,terms:draft}) as Preview;if(p.tenantId!==tenantId||p.classId!==session.id||p.classVersion!==session.version||!same(p.prior,current)||!same(p.terms,draft)||!hex(p.rosterDigest)||!verifyRoster(p.roster))throw Error('Exact roster review could not be verified.');if(live())setReview(p);return;}
   const exact=action==='commit'&&review?{commandId:crypto.randomUUID(),preview:review}:pending;if(!exact)return;const p=exact.preview;if(action==='commit'){setPending(exact);try{await api('/roster',{classId:p.classId,classVersion:p.classVersion,terms:p.terms,commandId:exact.commandId,rosterDigest:p.rosterDigest,confirmed:true});}catch{/* Read exact receipt, never resend. */}}
   const raw=await api('/receipt?commandId='+exact.commandId),r=raw.receipt;
   if(raw.tenantId!==tenantId||!r||r.action!=='move_roster'||r.commandId!==exact.commandId||r.classId!==p.classId||r.classVersion!==p.classVersion||r.savedVersion!==p.classVersion+1||r.rosterDigest!==p.rosterDigest||!uuid(r.id)||!same(r.prior,p.prior)||!same(r.next,p.terms)||JSON.stringify(r.roster)!==JSON.stringify(p.roster))throw Error('Exact roster move receipt unavailable.');
   if(live()){setPending(null);setReview(null);setNotice('Class schedule changed; all exact original seats remain reserved. No attendance, payment or notices recorded.');void reload();}
  }catch(e){if(live())setNotice(action==='preview'?(e instanceof Error?e.message:'Review unavailable.'):'Roster move unconfirmed. Recheck the exact command before another write.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId||session.status!=='open'||session.data.seriesId||!session.data.timeZone||!session.data.startsAtUtc||!seats.length||seats.length!==roster.length)return null;
 const locked=busy||!!pending||!ready;
 return <details style={panel}><summary>Move whole reserved standalone roster</summary><p>Only untouched ordinary internal reservations for a future zoned standalone class. Every pet must qualify at the proposed time with no conflicting schedule, and all seats stay on the same class record. Linked staffing, waitlists, owner requests, makeups and recorded attendance must use their existing workflows.</p>
 <label>New local date<input type="date" value={draft.date} disabled={locked} onChange={e=>change({date:e.target.value})}/></label>
 <label>New local time<input type="time" value={draft.startTime} disabled={locked} onChange={e=>change({startTime:e.target.value})}/></label>
 <label>Duration (minutes)<input type="number" min={5} max={480} value={draft.duration} disabled={locked} onChange={e=>change({duration:Number(e.target.value)})}/></label>
 <label>Capacity<input type="number" min={seats.length} max={20} value={draft.capacity} disabled={locked} onChange={e=>change({capacity:Number(e.target.value)})}/></label>
 <button type="button" style={button} disabled={locked||!valid} onClick={()=>void run('preview')}>Review exact whole roster move</button>
 {review&&<section style={panel}><strong>{review.prior.date} {review.prior.startTime} → {review.terms.date} {review.terms.startTime}</strong><p>{review.roster.length} unchanged reservations · {String(session.data.timeZone)}</p>{review.roster.map(r=><p key={r.seatId}>{pets.find(p=>p.tenantId===tenantId&&p.id===r.petId&&p.version===r.petVersion)?.title??'Exact pet'} · Reservation {r.seatId.slice(-8)}</p>)}<label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> Confirm this exact whole roster reschedule without changing any seat.</label><button type="button" style={button} disabled={locked||!confirmed||!valid} onClick={()=>void run('commit')}>Save whole roster schedule</button></section>}
 {pending&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>void run('recover')}>Recheck exact roster move</button>}{notice&&<p role="status">{notice}</p>}</details>;
}
