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

// Small manager-selected cohort; the server preserves source FIFO at the target tail.
type BatchPin=Omit<Pin,'entryId'|'entryVersion'>&{entries:{entryId:string;entryVersion:number}[]};
type BatchReview=Omit<BatchPin,'entries'>&{tenantId:string;reviewDigest:string;entries:Preview[]};
export function PetWaitlistBatchTransfer({tenantId,session,sessions,waiting,pets,ready,reload}:{tenantId:string;session:IndustryRecord;sessions:IndustryRecord[];waiting:IndustryRecord[];pets:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),[target,setTarget]=useState(''),[chosen,setChosen]=useState<string[]>([]),[review,setReview]=useState<{pin:BatchPin;view:BatchReview}|null>(null),
  [attempt,setAttempt]=useState<{pin:BatchPin;view:BatchReview}|null>(null),[receipts,setReceipts]=useState<Receipt[]|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,session.id,session.version]),latest=useRef(scope),active=useRef<AbortController|null>(null);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const eligible=waiting.filter(r=>r.tenantId===tenantId&&r.data.classId===session.id&&r.status==='queued'&&r.version===1&&r.data.offerExpiresAt===undefined&&r.data.enrollmentId===undefined);
 const alternatives=sessions.filter(r=>r.tenantId===tenantId&&r.id!==session.id&&r.status==='open'&&r.data.date!==session.data.date&&sameCourse(session,r));
 const destination=alternatives.find(r=>r.id+':'+r.version===target);
 const clearReview=()=>{setReview(null);setConfirmed(false);setReceipts(null);setMessage('');};
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setTarget('');setChosen([]);clearReview();setAttempt(null);setBusy(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();active.current=null;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(work:(call:(path:string,body:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||!navigator.onLine||active.current)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body:object)=>{if(!live())throw Error('Organization changed.');const r=await fetch(endpoint+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error('Exact cohort changed or unavailable. Review current waitlist.');return await r.json() as unknown;};
  try{await work(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Exact cohort unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function prepare(){
  const rows=eligible.filter(r=>chosen.includes(r.id));if(!destination||rows.length!==chosen.length||rows.length<2||rows.length>6||attempt)return;
  const pin:BatchPin={sourceClassId:session.id,sourceClassVersion:session.version,targetClassId:destination.id,targetClassVersion:destination.version,entries:rows.map(r=>({entryId:r.id,entryVersion:r.version}))};
  clearReview();void run(async(call,live)=>{const v=await call('/batch/preview',pin) as BatchReview;
   if(!v||v.tenantId!==tenantId||!hex(v.reviewDigest)||!Array.isArray(v.entries)||v.entries.length!==rows.length||new Set(v.entries.map(r=>r.entryId)).size!==rows.length||v.entries.some((p,i)=>{
    const row=rows.find(r=>r.id===p.entryId);return !row||!samePin({...pin,entryId:row.id,entryVersion:row.version},p)||p.tenantId!==tenantId||p.petId!==row.data.petId||p.sourcePosition!==row.data.queuePosition||
     p.sourceDate!==session.data.date||p.targetDate!==destination.data.date||!hex(p.reviewDigest)||!Number.isSafeInteger(p.targetPosition)||p.targetPosition<1||i>0&&(p.sourcePosition<=v.entries[i-1].sourcePosition||p.targetPosition!==v.entries[i-1].targetPosition+1);}))throw Error('Reviewed cohort did not match selected queue entries.');
   if(live()){setReview({pin,view:v});setMessage('Exact target queue tail reviewed. No seat is held.');}
  });
 }
 function transfer(recover=false){
  const exact=recover?attempt:review;if(!exact||(!recover&&!confirmed))return;
  setAttempt(exact);setReview(null);setConfirmed(false);
  const input={...exact.pin,reviewDigest:exact.view.reviewDigest};
  void run(async(call,live)=>{
   let raw:unknown;try{raw=await call(recover?'/batch/receipts':'/batch/commit',recover?input:{...input,confirmed:true});}catch{if(!live())return;if(recover)throw Error('Exact cohort receipt not available. Do not submit another transfer.');raw=await call('/batch/receipts',input);}
   const packet=raw as {tenantId:string;reviewDigest:string;receipts:Receipt[]|null},r=packet?.receipts;
   if(packet?.tenantId!==tenantId||packet.reviewDigest!==input.reviewDigest)throw Error('Exact receipt scope unavailable.');
   if(r===null){if(live()){setAttempt(null);setMessage('No exact cohort receipt found. Reopen the current queue before another transfer.');}return;}
   if(!Array.isArray(r)||r.length!==exact.view.entries.length||r.some((x,i)=>{const p=exact.view.entries[i];return !samePin(p,x)||p.petId!==x.petId||p.sourcePosition!==x.sourcePosition||p.targetPosition!==x.targetPosition||p.reviewDigest!==x.reviewDigest||!uuid(x.receiptId)||!uuid(x.newEntryId)||!['queued','offered','accepted','withdrawn','expired','deferred'].includes(x.currentTargetStatus);}))throw Error('Exact transfer cohort receipt not verified.');
   if(live()){setReceipts(r);setAttempt(null);setChosen([]);setMessage('Exact cohort transferred in source queue order. No seats reserved.');}
  });
 }
 if(!visible||session.status!=='open'||eligible.length<2&&!attempt&&!receipts)return null;
 return <details style={box} aria-label="Transfer selected waiting pets"><summary>Move selected waiting pets to another class date</summary><p>Choose 2–6 ordinary waiting pets. The target receives them in their original queue order after all existing entries. Offers and reserved seats must use their separate workflows.</p>
 {eligible.map(r=><label key={r.id}><input type="checkbox" checked={chosen.includes(r.id)} disabled={!ready||busy||!!attempt||chosen.length>=6&&!chosen.includes(r.id)} onChange={()=>{setChosen(old=>old.includes(r.id)?old.filter(id=>id!==r.id):[...old,r.id]);clearReview();}}/> Position {String(r.data.queuePosition)} — {pets.find(p=>p.id===r.data.petId)?.title??'Pet unavailable'}</label>)}
 <label>Destination class<select style={field} value={target} disabled={busy||!!attempt} onChange={e=>{setTarget(e.target.value);clearReview();}}><option value="">Choose another class date</option>{alternatives.map(r=><option key={r.id} value={r.id+':'+r.version}>{String(r.data.classLabel)} | {String(r.data.date)} {String(r.data.startTime)}</option>)}</select></label>
 <button type="button" style={button} disabled={!ready||busy||!!attempt||!destination||chosen.length<2||chosen.length>6} onClick={prepare}>Review selected waitlist transfers</button>
 {review&&<section style={box} aria-label="Exact cohort transfer review">{review.view.entries.map(r=><p key={r.entryId}>{r.petLabel}: position {r.sourcePosition} to {r.targetPosition} on {r.targetDate}.</p>)}<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm selected waiting entries only, with no reservation.</label><button style={buttonStyles.primary} type="button" disabled={!ready||busy||!confirmed} onClick={()=>transfer()}>Apply exact cohort transfer</button></section>}
 {attempt&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>transfer(true)}>Recover exact cohort receipts</button>}
 {receipts&&<section style={box} aria-label="Recorded cohort transfers">{receipts.map(r=><p key={r.receiptId}>Target position {r.targetPosition} | Current {r.currentTargetStatus} | Receipt <code>{r.receiptId}</code></p>)}<button style={button} type="button" onClick={reload}>Refresh native waitlists</button></section>}
 {message&&<p role="status">{message}</p>}</details>;
}
