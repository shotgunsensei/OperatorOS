'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {BlockerWorkOption} from './PropertyBlockerClearanceCohort';
const base='/api/modules/hoa-property-management/operations-blockers/filing-cohort';
const kinds={'scope-confirmation':'Scope needs confirmation','site-readiness':'Site readiness not verified','schedule-confirmation':'Schedule not confirmed','work-evidence':'Work evidence incomplete'} as const;
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
type Pin=Omit<BlockerWorkOption,'label'>;
type Reviewed=Pin&{status:string;sourceDigest:string};
type Entry=Pin&{eventId:string;sourceDigest:string;kind:keyof typeof kinds;exactWorkBlockerConfirmed:true};
type Pending={batchId:string;items:Entry[]};
const same=(x:Pin,y:Pin)=>x.workId===y.workId&&x.unitId===y.unitId&&x.workVersion===y.workVersion;
export default function PropertyBlockerFilingCohort({tenantId,options,onChanged}:{tenantId:string;options:BlockerWorkOption[];onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const active=useRef<AbortController|null>(null);
 const [selected,setSelected]=useState<string[]>([]),[review,setReview]=useState<Reviewed[]|null>(null),[kindsByWork,setKindsByWork]=useState<Record<string,keyof typeof kinds>>({}),[confirmed,setConfirmed]=useState<string[]>([]),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setSelected([]);setReview(null);setKindsByWork({});setConfirmed([]);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{active.current?.abort();active.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 async function run(op:(api:(path:string,body:object,method:'PUT'|'POST')=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||active.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body:object,method:'PUT'|'POST')=>{if(!current())throw Error();const r=await fetch(base+path,{method,signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact blocker filing is unavailable or changed. Refresh current orders or check the original receipt.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 function prepare(){const pins=options.filter(o=>selected.includes(o.workId)).map(({unitId,workId,workVersion})=>({unitId,workId,workVersion})).sort((a,b)=>a.workId.localeCompare(b.workId));if(pending||pins.length!==selected.length||pins.length<2||pins.length>8)return;setReview(null);setConfirmed([]);
  void run(async(api,current)=>{const r=await api('/preview',{items:pins},'POST');if(!Array.isArray(r.items)||r.items.length!==pins.length||!r.items.every((x:Reviewed,i:number)=>same(x,pins[i])&&/^[a-f0-9]{64}$/.test(x.sourceDigest)&&['reported','assigned','scheduled','awaiting_acceptance'].includes(x.status)))throw Error();if(current()){setReview(r.items);setKindsByWork(Object.fromEntries(pins.map(p=>[p.workId,'site-readiness'] as const)));}});}
 function save(write:boolean){
  const cmd:Pending|null=write&&review?{batchId:crypto.randomUUID(),items:review.map(r=>({unitId:r.unitId,workId:r.workId,workVersion:r.workVersion,sourceDigest:r.sourceDigest,eventId:crypto.randomUUID(),kind:kindsByWork[r.workId],exactWorkBlockerConfirmed:true}))}:pending;
  if(!cmd||write&&(!review||confirmed.length!==review.length||pending))return;
  void run(async(api,current)=>{const path='/'+cmd.batchId,body={items:cmd.items};
   if(write){setPending(cmd);try{await api(path,body,'PUT');}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setReview(null);setConfirmed([]);}throw e;}}}
   const r=await api(path+'/recover',body,'POST');if(r.batchId!==cmd.batchId||!Array.isArray(r.items)||r.items.length!==cmd.items.length||!cmd.items.every(e=>r.items.filter((x:any)=>same(x,e)&&x.eventId===e.eventId&&x.sourceDigest===e.sourceDigest&&x.kind===e.kind&&x.blocker?.id===e.eventId&&x.blocker.workVersion===e.workVersion&&x.blocker.kind===e.kind&&x.blocker.sourceDigest===e.sourceDigest&&/^[a-f0-9]{64}$/.test(x.blocker.receiptHash)&&x.blocker.clearanceHash===null&&x.blocker.operationalEvidenceOnly===true).length===1))throw Error();
   if(current()){setPending(null);setReview(null);setConfirmed([]);setSelected([]);setMessage('Recorded '+r.items.length+' separately verified operational blockers. Independent clearance is still required; work and schedule unchanged.');onChanged();}
  });
 }
 if(!user||options.length<2&&!pending)return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Record verified blockers for several work orders</summary><section aria-label="Operational blocker filing cohort" style={pane}>
 <p>Review exact current native orders affected by a real operational blocker. Each needs separate confirmation and independent clearance later. No assignment, work stage, access or schedule changes.</p>
 {options.map(o=><label key={o.workId}><input type="checkbox" checked={selected.includes(o.workId)} disabled={busy||!!pending||(!selected.includes(o.workId)&&selected.length>=8)} onChange={e=>{setSelected(prior=>e.target.checked?[...prior,o.workId]:prior.filter(id=>id!==o.workId));setReview(null);setConfirmed([]);}}/> {o.label}</label>)}
 <button type="button" style={button} disabled={busy||!!pending||selected.length<2} onClick={prepare}>Review exact work orders for blockers</button>
 {review&&<>{review.map(r=><fieldset key={r.workId} disabled={busy||!!pending} style={pane}><legend>{options.find(o=>o.workId===r.workId)?.label??'Exact work order'}</legend>
 <label>Observed blocker type<select value={kindsByWork[r.workId]} onChange={e=>{setKindsByWork(old=>({...old,[r.workId]:e.target.value as keyof typeof kinds}));setConfirmed(old=>old.filter(id=>id!==r.workId));}}>{Object.entries(kinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
 <label><input type="checkbox" checked={confirmed.includes(r.workId)} onChange={e=>setConfirmed(prior=>e.target.checked?[...prior,r.workId]:prior.filter(id=>id!==r.workId))}/> I verified this blocker for this exact order version.</label></fieldset>)}
 {!pending&&<button type="button" style={button} disabled={busy||confirmed.length!==review.length} onClick={()=>save(true)}>Record all separately verified blockers</button>}</>}
 {pending&&<button type="button" style={button} disabled={busy} onClick={()=>save(false)}>Check original blocker filing receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
