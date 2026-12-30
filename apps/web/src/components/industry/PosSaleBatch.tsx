'use client';
import {useMemo,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {decodeConsignmentPosEvidence,CONSIGNMENT_MAPPED_POS_MAPPING} from '@operatoros/sdk/consignment-pos-evidence';
import {MAX_BYTES,positivePosReferences,negativePosReferences,consignedPosSkus} from './pos-reconciliation';
import type {MappedPosShape} from './PosHeaderMapping';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const box={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Selection={rowNumber:number;sourceSku:string;basisCents:number;stockId:string;expectedVersion:number;sourceSaleOn:string;externalReference:string;returnId?:string;expectedReturnVersion?:number;sourceRefundOn?:string;refundReference?:string;originalReference?:string};
const money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
export type ReopenedMappedPos={bytes:Uint8Array;proof:MappedPosShape};
function matchingCandidates(bytes:Uint8Array,source:IndustryRecord,records:IndustryRecord[],refund:boolean){
   const stock=records.filter(r=>r.kind==='stock_item'),links=records.filter(r=>r.kind==='pos_sale_association'||r.kind==='pos_refund_association');
   const saved=decodeConsignmentPosEvidence(source.data).lines;
   const refs=positivePosReferences(bytes,consignedPosSkus(records));const matches:Selection[]=[];
   if(!refund)for(const line of refs){
    if(!saved.some(r=>r.line===line.rowNumber&&r.reason==='matched'&&r.basis===line.basisCents)||links.some(r=>(r.data.sourceId===source.id&&r.data.rowNumber===line.rowNumber)))continue;
    const exact=stock.filter(r=>['sold','settled'].includes(r.status)&&r.data.sku===line.sku&&r.data.saleDate===line.sourceSaleOn&&r.data.saleCents===line.basisCents&&r.data.checkoutTenderRef===line.externalReference&&typeof r.data.checkoutReceiptId==='string'&&!links.some(l=>l.kind==='pos_sale_association'&&l.data.stockId===r.id));
    if(exact.length===1)matches.push({rowNumber:line.rowNumber,stockId:exact[0].id,expectedVersion:exact[0].version,sourceSku:line.sku,sourceSaleOn:line.sourceSaleOn,externalReference:line.externalReference,basisCents:line.basisCents});
   }
   if(refund){
    const returns=records.filter(r=>r.kind==='checkout_line_return'&&r.status==='recorded'&&r.tenantId===source.tenantId);
    for(const line of negativePosReferences(bytes,consignedPosSkus(records))){
     if(!saved.some(r=>r.line===line.rowNumber&&r.reason==='matched'&&r.basis===line.basisCents)||links.some(r=>r.data.sourceId===source.id&&r.data.rowNumber===line.rowNumber))continue;
     const exact=returns.filter(r=>r.data.sku===line.sku&&r.data.returnDate===line.sourceRefundOn&&r.data.refundedItemCents===-line.basisCents&&r.data.refundReference===line.refundReference&&r.data.originalReference===line.originalReference&&typeof r.data.stockId==='string'&&!links.some(l=>l.kind==='pos_refund_association'&&l.data.returnId===r.id));
     if(exact.length===1)matches.push({rowNumber:line.rowNumber,stockId:String(exact[0].data.stockId),expectedVersion:0,sourceSku:line.sku,sourceSaleOn:line.sourceRefundOn,externalReference:line.refundReference,basisCents:line.basisCents,returnId:exact[0].id,expectedReturnVersion:exact[0].version,sourceRefundOn:line.sourceRefundOn,refundReference:line.refundReference,originalReference:line.originalReference});
    }
   }
 return matches.filter(r=>matches.filter(m=>m.stockId===r.stockId).length===1);
}

export default function PosSaleBatch({source,ops,canEdit,refund=false,mappedInput,onLock,completedRows,onConfirmed}:{source:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;refund?:boolean;mappedInput?:ReopenedMappedPos;onLock?:(locked:boolean)=>void;completedRows?:number[];onConfirmed?:(rows:number[])=>void}){
 const [localCandidates,setCandidates]=useState<Selection[]>([]),[selected,setSelected]=useState<number[]>([]),[error,setError]=useState(''),[info,setInfo]=useState(''),[busy,setBusy]=useState(false),[reason,setReason]=useState(''),[verified,setVerified]=useState(false),[uncertain,setUncertain]=useState(false);
 const generation=useRef(0),running=useRef(false);
 const mapped=source.data.mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING;
 const matched=useMemo(()=>{try{return mappedInput?matchingCandidates(mappedInput.bytes,source,ops.records,refund):null;}catch{return null;}},[mappedInput,source,ops.records,refund]);
 const candidates=mapped?(matched??[]).filter(c=>!completedRows?.includes(c.rowNumber)):localCandidates;
 if(mapped&&!mappedInput)return null;
 async function load(file?:File){
  const version=++generation.current;setError('');setInfo('');setCandidates([]);setSelected([]);setVerified(false);setReason('');setBusy(!!file);if(!file){setBusy(false);return;}
  try{
   if(!file.size||file.size>MAX_BYTES)throw Error('Choose the original nonempty CSV, up to 1 MB.');
   const bytes=new Uint8Array(await file.arrayBuffer());const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
   if(hash!==source.data.sourceSha256)throw Error('The file does not match the saved fingerprint.');
   const unique=matchingCandidates(bytes,source,ops.records,refund);
   if(version!==generation.current||getActiveTenantId()!==source.tenantId)return;
   setCandidates(unique);setInfo(refund?`${unique.length} unlinked refund lines match an existing recorded return. Remaining lines need individual review.`:`${unique.length} unlinked positive lines match an exact existing recorded sale. Remaining lines need individual review.`);
  }catch(e){if(version===generation.current)setError(e instanceof Error?e.message:'Could not inspect original file.');}finally{if(version===generation.current)setBusy(false);}
 }
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(running.current||!canEdit||!ops.consignmentPosReconciliation||!verified||selected.length<2||selected.length>20||getActiveTenantId()!==source.tenantId)return;
  const chosen=candidates.filter(c=>selected.includes(c.rowNumber));if(chosen.length!==selected.length)return;
  const selection=chosen.map(c=>refund?{rowNumber:c.rowNumber,returnId:c.returnId,expectedReturnVersion:c.expectedReturnVersion,sourceSku:c.sourceSku,sourceRefundOn:c.sourceRefundOn,refundReference:c.refundReference,originalReference:c.originalReference}:{rowNumber:c.rowNumber,stockId:c.stockId,expectedVersion:c.expectedVersion,sourceSku:c.sourceSku,sourceSaleOn:c.sourceSaleOn,externalReference:c.externalReference});running.current=true;onLock?.(true);setBusy(true);setError('');
  try{
   const response=await fetch('/api/modules/consignment/industry-operations/'+(refund?'pos-refund-batch':'pos-sale-batch'),{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Tenant-Id':source.tenantId},body:JSON.stringify({sourceId:source.id,sourceVersion:source.version,sourceSha256:source.data.sourceSha256,...(mappedInput?{mappingSha256:mappedInput.proof.mappingSha256,normalizedRowsSha256:mappedInput.proof.normalizedRowsSha256,sourceProfile:mappedInput.proof.profile}:{}),selection,reason,reviewed:true})});
   const data=await response.json();if(!response.ok||getActiveTenantId()!==source.tenantId||data.sourceId!==source.id||data.sourceSha256!==source.data.sourceSha256||data.sourceVersion!==source.version||(mappedInput&&(data.mappingSha256!==mappedInput.proof.mappingSha256||data.normalizedRowsSha256!==mappedInput.proof.normalizedRowsSha256||data.sourceProfile!==mappedInput.proof.profile))||!Array.isArray(data.links)||data.links.length!==chosen.length||!chosen.every(c=>data.links.filter((l:Record<string,unknown>)=>typeof l.id==='string'&&l.rowNumber===c.rowNumber&&l.stockId===c.stockId&&(!refund||l.returnId===c.returnId)&&l.basisCents===c.basisCents).length===1))throw Error('Exact batch not confirmed. Check the same reviewed command; do not submit a different group.');
   setUncertain(false);onLock?.(false);setSelected([]);setCandidates([]);setVerified(false);setInfo(`Confirmed ${chosen.length} original ${refund?'refund':'sale'} associations. No ${refund?'refund':'sale'} was posted.`);if(mapped&&onConfirmed)onConfirmed(chosen.map(c=>c.rowNumber));else ops.reload();
  }catch(e){setUncertain(true);setError(e instanceof Error?e.message:'Original batch could not be confirmed. Check the exact same command.');}finally{running.current=false;setBusy(false);}
 }
 return <details style={box}><summary>{refund?'Match several existing refunds at once':'Match several existing sales at once'}</summary><p>{mapped?'Using the exact original mapped source and reverified mapping commitments.':'Reopen the exact original normalized export.'} The file stays on your device. {refund?'Only exact prior full untaxed native returns with matching original sale reference are accepted.':'Only unique SKU, date, transaction reference and exact cents matching recorded native lines are offered.'} No sale or refund is posted.</p>
 {!ops.consignmentPosReconciliation&&<p>Batch recording is not enabled.</p>}
 {!mapped&&<label>{refund?'Original normalized refund CSV':'Original normalized CSV'}<input type="file" accept=".csv,text/csv" disabled={busy||uncertain||!canEdit||!ops.consignmentPosReconciliation} onChange={e=>void load(e.target.files?.[0])}/></label>}
 {mapped&&<p>{candidates.length} exact unlinked native {refund?'refund':'sale'} matches from the verified mapped export.</p>}
 {error&&<p role="alert">{error}</p>}{uncertain&&<button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>{setUncertain(false);onLock?.(false);setCandidates([]);setSelected([]);setVerified(false);setReason('');ops.reload();}}>Exit and reload saved POS evidence</button>}{info&&<p role="status">{info}</p>}
 {!!candidates.length&&<form aria-label={refund?'Review native POS refund batch':'Review native POS sale batch'} style={box} onSubmit={submit}>
 <button type="button" disabled={busy||uncertain} style={buttonStyles.secondary} onClick={()=>{setVerified(false);setSelected(candidates.slice(0,20).map(c=>c.rowNumber));}}>Select first 20 exact matches</button>
 {candidates.map(c=><label key={c.rowNumber} style={{display:'flex',gap:space.sm,alignItems:'start'}}><input type="checkbox" checked={selected.includes(c.rowNumber)} disabled={busy||uncertain||(!selected.includes(c.rowNumber)&&selected.length===20)} onChange={e=>{setVerified(false);setSelected(s=>e.target.checked?[...s,c.rowNumber]:s.filter(n=>n!==c.rowNumber));}}/><span>Row {c.rowNumber} · {c.sourceSku} · {c.sourceSaleOn} · {money(c.basisCents)}<br/><small>Transaction: {c.externalReference}{refund&&<> · Original sale: {c.originalReference}</>}</small></span></label>)}
 <p>{selected.length} selected · {money(candidates.filter(c=>selected.includes(c.rowNumber)).reduce((n,c)=>n+c.basisCents,0))} exact basis</p>
 <label>Review reason<textarea required minLength={8} maxLength={180} value={reason} disabled={busy||uncertain} onChange={e=>{setVerified(false);setReason(e.target.value);}}/></label>
 <label><input type="checkbox" required checked={verified} disabled={busy||uncertain} onChange={e=>setVerified(e.target.checked)}/> I reviewed the original matching transaction references and selected native items. Link existing evidence only.</label>
 <button type="submit" disabled={busy||!canEdit||!ops.consignmentPosReconciliation||!verified||selected.length<2||selected.length>20} style={buttonStyles.primary}>{uncertain?'Check exact batch again':refund?'Record selected original refund links':'Record selected original sale links'}</button>
 </form>}</details>;
}
