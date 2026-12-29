'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const panel={...cardStyle,padding:space.sm,display:'grid',minWidth:0,gap:space.sm,overflowWrap:'anywhere' as const},path='/api/modules/consignment/industry-operations/location-count-bin-correction-batch';
const bin=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
type Pin={reviewId:string;stockId:string;expectedVersion:number;sku:string;from:string;to:string};
type Command={requestId:string;countId:string;cohortDigest:string;lines:(Pin&{reason:string})[];reviewed:true};
function getCandidates(count:IndustryRecord,records:IndustryRecord[]):Pin[]{
 try{const source=JSON.parse(String(count.data.lines)) as Array<{id:string;version:number;sku:string;status:string;binCode:string;outcome:string}>;
 if(count.data.recordedByMe!==false||count.status!=='recorded'||count.version!==1||!Array.isArray(source)||source.length!==count.data.expectedCount||source.length>24||!bin(count.data.bin)||!/^[a-f0-9]{64}$/.test(String(count.data.cohortDigest)))return [];
 const scoped=records.filter(r=>r.tenantId===count.tenantId),stock=scoped.filter(r=>['stock_item','owned_stock_item'].includes(r.kind));
 return source.flatMap(l=>{
  if(!['missing','misplaced'].includes(l.outcome)||!uuid(l.id)||typeof l.sku!=='string'||l.binCode!==count.data.bin||l.status!==count.data.stage)return [];
  const matches=matchConsignmentTag(stock,l.sku),item=matches[0],reviews=scoped.filter(r=>r.kind==='location_count_review'&&r.data.countId===count.id&&r.data.stockId===l.id),r=reviews[0];
  if(matches.length!==1||item.kind!=='stock_item'||item.id!==l.id||item.version!==l.version||item.status!==l.status||item.data.sku!==l.sku||item.data.binCode!==l.binCode||reviews.length!==1||r.status!=='reviewed'||r.version!==1||r.data.recordedByMe!==true||r.data.outcome!=='located_elsewhere'||r.data.expectedVersion!==l.version||r.data.sku!==l.sku||r.data.expectedStatus!==l.status||r.data.expectedBin!==l.binCode||r.data.originalOutcome!==l.outcome||!bin(r.data.observedBin)||r.data.observedBin===l.binCode)return [];
  return [{reviewId:r.id,stockId:l.id,expectedVersion:l.version,sku:l.sku,from:l.binCode,to:r.data.observedBin}];
 });
 }catch{return [];}
}
export default function ConsignmentLocationCorrectionBatch({tenantId,count,ops,canEdit}:{tenantId:string;count:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [scan,setScan]=useState(''),[selection,setSelection]=useState<Pin[]>([]),[reason,setReason]=useState(''),[reviewed,setReviewed]=useState(''),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[info,setInfo]=useState('');
 const input=useRef<HTMLInputElement>(null),running=useRef(false),active=()=>getActiveTenantId()===tenantId;
 const candidates=getCandidates(count,ops.records),basis=JSON.stringify([count.id,count.data.cohortDigest,selection,reason]),current=selection.every(p=>candidates.some(c=>JSON.stringify(c)===JSON.stringify(p)));
 const mutable=canEdit&&ops.consignmentLocationCount&&!ops.loading&&!ops.working&&!ops.refreshRequired&&active()&&!busy&&!pending,ready=mutable&&current&&selection.length>=2&&reviewed===basis&&reason.trim().length>=10;
 function add(){if(!mutable||selection.length>=12)return;const matches=candidates.filter(p=>p.sku.trim().toUpperCase()===scan.trim().toUpperCase());if(matches.length!==1||selection.some(p=>p.stockId===matches[0].stockId)){setError('Scan one unique exact tag you independently located in this original count.');return;}setSelection(old=>[...old,matches[0]]);setScan('');setReviewed('');setError('');setInfo('');input.current?.focus();}
 async function save(recover=false){if(running.current||!active()||(recover?!pending:!ready))return;
 const c=pending??{requestId:crypto.randomUUID(),countId:count.id,cohortDigest:String(count.data.cohortDigest),lines:selection.map(p=>({...p,reason:reason.trim()})),reviewed:true as const};running.current=true;setBusy(true);setPending(c);setError('');
 try{const response=await fetch(path+(recover?'?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(!recover?{body:JSON.stringify(c)}:{})}),value=await response.json();if(!active())return;
 if(!response.ok||!uuid(value.receiptId)||value.requestId!==c.requestId||value.countId!==c.countId||value.cohortDigest!==c.cohortDigest||!Array.isArray(value.lines)||value.lines.length!==c.lines.length||!c.lines.every((p,i)=>{const l=value.lines[i];return l&&uuid(l.receiptId)&&uuid(l.movementId)&&l.countId===c.countId&&l.reviewId===p.reviewId&&l.stockId===p.stockId&&l.sku===p.sku&&l.from===p.from&&l.to===p.to&&l.priorVersion===p.expectedVersion&&l.newVersion===p.expectedVersion+1;}))throw Error('The exact original batch correction could not be confirmed. Recover the request before another change.');
 setPending(null);setSelection([]);setReviewed('');setInfo('Recorded '+c.lines.length+' original independent bin corrections. Count and variance evidence, stock stage, prices and ownership remain unchanged.');ops.reload();
 }catch(e){if(active())setError(e instanceof Error?e.message:'Original batch correction not confirmed.');}finally{running.current=false;setBusy(false);}
 }
 if(candidates.length<2&&!selection.length&&!pending&&!info)return null;
 return <details style={panel}><summary>Reconcile several independently located tags together</summary><p>Physically rescan each exact tag from your original independent located-elsewhere findings. The recorded destination remains the originally observed bin. No missing or quarantine finding is released or rewritten.</p>
 <span>{candidates.length} exact current candidate tags</span><label>Scan independently located tag<input ref={input} value={scan} maxLength={48} disabled={!mutable||selection.length>=12} onChange={e=>setScan(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();add();}}}/></label><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!mutable||!scan.trim()||selection.length>=12} onClick={add}>Add exact independently located tag</button>
 {selection.map(p=><article key={p.stockId} style={panel}><strong>{p.sku} · {p.from} → {p.to}</strong><button type="button" style={buttonStyles.secondary} disabled={!mutable} onClick={()=>{setSelection(old=>old.filter(v=>v.stockId!==p.stockId));setReviewed('');}}>Remove {p.sku}</button></article>)}
 {!current&&<p role="alert">An original independently located tag or stock version changed. Rescan current eligible tags before continuing.</p>}
 <label>Physical correction reason<textarea value={reason} maxLength={140} disabled={!mutable} onChange={e=>{setReason(e.target.value);setReviewed('');}}/></label><label><input type="checkbox" checked={reviewed===basis} disabled={!mutable||!current||selection.length<2} onChange={e=>setReviewed(e.target.checked?basis:'')}/> I physically verified each exact tag at its originally independently observed destination bin.</label>
 <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready} onClick={()=>void save()}>Record {selection.length} exact bin corrections together</button>{pending&&<><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void save(true)}>Recover original correction batch</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setPending(null);setSelection([]);setReviewed('');ops.reload();}}>Refresh actual inventory before new correction</button></>}{error&&<p role="alert">{error}</p>}{info&&<p role="status">{info}</p>}</details>;
}
