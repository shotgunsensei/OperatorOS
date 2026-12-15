'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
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
type Result={periodThrough:string;consignorId:string;lines:Line[];nextOffset:number|null};
export type GoToWorksheet=(consignorId:string,worksheetId:string)=>void;
export default function ConsignmentSettlementWitnesses({tenantId,statements,onOpenWorksheet}:{
  tenantId:string;statements:IndustryRecord[];onOpenWorksheet:GoToWorksheet;
}){
  const [selected,setSelected]=useState(''),[result,setResult]=useState<Result|null>(null),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[offset,setOffset]=useState(0);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const source=statements.find(row=>row.id===selected);
  async function read(page:number){
    if(!source)return;
    const ctl=new AbortController();controller.current?.abort();controller.current=ctl;setBusy(true);setError('');setResult(null);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before reviewing settlement witnesses.');
      const res=await fetch('/api/modules/consignment/industry-operations/settlement-witnesses/'+encodeURIComponent(source.id)+
        '?version='+source.version+'&offset='+page,{headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal});
      const data=await res.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId)throw new Error('Shop changed. Reopen the review.');
      if(!res.ok)throw new Error(typeof data.error==='string'?data.error:'Could not read retained witnesses.');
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
        {statements.map(row=><option key={row.id} value={row.id}>{String(row.data.month)} · {String(row.data.consignorTitle??'Consignor')}</option>)}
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
        {line.source&&<button type="button" style={buttonStyles.secondary}
          onClick={()=>onOpenWorksheet(result.consignorId,line.source!.worksheetId)}>Open original payout worksheet</button>}
      </article>)}
      {offset>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>void read(offset-25)}>Previous witnesses</button>}
      {result.nextOffset!==null&&<button type="button" style={buttonStyles.secondary} onClick={()=>void read(result.nextOffset!)}>Next witnesses</button>}
    </section>}
  </details>;
}
