'use client';

import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord as Row} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/class-closeout';
const uuid=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const hex=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const ver=(v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>0&&v<2147483647;
type Seat={seatId:string;version:number;petId:string;petLabel:string;householdLabel:string;interruption?:'class_interrupted'|'early_departure'|'none';arrival:{state:'none'|'recorded'|'unverified';recordedAt:string|null}};
type Choice={seatId:string;version:number;outcome:'attended'|'no_show'|'cancelled'};
type Pin={classId:string;classVersion:number};
type Review=Pin&{tenantId:string;reviewDigest:string;interrupted?:true;seats:Seat[];withdrawn:number};
type Command=Pin&{reviewDigest:string;commandId:string;interrupted?:true;choices:Choice[]};
type Receipt=Command&{id:string;classCompletedVersion:number;recordedAt:string;withdrawn:number};
const panel={...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const count=(n:unknown)=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=200;
const chosen=(c:Choice)=>uuid(c.seatId)&&ver(c.version)&&['attended','no_show','cancelled'].includes(c.outcome);
function exactReview(v:unknown,row:Row):Review{
 const x=v as Review;
 if(!x||x.tenantId!==row.tenantId||x.classId!==row.id||x.classVersion!==row.version||!hex(x.reviewDigest)||!count(x.withdrawn)||x.interrupted!==undefined&&x.interrupted!==true||
  !Array.isArray(x.seats)||!x.seats.length||x.seats.length>20||new Set(x.seats.map(s=>s.seatId)).size!==x.seats.length||
  x.seats.some(s=>!uuid(s.seatId)||!ver(s.version)||!uuid(s.petId)||typeof s.petLabel!=='string'||!s.petLabel.trim()||typeof s.householdLabel!=='string'||!s.householdLabel.trim()||(x.interrupted?!s.interruption||!['class_interrupted','early_departure','none'].includes(s.interruption):s.interruption!==undefined)||(!s.arrival||!['none','recorded','unverified'].includes(s.arrival.state)||(s.arrival.state==='recorded'?!Number.isFinite(Date.parse(s.arrival.recordedAt??'')):s.arrival.recordedAt!==null))))throw Error();
 return x;
}
function exactReceipt(v:unknown,row:Row,expected?:Command,review?:Review):Receipt|null{
 const x=v as {tenantId:string;receipt:Receipt|null};if(!x||x.tenantId!==row.tenantId)throw Error();
 const r=x.receipt;if(!r){if(expected)throw Error();return null;}
 if(!uuid(r.id)||r.classId!==row.id||r.classVersion!==(expected?row.version:row.version-1)||r.classCompletedVersion!==r.classVersion+1||
  !hex(r.reviewDigest)||!uuid(r.commandId)||!count(r.withdrawn)||!Number.isFinite(Date.parse(r.recordedAt))||
  !Array.isArray(r.choices)||!r.choices.length||r.choices.length>20||r.choices.some(c=>!chosen(c)||c.outcome==='cancelled'&&!r.interrupted)||
  new Set(r.choices.map(c=>c.seatId)).size!==r.choices.length)throw Error();
 if(expected&&(r.commandId!==expected.commandId||!!r.interrupted!==!!expected.interrupted||r.reviewDigest!==expected.reviewDigest||r.withdrawn!==review?.withdrawn||
  JSON.stringify(r.choices)!==JSON.stringify(expected.choices)))throw Error();
 return r;
}
const params=(p:Record<string,string|number>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
async function api(tenantId:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenantId||!navigator.onLine)throw Error();
 const r=await fetch(endpoint+path,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenantId)throw Error();
 return await r.json() as unknown;
}
export function PetClassCloseout({row,ready,reload}:{row:Row;ready:boolean;reload:()=>unknown}){
 const {user,captureIdentity}=useAuth(),[review,setReview]=useState<Review|null>(null),[decisions,setDecisions]=useState<Record<string,Choice['outcome']>>({}),
  [checked,setChecked]=useState(false),[pending,setPending]=useState<{command:Command;review:Review}|null>(null),
  [receipt,setReceipt]=useState<Receipt|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const runRef=useRef<AbortController|null>(null),scope=JSON.stringify([row.tenantId,row.id,row.version,user?.id]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  const clear=()=>{runRef.current?.abort();runRef.current=null;setReview(null);setDecisions({});setChecked(false);setPending(null);setReceipt(null);setBusy(false);setMessage('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{runRef.current?.abort();runRef.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[scope,user]);
 const pin={classId:row.id,classVersion:row.version};
 const complete=review?.seats.every(s=>decisions[s.seatId])??false;
 async function run(action:'preview'|'interrupted-preview'|'record'|'recover'|'history'){
  if(!ready||!user||runRef.current||getActiveTenantId()!==row.tenantId||
    (action==='history'?row.status!=='completed':row.status!=='open')||
    ((action==='preview'||action==='interrupted-preview')&&(pending||receipt))||(action==='record'&&(!review||!checked||!complete||pending))||(action==='recover'&&!pending))return;
  const c=new AbortController(),identity=captureIdentity(user),original=scope;runRef.current=c;setBusy(true);setChecked(false);setMessage('');
  const current=()=>!c.signal.aborted&&identity()&&latest.current===original&&getActiveTenantId()===row.tenantId&&navigator.onLine&&document.visibilityState==='visible';
  try{
   if(action==='history'){
    setReceipt(null);const r=exactReceipt(await api(row.tenantId,'/history'+params(pin),c.signal),row);
    if(current()){setReceipt(r);if(!r)setMessage('No batch closeout receipt was recorded by this manager.');}return;
   }
   if(action==='preview'||action==='interrupted-preview'){
    setReview(null);setDecisions({});const r=exactReview(await api(row.tenantId,(action==='interrupted-preview'?'/interrupted-preview':'/preview')+params(pin),c.signal),row);
    if(!!r.interrupted!==(action==='interrupted-preview'))throw Error();if(current())setReview(r);return;
   }
   let attempt=pending;
   if(action==='record'&&review){
    attempt={command:{...pin,commandId:crypto.randomUUID(),reviewDigest:review.reviewDigest,...(review.interrupted?{interrupted:true as const}:{}),choices:review.seats.map(s=>({seatId:s.seatId,version:s.version,outcome:decisions[s.seatId]})).sort((a,b)=>a.seatId.localeCompare(b.seatId))},review};
    setPending(attempt);setReview(null);
    try{await api(row.tenantId,'',c.signal,{...attempt.command,confirmed:true});}catch{}
   }
   if(!attempt)throw Error();const {command:co}=attempt;
   const r=exactReceipt(await api(row.tenantId,'/receipt'+params({...pin,commandId:co.commandId,reviewDigest:co.reviewDigest}),c.signal),row,co,attempt.review);
   if(current()){setReceipt(r);setPending(null);setMessage('Exact class closeout confirmed.');reload();}
  }catch{if(current())setMessage(action==='record'||action==='recover'?'Closeout could not be confirmed. Check the exact receipt; do not post again.':'The current closeout could not be verified. Reload the native roster before continuing.');}
  finally{if(runRef.current===c){runRef.current=null;setBusy(false);}}
 }
 return <section aria-label="Complete reviewed class roster" style={panel}>
  <strong>Complete reviewed class roster</strong>
  {row.status==='open'&&<><p>After the scheduled zoned class ends, explicitly record every unresolved seat and close the class together. No attendance is assumed.</p>
   <button type="button" style={button} disabled={!ready||busy||!!pending||!!receipt} onClick={()=>void run('preview')}>Review current roster for closeout</button><button type="button" style={button} disabled={!ready||busy||!!pending||!!receipt} onClick={()=>void run('interrupted-preview')}>Review interrupted class or early departures</button></>}
  {review&&<>{review.interrupted&&<p>Actual class interruption or early departure is recorded. Choose each actual attendance outcome individually; cancellation means no attendance or no-show judgement for that interrupted reservation. Nothing is inferred.</p>}<p>{review.seats.length} unresolved reservations. Closing the class also withdraws {review.withdrawn} remaining queue entries through the normal class close action.</p>
   {review.seats.map(s=><fieldset key={s.seatId} style={{minWidth:0,border:'1px solid currentColor',borderRadius:8}}>
    <legend>{s.petLabel} · {s.householdLabel}</legend>
    <p>{s.arrival.state==='recorded'?'Trainer observed arrival: '+new Date(s.arrival.recordedAt!).toLocaleString()+'. This is not proof of attendance.':s.arrival.state==='unverified'?'Arrival history could not be verified. Review any no-show individually.':'No arrival observation was recorded; this does not prove absence.'}</p>
    {s.interruption&&s.interruption!=='none'&&<p>{s.interruption==='class_interrupted'?'Class interrupted':'Early departure observed'}</p>}{(review.interrupted&&s.interruption!=='none'?['attended','no_show','cancelled'] as const:['attended','no_show'] as const).map(value=><label key={value} style={{display:'flex',minHeight:44,alignItems:'center',gap:8}}>
      <input type="radio" name={'outcome-'+s.seatId} checked={decisions[s.seatId]===value} disabled={value==='no_show'&&s.arrival.state!=='none'} onChange={()=>{setChecked(false);setDecisions(old=>({...old,[s.seatId]:value}));}}/>{value==='attended'?'Attended':value==='no_show'?'No-show':'Cancel interrupted reservation (no attendance adjudicated)'}</label>)}
   </fieldset>)}
   <label style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" disabled={!complete} checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed every selected outcome and confirm class completion.</label>
   <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||busy||!complete||!checked} onClick={()=>void run('record')}>Record outcomes and complete class</button>
  </>}
  {pending&&<button type="button" style={button} disabled={!ready||busy} onClick={()=>void run('recover')}>Check exact closeout receipt</button>}
  {row.status==='completed'&&<button type="button" style={button} disabled={!ready||busy} onClick={()=>void run('history')}>Load my class closeout receipt</button>}
  {message&&<p role="status">{message}</p>}
  {receipt&&<article aria-label="Verified class closeout receipt"><strong>{receipt.choices.length} exact outcomes recorded; class completed.</strong><p>{receipt.choices.filter(c=>c.outcome==='attended').length} attended · {receipt.choices.filter(c=>c.outcome==='no_show').length} no-show{receipt.interrupted?' · '+receipt.choices.filter(c=>c.outcome==='cancelled').length+' cancelled after interruption':''} · {receipt.withdrawn} queue entries withdrawn.</p><small>Receipt: {receipt.id}</small></article>}
 </section>;
}
