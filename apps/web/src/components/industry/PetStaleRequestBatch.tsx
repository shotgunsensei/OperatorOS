'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/stale-request-batch';
const box={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x),hex=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
type Pin={requestId:string;requestVersion:number;visitId:string;visitVersion:number};type View={tenantId:string;reviewDigest:string;entries:(Pin&{petLabel:string;requestType:string;originalDate:string;originalTime:string;visitStatus:string})[]};
type Review={selected:Pin[];view:View;commandId:string};type Receipt={receiptId:string;commandId:string;reviewDigest:string;entries:(Pin&{closedVersion:number})[]};
const matches=(a:Pin,b:Pin)=>a.requestId===b.requestId&&a.requestVersion===b.requestVersion&&a.visitId===b.visitId&&a.visitVersion===b.visitVersion;
const terminal=['completed','cancelled','no_show'];
export function PetStaleRequestBatch({tenantId,records,ready,reload}:{tenantId:string;records:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),[selected,setSelected]=useState<string[]>([]),[review,setReview]=useState<Review|null>(null),[attempt,setAttempt]=useState<Review|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope),active=useRef<AbortController|null>(null);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const options=records.filter(r=>r.tenantId===tenantId&&r.kind==='staff_request_intake'&&r.status==='pending'&&r.version===1&&r.data.source==='in_person_verified'&&!records.some(x=>x.tenantId===tenantId&&['request_slot_review','request_slot_apply_receipt'].includes(x.kind)&&x.data.requestId===r.id)).flatMap(r=>{
  const v=records.find(x=>x.tenantId===tenantId&&x.kind==='service_booking'&&x.id===r.data.visitId&&terminal.includes(x.status)&&x.version>Number(r.data.visitVersion)&&x.data.petId===r.data.petId);
  return v?[{r,v,pin:{requestId:r.id,requestVersion:r.version,visitId:v.id,visitVersion:v.version}}]:[];
 });
 const clearReview=()=>{setReview(null);setConfirm(false);setReceipt(null);setMessage('');};
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setSelected([]);clearReview();setAttempt(null);setBusy(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();active.current=null;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(work:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const c=new AbortController(),identity=captureIdentity(user),live=()=>!c.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Organization changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.json() as {error?:unknown};if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=250?raw.error:'Current request unavailable.');return raw;};
  try{await work(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Current request unavailable.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 function prepare(){const rows=options.filter(o=>selected.includes(o.r.id));if(rows.length!==selected.length||rows.length<2||rows.length>8||attempt)return;const pins=rows.map(o=>o.pin).sort((a,b)=>a.requestId.localeCompare(b.requestId));clearReview();
  void run(async(call,live)=>{const v=await call('/preview',{selected:pins}) as View;if(!v||v.tenantId!==tenantId||!hex(v.reviewDigest)||!Array.isArray(v.entries)||v.entries.length!==pins.length||v.entries.some((p,i)=>!matches(p,pins[i])||!terminal.includes(p.visitStatus)||!['alternate_time','previsit_safety_review'].includes(p.requestType)||typeof p.petLabel!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.originalDate)||!/^\d{2}:\d{2}$/.test(p.originalTime)))throw Error('The exact terminal visit review does not match the selection.');
   if(live())setReview({selected:pins,view:v,commandId:crypto.randomUUID()});});
 }
 function commit(recover=false){const exact=recover?attempt:review;if(!exact||(!recover&&!confirm))return;setAttempt(exact);setReview(null);setConfirm(false);
  void run(async(call,live)=>{let raw:unknown;const lookup='/receipt?commandId='+exact.commandId;try{raw=await (recover?call(lookup):call('',{selected:exact.selected,reviewDigest:exact.view.reviewDigest,commandId:exact.commandId,confirmed:true}));}catch{if(!live())return;if(recover)throw Error('Exact receipt unavailable. Reopen before another write.');raw=await call(lookup);}
   const packet=raw as {tenantId:string;receipt:Receipt|null},r=packet?.receipt;if(packet?.tenantId!==tenantId)throw Error('Receipt scope changed.');
   if(r===null){if(live()){setAttempt(null);setMessage('No exact receipt found. Review the current queue before another action.');}return;}
   if(!r||!uuid(r.receiptId)||r.commandId!==exact.commandId||r.reviewDigest!==exact.view.reviewDigest||!Array.isArray(r.entries)||r.entries.length!==exact.selected.length||r.entries.some((x,i)=>!matches(x,exact.selected[i])||x.closedVersion!==x.requestVersion+1))throw Error('Exact stale request receipt not verified.');
   if(live()){setReceipt(r);setAttempt(null);setSelected([]);setMessage('Selected stale requests closed only. No clinical issue, appointment or billing outcome changed.');}
  });
 }
 if(!visible||options.length<2&&!attempt&&!receipt)return null;
 return <details aria-label="Close selected stale visit requests" style={box}><summary>Close selected requests for terminal visits</summary><p>Only verified in-person requests tied to a completed, cancelled or no-show appointment. Linked timing reviews and household requests must be reviewed individually. This closes obsolete request records, not a care concern.</p>
 {options.map(({r,v})=><label key={r.id}><input type="checkbox" checked={selected.includes(r.id)} disabled={!ready||busy||!!attempt||selected.length>=8&&!selected.includes(r.id)} onChange={()=>{setSelected(old=>old.includes(r.id)?old.filter(x=>x!==r.id):[...old,r.id]);clearReview();}}/> {records.find(p=>p.kind==='pet_profile'&&p.id===r.data.petId)?.title??'Existing pet'} | {r.data.requestType==='alternate_time'?'Timing':'Pre-visit review'} | {String(r.data.originalDate)} ({v.status.replaceAll('_',' ')})</label>)}
 <button type="button" style={button} disabled={!ready||busy||!!attempt||selected.length<2||selected.length>8} onClick={prepare}>Review selected stale requests</button>
 {review&&<section aria-label="Exact stale request review" style={box}>{review.view.entries.map(p=><p key={p.requestId}>{p.petLabel} | {p.originalDate} {p.originalTime} | native visit {p.visitStatus.replaceAll('_',' ')}</p>)}<label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm these obsolete request records only; no visit or care changes.</label><button style={buttonStyles.primary} type="button" disabled={!confirm||busy||!ready} onClick={()=>commit()}>Close exact selected requests</button></section>}
 {attempt&&!busy&&<button style={button} type="button" disabled={!ready} onClick={()=>commit(true)}>Recover exact closure receipt</button>}
 {receipt&&<section style={box} aria-label="Recorded stale request closure"><p>{receipt.entries.length} requests closed | Receipt <code>{receipt.receiptId}</code></p><button style={button} type="button" onClick={reload}>Refresh native requests</button></section>}
 {message&&<p role="status">{message}</p>}</details>;
}
