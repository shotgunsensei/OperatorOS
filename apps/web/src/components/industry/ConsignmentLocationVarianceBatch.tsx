'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

type Line={id:string;version:number;sku:string;title:string;status:string;binCode:string;outcome:'seen'|'missing'|'misplaced'};
const findings={located_in_expected_bin:'Located in expected bin',still_missing:'Still missing after search',located_elsewhere:'Located in a different bin',physically_quarantined:'Physically isolated in quarantine'} as const;
type Finding=keyof typeof findings;
type Draft={tag:string;outcome:Finding|'';bin:string;reason:string};
type Entry={stockId:string;expectedVersion:number;sku:string;outcome:Finding;observedBin:string|null;reason:string};
type Command={requestId:string;countId:string;cohortDigest:string;lines:Entry[];verified:true};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,sha=/^[a-f0-9]{64}$/,bin=/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/;
const panel={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,minWidth:0,boxSizing:'border-box' as const};
const clean=(s:string)=>s.trim().toUpperCase();
const empty=():Draft=>({tag:'',outcome:'',bin:'',reason:''});
export default function ConsignmentLocationVarianceBatch({tenantId,count,lines,ops,canEdit}:{tenantId:string;count:IndustryRecord;lines:Line[];ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [drafts,setDrafts]=useState<Record<string,Draft>>({}),[batch,setBatch]=useState<Command|null>(null),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const mounted=useRef(true),running=useRef(false);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const current=()=>mounted.current&&getActiveTenantId()===tenantId;
 const eligible=canEdit&&ops.canManage&&ops.consignmentLocationCount&&count.data.recordedByMe===false&&!ops.refreshRequired&&!ops.loading&&!ops.working&&current();
 const candidates=lines.filter(l=>l.outcome!=='seen'&&!ops.records.some(r=>r.kind==='location_count_review'&&r.data.countId===count.id&&r.data.stockId===l.id)&&ops.records.some(r=>r.tenantId===tenantId&&r.kind==='stock_item'&&r.id===l.id&&r.version===l.version&&r.data.sku===l.sku&&r.status===l.status&&r.data.binCode===l.binCode));
 const selected=candidates.filter(l=>Object.hasOwn(drafts,l.id));
 const valid=eligible&&reviewed&&selected.length===Object.keys(drafts).length&&selected.length>=2&&selected.length<=12&&sha.test(String(count.data.cohortDigest))&&selected.every(l=>{const d=drafts[l.id],b=clean(d.bin);return clean(d.tag)===clean(l.sku)&&!!d.outcome&&d.reason.trim().length>=8&&d.reason.trim().length<=240&&(d.outcome==='still_missing'||bin.test(b)&&(d.outcome==='located_in_expected_bin'?b===l.binCode:b!==l.binCode));});
 const reset=()=>{setReviewed(false);setNotice('');setError('');};
 function update(id:string,patch:Partial<Draft>){if(!eligible||busy||batch)return;reset();setDrafts(old=>({...old,[id]:{...old[id],...patch}}));}
 async function run(recover=false){
  if(running.current||!current()||recover&&!batch||!recover&&(!valid||batch))return;
  const command=batch??{requestId:crypto.randomUUID(),countId:count.id,cohortDigest:String(count.data.cohortDigest),lines:selected.map(l=>{const d=drafts[l.id];return {stockId:l.id,expectedVersion:l.version,sku:l.sku,outcome:d.outcome as Finding,observedBin:d.outcome==='still_missing'?null:clean(d.bin),reason:d.reason.trim()};}).sort((a,b)=>a.stockId.localeCompare(b.stockId)),verified:true as const};
  running.current=true;setBusy(true);setBatch(command);setError('');
  try{const path='/api/modules/consignment/industry-operations/location-count-variance-batch',r=await fetch(path+(recover?'?requestId='+encodeURIComponent(command.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,...(recover?{}:{'Content-Type':'application/json'})},...(recover?{}:{body:JSON.stringify(command)})}),d=await r.json();if(!current())return;
   if(!r.ok||!uuid.test(d.receiptId)||d.requestId!==command.requestId||d.countId!==command.countId||d.cohortDigest!==command.cohortDigest||!Array.isArray(d.lines)||d.lines.length!==command.lines.length||!command.lines.every(l=>d.lines.filter((o:Entry&{reviewId:string})=>uuid.test(o.reviewId)&&o.stockId===l.stockId&&o.expectedVersion===l.expectedVersion&&o.sku===l.sku&&o.outcome===l.outcome&&o.observedBin===l.observedBin).length===1))throw Error('Original independent review batch not confirmed. Check its retained reference before any new review.');
   setBatch(null);setDrafts({});setReviewed(false);setNotice('Confirmed '+command.lines.length+' independent review receipts. Original count and stock remain unchanged. Open individual findings for any separately authorized bin correction.');ops.reload();
  }catch(e){if(current())setError(e instanceof Error?e.message:'Original variance batch not confirmed.');}finally{running.current=false;if(current())setBusy(false);}
 }
 if(count.data.recordedByMe!==false||candidates.length<2&&!batch&&!notice)return null;
 return <details style={panel} data-testid="consignment-location-variance-batch"><summary>Independently investigate several exact count discrepancies</summary><p>Review 2–12 actual missing or misplaced tags from this sealed count. Record each separate physical finding together. No automatic location correction, write-off or financial action occurs.</p>
 {candidates.map(l=>{const d=drafts[l.id];return <section key={l.id} style={panel}><label><input type="checkbox" checked={!!d} disabled={!eligible||busy||!!batch||!d&&Object.keys(drafts).length>=12} onChange={e=>{reset();setDrafts(old=>{const next={...old};if(e.target.checked)next[l.id]=empty();else delete next[l.id];return next;});}}/> {l.sku} · {l.title} · original {l.outcome}</label>{d&&<><label>Scan actual tag or enter exact original tag when still missing<input style={field} value={d.tag} maxLength={48} disabled={!eligible||busy||!!batch} onChange={e=>update(l.id,{tag:e.target.value})}/></label><label>Independent physical finding<select style={field} value={d.outcome} disabled={!eligible||busy||!!batch} onChange={e=>update(l.id,{outcome:e.target.value as Finding,bin:''})}><option value="">Choose observed finding</option>{Object.entries(findings).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>{d.outcome&&d.outcome!=='still_missing'&&<label>Observed physical bin<input style={field} value={d.bin} disabled={!eligible||busy||!!batch} onChange={e=>update(l.id,{bin:e.target.value})}/></label>}<label>Separate observed reason<textarea style={field} rows={2} maxLength={240} value={d.reason} disabled={!eligible||busy||!!batch} onChange={e=>update(l.id,{reason:e.target.value})}/></label></>}</section>;})}
 <strong>{Object.keys(drafts).length} selected</strong><label><input type="checkbox" checked={reviewed} disabled={!eligible||busy||!!batch} onChange={e=>setReviewed(e.target.checked)}/> I am a different authorized manager and independently investigated every selected exact original tag, physical finding and reason.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!valid||busy||!!batch} onClick={()=>void run()}>Record independent variance review batch</button>{batch&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(true)}>Recover original variance review batch</button>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</details>;
}
