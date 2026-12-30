'use client';
import {useEffect,useRef,useState, type CSSProperties} from 'react';
import styles from './desk-handoff.module.css';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {HEADER,MAX_BYTES,previewPos,consignedPosSkus,estimatePosAllocation,evidenceReceiptData,type Review} from './pos-reconciliation';
import PosSourceReplacement from './PosSourceReplacement';
import PosImportReconciliation,{PosRefundAssociation} from './PosImportReconciliation';
import PosSaleAssociation from './PosSaleAssociation';
import PosSaleBatch from './PosSaleBatch';
import PosMappedBatchDesk from './PosMappedBatchDesk';
import PosExceptionDisposition from './PosExceptionDisposition';
import PosExceptionBatch from './PosExceptionBatch';
import PosUnknownResolution,{PosUnknownResolutionBatch} from './PosUnknownResolution';
import PosOverlapReview from './PosOverlapReview';
import PosHeaderMapping from './PosHeaderMapping';
import type {PosHeaderMap} from './pos-header-mapping';
import {CONSIGNMENT_MAPPED_POS_MAPPING,decodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {getActiveTenantId} from '@/lib/auth';
import type {useIndustryRecords} from './useIndustryRecords';
const box:CSSProperties={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
const grid:CSSProperties={display:'grid',gap:space.md,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,17rem),1fr))'};
const usd=(c:number)=>(c/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
type Ops=ReturnType<typeof useIndustryRecords>;
type MappedProof={profile:PosHeaderMap['profile'];sourceSha256:string;mappingSha256:string;normalizedRowsSha256:string;rowHashes:string[]};
function SavedPosEvidence({source,ops,canEdit}:{source:Ops['records'][number];ops:Ops;canEdit:boolean}){
  const data=source.data;
  const [filter,setFilter]=useState('exceptions'),[page,setPage]=useState(0),[superseded,setSuperseded]=useState(false);
  let parsed:ReturnType<typeof decodeConsignmentPosEvidence>;
  try {parsed=decodeConsignmentPosEvidence(data);}catch{return <p role="alert">Saved row evidence cannot be read. Keep the original export for review.</p>;}
  const rows=parsed.lines.filter(row=>filter==='all'||(filter==='exceptions'?['invalid','unresolved','conflict'].includes(row.flag):row.flag===filter));
  return <div style={box}>
    <PosSourceReplacement source={source} sources={ops.records} canEdit={canEdit&&!superseded} onSuperseded={()=>setSuperseded(true)} onOpen={id=>{const el=document.getElementById('pos-source-'+id);if(el instanceof HTMLDetailsElement){el.open=true;el.scrollIntoView({block:'start'});el.querySelector('summary')?.focus();}}}/>
    <PosImportReconciliation key={source.id} source={source} ops={ops} canEdit={canEdit&&!superseded}/>
    {parsed.lines.filter(l=>l.reason==='missing_sku'&&l.basis===0).length>=2&&<PosUnknownResolutionBatch key={'unknown-batch:'+source.id+':'+source.version} source={source} ops={ops} rows={parsed.lines.filter(l=>l.reason==='missing_sku'&&l.basis===0).map(l=>l.line)} canEdit={canEdit&&!superseded}/>}
    {parsed.lines.some(l=>['invalid','conflict','duplicate'].includes(l.flag))&&<PosExceptionBatch key={source.id+':'+source.version} source={source} canEdit={canEdit&&!superseded}/>}
    {data.mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING?<PosMappedBatchDesk key={source.id+':'+source.version} source={source} ops={ops} canEdit={canEdit&&!superseded}/>:<>
      <PosSaleBatch key={source.id+':'+source.version} source={source} ops={ops} canEdit={canEdit&&!superseded}/>
      <PosSaleBatch key={source.id+':refund:'+source.version} source={source} ops={ops} canEdit={canEdit&&!superseded} refund/>
    </>}
    <p>Reviewed mapping: {data.mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING?
      (data.sourceProfile==='item_detail'?'Item detail, transaction + SKU':'Item detail, exact line references'):'Normalized POS CSV v1'} (USD).
      Match the source SHA-256 before locating these row numbers in the export. Raw keys, SKUs and the source file are not stored.</p>
    {data.mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING&&<details>
      <summary>Mapped source commitments</summary>
      <code style={{overflowWrap:'anywhere'}}>Mapping SHA-256: {String(data.mappingSha256)}</code><br/>
      <code style={{overflowWrap:'anywhere'}}>Ordered row SHA-256: {String(data.normalizedRowsSha256)}</code>
    </details>}
    <label>Saved row filter <select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}>
      <option value="exceptions">Needs attention</option><option value="duplicate">Duplicates</option><option value="reviewed">Matched</option><option value="all">All</option>
    </select></label>
    <ol aria-label="Saved POS evidence rows" style={{listStyle:'none',margin:0,padding:0,display:'grid',gap:space.sm}}>
      {rows.slice(page*20,page*20+20).map(line=><li key={line.line} style={box}>
        <strong>Row {line.line} · {line.flag}</strong><span>{line.detail}</span>
        {line.flag==='reviewed'&&<small>Reviewed basis {usd(line.basis)}</small>}
        {['invalid','conflict','duplicate'].includes(line.flag)&&<PosExceptionDisposition tenantId={source.tenantId} sourceId={source.id} row={line.line} canEdit={canEdit&&!superseded}/>}
        {line.reason==='missing_sku'&&<PosUnknownResolution ops={ops} source={source} row={line.line} canEdit={canEdit&&!superseded}/>}
        {line.reason==='matched'&&line.basis<0&&<PosRefundAssociation ops={ops} source={source} row={line.line} basis={line.basis} canEdit={canEdit&&!superseded}/>}
        {line.reason==='matched'&&line.basis>0&&<PosSaleAssociation ops={ops} source={source} row={line.line} basis={line.basis} canEdit={canEdit&&!superseded}/>}
      </li>)}
    </ol>
    {!rows.length&&<p>No saved rows match this filter.</p>}
    {rows.length>20&&<div><button type="button" disabled={!page} onClick={()=>setPage(x=>x-1)}>Previous saved rows</button> Page {page+1} of {Math.ceil(rows.length/20)}

        <button type="button" disabled={(page+1)*20>=rows.length} onClick={()=>setPage(x=>x+1)}>Next saved rows</button></div>}
  </div>;
}
export default function PosReviewDesk({ops,canEdit}:{ops:Ops;canEdit:boolean}){
  const [state,setState]=useState<{p:Review;hash:string;mapping?:MappedProof;rowRefusals?:Array<string|null>}|null>(null),[err,setErr]=useState(''),[busy,setBusy]=useState(false),[filter,setFilter]=useState('all'),[page,setPage]=useState(0);
  const attempt=useRef(0),saving=useRef(false),[resumeId,setResumeId]=useState(''),[notice,setNotice]=useState('');
  const receipts=ops.records.filter(r=>r.kind==='pos_review'||r.kind==='pos_evidence_review');
  const sameFile=state?receipts.filter(r=>r.kind==='pos_evidence_review'&&r.data.sourceSha256===state.hash):[],exists=sameFile.length>0;
  const exactMapping=state&&sameFile.length===1&&sameFile[0].version===1&&sameFile[0].status==='recorded'&&sameFile[0].tenantId===getActiveTenantId()&&(state.mapping?sameFile[0].data.mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING&&sameFile[0].data.sourceProfile===state.mapping.profile&&sameFile[0].data.mappingSha256===state.mapping.mappingSha256&&sameFile[0].data.normalizedRowsSha256===state.mapping.normalizedRowsSha256:sameFile[0].data.mappingVersion!==CONSIGNMENT_MAPPED_POS_MAPPING);
  useEffect(()=>{
    if(!resumeId)return;
    const r=receipts.filter(row=>row.id===resumeId&&row.kind==='pos_evidence_review'&&row.tenantId===getActiveTenantId()&&row.version===1&&row.status==='recorded');
    if(r.length!==1)return;
    try{decodeConsignmentPosEvidence(r[0].data);}catch{setErr('The exact saved row evidence is unreadable. Keep the original export.');setResumeId('');return;}
    const el=document.getElementById('pos-source-'+resumeId);
    if(!(el instanceof HTMLDetailsElement))return;
    el.open=true;el.scrollIntoView({block:'start'});el.querySelector('summary')?.focus();setResumeId('');
  },[resumeId,ops.records]);
  function resumeExisting(){
    if(!exactMapping||!state||ops.loading||ops.refreshRequired||ops.working)return;
    try{decodeConsignmentPosEvidence(sameFile[0].data);}catch{setErr('The exact saved row evidence is unreadable. Keep the original export.');return;}
    setNotice('Original saved source and mapping verified. Historical classifications remain unchanged even if current inventory has changed. Continue in its native reconciliation desk.');setResumeId(sameFile[0].id);
  }
  function clearMappedReview(){
    if(saving.current)return;
    ++attempt.current;setState(null);setErr('');setNotice('');setResumeId('');setPage(0);setFilter('all');setBusy(false);
  }
  function acceptMapped(bytes:Uint8Array,proof:MappedProof,rowRefusals:Array<string|null>){
    if(saving.current||!ops.canManage)return;
    ++attempt.current;setErr('');setNotice('');setResumeId('');setPage(0);setFilter('all');setBusy(false);
    const p=previewPos(bytes,consignedPosSkus(ops.records));
    setState({p,hash:proof.sourceSha256,mapping:proof,rowRefusals});
  }
  async function load(file?:File){
    if(saving.current)return;
    const version=++attempt.current;setState(null);setErr('');setNotice('');setResumeId('');setNotice('');setResumeId('');setPage(0);setFilter('all');setBusy(!!file);
    if(!file)return;
    try{
      if(file.size>MAX_BYTES||file.size===0)throw new Error('Select a nonempty normalized CSV no larger than 1,000,000 bytes.');
      const bytes=await file.arrayBuffer(),p=previewPos(new Uint8Array(bytes),consignedPosSkus(ops.records));
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      if(version===attempt.current)setState({p,hash});
    }catch(e){if(version===attempt.current)setErr(e instanceof Error?e.message:'Could not review this file.');}
    finally{if(version===attempt.current)setBusy(false);}
  }
  async function save(){
    if(!canEdit||!ops.canManage||!state||exists||saving.current)return;
    saving.current=true;setErr('');setNotice('');
    const data=evidenceReceiptData(state.p,state.hash),mapping=state.mapping;
    const expected=mapping?{...data,mappingVersion:CONSIGNMENT_MAPPED_POS_MAPPING,sourceProfile:mapping.profile,mappingSha256:mapping.mappingSha256,normalizedRowsSha256:mapping.normalizedRowsSha256}:data;
    const tenant=getActiveTenantId();
    try{
      const saved=await ops.create({kind:'pos_evidence_review',title:'POS review · '+state.hash.slice(0,12),status:'recorded',data:expected},row=>{
        if(!tenant||getActiveTenantId()!==tenant||row.tenantId!==tenant||row.kind!=='pos_evidence_review'||row.status!=='recorded'||row.version!==1||!Object.entries(expected).every(([key,value])=>row.data[key]===value))return false;
        try{decodeConsignmentPosEvidence(row.data);return true;}catch{return false;}
      });
      if(getActiveTenantId()===tenant){setNotice('Exact native review saved. Continue directly with original row reconciliation.');setResumeId(saved.id);}
    }
    catch(e){setErr(e instanceof Error?e.message:'Review receipt could not be saved.');}finally{saving.current=false;}
  }
  if(!ops.canManage)return null;
  const p=state?.p,rows=p?.lines.filter(l=>filter==='all'||(filter==='exceptions'?['invalid','unresolved','conflict'].includes(l.flag):l.flag===filter))??[];
  const allocation=p&&estimatePosAllocation(p,ops.records.filter(r=>r.kind==='stock_item').map(r=>({sku:String(r.data.sku),shareBps:r.data.consignorShareBps})));
  return <section className={styles.register} style={box} aria-label="POS reconciliation review">
    <header className={styles.registerHero}><small>BACK OFFICE / RECONCILIATION</small><h2>Review a register export</h2><p>Match sales and refunds to shop inventory before reconciling the register. No sale, refund, tax entry, or settlement will be posted.</p></header>
    <div style={grid}><div style={box}><strong>1. Choose your file</strong><label>Normalized POS CSV (USD)<input type="file" accept=".csv,text/csv" disabled={ops.working} onChange={e=>void load(e.target.files?.[0])}/></label><small>Read on this device only. Up to 1,000 lines and 1 MB. No automatic connection to a register.</small><details><summary>Show required columns and format</summary><p style={{overflowWrap:'anywhere'}}><code>{HEADER}</code></p><p>One sale or refund per line. Use YYYY-MM-DD dates and positive gross and tax amounts (tax may be zero). Refunds reference the original transaction and line. SKU must match a single consigned inventory tag exactly. Native tags with spaces or slashes require separate transaction and line IDs; shop-owned items remain outside the consigned register reconciliation.</p></details></div>
    <div style={box}><strong>2. Reconcile exceptions</strong><p>Compare the reviewed basis, excluding tax, against your register. An unmatched SKU, missing original, changed line or invalid date needs review. Repeats in this file count once; this does not check a historical sales ledger.</p></div>
    <div style={box}><strong>3. Save a review receipt</strong><p>Save the confirmed standard mapping, file fingerprint, row numbers, classifications, and matched amounts. Managers can reopen that evidence without uploading the raw file.</p></div></div>
    <PosOverlapReview disabled={!canEdit||ops.working}/>
    <PosHeaderMapping disabled={!canEdit||ops.working} onReset={clearMappedReview} onPreview={acceptMapped}/>
    {busy&&<p role="status">Reading your register export…</p>}{err&&<p role="alert">{err}</p>}{notice&&<p role="status">{notice}</p>}
    {state&&p&&<section style={box} aria-label="Register preview"><h3>Review results</h3>
      {state.mapping&&<p>Mapped one-item sales. Changing the source column selections clears this preview; confirm them again before saving.</p>}
      <div style={grid}><div><small>REVIEWED SALES BASIS</small><h3>{usd(p.saleBasisCents)}</h3></div><div><small>REVIEWED REFUNDS BASIS</small><h3>{usd(-p.refundBasisCents)}</h3></div><div><small>NET REVIEWED BASIS · NOT POSTED</small><h3>{usd(p.saleBasisCents-p.refundBasisCents)}</h3></div></div>
      {allocation&&allocation.allocatedItems>0&&<section style={box} aria-label="Estimated consignor allocation">
        <strong>Estimated split on matched items</strong>
        <div style={grid}>
          <div>Consignors <strong>{usd(allocation.consignorCents)}</strong></div>
          <div>Shop <strong>{usd(allocation.shopCents)}</strong></div>
        </div>
        <small>Based on {usd(allocation.allocatedBasisCents)} across {allocation.allocatedItems} matched item(s), after refunds and before settlement. Uses saved inventory shares; no entries are posted.</small>
      </section>}
      {allocation&&allocation.unallocatedItems>0&&<p role="status">{allocation.unallocatedItems} matched item(s) could not be allocated. Check that each item has one inventory tag and a saved consignor share.</p>}
      <div className={styles.resultBar} aria-hidden="true"><span className={styles.matched} style={{width:(p.reviewed/p.lines.length*100)+'%'}}/><span className={styles.repeated} style={{width:(p.duplicate/p.lines.length*100)+'%'}}/><span className={styles.attention} style={{flex:1}}/></div>
      <p>{p.reviewed} matched · {p.duplicate} repeated · {p.conflict} conflicting · {p.invalid} invalid · {p.unresolved} unresolved. Amounts exclude all exceptions and duplicate copies.</p>
      <label>Show rows <select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}>{[['all','All'],['exceptions','Needs attention'],['duplicate','Duplicates'],['reviewed','Matched']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>
      <ol style={{listStyle:'none',padding:0,display:'grid',gap:space.sm}}>{rows.slice(page*20,page*20+20).map(l=><li key={l.line} style={box}><strong>Row {l.line} · {l.flag}</strong><span>{state.mapping?'Mapped source row':l.key||'No valid key'} · {l.sku||'No valid SKU'}{l.flag==='reviewed'?' · '+usd(l.basis):''}</span>
        {state.mapping&&<small>Row fingerprint {state.mapping.rowHashes[l.line-2]?.slice(0,16)}</small>}<small>{state.rowRefusals?.[l.line-2]??l.detail}</small></li>)}</ol>
      {!rows.length&&<p>No rows in this view.</p>}{rows.length>20&&<div><button type="button" disabled={!page} onClick={()=>setPage(x=>x-1)}>Previous</button> Page {page+1} of {Math.ceil(rows.length/20)} <button type="button" disabled={(page+1)*20>=rows.length} onClick={()=>setPage(x=>x+1)}>Next</button></div>}
      {exists&&<section style={box}><strong>Original source already retained</strong><p>{exactMapping?'Open its immutable historical row review rather than creating another snapshot. Current preview totals may differ as inventory changes.':'A different mapping or ambiguous source exists. Verify the original saved mapping before reopening; no new review can be recorded for this fingerprint.'}</p><button type="button" style={buttonStyles.secondary} disabled={!exactMapping||ops.loading||ops.refreshRequired||ops.working} onClick={resumeExisting}>Resume exact original saved POS review</button></section>}<button type="button" style={buttonStyles.primary} disabled={!canEdit||!!exists} onClick={()=>void save()}>{exists?'Receipt already saved for this file':'Save manager review receipt'}</button>
    </section>}
    <section style={box}><h3>Saved review receipts</h3>{!receipts.length&&<p>No receipts saved yet.</p>}{receipts.map(r=><details key={r.id} id={'pos-source-'+r.id}><summary>{r.title} · {String(r.updatedAt).slice(0,10)} · {r.data.reviewed}/{r.data.totalRows} matched</summary><p>Reviewed sales {usd(Number(r.data.saleBasisCents))}; reviewed refunds {usd(-Number(r.data.refundBasisCents))}. Duplicate {r.data.duplicates}; conflicting {r.data.conflicts}; invalid {r.data.invalid}; unresolved {r.data.unresolved}.</p><code style={{overflowWrap:'anywhere'}}>SHA-256: {String(r.data.sourceSha256)}</code>{r.kind==='pos_evidence_review'?<SavedPosEvidence source={r} ops={ops} canEdit={canEdit}/>:<p>Legacy summary only. Reopen the original export to save normalized row evidence.</p>}<p>Manager-supplied review evidence. Not a ledger entry or a payment.</p></details>)}</section>
  </section>;
}