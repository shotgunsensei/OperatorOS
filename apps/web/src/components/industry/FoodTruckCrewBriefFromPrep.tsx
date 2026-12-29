'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Input={stopVersion:number;previousRevision:number;tasks:{id:string;version:number}[];extra:string};
type Review={tenantId:string;actorId:string;stopId:string;stopVersion:number;revision:number;basis:string;instructions:string};
type Command=Input&{requestId:string;basis:string;reviewed:true};
type Marker={command:Command;review:Review};
type Receipt={tenantId:string;id:string;stopId:string;requestId:string;revision:number;basis:string;instructions:string;recordedAt:string};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x),hash=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const,color:semantic.text};
const validReview=(v:Review,tenant:string,stop:string)=>v&&v.tenantId===tenant&&v.stopId===stop&&uuid(v.actorId)&&Number.isSafeInteger(v.stopVersion)&&v.stopVersion>0&&Number.isSafeInteger(v.revision)&&v.revision>0&&hash(v.basis)&&typeof v.instructions==='string'&&v.instructions.length>=1&&v.instructions.length<=1200;
function validMarker(m:Marker,tenant:string,stop:string){const c=m?.command,v=m?.review;return !!c&&validReview(v,tenant,stop)&&uuid(c.requestId)&&c.basis===v.basis&&c.stopVersion===v.stopVersion&&c.previousRevision+1===v.revision&&c.reviewed===true&&typeof c.extra==='string'&&c.extra.trim()===c.extra&&c.extra.length<=400&&Array.isArray(c.tasks)&&c.tasks.length>=1&&c.tasks.length<=12&&c.tasks.every(t=>uuid(t.id)&&Number.isSafeInteger(t.version)&&t.version>0)&&new Set(c.tasks.map(t=>t.id)).size===c.tasks.length;}
export default function FoodTruckCrewBriefFromPrep({stop,records,previousRevision,disabled,onSaved,onBlocked}:{stop:IndustryRecord;records:IndustryRecord[];previousRevision:number;disabled:boolean;onSaved:()=>void;onBlocked:(value:boolean)=>void}){
 const tenant=stop.tenantId,path='/api/modules/food-truck-ops/industry-operations/crew-prep-brief/'+encodeURIComponent(stop.id),storage='food-prep-crew-brief-v1:'+tenant+':'+stop.id;
 const [picked,setPicked]=useState<string[]>([]),[extra,setExtra]=useState(''),[review,setReview]=useState<{input:Input;value:Review}|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Marker|null>(null),[loaded,setLoaded]=useState(false),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenant,stop.id,stop.version,previousRevision]),latest=useRef(scope);latest.current=scope;const lock=useRef<AbortController|null>(null),details=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{setLoaded(false);setPending(null);setBlocked(false);setReview(null);setConfirmed(false);setPicked([]);setExtra('');setBusy(false);try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;if(!validMarker(m,tenant,stop.id))throw Error();setPending(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}finally{setLoaded(true);}return()=>{lock.current?.abort();lock.current=null;};},[scope,storage,tenant,stop.id]);
 useEffect(()=>{onBlocked(!!pending||blocked);return()=>onBlocked(false);},[pending,blocked,onBlocked]);
 const active=['planned','prepping','serving'].includes(stop.status);
 const tasks=records.filter(r=>r.tenantId===tenant&&r.kind==='prep_item'&&r.data.eventId===stop.id&&['pending','blocked','ready'].includes(r.status));
 const disabledHere=disabled||busy||blocked||!loaded;
 const clear=()=>{setReview(null);setConfirmed(false);setNotice('');};
 async function request(signal:AbortSignal,suffix:string,body?:Input|Command){const r=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error('The exact crew edition was not confirmed. Refresh before reviewing a new one, or check its saved original reference.');return r.json();}
 async function run(fn:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){if(disabledHere||lock.current||!navigator.onLine||getActiveTenantId()!==tenant)return;const c=new AbortController();lock.current=c;setBusy(true);setNotice('');const current=()=>!c.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenant;
  try{await fn(c.signal,current);}catch(e){if(current())setNotice(e instanceof Error?e.message:'Original crew edition could not be confirmed.');}finally{if(lock.current===c){lock.current=null;setBusy(false);}}}
 async function preview(){if(!active)return;const ordered=picked.map(k=>tasks.find(r=>r.id+':'+r.version===k));if(ordered.length<1||ordered.length>12||ordered.some(r=>!r))return;const input={stopVersion:stop.version,previousRevision,tasks:ordered.map(r=>({id:r!.id,version:r!.version})),extra:extra.trim()};clear();await run(async(signal,current)=>{const r=await request(signal,'/preview',input) as Review;if(!current())return;if(!validReview(r,tenant,stop.id)||r.stopVersion!==stop.version||r.revision!==previousRevision+1)throw Error('Exact crew edition changed. Refresh before publishing.');setReview({input,value:r});});}
 async function publish(readOnly=false){const m=pending??(review&&confirmed?{command:{...review.input,requestId:crypto.randomUUID(),basis:review.value.basis,reviewed:true as const},review:review.value}:null);if(!m||!validMarker(m,tenant,stop.id))return;await run(async(signal,current)=>{
   const old=sessionStorage.getItem(storage),exact=JSON.stringify(m);if(old&&old!==exact)throw Error('Resolve the existing crew edition before publishing another.');sessionStorage.setItem(storage,exact);setPending(m);
   const r=await request(signal,readOnly?'/receipts/'+encodeURIComponent(m.command.requestId):'',readOnly?undefined:m.command) as Receipt;
   if(!current()||r.tenantId!==tenant||r.stopId!==stop.id||r.id!==m.command.requestId||r.requestId!==m.command.requestId||r.revision!==m.review.revision||r.basis!==m.review.basis||r.instructions!==m.review.instructions||!Number.isFinite(Date.parse(r.recordedAt))||sessionStorage.getItem(storage)!==exact)throw Error('Exact original crew edition not verified.');
   sessionStorage.removeItem(storage);setPending(null);setReview(null);setConfirmed(false);setPicked([]);setExtra('');setNotice('Edition '+r.revision+' published from the reviewed native prep list. Earlier acknowledgements stay on their original editions.');onSaved();
  });}
 if(!pending&&!blocked&&(!tasks.length||!active))return null;
 return <details ref={details}><summary>Publish a crew briefing from current prep</summary><section aria-label="Prepare crew briefing from actual prep" style={panel}>
  <p>Choose the exact current prep tasks that the crew needs to know about. The server includes current venue, crew lead, quantities, owners, actual recorded readiness and handoff notes; review the complete new edition before publishing. No email, text, checkout or stock change.</p>
  {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Saved original crew edition is unavailable. Resolve it before starting another.</p>}
  {pending?<><p>Original reference {pending.command.requestId}</p><button type="button" style={button} disabled={disabledHere} onClick={()=>void publish(true)}>Check original prep crew briefing</button><button type="button" style={button} disabled={disabledHere} onClick={()=>void publish()}>Retry exact original prep crew briefing</button></>:active&&<>
   {tasks.map(t=>{const k=t.id+':'+t.version;return <label key={k} style={{display:'flex',gap:8,alignItems:'center',minHeight:44}}><input type="checkbox" checked={picked.includes(k)} disabled={disabledHere||picked.length>=12&&!picked.includes(k)} onChange={e=>{const checked=e.currentTarget.checked;setPicked(v=>checked?[...v,k]:v.filter(x=>x!==k));clear();}}/> Include {t.title} · {String(t.data.quantity)} {String(t.data.unit)} · {t.status}</label>;})}
   <label>Additional operational crew note<textarea value={extra} maxLength={400} disabled={disabledHere} onChange={e=>{setExtra(e.currentTarget.value);clear();}} style={{width:'100%',boxSizing:'border-box',minHeight:60}}/></label>
   <button type="button" style={button} disabled={disabledHere||!picked.length} onClick={()=>void preview()}>Review exact prep briefing edition</button>
   {review&&<section aria-label="Exact new prep crew edition" style={panel}><strong>Edition {review.value.revision}</strong><p style={{whiteSpace:'pre-wrap'}}>{review.value.instructions}</p><label><input type="checkbox" checked={confirmed} disabled={disabledHere} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I reviewed the complete current prep instructions and authorize this new crew edition.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={disabledHere||!confirmed} onClick={()=>void publish()}>Publish reviewed prep crew briefing</button></section>}
  </>}
 </section></details>;
}
