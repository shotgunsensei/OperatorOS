'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {consignmentLabelBatchDocument,consignmentWideCode128BatchDocument,matchConsignmentTag,stockTagCode128,stockTagBarcode,canPrintThermalStockTag,type BatchLabelFormat} from './consignment-label';
import type {IndustryRecord} from './useIndustryRecords';

const panel={...cardStyle,minWidth:0,display:'grid',gap:space.sm,padding:space.sm,overflowWrap:'anywhere' as const};
type ReceivingLabelFormat=BatchLabelFormat|'wide128';
const tagSupported=(sku:string)=>!!stockTagBarcode(sku)||!!stockTagCode128(sku);
const tagFits=(sku:string,format:ReceivingLabelFormat)=>format==='wide128'?!!stockTagCode128(sku):format==='standard'?!!stockTagBarcode(sku):canPrintThermalStockTag(sku);
type Line={id:string;sku:string;title:string;askingCents:number;condition:string;category:string};
type Pin={id:string;version:number;sku:string;title:string;condition:string};
function candidates(batch:IndustryRecord,records:IndustryRecord[]):Pin[]{
 try{
  const original=JSON.parse(String(batch.data.receiptRows)) as Line[];
  if(batch.kind!=='batch_intake'||batch.status!=='recorded'||batch.version!==1||!Array.isArray(original)||original.length<1||original.length>8||original.length!==batch.data.itemCount||new Set(original.map(r=>r.id)).size!==original.length||new Set(original.map(r=>r.sku)).size!==original.length)return [];
  const stock=records.filter(r=>r.tenantId===batch.tenantId&&['stock_item','owned_stock_item'].includes(r.kind));
  return original.flatMap(l=>{
   if(!l||typeof l.sku!=='string'||!tagSupported(l.sku))return [];
   const matches=matchConsignmentTag(stock,l.sku),r=matches[0];
   if(matches.length!==1||r.kind!=='stock_item'||r.id!==l.id||r.status!=='received'||r.data.batchIntakeId!==batch.id||r.data.sku!==l.sku||r.title!==l.title||r.data.askingPriceCents!==l.askingCents||r.data.batchCondition!==l.condition||r.data.batchCategory!==l.category||!['new','excellent','good','fair','needs_review'].includes(l.condition))return [];
   return [{id:r.id,version:r.version,sku:l.sku,title:l.title,condition:l.condition}];
  });
 }catch{return [];}
}
export default function ConsignmentIntakeCustodyLabels({batch,records,canEdit}:{batch:IndustryRecord;records:IndustryRecord[];canEdit:boolean}){
 const [chosen,setChosen]=useState<Pin[]>([]),[review,setReview]=useState(''),[format,setFormat]=useState<ReceivingLabelFormat>('thermal'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const request=useRef<AbortController|null>(null),latest=useRef(records);latest.current=records;useEffect(()=>()=>request.current?.abort(),[]);
 const available=candidates(batch,records),exact=(selection:Pin[],rows:Pin[])=>selection.every(p=>rows.some(r=>JSON.stringify(r)===JSON.stringify(p)));
 const basis=JSON.stringify([batch.id,batch.version,format,chosen]),fits=chosen.every(p=>tagFits(p.sku,format));
 const valid=canEdit&&getActiveTenantId()===batch.tenantId&&chosen.length>0&&exact(chosen,available)&&fits&&review===basis&&!busy;
 function pick(rows:Pin[]){setChosen(rows);setReview('');setMessage('');setError('');}
 async function print(){
  if(!valid||request.current)return;
  const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');setMessage('');
  try{
   const response=await fetch('/api/modules/consignment/industry-operations/intake-custody-labels',{method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':batch.tenantId,'Content-Type':'application/json'},body:JSON.stringify({batchId:batch.id,batchVersion:batch.version,format,reviewed:true,selection:chosen.map(({id,version,sku})=>({id,version,sku}))})});
   const value=await response.json();if(ctl.signal.aborted||getActiveTenantId()!==batch.tenantId)return;
   if(!response.ok||value.batchId!==batch.id||value.batchVersion!==batch.version||format==='wide128'&&value.format!==format||!Array.isArray(value.lines)||value.lines.length!==chosen.length||!chosen.every((p,i)=>{const l=value.lines[i];return l&&l.id===p.id&&l.version===p.version&&l.sku===p.sku&&l.title===p.title&&l.condition===p.condition&&l.checkoutAllowed===false&&!Object.hasOwn(l,'askingCents');})||!exact(chosen,candidates(batch,latest.current)))throw Error('The exact original receiving tags changed or could not be verified. Nothing was downloaded.');
   const labels=chosen.map(p=>({title:p.title.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,42),sku:p.sku,price:'RECEIVING ONLY / NOT FOR SALE'})),html=format==='wide128'?consignmentWideCode128BatchDocument(labels,1):consignmentLabelBatchDocument(labels,format,1,1);
   if(!html)throw Error('These tags do not fit the selected format. Choose another label layout.');
   const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='consignment-receiving-custody-'+batch.id+'-'+format+'.html';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setMessage('Prepared '+chosen.length+' original receiving labels. Attach them to the physical items before recording the handoff. No item was released for sale.');
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===batch.tenantId)setError(e instanceof Error?e.message:'Original receiving tags unavailable.');}finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section style={panel} aria-label="Original batch receiving labels"><strong>Attach receiving tags before floor handoff</strong><p>Prepare custody-only barcodes directly from this original intake, without scanning tags that have not yet been printed. No price or checkout authorization appears on the label.</p>
 {!available.length&&<small>No unique current received tags from this batch are available in the loaded stock. Refresh before printing.</small>}
 <button type="button" style={buttonStyles.secondary} disabled={!canEdit||busy||!available.length} onClick={()=>pick(available)}>Select all current original receiving tags</button>
 {available.map(p=><label key={p.id}><input type="checkbox" checked={chosen.some(v=>v.id===p.id)} disabled={!canEdit||busy} onChange={e=>pick(e.target.checked?[...chosen,p]:chosen.filter(v=>v.id!==p.id))}/> {p.sku} · {p.title} · {p.condition.replaceAll('_',' ')}</label>)}
 {!!chosen.length&&!exact(chosen,available)&&<p role="alert">A selected tag changed. Select the current original tags again.</p>}
 <label>Label format<select value={format} disabled={busy||!canEdit} onChange={e=>{setFormat(e.target.value as ReceivingLabelFormat);setReview('');}}><option value="thermal">4 × 2-inch thermal</option><option value="letter">US Letter cut sheet</option><option value="standard">Standard sheet</option><option value="wide128">Full-width Code 128 sheet</option></select></label>
 {!fits&&<small>At least one tag does not fit this format. Use full-width Code 128 for supported long or imported tags.</small>}
 <label><input type="checkbox" checked={review===basis} disabled={!canEdit||busy||!chosen.length||!exact(chosen,available)||!fits} onChange={e=>setReview(e.target.checked?basis:'')}/> I reviewed these exact original physical items and need receiving labels, not floor price tags.</label>
 <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!valid} onClick={()=>void print()}>Download reviewed receiving labels ({chosen.length})</button>
 <small>Print at actual size and verify physical barcode readability. Then record the existing intake handoff and separate floor release.</small>{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</section>;
}

type ManualPin={id:string;version:number;sku:string;title:string};
export function ConsignmentManualReceivingLabels({tenantId,records,canEdit}:{tenantId:string;records:IndustryRecord[];canEdit:boolean}){
 const [chosen,setChosen]=useState<ManualPin[]>([]),[scan,setScan]=useState(''),[format,setFormat]=useState<ReceivingLabelFormat>('thermal'),[review,setReview]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const ctl=useRef<AbortController|null>(null),latest=useRef(records);latest.current=records;useEffect(()=>()=>ctl.current?.abort(),[]);
 const candidates=(rows:IndustryRecord[])=>rows.flatMap(r=>{if(r.tenantId!==tenantId||r.kind!=='stock_item'||r.status!=='received'||r.data.batchIntakeId||r.data.intakeSplitExceptionId||r.data.binCode!=null||r.data.binTransferId!=null||r.data.saleCents!==null||typeof r.data.sku!=='string'||!tagSupported(r.data.sku)||!r.title.trim())return [];const match=matchConsignmentTag(rows.filter(i=>i.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(i.kind)),r.data.sku);return match.length===1&&match[0].id===r.id?[{id:r.id,version:r.version,sku:r.data.sku,title:r.title}]:[];});
 const available=candidates(records),fresh=(rows:IndustryRecord[])=>{const list=candidates(rows);return chosen.every(p=>list.some(r=>JSON.stringify(p)===JSON.stringify(r)));};
 const fits=chosen.every(p=>tagFits(p.sku,format)),enabled=canEdit&&!busy&&getActiveTenantId()===tenantId,basis=JSON.stringify([tenantId,format,chosen]),ready=enabled&&chosen.length>0&&fresh(records)&&fits&&review===basis;
 function pick(p:ManualPin){if(!enabled||chosen.length>=8||chosen.some(r=>r.id===p.id))return;setChosen(v=>[...v,p]);setReview('');setScan('');setError('');setNotice('');}
 function add(){const found=available.filter(r=>r.sku.trim().toUpperCase()===scan.trim().toUpperCase());if(found.length!==1){setError('No unique current unplaced manual receiving tag matches.');return;}pick(found[0]);}
 async function download(){if(!ready||ctl.current)return;const controller=new AbortController();ctl.current=controller;setBusy(true);setError('');setNotice('');try{
 const res=await fetch('/api/modules/consignment/industry-operations/manual-receiving-labels',{method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({format,reviewed:true,selection:chosen.map(({id,version,sku})=>({id,version,sku}))})}),data=await res.json();
 if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
 if(!res.ok||data.format!==format||!Array.isArray(data.lines)||data.lines.length!==chosen.length||!chosen.every((p,i)=>{const l=data.lines[i];return l?.id===p.id&&l.version===p.version&&l.sku===p.sku&&l.title===p.title&&l.checkoutAllowed===false&&!Object.hasOwn(l,'askingCents');})||!fresh(latest.current))throw Error('Exact manual receiving stock changed. Nothing was downloaded.');
 const labels=chosen.map(p=>({title:p.title.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,42),sku:p.sku,price:'RECEIVING ONLY / NOT FOR SALE'})),html=format==='wide128'?consignmentWideCode128BatchDocument(labels,1):consignmentLabelBatchDocument(labels,format,1,1);if(!html)throw Error('Selected tags do not fit the format.');
 const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='manual-receiving-custody-'+format+'.html';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setNotice('Prepared '+chosen.length+' receiving labels. Print at actual size, attach each tag, and separately review floor placement.');
 }catch(e){if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Current receiving tags unavailable.');}finally{if(ctl.current===controller)ctl.current=null;if(!controller.signal.aborted)setBusy(false);}}
 if(!available.length&&!chosen.length&&!notice)return null;
 return <details style={panel}><summary>Print manual receiving custody labels</summary><p>Select or enter actual unplaced manual intake tags, including corrected catalog items, before attaching labels. No price or sale authority is printed.</p><label>Enter original tag<input value={scan} maxLength={48} disabled={!enabled} onChange={e=>setScan(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();add();}}}/></label><button type="button" style={buttonStyles.secondary} disabled={!enabled||!scan.trim()||chosen.length>=8} onClick={add}>Add exact receiving tag</button><label>Choose a current receiving item<select value="" disabled={!enabled||chosen.length>=8} onChange={e=>{const p=available.find(r=>r.id===e.target.value);if(p)pick(p);}}><option value="">Choose a physical item</option>{available.filter(p=>!chosen.some(r=>r.id===p.id)).map(p=><option value={p.id} key={p.id}>{p.sku} · {p.title}</option>)}</select></label>
 <ol>{chosen.map(p=><li key={p.id}>{p.sku} · {p.title} <button style={buttonStyles.secondary} type="button" disabled={!enabled} onClick={()=>{setChosen(v=>v.filter(r=>r.id!==p.id));setReview('');}}>Remove</button></li>)}</ol>{!fresh(records)&&<p role="alert">An original tag or title changed. Remove and select current stock.</p>}
 <label>Label format<select value={format} disabled={!enabled} onChange={e=>{setFormat(e.target.value as ReceivingLabelFormat);setReview('');}}><option value="thermal">4 × 2-inch thermal</option><option value="letter">US Letter cut sheet</option><option value="standard">Standard sheet</option><option value="wide128">Full-width Code 128 sheet</option></select></label>{!fits&&<p role="alert">One or more tags need a different sheet format, such as full-width Code 128.</p>}<label><input type="checkbox" disabled={!enabled||!chosen.length||!fresh(records)||!fits} checked={review===basis} onChange={e=>setReview(e.target.checked?basis:'')}/> I reviewed the original physical items and selected receiving-only labels.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready} onClick={()=>void download()}>Download receiving custody labels ({chosen.length})</button>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</details>;
}
