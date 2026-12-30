'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/class-transfer/cohort';
const panel={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const btn={...buttonStyles.secondary,minHeight:44};
const uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x),hex=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
type Seat={seatId:string;seatVersion:number};
type Pin={sourceClassId:string;sourceClassVersion:number;targetClassId:string;targetClassVersion:number;seats:Seat[]};
type Row=Seat&{petId:string;petLabel:string;householdLabel:string;targetReserved:number;targetCapacity:number;targetDate:string;sourceDate:string;reviewDigest:string};
type Preview=Pin&{tenantId:string;reviewDigest:string;views:Row[]};
type Child=Seat&{sourceClassId:string;targetClassId:string;commandId:string;receiptId:string;petId:string;replacementId:string;sourceCancelledVersion:number;currentReplacementVersion:number;currentReplacementStatus:string;reviewDigest:string};
type Receipt=Omit<Pin,'seats'>&{commandId:string;reviewDigest:string;receiptId:string;receipts:Child[]};
const sameSeats=(a:Seat[],b:Seat[])=>a.length===b.length&&new Set(a.map(x=>x.seatId)).size===a.length&&new Set(b.map(x=>x.seatId)).size===b.length&&a.every(x=>b.some(y=>y.seatId===x.seatId&&y.seatVersion===x.seatVersion));
export function PetClassCohortTransfer({tenantId,session,sessions,roster,pets,ready,reload}:{tenantId:string;session:IndustryRecord;sessions:IndustryRecord[];roster:IndustryRecord[];pets:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth(),[selected,setSelected]=useState<string[]>([]),[target,setTarget]=useState(''),[draft,setDraft]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false),[attempt,setAttempt]=useState<{id:string;preview:Preview}|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,session.id,session.version,roster.map(x=>x.id+':'+x.version).sort(),ready]),latest=useRef(scope);latest.current=scope;
 const options=sessions.filter(s=>s.tenantId===tenantId&&s.id!==session.id&&s.status==='open'&&s.data.date!==session.data.date&&(session.data.seriesId||s.data.seriesId?!!session.data.seriesId&&session.data.seriesId===s.data.seriesId:String(session.data.classLabel).trim().toLowerCase()===String(s.data.classLabel).trim().toLowerCase()));
 const seats=roster.filter(s=>s.tenantId===tenantId&&s.status==='reserved'&&s.version===1&&s.data.classId===session.id);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setSelected([]);setTarget('');setDraft(null);setConfirmed(false);setAttempt(null);setReceipt(null);setBusy(false);setNotice('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 function reset(){setDraft(null);setConfirmed(false);setReceipt(null);setNotice('');}
 async function run(action:'preview'|'commit'|'recover'){
  if(!user||!ready||getActiveTenantId()!==tenantId||active.current||!navigator.onLine||document.visibilityState!=='visible')return;
  const dest=options.find(s=>s.id+':'+s.version===target),chosen=seats.filter(s=>selected.includes(s.id));
  if(action==='preview'&&(!dest||chosen.length<2||chosen.length>8||chosen.length!==selected.length||attempt)||action==='commit'&&(!draft||!confirmed||attempt)||action==='recover'&&!attempt)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setNotice('');setConfirmed(false);
  const call=async(path:string,body?:object)=>{if(!live())throw Error();const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json();};
  try{
   if(action==='preview'&&dest){const p:Pin={sourceClassId:session.id,sourceClassVersion:session.version,targetClassId:dest.id,targetClassVersion:dest.version,seats:chosen.map(s=>({seatId:s.id,seatVersion:s.version}))};
    const v=await call('/preview',p) as Preview;
    if(v.tenantId!==tenantId||v.sourceClassId!==p.sourceClassId||v.sourceClassVersion!==p.sourceClassVersion||v.targetClassId!==p.targetClassId||v.targetClassVersion!==p.targetClassVersion||!hex(v.reviewDigest)||!Array.isArray(v.seats)||!sameSeats(v.seats,p.seats)||!Array.isArray(v.views)||!sameSeats(v.views,p.seats)||v.views.some(r=>r.petId!==chosen.find(s=>s.id===r.seatId)?.data.petId||!hex(r.reviewDigest)||r.sourceDate!==session.data.date||r.targetDate!==dest.data.date||!Number.isInteger(r.targetReserved)||!Number.isInteger(r.targetCapacity)||r.targetReserved+chosen.length>r.targetCapacity))throw Error();
    if(live())setDraft(v);return;
   }
   const exact=action==='commit'&&draft?{id:crypto.randomUUID(),preview:draft}:attempt;if(!exact)return;
   if(action==='commit'){setAttempt(exact);const {tenantId:_,views:__,...pin}=exact.preview;void _;void __;try{await call('/commit',{...pin,commandId:exact.id,confirmed:true});}catch{/* Never repeat an uncertain write. */}}
   const raw=await call('/receipt?commandId='+exact.id),r=raw.receipt as Receipt,p=exact.preview;
   if(raw.tenantId!==tenantId||!r||r.commandId!==exact.id||r.reviewDigest!==p.reviewDigest||r.sourceClassId!==p.sourceClassId||r.sourceClassVersion!==p.sourceClassVersion||r.targetClassId!==p.targetClassId||r.targetClassVersion!==p.targetClassVersion||!uuid(r.receiptId)||!Array.isArray(r.receipts)||!sameSeats(r.receipts,p.seats)||new Set(r.receipts.map(x=>x.replacementId)).size!==r.receipts.length||r.receipts.some(x=>{const v=p.views.find(y=>y.seatId===x.seatId);return !v||x.petId!==v.petId||x.reviewDigest!==v.reviewDigest||x.sourceClassId!==p.sourceClassId||x.targetClassId!==p.targetClassId||x.sourceCancelledVersion!==x.seatVersion+1||!uuid(x.replacementId)||!uuid(x.receiptId)||!Number.isInteger(x.currentReplacementVersion)||x.currentReplacementVersion<1}))throw Error();
   if(live()){setReceipt(r);setDraft(null);setNotice('All selected original reservations released and separate native replacements reserved together.');}
  }catch{if(live())setNotice(action==='preview'?'The complete selected cohort could not be verified. Review capacity and eligibility.':'Outcome unconfirmed. Check the exact command without submitting again.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId||session.status!=='open'||seats.length<2)return null;
 const locked=!ready||busy||!!attempt;
 return <details style={panel}><summary>Move selected ordinary class reservations together</summary><p>Choose 2–8 unused ordinary reservations and another date of the same course. Every selected pet must fit and pass the existing native eligibility, queue and scheduling checks. No changes if any selected pet fails.</p>
 {seats.map(s=><label key={s.id}><input type="checkbox" checked={selected.includes(s.id)} disabled={locked||!selected.includes(s.id)&&selected.length===8} onChange={e=>{reset();setSelected(old=>e.target.checked?[...old,s.id]:old.filter(x=>x!==s.id));}}/>{pets.find(p=>p.id===s.data.petId)?.title??'Exact pet'} · reservation {s.id.slice(-8)}</label>)}
 <label>Destination<select style={{width:'100%',minHeight:44}} value={target} disabled={locked} onChange={e=>{reset();setTarget(e.target.value);}}><option value="">Choose class date</option>{options.map(s=><option key={s.id} value={s.id+':'+s.version}>{String(s.data.classLabel)} | {String(s.data.date)} {String(s.data.startTime)}</option>)}</select></label>
 <button type="button" style={btn} disabled={locked||selected.length<2||!target} onClick={()=>void run('preview')}>Review whole class transfer</button>
 {draft&&<section style={panel}><strong>Exact selected pets</strong>{draft.views.map(r=><p key={r.seatId}>{r.petLabel} | {r.householdLabel}: {r.sourceDate} → {r.targetDate}</p>)}<p>Destination after transfer: {draft.views[0].targetReserved+draft.views.length}/{draft.views[0].targetCapacity}</p><label><input type="checkbox" disabled={locked} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm all original releases and replacement reservations together.</label><button type="button" style={btn} disabled={locked||!confirmed} onClick={()=>void run('commit')}>Commit all selected class transfers</button></section>}
 {attempt&&<p>Exact command: <code>{attempt.id}</code></p>}{attempt&&!receipt&&<button type="button" style={btn} disabled={busy||!ready} onClick={()=>void run('recover')}>Check exact recorded transfer</button>}
 {receipt&&<section style={panel}><strong>Recorded exact class cohort</strong>{receipt.receipts.map(r=><p key={r.seatId}>Replacement {r.replacementId.slice(-8)}: {r.currentReplacementStatus}</p>)}<button type="button" style={btn} disabled={busy||!ready} onClick={reload}>Refresh native rosters</button></section>}{notice&&<p role="status">{notice}</p>}</details>;
}
