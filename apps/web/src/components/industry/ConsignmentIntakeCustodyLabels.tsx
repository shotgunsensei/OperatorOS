'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {consignmentLabelBatchDocument,matchConsignmentTag,stockTagBarcode,canPrintThermalStockTag,type BatchLabelFormat} from './consignment-label';
import type {IndustryRecord} from './useIndustryRecords';

const panel={...cardStyle,minWidth:0,display:'grid',gap:space.sm,padding:space.sm,overflowWrap:'anywhere' as const};
type Line={id:string;sku:string;title:string;askingCents:number;condition:string;category:string};
type Pin={id:string;version:number;sku:string;title:string;condition:string};
function candidates(batch:IndustryRecord,records:IndustryRecord[]):Pin[]{
 try{
  const original=JSON.parse(String(batch.data.receiptRows)) as Line[];
  if(batch.kind!=='batch_intake'||batch.status!=='recorded'||batch.version!==1||!Array.isArray(original)||original.length<1||original.length>8||original.length!==batch.data.itemCount||new Set(original.map(r=>r.id)).size!==original.length||new Set(original.map(r=>r.sku)).size!==original.length)return [];
  const stock=records.filter(r=>r.tenantId===batch.tenantId&&['stock_item','owned_stock_item'].includes(r.kind));
  return original.flatMap(l=>{
   if(!l||typeof l.sku!=='string'||!stockTagBarcode(l.sku))return [];
   const matches=matchConsignmentTag(stock,l.sku),r=matches[0];
   if(matches.length!==1||r.kind!=='stock_item'||r.id!==l.id||r.status!=='received'||r.data.batchIntakeId!==batch.id||r.data.sku!==l.sku||r.title!==l.title||r.data.askingPriceCents!==l.askingCents||r.data.batchCondition!==l.condition||r.data.batchCategory!==l.category||!['new','excellent','good','fair','needs_review'].includes(l.condition))return [];
   return [{id:r.id,version:r.version,sku:l.sku,title:l.title,condition:l.condition}];
  });
 }catch{return [];}
}
export default function ConsignmentIntakeCustodyLabels({batch,records,canEdit}:{batch:IndustryRecord;records:IndustryRecord[];canEdit:boolean}){
 const [chosen,setChosen]=useState<Pin[]>([]),[review,setReview]=useState(''),[format,setFormat]=useState<BatchLabelFormat>('thermal'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const request=useRef<AbortController|null>(null),latest=useRef(records);latest.current=records;useEffect(()=>()=>request.current?.abort(),[]);
 const available=candidates(batch,records),exact=(selection:Pin[],rows:Pin[])=>selection.every(p=>rows.some(r=>JSON.stringify(r)===JSON.stringify(p)));
 const basis=JSON.stringify([batch.id,batch.version,format,chosen]),fits=chosen.every(p=>format==='standard'?!!stockTagBarcode(p.sku):canPrintThermalStockTag(p.sku));
 const valid=canEdit&&getActiveTenantId()===batch.tenantId&&chosen.length>0&&exact(chosen,available)&&fits&&review===basis&&!busy;
 function pick(rows:Pin[]){setChosen(rows);setReview('');setMessage('');setError('');}
 async function print(){
  if(!valid||request.current)return;
  const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');setMessage('');
  try{
   const response=await fetch('/api/modules/consignment/industry-operations/intake-custody-labels',{method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':batch.tenantId,'Content-Type':'application/json'},body:JSON.stringify({batchId:batch.id,batchVersion:batch.version,format,reviewed:true,selection:chosen.map(({id,version,sku})=>({id,version,sku}))})});
   const value=await response.json();if(ctl.signal.aborted||getActiveTenantId()!==batch.tenantId)return;
   if(!response.ok||value.batchId!==batch.id||value.batchVersion!==batch.version||!Array.isArray(value.lines)||value.lines.length!==chosen.length||!chosen.every((p,i)=>{const l=value.lines[i];return l&&l.id===p.id&&l.version===p.version&&l.sku===p.sku&&l.title===p.title&&l.condition===p.condition&&l.checkoutAllowed===false;})||!exact(chosen,candidates(batch,latest.current)))throw Error('The exact original receiving tags changed or could not be verified. Nothing was downloaded.');
   const html=consignmentLabelBatchDocument(chosen.map(p=>({title:p.title.replace(/\\s+/g,' ').trim().slice(0,42),sku:p.sku,price:'RECEIVING ONLY / NOT FOR SALE'})),format,1,1);
   if(!html)throw Error('These tags do not fit the selected format. Choose another label layout.');
   const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='consignment-receiving-custody-'+batch.id+'-'+format+'.html';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setMessage('Prepared '+chosen.length+' original receiving labels. Attach them to the physical items before recording the handoff. No item was released for sale.');
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===batch.tenantId)setError(e instanceof Error?e.message:'Original receiving tags unavailable.');}finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section style={panel} aria-label="Original batch receiving labels"><strong>Attach receiving tags before floor handoff</strong><p>Prepare custody-only barcodes directly from this original intake, without scanning tags that have not yet been printed. No price or checkout authorization appears on the label.</p>
 {!available.length&&<small>No unique current received tags from this batch are available in the loaded stock. Refresh before printing.</small>}
 <button type="button" style={buttonStyles.secondary} disabled={!canEdit||busy||!available.length} onClick={()=>pick(available)}>Select all current original receiving tags</button>
 {available.map(p=><label key={p.id}><input type="checkbox" checked={chosen.some(v=>v.id===p.id)} disabled={!canEdit||busy} onChange={e=>pick(e.target.checked?[...chosen,p]:chosen.filter(v=>v.id!==p.id))}/> {p.sku} · {p.title} · {p.condition.replaceAll('_',' ')}</label>)}
 {!!chosen.length&&!exact(chosen,available)&&<p role="alert">A selected tag changed. Select the current original tags again.</p>}
 <label>Label format<select value={format} disabled={busy||!canEdit} onChange={e=>{setFormat(e.target.value as BatchLabelFormat);setReview('');}}><option value="thermal">4 × 2-inch thermal</option><option value="letter">US Letter cut sheet</option><option value="standard">Standard sheet</option></select></label>
 {!fits&&<small>At least one tag is too long for this format; choose Standard sheet.</small>}
 <label><input type="checkbox" checked={review===basis} disabled={!canEdit||busy||!chosen.length||!exact(chosen,available)||!fits} onChange={e=>setReview(e.target.checked?basis:'')}/> I reviewed these exact original physical items and need receiving labels, not floor price tags.</label>
 <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!valid} onClick={()=>void print()}>Download reviewed receiving labels ({chosen.length})</button>
 <small>Print at actual size and verify physical barcode readability. Then record the existing intake handoff and separate floor release.</small>{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</section>;
}
