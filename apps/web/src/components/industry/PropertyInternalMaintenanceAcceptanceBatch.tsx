'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';

const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
type Source={workId:string;unitId:string;workVersion:number;unitVersion:number};
type Selected=Source&{taskId:string;taskVersion:number;title:string;unit:string;property:string;ownerName:string;resolution:string};
type Review={tenantId:string;selected:Selected[];digest:string};
type Outcome={workId:string;unitId:string;workVersion:number;taskId:string;taskVersion:number;receiptId:string};
type Receipt={id:string;requestId:string;accepted?:Outcome[];returned?:Outcome[]};
type Decision='accept'|'return';
type Pending={decision:Decision;requestId:string;orders:Source[];expectedDigest:string;reviewedWorkIds:string[];corrections:{workId:string;reason:string}[];independentlyReviewed:true};
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9-]{36}$/i.test(s);
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
function exactSource(a:Source,b:Source){return a.workId===b.workId&&a.unitId===b.unitId&&a.workVersion===b.workVersion&&a.unitVersion===b.unitVersion;}
export default function PropertyInternalMaintenanceAcceptanceBatch({tenantId,reviews,units,disabled,onChanged}:{tenantId:string;reviews:Row[];units:Row[];disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();
 const [chosen,setChosen]=useState<string[]>([]),[review,setReview]=useState<Review>(),[confirmed,setConfirmed]=useState<string[]>([]),
  [pending,setPending]=useState<Pending>(),[receipt,setReceipt]=useState<Receipt>(),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [decision,setDecision]=useState<Decision>('accept'),[reasons,setReasons]=useState<Record<string,string>>({});
 const running=useRef<AbortController|null>(null);
 const eligible=reviews.filter(w=>w.tenantId===tenantId&&w.status==='awaiting_acceptance'&&units.some(u=>u.tenantId===tenantId&&u.id===w.data.unitId&&u.status==='active'));
 const unitFor=(w:Row)=>units.find(u=>u.id===w.data.unitId);
 const source=(w:Row):Source=>({workId:w.id,workVersion:w.version,unitId:unitFor(w)!.id,unitVersion:unitFor(w)!.version});
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setChosen([]);setReview(undefined);setConfirmed([]);setReasons({});setDecision('accept');setPending(undefined);setReceipt(undefined);setBusy(false);setMessage('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenantId,user]);
 async function api(path:string,signal:AbortSignal,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error();
  const r=await fetch(base+path,{method:body?'POST':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenantId)throw Error();
  return await r.json() as unknown;
 }
 async function run(fn:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const controller=new AbortController(),identity=captureIdentity(user);running.current=controller;setBusy(true);setMessage('');
  const current=()=>identity()&&!controller.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  try{await fn(controller.signal,current);}catch{if(current())setMessage('Exact current evidence could not be verified. Check the original receipt or refresh the selected work.');}
  finally{if(running.current===controller){running.current=null;setBusy(false);}}
 }
 function preview(){
  const rows=eligible.filter(row=>chosen.includes(row.id));if(rows.length!==chosen.length||rows.length<2||rows.length>20)return;
  const orders=rows.map(source);
  void run(async(signal,current)=>{
   const {review:r}=await api('/accept-batch-review',signal,{orders}) as {review:Review};
   if(!r||r.tenantId!==tenantId||!Array.isArray(r.selected)||r.selected.length!==orders.length||
      !/^[a-f0-9]{64}$/.test(r.digest)||!orders.every(o=>r.selected.filter(s=>exactSource(s,o)&&uuid(s.taskId)&&Number.isInteger(s.taskVersion)&&
       typeof s.title==='string'&&typeof s.unit==='string'&&typeof s.property==='string'&&typeof s.ownerName==='string'&&typeof s.resolution==='string').length===1))throw Error();
   if(current()){setReview(r);setConfirmed([]);setReasons({});setDecision('accept');setReceipt(undefined);}
  });
 }
 function complete(write:boolean){
  if(!review)return;
  const d:Pending|undefined=write?{decision,requestId:crypto.randomUUID(),orders:review.selected.map(o=>({workId:o.workId,workVersion:o.workVersion,unitId:o.unitId,unitVersion:o.unitVersion})),
   expectedDigest:review.digest,reviewedWorkIds:confirmed,corrections:decision==='return'?review.selected.map(s=>({workId:s.workId,reason:(reasons[s.workId]??'').trim()})):[],independentlyReviewed:true}:pending;
  if(!d||write&&(pending||confirmed.length!==review.selected.length||d.decision==='return'&&d.corrections.some(c=>c.reason.length<8||c.reason.length>500)))return;
  void run(async(signal,current)=>{
   const path=d.decision==='return'?'/return-batch':'/accept-batch';
   if(write){
    setPending(d);
    const common={requestId:d.requestId,orders:d.orders,expectedDigest:d.expectedDigest,independentlyReviewed:d.independentlyReviewed};
    try{await api(path,signal,d.decision==='return'?{...common,corrections:d.corrections}:{...common,reviewedWorkIds:d.reviewedWorkIds});}catch{/* exact signed receipt below */}
   }
   const {receipt:r}=await api(path+'-receipts/'+d.requestId,signal) as {receipt:Receipt};
   const entries=d.decision==='return'?r?.returned:r?.accepted;
   if(!r||!uuid(r.id)||r.requestId!==d.requestId||!Array.isArray(entries)||entries.length!==review.selected.length||
     !review.selected.every(s=>entries.filter(a=>a.workId===s.workId&&a.unitId===s.unitId&&a.workVersion===s.workVersion+1&&a.taskId===s.taskId&&a.taskVersion===s.taskVersion+1&&uuid(a.receiptId)).length===1))throw Error();
   if(current()){setReceipt(r);setPending(undefined);setReview(undefined);setChosen([]);setConfirmed([]);setReasons({});
     setMessage(d.decision==='return'?'Returned '+entries.length+' independently reviewed internal orders for correction. Nothing was accepted or sent.':'Accepted '+entries.length+' independently reviewed native work orders. No notices or payments were made.');}
  });
 }
 if(!user||!uuid(tenantId)||eligible.length<2&&!review&&!receipt)return null;
 return <details style={{...pane,border:'1px solid currentColor',borderRadius:8,padding:12}}><summary>Review and accept several completed internal orders</summary>
  <section style={pane} aria-label="Independent internal work acceptance cohort">
   <p>Choose two to twenty completed internal staff orders. Review every actual current resolution independently, then accept or return for correction. Vendor-linked, self-completed, stale or unavailable entries will refuse the entire cohort.</p>
   {!review&&!receipt&&<>{eligible.map(w=><label key={w.id}><input type="checkbox" checked={chosen.includes(w.id)}
    disabled={disabled||busy||(!chosen.includes(w.id)&&chosen.length>=20)} onChange={e=>{const checked=e.target.checked;setChosen(ids=>checked?[...ids,w.id]:ids.filter(v=>v!==w.id));}}/>
    {' '+w.title+' · '+String(unitFor(w)?.data.unitCode)}</label>)}
    <button type="button" style={button} disabled={disabled||busy||chosen.length<2} onClick={preview}>Load exact completion evidence</button></>}
   {review&&<><label>Reviewed cohort action<select value={decision} disabled={disabled||busy||!!pending}
     onChange={e=>{setDecision(e.target.value==='return'?'return':'accept');setConfirmed([]);setReasons({});}}>
     <option value="accept">Accept completed work</option><option value="return">Return for correction</option></select></label>
    {review.selected.map(s=><article key={s.workId} style={pane}><strong>{s.title}</strong><span>{s.property} · {s.unit} · {s.ownerName}</span>
    <p style={{whiteSpace:'pre-wrap'}}>{s.resolution}</p>
    <label><input type="checkbox" checked={confirmed.includes(s.workId)} disabled={disabled||busy||!!pending} onChange={e=>{const checked=e.target.checked;setConfirmed(ids=>checked?[...ids,s.workId]:ids.filter(v=>v!==s.workId));}}/>
    I independently reviewed this exact completion.</label>
    {decision==='return'&&<label>Correction needed for {s.title}<small>Operational instructions only; no resident identity, access codes or private concern text.</small><textarea required minLength={8} maxLength={500} rows={3}
      style={{width:'100%',boxSizing:'border-box'}} value={reasons[s.workId]??''} disabled={disabled||busy||!!pending}
      onChange={e=>{const value=e.target.value;setReasons(current=>({...current,[s.workId]:value}));}}/></label>}
    </article>)}
    {!pending&&<button type="button" style={button} disabled={disabled||busy||confirmed.length!==review.selected.length||decision==='return'&&review.selected.some(s=>(reasons[s.workId]??'').trim().length<8)} onClick={()=>complete(true)}>{decision==='return'?'Return '+review.selected.length+' reviewed internal orders for correction':'Accept '+review.selected.length+' reviewed internal orders together'}</button>}
    {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>complete(false)}>Check original {pending.decision==='return'?'correction':'acceptance'} cohort receipt</button>}
    {!pending&&<button type="button" style={button} disabled={busy} onClick={()=>{setReview(undefined);setConfirmed([]);}}>Change selection</button>}</>}
   {message&&<p role="status">{message}</p>}
   {receipt&&<><p>Verified {receipt.returned?'correction':'acceptance'} cohort receipt: {receipt.id}</p><button type="button" style={button} disabled={disabled||busy} onClick={()=>{setReceipt(undefined);onChanged();}}>Refresh current visit agenda</button></>}
  </section>
 </details>;
}
