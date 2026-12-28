'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/waitlist-transfer';
const box={...cardStyle,padding:10,display:'grid',gap:8,width:'100%',boxSizing:'border-box',minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:8} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Pin={entryId:string;entryVersion:number;sourceClassId:string;sourceClassVersion:number;targetClassId:string;targetClassVersion:number};
type Preview=Pin&{tenantId:string;petId:string;petLabel:string;sourceDate:string;targetDate:string;sourceLabel:string;targetLabel:string;sourcePosition:number;targetPosition:number;reviewDigest:string};
type Receipt=Pin&{receiptId:string;newEntryId:string;petId:string;sourceDate:string;targetDate:string;sourceLabel:string;targetLabel:string;sourcePosition:number;targetPosition:number;reviewDigest:string;currentTargetStatus:string;currentTargetVersion:number;recordedAt:string};
function samePin(pin:Pin,b:Pin){return ['entryId','entryVersion','sourceClassId','sourceClassVersion','targetClassId','targetClassVersion'].every(k=>pin[k as keyof Pin]===b[k as keyof Pin]);}
const sameCourse=(a:IndustryRecord,b:IndustryRecord)=>a.data.seriesId||b.data.seriesId?!!a.data.seriesId&&a.data.seriesId===b.data.seriesId:
 String(a.data.classLabel).trim().toLowerCase()===String(b.data.classLabel).trim().toLowerCase();
export function PetWaitlistTransfer({tenantId,entry,session,sessions,ready,reload}:{tenantId:string;entry:IndustryRecord;session:IndustryRecord;sessions:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth();
 const [target,setTarget]=useState(''),[review,setReview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false),
   [receipt,setReceipt]=useState<Receipt|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const scope=JSON.stringify([tenantId,user?.id,entry.id,entry.version,session.id,session.version]),latest=useRef(scope);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const alternatives=sessions.filter(s=>s.tenantId===tenantId&&s.status==='open'&&s.id!==session.id&&s.data.date!==session.data.date&&sameCourse(session,s));
 const selected=alternatives.find(s=>s.id+':'+s.version===target);
 function reset(){setReview(null);setConfirmed(false);setReceipt(null);setMessage('');}
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setBusy(false);setReview(null);setConfirmed(false);setReceipt(null);setMessage('');setTarget('');}
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 async function run(work:(call:(path:string,body?:object)=>Promise<unknown>,current:()=>boolean)=>Promise<void>){
  if(!visible||!user||running.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),current=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  running.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{
   if(!current())throw Error('Current organization changed.');
   const r=await fetch(endpoint+path,{credentials:'same-origin',redirect:'error',cache:'no-store',method:body?'POST':'GET',signal:ctl.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const x=await r.json() as {error?:unknown};if(!current()||!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof x.error==='string'?x.error:'Exact waitlist transfer unavailable.');return x;
  };
  try{await work(call,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'Exact waitlist transfer unavailable.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 function check(raw:unknown,exact?:Preview){
  const p=raw as {tenantId:string;receipt:Receipt|null},r=p?.receipt;
  if(p?.tenantId!==tenantId||!r||r.entryId!==entry.id||r.sourceClassId!==session.id||r.petId!==entry.data.petId||r.sourcePosition!==entry.data.queuePosition||
     !uuid(r.receiptId)||!uuid(r.newEntryId)||!uuid(r.targetClassId)||!hex(r.reviewDigest)||!Number.isSafeInteger(r.targetPosition)||r.targetPosition<1||
     !['queued','offered','accepted','withdrawn','expired','deferred'].includes(r.currentTargetStatus)||!Number.isFinite(Date.parse(r.recordedAt))||
     exact&&(!samePin(exact,r)||r.reviewDigest!==exact.reviewDigest||r.targetPosition!==exact.targetPosition||r.targetDate!==exact.targetDate))throw Error('Exact waitlist transfer receipt not verified.');
  return r;
 }
 function preview(){
  if(!selected||!ready||entry.status!=='queued'||entry.version!==1)return;
  const pin:Pin={entryId:entry.id,entryVersion:entry.version,sourceClassId:session.id,sourceClassVersion:session.version,targetClassId:selected.id,targetClassVersion:selected.version};
  reset();void run(async(call,current)=>{
   const p=await call('/preview',pin) as Preview;
   if(p?.tenantId!==tenantId||!samePin(pin,p)||p.petId!==entry.data.petId||p.sourcePosition!==entry.data.queuePosition||
     p.sourceDate!==session.data.date||p.targetDate!==selected.data.date||!hex(p.reviewDigest)||!Number.isSafeInteger(p.targetPosition)||p.targetPosition<1)throw Error('Reviewed transfer did not match the exact entry and destination.');
   if(current()){setReview(p);setMessage('Target eligibility and fair queue tail checked. No seat is held.');}
  });
 }
 function commit(){
  if(!ready||!selected||!review||!confirmed||selected.id!==review.targetClassId||selected.version!==review.targetClassVersion)return;
  const exact=review;setReview(null);setConfirmed(false);
  void run(async(call,current)=>{
   const pin:Pin={entryId:exact.entryId,entryVersion:exact.entryVersion,sourceClassId:exact.sourceClassId,sourceClassVersion:exact.sourceClassVersion,targetClassId:exact.targetClassId,targetClassVersion:exact.targetClassVersion};
   let r:Receipt;try{r=check(await call('/commit',{...pin,reviewDigest:exact.reviewDigest,confirmed:true}),exact);}
   catch{if(!current())return;r=check(await call('/receipt?entryId='+entry.id),exact);}
   if(current()){setReceipt(r);setMessage('Exact waitlist transfer recorded. No seat held or reserved.');}
  });
 }
 if(!visible||!['queued','withdrawn'].includes(entry.status)||session.status!=='open'&&entry.status!=='withdrawn')return null;
 return <details aria-label="Exact waitlist date transfer" style={box}><summary>Move waiting pet to another class date</summary>
  <p>Move one ordinary unoffered queue entry to the end of another future class queue in this course. The existing entry is withdrawn only when the new entry is saved. No offer, reservation or payment is made.</p>
  {entry.status==='queued'&&!receipt&&<><label>Alternative waitlist class<select style={field} value={target} disabled={busy} onChange={e=>{setTarget(e.target.value);reset();}}>
    <option value="">Choose another class date</option>{alternatives.map(s=><option key={s.id} value={s.id+':'+s.version}>{String(s.data.classLabel)} | {String(s.data.date)} {String(s.data.startTime)}</option>)}
   </select></label><button type="button" style={button} disabled={!ready||busy||!selected} onClick={preview}>Review exact waitlist transfer</button></>}
  {review&&<section style={box} aria-label="Reviewed waitlist transfer"><strong>{review.petLabel}</strong>
   <p>Current {review.sourceDate} | Position {review.sourcePosition}</p><p>Destination {review.targetDate} | New queue position {review.targetPosition}</p>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Transfer only this entry to the end of the target queue; no seat reservation.</label>
   <button type="button" style={buttonStyles.primary} disabled={!ready||busy||!confirmed} onClick={commit}>Apply reviewed waitlist transfer</button>
  </section>}
  <button type="button" style={button} disabled={busy} onClick={()=>{reset();void run(async(call,current)=>{const p=await call('/receipt?entryId='+entry.id) as {receipt:Receipt|null};
   if(!p.receipt){if(current())setMessage('No transfer receipt recorded for this entry.');return;}const r=check(p);if(current()){setReceipt(r);setMessage('Exact historical waitlist transfer receipt reopened.');}});}}>Reopen waitlist transfer receipt</button>
  {message&&<p role="status">{message}</p>}
  {receipt&&<section style={box} aria-label="Recorded waitlist transfer"><strong>Transfer recorded</strong><p>Target {receipt.targetDate} | Original target queue position {receipt.targetPosition} | Current {receipt.currentTargetStatus}</p>
   <p>Receipt: <code>{receipt.receiptId}</code></p><p>Target entry: <code>{receipt.newEntryId}</code></p>
   <button type="button" style={button} disabled={busy} onClick={reload}>Refresh native waitlists</button>
  </section>}
 </details>;
}
