'use client';

import {useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,type FoodStopItemTrace,type FoodStopItemTraceKey,type FoodStopItemEvidence} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {matchesFoodStopItemScope} from './food-stop-item-scope';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const money=(cents:string|number|null)=>{
  if(cents===null||! /^-?\d+$/.test(String(cents)))return 'Not available';
  const value=BigInt(cents),amount=value<0n?-value:value;
  return (value<0n?'−':'')+'$'+(amount/100n).toLocaleString('en-US')+'.'+(amount%100n).toString().padStart(2,'0');
};
const labels:Record<FoodStopItemTrace['state'],string>={
  receipt_limit:'Item breakdown withheld: this stop exceeds the supported 200 paid receipts.',
  uncertain:'Item totals are withheld because at least one original receipt cannot be reconciled.',
  refunds_unallocated:'Item contribution withheld: cash refunds cannot be assigned to items, tax, or tips.',
  reviewed:'Ingredient comparison is available only for items with complete frozen sales and purchase evidence.',
  stop_unreviewed:'Item contribution withheld until the linked stop reconciliation is reviewed.',
};

const searchText=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const sameKey=(a:FoodStopItemTraceKey,b:FoodStopItemTraceKey)=>a.stationId===b.stationId&&a.menuId===b.menuId&&a.itemId===b.itemId&&a.variantId===b.variantId;
function ReceiptEvidence({tenant,stop,row}:{tenant:string;stop:string;row:FoodStopItemTrace['rows'][number]}){
  const [loaded,setLoaded]=useState<FoodStopItemEvidence|null>(null),[fault,setFault]=useState(''),[loading,setLoading]=useState(false);
  const run=useRef(false);
  async function open(){
    if(run.current)return;
    run.current=true;setLoading(true);setFault('');setLoaded(null);
    const {stationId,menuId,itemId,variantId}=row,key={stationId,menuId,itemId,variantId};
    try{
      const result=await api.stopItemEvidence(tenant,stop,key);
      if(!matchesFoodStopItemScope(result,stop)||(result.evidence&&(!result.evidence.key||!sameKey(result.evidence.key,key))))throw new Error();
      setLoaded(result);
    }catch{setFault('Receipt evidence could not be verified. Reload to try again.');}
    finally{run.current=false;setLoading(false);}
  }
  return <section aria-label="Original receipt evidence" style={{display:'grid',gap:8,minWidth:0}}>
    <button type="button" style={button} disabled={loading} onClick={()=>void open()}>
      {loaded?'Refresh original receipt evidence':'Inspect original receipt evidence'}
    </button>
    {fault&&<p role="alert">{fault}</p>}
    {loaded&&<>
      <p role="status">{labels[loaded.state]}</p>
      {!loaded.evidence?<p>The exact item or receipt evidence is unavailable.</p>:<>
        <p>Showing {loaded.evidence.rows.length} of {loaded.evidence.receiptCount} original cash receipts.</p>
        {loaded.evidence.rows.map(line=><article key={line.receiptId} style={panel}>
          <h6>Original receipt {line.receiptId}</h6><p>{line.quantity} sold</p>
          <dl><dt>Original item sales before tax and tips</dt><dd>{money(line.beforeTaxTipsCents)}</dd>
          <dt>Evidenced ingredient estimate</dt><dd>{money(line.ingredientCents)}</dd>
          <dt>Ingredient-only contribution estimate</dt><dd>{money(loaded.state==='reviewed'?line.contributionCents:null)}</dd></dl>
        </article>)}
      </>}
    </>}
  </section>;
}

export default function FoodTruckStopItemTrace({tenant,stop}:{tenant:string;stop:string}){
  const [report,setReport]=useState<FoodStopItemTrace|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const active=useRef(false),searchInput=useRef<HTMLInputElement>(null);
  const terms=searchText(search).trim().split(/\s+/).filter(Boolean);
  const visible=(row:FoodStopItemTrace['rows'][number])=>{
    const text=searchText([row.name,row.variantName,row.stationLabel].join(' '));
    return terms.every(term=>text.includes(term));
  };
  const displayed=report?.rows.filter(visible).length??0;
  async function load(){
    if(active.current)return;active.current=true;setBusy(true);setError('');setReport(null);
    try{
      const result=await api.stopItemTrace(tenant,stop);
      if(!matchesFoodStopItemScope(result,stop)||!Array.isArray(result.rows))
        throw new Error('The item trace did not match this stop. Refresh and try again.');
      setReport(result);
    }
    catch(e){setError(e instanceof Error?e.message:'The item trace could not be verified. Refresh to try again.');}
    finally{active.current=false;setBusy(false);}
  }
  return <section aria-label="Per-item ingredient contribution" style={panel}>
    <h4>Per-item ingredient contribution</h4>
    <p>Original paid cash receipts grouped by station and menu revision. This compares item sales with evidenced ingredient use only; it excludes labor, fees, waste, overhead, and unallocated refunds. It is not profit.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>void load()}>{report?'Refresh item trace':'Load item trace'}</button>
    {error&&<p role="alert">{error}</p>}
    {report&&<>
      <p>{labels[report.state]}</p>
      <dl>
        <dt>Original applied cash</dt><dd>{money(report.register.grossCents)}</dd>
        <dt>Unallocated cash refunds</dt><dd>{money(report.register.refundCents)}</dd>
        <dt>Register cash after refunds</dt><dd>{money(report.register.netAfterRefundsCents)}</dd>
        <dt>Original taxes, before any refunds</dt><dd>{money(report.taxCents)}</dd>
        <dt>Original tips, before any refunds</dt><dd>{money(report.tipCents)}</dd>
      </dl>
      {report.unknownReceipts>0&&<p>{report.unknownReceipts} of {report.receiptCount} receipts could not be attributed to exact items.</p>}
      {report.rows.length===0&&<p>No item comparison available.</p>}
      {(report.groupCount??0)>report.rows.length&&<p>Showing {report.rows.length} of {report.groupCount} item groups.</p>}
      {report.rows.length>0&&<div style={{display:'grid',gap:8,minWidth:0}}>
        <label style={{display:'grid',gap:4}}>Find a loaded item, variant or station
          <input ref={searchInput} type="search" maxLength={120} value={search} onChange={e=>setSearch(e.currentTarget.value)}
            style={{minHeight:44,minWidth:0,width:'100%',boxSizing:'border-box'}}/>
        </label>
        {search&&<div><button type="button" style={button} onClick={()=>{setSearch('');searchInput.current?.focus();}}>Clear item search</button></div>}
        {terms.length>0&&<p role="status">{displayed>0?`Showing ${displayed} of ${report.rows.length} loaded item groups.`:
          'No loaded item groups match this search.'}</p>}
      </div>}
      {report.rows.map(row=><article key={[row.stationId,row.menuId,row.itemId,row.variantId].join(':')}
        hidden={!visible(row)} style={visible(row)?panel:{display:'none'}}>
        <h5>{row.name} · {row.variantName}</h5>
        <p>{row.stationLabel} · Menu {row.menuId} · {row.quantity} sold across {row.receipts} {row.receipts===1?'receipt':'receipts'}</p>
        <dl>
          <dt>Original sales before tax and tips</dt><dd>{money(row.beforeTaxTipsCents)}</dd>
          <dt>Evidenced ingredient estimate</dt><dd>{money(row.ingredientCents)}</dd>
          <dt>Ingredient-only contribution estimate</dt><dd>{money(report.state==='reviewed'?row.contributionCents:null)}</dd>
        </dl>
        {row.missingPrice>0&&<p>Item price cannot be attributed on {row.missingPrice} receipt(s).</p>}
        {row.missingCost>0&&<p>Complete ingredient evidence is missing on {row.missingCost} receipt(s).</p>}
        <ReceiptEvidence key={tenant+':'+stop+':'+[row.stationId,row.menuId,row.itemId,row.variantId].join(':')} tenant={tenant} stop={stop} row={row}/>
      </article>)}
    </>}
  </section>;
}
