'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const root='/api/modules/hoa-property-management/assessment-reviews';
type Summary={id:string;label:string;effectiveOn:string;centsPerUnit:number;unitCount:number};
type Review=Summary&{reviewDigest:string;totalCents:number;state:'previewed'|'approved';approvedAt:string|null;units:{unitId:string;ownershipReceiptId:string}[];planningScope?:{scopeDigest:string;excluded:{unitLabel:string;unitId:string;reason:string;unitVersion:number}[]}};
type Entry={reviewId:string;reviewDigest:string;scopeDigest?:string};
const money=(n:number)=>'$'+(n/100).toFixed(2);
const exact=(row:Review,entry:Entry)=>row.id===entry.reviewId&&row.reviewDigest===entry.reviewDigest&&row.planningScope?.scopeDigest===entry.scopeDigest&&row.state==='approved'&&!!row.approvedAt;
export default function PropertyAssessmentPendingDesk({tenantId,units,onOpen}:{tenantId:string;units:{id:string;name:string}[];onOpen:(id:string)=>void}){
 const [items,setItems]=useState<Summary[]>([]),[more,setMore]=useState(false),[loaded,setLoaded]=useState(false),[reviewed,setReviewed]=useState<Record<string,Review>>({}),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[uncertain,setUncertain]=useState<Entry[]|null>(null);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function req<T>(signal:AbortSignal,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(root+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;if(!response.ok)throw response.status;const result=await response.json() as T;if(getActiveTenantId()!==tenantId)throw 403;return result;
 }
 async function run(operation:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setMessage('');
  try{await operation(c.signal);}catch(e){if(!c.signal.aborted){if([401,403,404].includes(e as number)){setItems([]);setReviewed({});setSelected([]);setUncertain(null);setLoaded(false);}setMessage(e===409?'A review changed, was already approved, or overlaps another selected review on the same unit/date. Reload and verify each source.':'Could not confirm the selected reviews. Current authorization and exact source are required.');}}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function load(){void run(async signal=>{const result=await req<{reviews:Summary[];more:boolean}>(signal,'/pending');if(!signal.aborted){setItems(result.reviews);setMore(result.more);setLoaded(true);setReviewed({});setSelected([]);setUncertain(null);}});}
 function open(id:string){void run(async signal=>{const row=await req<Review>(signal,'/'+encodeURIComponent(id));if(row.id!==id||row.state!=='previewed')throw 409;if(!signal.aborted)setReviewed(previous=>({...previous,[id]:row}));});}
 function submit(){if(selected.length<2||selected.length>8||uncertain)return;
  const entries=selected.map(id=>({reviewId:id,reviewDigest:reviewed[id].reviewDigest,...(reviewed[id].planningScope?{scopeDigest:reviewed[id].planningScope!.scopeDigest}:{})}));
  void run(async signal=>{setUncertain(entries);try{const result=await req<{reviews:Review[];internalOnly:true}>(signal,'/confirm-batch',{reviews:entries,internalOnlyConfirmed:true});if(signal.aborted)return;if(result.internalOnly!==true||result.reviews.length!==entries.length||!entries.every(e=>result.reviews.filter(row=>exact(row,e)).length===1))throw new Error('Receipt mismatch');setMessage('Selected internal reviews approved together. No charges, balances or notices were created.');setUncertain(null);setItems(previous=>previous.filter(row=>!selected.includes(row.id)));setReviewed({});setSelected([]);}catch(e){if(signal.aborted)return;if(typeof e==='number'&&[400,401,403,404,409].includes(e)){setUncertain(null);throw e;}setMessage('The result was not confirmed. Check retained exact records before taking another action.');}});
 }
 function recover(){if(!uncertain)return;void run(async signal=>{const rows=await Promise.all(uncertain.map(e=>req<Review>(signal,'/'+encodeURIComponent(e.reviewId))));if(signal.aborted)return;const count=uncertain.filter(e=>rows.some(row=>exact(row,e))).length;setMessage(count===uncertain.length?'All specified reviews are currently approved with their exact digests. Original batch attribution is not asserted. No charges or balances were created.':`${count} of ${uncertain.length} exact reviews are currently approved. Reload and independently review any remaining drafts.`);setUncertain(null);setItems([]);setReviewed({});setSelected([]);setLoaded(false);});}
 return <section aria-label="Pending assessment review coordination" style={{display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
 <h3>Pending assessment reviews</h3><p>Resume saved reviews or explicitly confirm 2–8 distinct scenarios together. Internal planning only, not billing.</p>
 <div><button type="button" disabled={busy||!!uncertain} onClick={load}>Load pending assessment reviews</button></div>
 {message&&<p role="status">{message}</p>}{uncertain&&<button type="button" disabled={busy} onClick={recover}>Check exact retained review states</button>}
 {loaded&&!items.length&&<p>No pending assessment reviews.</p>}{more&&<p>Showing up to 50 recent drafts.</p>}
 {items.map(item=>{const row=reviewed[item.id];return <article key={item.id} style={{border:'1px solid currentColor',borderRadius:8,padding:8,minWidth:0}}><h4>{item.label}</h4><p>{item.effectiveOn} · {money(item.centsPerUnit)} per unit · {item.unitCount} units</p><button type="button" disabled={busy||!!uncertain} onClick={()=>onOpen(item.id)}>Open individual review</button>{!row&&<button type="button" disabled={busy||!!uncertain} onClick={()=>open(item.id)}>Inspect {item.label}</button>}{row&&<div><p>Exact internal total {money(row.totalCents)}; effective {row.effectiveOn}.</p><ul>{row.units.map(pin=><li key={pin.unitId}>{units.find(u=>u.id===pin.unitId)?.name??pin.unitId}: ownership receipt {pin.ownershipReceiptId}</li>)}</ul>{row.planningScope&&<><p>Planning exclusions only, not waivers:</p><ul>{row.planningScope.excluded.map(e=><li key={e.unitId}>{e.unitLabel}: {e.reason.replaceAll('_',' ')} (version {e.unitVersion})</li>)}</ul></>}<label><input type="checkbox" disabled={busy||!!uncertain||selected.length>=8&&!selected.includes(row.id)} checked={selected.includes(row.id)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,row.id]:ids.filter(id=>id!==row.id))}/> I verified {item.label}, its exact ownership and amount for internal review only.</label></div>}</article>;})}
 {selected.length>=2&&<button type="button" disabled={busy||!!uncertain} onClick={submit}>Approve selected internal reviews ({selected.length})</button>}
 </section>;
}
