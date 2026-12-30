'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const base='/api/modules/hoa-property-management/operations-blockers/clearance-cohort';
type Pin={unitId:string;workId:string;workVersion:number};
export type BlockerWorkOption=Pin&{label:string};
type Blocker={id:string;workVersion:number;sourceDigest:string;kind:string;receiptHash:string;clearanceHash:string|null;operationalEvidenceOnly:boolean;reviewedAt:string|null};
type Reviewed=Pin&{status:string;blocker:Blocker};type Confirmed=Pin&{eventId:string;receiptHash:string;independentEvidenceConfirmed:true};type Result=Omit<Confirmed,'independentEvidenceConfirmed'>&{blocker:Blocker};
const kinds:Record<string,string>={'scope-confirmation':'Scope confirmation','site-readiness':'Site readiness','schedule-confirmation':'Schedule confirmation','work-evidence':'Work evidence'};
const box={...cardStyle,minWidth:0,display:'grid',gap:8,padding:12,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const hex=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const same=(a:Pin,b:Pin)=>a.workId===b.workId&&a.unitId===b.unitId&&a.workVersion===b.workVersion;
const checked=(x:Blocker,p:Pin)=>x&&uuid(x.id)&&x.workVersion===p.workVersion&&hex(x.sourceDigest)&&hex(x.receiptHash)&&Object.hasOwn(kinds,x.kind)&&x.operationalEvidenceOnly===true;
export function PropertyBlockerClearanceCohort({tenantId,options,onChanged}:{tenantId:string;options:BlockerWorkOption[];onChanged:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),[selection,setSelection]=useState<string[]>([]),[view,setView]=useState<Reviewed[]|null>(null),[confirmed,setConfirmed]=useState<string[]>([]),[attempt,setAttempt]=useState<{pins:Confirmed[];view:Reviewed[]}|null>(null),[receipt,setReceipt]=useState<Result[]|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope),active=useRef<AbortController|null>(null);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const clearReview=()=>{setView(null);setConfirmed([]);setReceipt(null);setMessage('');};
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setSelection([]);clearReview();setAttempt(null);setBusy(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();active.current=null;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(work:(call:(path:string,method:'POST'|'PUT',body:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||active.current||!navigator.onLine)return;const c=new AbortController(),identity=captureIdentity(user),live=()=>!c.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setMessage('');
  const call=async(path:string,method:'POST'|'PUT',body:object)=>{if(!live())throw Error();const r=await fetch(base+path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<unknown>;};
  try{await work(call,live);}catch{if(live())setMessage('Current blocker cohort is unavailable or changed. Review exact evidence before another write.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 function prepare(){const pins=options.filter(r=>selection.includes(r.workId)).map(({unitId,workId,workVersion})=>({unitId,workId,workVersion})).sort((a,b)=>a.workId.localeCompare(b.workId));if(pins.length!==selection.length||pins.length<2||pins.length>8||attempt)return;clearReview();
  void run(async(call,live)=>{const r=await call('/preview','POST',{items:pins}) as {items:Reviewed[]};if(!Array.isArray(r?.items)||r.items.length!==pins.length||r.items.some((x,i)=>!same(x,pins[i])||!checked(x.blocker,x)||x.blocker.clearanceHash!==null||!['reported','assigned','scheduled','awaiting_acceptance'].includes(x.status)))throw Error();if(live())setView(r.items);});
 }
 function save(recover=false){const exact=recover?attempt:view&&confirmed.length===view.length?{view,pins:view.map(x=>({unitId:x.unitId,workId:x.workId,workVersion:x.workVersion,eventId:x.blocker.id,receiptHash:x.blocker.receiptHash,independentEvidenceConfirmed:true as const}))}:null;
  if(!exact)return;setAttempt(exact);setView(null);setConfirmed([]);
  void run(async(call,live)=>{let raw:unknown;try{raw=await call(recover?'/recover':'',recover?'POST':'PUT',{items:exact.pins});}catch{if(!live())return;if(recover)throw Error();raw=await call('/recover','POST',{items:exact.pins});}
   const r=raw as {items:Result[];written:boolean};if(!Array.isArray(r?.items)||r.items.length!==exact.pins.length||typeof r.written!=='boolean'||recover&&r.written||r.items.some((x,i)=>{const p=exact.pins[i],v=exact.view[i];return !same(x,p)||x.eventId!==p.eventId||x.receiptHash!==p.receiptHash||!checked(x.blocker,p)||x.blocker.id!==p.eventId||x.blocker.receiptHash!==p.receiptHash||x.blocker.sourceDigest!==v.blocker.sourceDigest||x.blocker.kind!==v.blocker.kind||!hex(x.blocker.clearanceHash)||!x.blocker.reviewedAt||!Number.isFinite(Date.parse(x.blocker.reviewedAt));}))throw Error();
   if(live()){setReceipt(r.items);setAttempt(null);setSelection([]);setMessage('Exact independent clearance exists for each selected current blocker. Native work stages and schedules were not changed.');}});
 }
 if(!visible||options.length<2&&!attempt&&!receipt)return null;
 return <details aria-label="Independent work blocker cohort" style={box}><summary>Review several work blockers together</summary><p>Choose 2–8 active work orders. Every blocker must be current, filed by a different manager, and independently verified as no longer present. This records operational evidence only.</p>
 {options.map(o=><label key={o.workId}><input type="checkbox" checked={selection.includes(o.workId)} disabled={busy||!!attempt||selection.length>=8&&!selection.includes(o.workId)} onChange={()=>{setSelection(old=>old.includes(o.workId)?old.filter(v=>v!==o.workId):[...old,o.workId]);clearReview();}}/> {o.label}</label>)}
 <button type="button" style={button} disabled={busy||!!attempt||selection.length<2} onClick={prepare}>Review exact selected blockers</button>
 {view&&<section aria-label="Reviewed independent blockers" style={box}>{view.map(x=><label key={x.workId}><strong>{options.find(o=>o.workId===x.workId)?.label??'Exact work'} | {kinds[x.blocker.kind]}</strong><br/><input type="checkbox" checked={confirmed.includes(x.workId)} onChange={()=>setConfirmed(old=>old.includes(x.workId)?old.filter(v=>v!==x.workId):[...old,x.workId])}/> I independently verified this exact blocker no longer exists.</label>)}<button type="button" style={buttonStyles.primary} disabled={busy||confirmed.length!==view.length} onClick={()=>save()}>Record selected independent clearances</button></section>}
 {attempt&&!busy&&<button type="button" style={button} onClick={()=>save(true)}>Check exact selected clearances</button>}
 {receipt&&<section style={box} aria-label="Recorded independent clearances">{receipt.map(x=><p key={x.eventId}>{options.find(o=>o.workId===x.workId)?.label??'Exact work'}: clearance <code>{x.blocker.clearanceHash}</code></p>)}<button type="button" style={button} onClick={onChanged}>Refresh native blocker desk</button></section>}
 {message&&<p role="status">{message}</p>}</details>;
}
