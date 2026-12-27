'use client';

import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord as Row} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/series-cancellation';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>0&&v<2147483647;
type Visit={visitId:string;version:number;originalDate:string;date:string;startTime:string;duration:number;status:'booked'|'arrived'|'completed'|'cancelled'|'no_show'};
type Pin={seriesId:string;seriesVersion:number;cutoff:string};
type Preview=Pin&{tenantId:string;timeZone:string;reviewDigest:string;candidates:Visit[];preserved:Visit[]};
type Cancelled=Visit&{status:'cancelled';cancelledVersion:number};
type Command=Pin&{reviewDigest:string;commandId:string};
export type SeriesCancellationReceipt=Command&{id:string;recordedAt:string;visits:Cancelled[]};
const panel={...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const validVisit=(v:unknown):v is Visit=>{
 const x=v as Visit|null;return !!x&&uuid(x.visitId)&&positive(x.version)&&date(x.originalDate)&&date(x.date)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(x.startTime)&&
  Number.isInteger(x.duration)&&x.duration>=5&&x.duration<=480&&['booked','arrived','completed','cancelled','no_show'].includes(x.status);
};
function exactPreview(value:unknown,tenantId:string,p:Pin,zone:unknown):Preview{
 const x=value as Preview|null;
 if(!x||x.tenantId!==tenantId||x.seriesId!==p.seriesId||x.seriesVersion!==p.seriesVersion||x.cutoff!==p.cutoff||x.timeZone!==zone||!hex(x.reviewDigest)||
  !Array.isArray(x.candidates)||!Array.isArray(x.preserved)||x.candidates.length+x.preserved.length>12||x.candidates.length+x.preserved.length<2||
  !x.candidates.every(v=>validVisit(v)&&Object.keys(v).length===7&&v.status==='booked'&&v.originalDate>=p.cutoff)||
  !x.preserved.every(v=>validVisit(v)&&Object.keys(v).length===7)||
  new Set([...x.candidates,...x.preserved].map(v=>v.visitId)).size!==x.candidates.length+x.preserved.length)throw Error();
 return x;
}
function validReceipt(v:unknown,row:Row):v is SeriesCancellationReceipt{
 const r=v as SeriesCancellationReceipt|null;
 return !!r&&uuid(r.id)&&r.seriesId===row.id&&r.seriesVersion===row.version&&date(r.cutoff)&&hex(r.reviewDigest)&&uuid(r.commandId)&&iso(r.recordedAt)&&
  Array.isArray(r.visits)&&r.visits.length>0&&r.visits.length<=12&&r.visits.every(v=>validVisit(v)&&Object.keys(v).length===8&&v.status==='cancelled'&&
   positive((v as Cancelled).cancelledVersion)&&(v as Cancelled).cancelledVersion===v.version+1&&v.originalDate>=r.cutoff)&&
  new Set(r.visits.map(v=>v.visitId)).size===r.visits.length;
}
function exactReceipt(v:unknown,row:Row,c:Command,review:Preview){
 const x=v as {tenantId:string;receipt:SeriesCancellationReceipt|null}|null;
 if(!x||x.tenantId!==row.tenantId||!validReceipt(x.receipt,row))throw Error();
 const r=x.receipt;
 if(r.cutoff!==c.cutoff||r.reviewDigest!==c.reviewDigest||r.commandId!==c.commandId||r.visits.length!==review.candidates.length||
  !r.visits.every((v,i)=>{const p=review.candidates[i];return v.visitId===p.visitId&&v.version===p.version&&v.originalDate===p.originalDate&&v.date===p.date&&v.startTime===p.startTime&&v.duration===p.duration;}))throw Error();
 return r;
}
async function api(tenantId:string,path:string,signal:AbortSignal,body?:object){
 if(getActiveTenantId()!==tenantId||signal.aborted||!navigator.onLine)throw Error();
 const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId||signal.aborted)throw Error();
 return await r.json() as unknown;
}
const params=(v:Record<string,string|number>)=>'?'+new URLSearchParams(Object.entries(v).map(([k,x])=>[k,String(x)]));

export function PetSeriesCancellation({row,dates,ready,onRecorded}:{row:Row;dates:string[];ready:boolean;onRecorded:(receipt:SeriesCancellationReceipt)=>void}){
 const {user,captureIdentity}=useAuth(),[cutoff,setCutoff]=useState(''),[review,setReview]=useState<Preview|null>(null),
  [history,setHistory]=useState<SeriesCancellationReceipt[]|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),
  [pending,setPending]=useState<{command:Command;review:Preview}|null>(null);
 const scope=JSON.stringify([row.tenantId,row.id,row.version,user?.id,cutoff]),latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null),recorded=useRef(onRecorded);recorded.current=onRecorded;
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setReview(null);setHistory(null);setChecked(false);setBusy(false);setPending(null);setMessage('');}
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[scope,user]);
 const pin:Pin={seriesId:row.id,seriesVersion:row.version,cutoff};
 async function run(action:'preview'|'cancel'|'recover'|'history'){
  if(!ready||!user||running.current||getActiveTenantId()!==row.tenantId||row.status!=='published'||row.data.packageId!==null)return;
  if(action!=='history'&&!dates.includes(cutoff))return;
  if(action==='cancel'&&(!review||!review.candidates.length||!checked||pending))return;
  if(action==='recover'&&!pending)return;
  if(action==='preview'&&pending)return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;
  running.current=ctl;setBusy(true);setMessage('');setChecked(false);
  const current=()=>!ctl.signal.aborted&&identity()&&latest.current===original&&getActiveTenantId()===row.tenantId&&navigator.onLine&&document.visibilityState==='visible';
  try{
   if(action==='history'){
    setHistory(null);const x=await api(row.tenantId,'/history'+params({seriesId:row.id,seriesVersion:row.version}),ctl.signal) as
     {tenantId:string;seriesId:string;seriesVersion:number;receipts:SeriesCancellationReceipt[]};
    if(x.tenantId!==row.tenantId||x.seriesId!==row.id||x.seriesVersion!==row.version||!Array.isArray(x.receipts)||x.receipts.length>12||
     !x.receipts.every(r=>validReceipt(r,row)))throw Error();
    if(current())setHistory(x.receipts);return;
   }
   if(action==='preview'){
    setReview(null);setHistory(null);
    const result=exactPreview(await api(row.tenantId,'/preview'+params(pin),ctl.signal),row.tenantId,pin,row.data.timeZone);
    if(current())setReview(result);return;
   }
   // A single explicit mutation; uncertain delivery may only recover the exact
   // actor/command receipt. Never reissue a write from this recovery button.
   let attempt=pending;
   if(action==='cancel'&&review){
    attempt={command:{...pin,reviewDigest:review.reviewDigest,commandId:crypto.randomUUID()},review};
    setPending(attempt);setReview(null);
    try{await api(row.tenantId,'',ctl.signal,{...attempt.command,confirmed:true});}catch{}
   }
   if(!attempt)throw Error();
   const receipt=exactReceipt(await api(row.tenantId,'/receipt'+params(attempt.command),ctl.signal),row,attempt.command,attempt.review);
   if(current()){setPending(null);setMessage('Exact series cancellation confirmed.');recorded.current(receipt);}
  }catch{if(current())setMessage(action==='cancel'||action==='recover'?'Cancellation could not be confirmed. Check the exact receipt; do not submit another cancellation.':'The current series could not be verified. Reload before another action.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 if(row.data.packageId!==null)return <p>Bulk cancellation is unavailable for package-backed visits. Review the native individual visits separately.</p>;
 return <section aria-label="Cancel future private series visits" style={panel}>
  <h4>Cancel future series visits</h4><p>Choose the original scheduled date from which to stop this uncredited series. Past, checked-in, completed, cancelled and already moved-before-now visits are preserved. Nothing is sent or charged.</p>
  <label>Cancel from original scheduled date<select value={cutoff} disabled={!ready||busy||!!pending} style={{display:'block',width:'100%',minHeight:44}} onChange={e=>setCutoff(e.target.value)}>
   <option value="">Choose cutoff</option>{dates.map(d=><option key={d} value={d}>{d}</option>)}</select></label>
  <button type="button" style={button} disabled={!ready||busy||!!pending||!cutoff} onClick={()=>void run('preview')}>Review future cancellation</button>
  {review&&<>
   <p>{review.candidates.length} future booked visit(s) will be cancelled. {review.preserved.length} visits will be preserved.</p>
   <ul aria-label="Visits to cancel">{review.candidates.map(v=><li key={v.visitId}>Original {v.originalDate} · current {v.date} at {v.startTime}, {v.duration} min ({review.timeZone})</li>)}</ul>
   <ul aria-label="Visits to preserve">{review.preserved.map(v=><li key={v.visitId}>Original {v.originalDate} · current {v.date} at {v.startTime} · {v.status.replace('_',' ')}</li>)}</ul>
   {!!review.candidates.length&&<><label><input type="checkbox" checked={checked} disabled={!ready||busy} onChange={e=>setChecked(e.target.checked)}/> Cancel only these exact current future booked visits together. I understand this does not send a notice.</label>
   <button type="button" style={buttonStyles.primary} disabled={!checked||!ready||busy} onClick={()=>void run('cancel')}>Confirm exact future cancellations</button></>}
  </>}
  {pending&&<button type="button" style={button} disabled={!ready||busy} onClick={()=>void run('recover')}>Check exact cancellation receipt</button>}
  <button type="button" style={button} disabled={!ready||busy} onClick={()=>void run('history')}>Load my recorded series cancellations</button>
  {history&&<div aria-label="Recorded series cancellation receipts">{!history.length&&<p>No verified series cancellation receipts for your account.</p>}
   {history.map(r=><article key={r.id} style={panel}><strong>{r.visits.length} visits cancelled from {r.cutoff}</strong><p>Recorded: {r.recordedAt} · Receipt: {r.id}</p>
    <ul>{r.visits.map(v=><li key={v.visitId}>{v.date} at {v.startTime} · Cancelled</li>)}</ul></article>)}</div>}
  {message&&<p role="status">{message}</p>}
 </section>;
}