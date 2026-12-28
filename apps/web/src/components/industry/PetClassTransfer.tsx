'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/class-transfer';
const box={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',width:'100%',boxSizing:'border-box'} as const;
const field={width:'100%',maxWidth:'100%',minHeight:44,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Pin={seatId:string;seatVersion:number;sourceClassId:string;sourceClassVersion:number;targetClassId:string;targetClassVersion:number};
type Preview=Pin&{tenantId:string;petId:string;petLabel:string;householdLabel:string;sourceLabel:string;sourceDate:string;sourceTime:string;targetLabel:string;targetDate:string;targetTime:string;sourceReserved:number;targetReserved:number;targetCapacity:number;prerequisite:string|null;reviewDigest:string};
type Receipt=Pin&{commandId:string;reviewDigest:string;receiptId:string;petId:string;replacementId:string;recordedAt:string;sourceLabel:string;sourceDate:string;targetLabel:string;targetDate:string;sourceCancelledVersion:number;replacementVersion:number;currentReplacementStatus:string;currentReplacementVersion:number};
export function PetClassTransfer({tenantId,seat,session,sessions,ready,reload}:{tenantId:string;seat:IndustryRecord;session:IndustryRecord;sessions:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),[target,setTarget]=useState(''),[draft,setDraft]=useState<{source:Pin;preview:Preview;id:string}|null>(null),[confirmed,setConfirmed]=useState(false),
  [receipt,setReceipt]=useState<Receipt|null>(null),[command,setCommand]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,seat.id,seat.version,session.version]),latest=useRef(scope);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const options=sessions.filter(s=>s.tenantId===tenantId&&s.id!==session.id&&s.status==='open'&&s.data.date!==session.data.date&&
  (session.data.seriesId||s.data.seriesId?!!session.data.seriesId&&session.data.seriesId===s.data.seriesId:String(session.data.classLabel).trim().toLowerCase()===String(s.data.classLabel).trim().toLowerCase()));
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setDraft(null);setConfirmed(false);setReceipt(null);setCommand('');setMessage('');setTarget('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();active.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Current organization changed.');const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const raw=await response.json() as {error?:unknown};if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<300?raw.error:'Exact transfer unavailable. Reopen receipt before another write.');return raw;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Transfer unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function verify(raw:unknown,id:string,exact?:Preview){const r=(raw as {tenantId:string;receipt:Receipt})?.receipt;
  if((raw as {tenantId:string})?.tenantId!==tenantId||!r||r.commandId!==id||r.seatId!==seat.id||r.sourceClassId!==session.id||r.petId!==seat.data.petId||
   !uuid(r.replacementId)||!uuid(r.receiptId)||!hex(r.reviewDigest)||r.sourceCancelledVersion!==r.seatVersion+1||r.replacementVersion!==1||!Number.isInteger(r.currentReplacementVersion)||r.currentReplacementVersion<1||
   exact&&(r.reviewDigest!==exact.reviewDigest||r.targetClassId!==exact.targetClassId||r.targetClassVersion!==exact.targetClassVersion||r.seatVersion!==exact.seatVersion||
    r.sourceDate!==exact.sourceDate||r.targetDate!==exact.targetDate))throw Error('Exact transfer receipt could not be confirmed.');return r;}
 function preview(){
  const t=options.find(s=>s.id+':'+s.version===target);if(!t||!ready||seat.status!=='reserved')return;
  const source={seatId:seat.id,seatVersion:seat.version,sourceClassId:session.id,sourceClassVersion:session.version,targetClassId:t.id,targetClassVersion:t.version};
  setDraft(null);setConfirmed(false);setReceipt(null);
  void run(async(call,live)=>{const p=await call('/preview',source) as unknown as Preview;
   if(!p||p.tenantId!==tenantId||p.petId!==seat.data.petId||!hex(p.reviewDigest)||Object.keys(source).some(k=>source[k as keyof Pin]!==p[k as keyof Pin])||
    p.sourceDate!==session.data.date||p.targetDate!==t.data.date||!Number.isInteger(p.targetReserved)||!Number.isInteger(p.targetCapacity)||p.targetReserved>=p.targetCapacity)throw Error('Review does not match current seat and destination.');
   if(live()){setDraft({source,preview:p,id:crypto.randomUUID()});setMessage('Review the exact pet, source release and destination reservation.');}});
 }
 function commit(){if(!draft||!confirmed||!ready)return;
  const exact=draft;setCommand(exact.id);setConfirmed(false);setDraft(null);
  void run(async(call,live)=>{let r:Receipt;try{r=verify(await call('/commit',{...exact.source,commandId:exact.id,reviewDigest:exact.preview.reviewDigest,confirmed:true}),exact.id,exact.preview);}
   catch{if(!live())return;try{r=verify(await call('/receipt?commandId='+exact.id),exact.id,exact.preview);}catch{if(live())setMessage('Transfer outcome unconfirmed. Keep command ID and reopen before any new transfer.');return;}}
   if(live()){setReceipt(r);setMessage('Native original seat released and replacement reserved atomically. No credit or notice.');}});
 }
 function reopen(){if(!uuid(command))return;setDraft(null);setReceipt(null);setConfirmed(false);void run(async(call,live)=>{const r=verify(await call('/receipt?commandId='+command),command);if(live()){setReceipt(r);setMessage('Historical transfer receipt reopened. Current replacement status is shown separately.');}});}
 if(!visible)return null;
 return <details aria-label="Transfer reserved class seat" style={box}><summary>Transfer reservation to alternative class</summary>
  <p>Only unused ordinary reservations for another date of the same course; current capacity, pet clearance, prerequisite, scheduling and waitlist priority are rechecked. Existing owner, standby and makeup reservations use their own lifecycle.</p>
  {seat.status==='reserved'&&<><label>Alternative class<select style={field} value={target} onChange={e=>{setTarget(e.target.value);setDraft(null);setConfirmed(false);setMessage('');}} disabled={busy}><option value="">Choose another class date</option>{options.map(s=><option key={s.id} value={s.id+':'+s.version}>{String(s.data.classLabel)} | {String(s.data.date)} {String(s.data.startTime)}</option>)}</select></label>
   <button type="button" style={button} disabled={!ready||busy||!target} onClick={preview}>Review exact class transfer</button></>}
  {message&&<p role="status">{message}</p>}
  {draft&&<section style={box} aria-label="Exact class transfer plan"><p>Command ID: <code>{draft.id}</code></p><strong>{draft.preview.petLabel} | {draft.preview.householdLabel}</strong>
   <p>Release {draft.preview.sourceLabel} — {draft.preview.sourceDate} {draft.preview.sourceTime}<br/>Reserve {draft.preview.targetLabel} — {draft.preview.targetDate} {draft.preview.targetTime}</p>
   <p>Destination used {draft.preview.targetReserved}/{draft.preview.targetCapacity}; after transfer {draft.preview.targetReserved+1}/{draft.preview.targetCapacity}. {draft.preview.prerequisite?'Verified prerequisite: '+draft.preview.prerequisite:'No prerequisite required.'}</p>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm release and replacement together; no financial change.</label>
   <button type="button" style={button} disabled={!ready||busy||!confirmed} onClick={commit}>Commit atomic class transfer</button></section>}
  <label>Transfer command ID<input style={field} value={command} disabled={busy} onChange={e=>{setCommand(e.target.value);setReceipt(null);}}/></label>
  <button type="button" style={button} disabled={busy||!uuid(command)} onClick={reopen}>Reopen transfer receipt</button>
  {receipt&&<section style={box} aria-label="Recorded class transfer receipt"><strong>Original released; destination reserved</strong><p>{receipt.sourceDate} → {receipt.targetDate}<br/>Replacement <code>{receipt.replacementId}</code><br/>Receipt <code>{receipt.receiptId}</code></p>
   <p>Recorded {receipt.recordedAt}. Current replacement: {receipt.currentReplacementStatus} (version {receipt.currentReplacementVersion}).</p>
   <button type="button" style={button} disabled={!ready||busy} onClick={reload}>Refresh native class rosters</button></section>}
 </details>;
}
