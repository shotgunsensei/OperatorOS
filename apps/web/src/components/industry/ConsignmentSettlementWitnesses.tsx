'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {PayoutExceptionSource} from './ConsignmentPayoutException';
import type {IndustryRecord} from './useIndustryRecords';
const pane={...cardStyle,display:'grid',padding:space.sm,gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}),money=(v:number)=>usd.format(v/100);
const statuses={
  batch_matched:['Exact retained batch witness','The original statement, worksheet, receipt, item version and frozen share agree.'],
  different_period:['Retained batch from another close','Open its original worksheet and compare the periods before relying on it here.'],
  manual_only:['Manual settlement, amount not independently retained','Find the original external evidence before treating the expected share as an actual paid amount.'],
  missing_witness:['Missing settlement evidence','Find the original payout receipt or support record. Do not pay again just because the evidence is missing.'],
  stale_original:['Stock version differs after settlement','Open the original retained payout evidence and check the later stock change before relying on the link.'],
  witness_mismatch:['Retained payout evidence does not match','Compare the original worksheet and receipt with finance. Do not repeat or edit a historical payout.'],
  invalid_sale:['Original sale facts incomplete','The period or original split could not be verified for this item. Review the original sale record with finance.'],
  return_not_payout:['Return recorded, not a payout','Use archived payable proof and original return evidence for adjustments.'],
};
type Line={itemId:string;title:string;sku:string|null;saleOn:string|null;status:keyof typeof statuses;
  expectedShareCents:number|null;on:string|null;reference:string|null;source:null|{receiptId:string;worksheetId:string;shareCents:number}};
type Pin={statementId:string;version:number;sourceDigest:string;periodThrough:string;consignorId:string};
type Result=Pin&{offset:number;lines:Line[];nextOffset:number|null};
function archivePin(row:IndustryRecord){
  const {sourceDigest,periodThrough,consignorId}=row.data;
  if(typeof sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(sourceDigest)||typeof periodThrough!=='string'||
    !/^\d{4}-\d{2}-\d{2}$/.test(periodThrough)||typeof consignorId!=='string'||!consignorId)return null;
  return {statementId:row.id,version:row.version,sourceDigest,periodThrough,consignorId};
}
function matches(value:Result|null,pin:Pin,offset:number):value is Result{
  if(!value||value.statementId!==pin.statementId||value.version!==pin.version||value.sourceDigest!==pin.sourceDigest||
    value.consignorId!==pin.consignorId||value.periodThrough!==pin.periodThrough||value.offset!==offset||
    !Array.isArray(value.lines)||value.lines.length>25||
    (value.nextOffset!==null&&(value.nextOffset!==offset+25||value.nextOffset>=1600||value.lines.length!==25)))return false;
  const seen=new Set<string>();
  for(const line of value.lines){
    if(!line||typeof line.itemId!=='string'||!line.itemId||seen.has(line.itemId)||!Object.hasOwn(statuses,line.status)||
      typeof line.title!=='string'||(line.sku!==null&&typeof line.sku!=='string')||
      (line.expectedShareCents!==null&&(!Number.isSafeInteger(line.expectedShareCents)||line.expectedShareCents<0))||
      (line.on!==null&&typeof line.on!=='string')||(line.reference!==null&&typeof line.reference!=='string'))return false;
    const linked=line.status==='batch_matched'||line.status==='different_period';
    if(linked?(!line.source||typeof line.source.worksheetId!=='string'||!line.source.worksheetId||
       typeof line.source.receiptId!=='string'||!line.source.receiptId||!Number.isSafeInteger(line.source.shareCents)||
       line.source.shareCents<1||line.source.shareCents!==line.expectedShareCents):line.source!==null)return false;
    seen.add(line.itemId);
  }
  return true;
}
export type GoToWorksheet=(consignorId:string,worksheetId:string)=>void;
export default function ConsignmentSettlementWitnesses({tenantId,statements,onOpenWorksheet,onReviewException}:{
  tenantId:string;statements:IndustryRecord[];onOpenWorksheet:GoToWorksheet;onReviewException?:(source:PayoutExceptionSource)=>boolean;
}){
  const [selected,setSelected]=useState(''),[stored,setResult]=useState<Result|null>(null),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[offset,setOffset]=useState(0);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const source=statements.find(row=>row.id===selected&&row.tenantId===tenantId&&row.status==='closed');
  const pin=source?archivePin(source):null;
  const key=JSON.stringify([tenantId,pin]);
  const currentKey=useRef(key);currentKey.current=key;
  const result=pin&&matches(stored,pin,offset)?stored:null;
  async function read(page:number){
    if(!source)return;
    if(!pin){setResult(null);setError('This archive has no exact source evidence. Reload the closed statement.');return;}
    const ctl=new AbortController();controller.current?.abort();controller.current=ctl;setBusy(true);setError('');setResult(null);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before reviewing settlement witnesses.');
      const res=await fetch('/api/modules/consignment/industry-operations/settlement-witnesses/'+encodeURIComponent(source.id)+
        '?version='+source.version+'&offset='+page,{headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal});
      const data=await res.json();
      if(ctl.signal.aborted||currentKey.current!==key)return;
      if(getActiveTenantId()!==tenantId)throw new Error('Shop changed. Reopen the review.');
      if(!res.ok)throw new Error(typeof data.error==='string'?data.error:'Could not read retained witnesses.');
      if(!matches(data,pin,page))throw new Error('Witness evidence did not match the selected archive and page. Reload the same statement.');
      setResult(data);setOffset(page);
    }catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Could not read retained witnesses.');}
    finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();void read(0);}
  return <details style={pane}>
    <summary>Trace settlement witnesses by item</summary>
    <p>Check recorded settlements after the chosen close against each item’s frozen expected share. Missing evidence does not authorize a payout.</p>
    <form aria-label="Choose settlement witness period" style={pane} onSubmit={submit}>
      <label>Closed statement for witness review <select required value={selected} disabled={busy} style={{maxWidth:'100%'}}
        onChange={e=>{setSelected(e.target.value);setError('');setResult(null);}}>
        <option value="">Choose a consignor and close</option>
        {statements.filter(row=>row.tenantId===tenantId&&row.status==='closed').map(row=><option key={row.id} value={row.id}>{String(row.data.month)} · {String(row.data.consignorTitle??'Consignor')}</option>)}
      </select></label>
      <button disabled={!source||busy} style={buttonStyles.primary}>Find original settlement witnesses</button>
    </form>
    {busy&&<p role="status">Checking original source records.</p>}{error&&<p role="alert">{error}</p>}
    {result&&<section aria-label="Original settlement witnesses" style={pane}>
      <h3>Original settlement witnesses</h3><p>Activity after {result.periodThrough} UTC. To review selected still-unpaid items, use the unpaid subset preview.</p>
      {!result.lines.length&&<p>No post-close settlement witnesses or source exceptions found for this period.</p>}
      {result.lines.map(line=><article key={line.itemId} style={pane}>
        <h4>{line.title} {line.sku?'· '+line.sku:''}</h4>
        <strong>{statuses[line.status][0]}</strong>
        <p>Frozen expected share: {line.expectedShareCents===null?'Unverified':money(line.expectedShareCents)}</p>
        {line.on&&<p>Recorded date {line.on} UTC {line.reference?'· '+line.reference:''}</p>}
        {line.source&&<p>Exact original witness line: {money(line.source.shareCents)}</p>}
        <p>{statuses[line.status][1]}</p>
        {onReviewException&&['manual_only','missing_witness','stale_original','witness_mismatch','invalid_sale'].includes(line.status)&&<button type="button" style={buttonStyles.primary} onClick={()=>{if(getActiveTenantId()!==tenantId||!pin||!matches(result,pin,offset)||!onReviewException(pin))setError('Finish any existing exception review, or refresh the original archive before opening its exact blocker workflow.');else setError('');}}>Review exact statement blockers for this witness</button>}
        {line.source&&<button type="button" style={buttonStyles.secondary}
          onClick={()=>{if(getActiveTenantId()===tenantId)onOpenWorksheet(result.consignorId,line.source!.worksheetId);else{setResult(null);setError('Shop changed. Reopen the review.');}}}>Open original payout worksheet</button>}
      </article>)}
      {offset>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>void read(offset-25)}>Previous witnesses</button>}
      {result.nextOffset!==null&&<button type="button" style={buttonStyles.secondary} onClick={()=>void read(result.nextOffset!)}>Next witnesses</button>}
    </section>}
  </details>;
}
