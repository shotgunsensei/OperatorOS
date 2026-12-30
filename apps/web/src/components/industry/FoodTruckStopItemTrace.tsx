'use client';

import {useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodStopItemTrace,type FoodStopItemTraceKey,type FoodStopItemEvidence} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import FoodTruckReceiptPrint from './FoodTruckReceiptPrint';
import {verifyOriginalReceipt} from '@/lib/food-receipt-print';
import type {FoodStopItemReceiptDetail} from '@/lib/auth';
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
const exactCents=(v:unknown):v is string=>typeof v==='string'&&/^\d{1,32}$/.test(v);
function OriginalReceiptDetail({tenant,stop,traceKey,line}:{tenant:string;stop:string;traceKey:FoodStopItemTraceKey;line:NonNullable<FoodStopItemEvidence['evidence']>['rows'][number]}){
  const [detail,setDetail]=useState<FoodStopItemReceiptDetail|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const active=useRef(false);
  async function load(){
    if(active.current)return;active.current=true;setBusy(true);setError('');setDetail(null);
    try{
      if(getActiveTenantId()!==tenant)throw Error();
      const d=await api.stopItemReceiptDetail(tenant,stop,traceKey,line.receiptId);
      if(getActiveTenantId()!==tenant||d.stopId!==stop||!sameKey(d.key,traceKey)||d.receipt.id!==line.receiptId||d.receipt.stationId!==traceKey.stationId||
        d.receipt.menuId!==traceKey.menuId||d.item.quantity!==line.quantity||!Array.isArray(d.refunds)||
        (line.beforeTaxTipsCents!==null&&d.item.originalCents!==line.beforeTaxTipsCents)||(line.ingredientCents!==null&&d.item.ingredientCents!==line.ingredientCents))throw Error();
      verifyOriginalReceipt(d.receipt);
      const item=d.item,parts=item.components;
      if(parts&&(parts.some(p=>!exactCents(p.costCents)||!p.sourceRef||!p.purchaseDate||!Number.isSafeInteger(p.quantity)||p.quantity<1)||
        !exactCents(item.ingredientCents)||parts.reduce((n,p)=>n+BigInt(p.costCents),0n)!==BigInt(item.ingredientCents)))throw Error();
      if(item.netCents!==null&&(!exactCents(item.netCents)||!exactCents(item.originalCents)||item.itemRefundCents===null||
        !Number.isSafeInteger(item.itemRefundCents)||item.itemRefundCents<0||BigInt(item.originalCents)-BigInt(item.itemRefundCents)!==BigInt(item.netCents)))throw Error();
      if(item.contributionCents!==null&&(!d.reviewed||!exactCents(item.netCents)||!exactCents(item.ingredientCents)||BigInt(item.netCents)-BigInt(item.ingredientCents)!==BigInt(item.contributionCents)))throw Error();
      setDetail(d);
    }catch{setError('Could not verify the exact original receipt and cost evidence for this stop. Refresh before using it.');}
    finally{active.current=false;setBusy(false);}
  }
  return <section aria-label={'Open original receipt '+line.receiptId} style={{display:'grid',gap:8,minWidth:0}}>
    <button type="button" style={button} disabled={busy} onClick={()=>void load()}>{detail?'Refresh original receipt and costs':'Open original receipt and costs'}</button>
    {error&&<p role="alert">{error}</p>}
    {detail&&<article aria-label="Verified stop receipt and costs" style={panel}>
      <h6>Verified original receipt {detail.receipt.id}</h6><p>Order {detail.receipt.orderId}; paid {new Date(detail.receipt.issuedAt).toLocaleString()}</p>
      {detail.receipt.quote.lines.map((r,i)=><div key={i}><p>{r.quantity} x {r.name}{r.variantName?' / '+r.variantName:''}: {money(r.lineCents)}</p>
        {r.modifiers?.map((m,j)=><p key={j}>{m.name}: {money(m.cents)}</p>)}</div>)}
      {(detail.receipt.quote.discountCents??0)>0&&<p>Original discount {money(detail.receipt.quote.discountCents??0)}</p>}
      <p>Original tax {money(detail.receipt.quote.taxCents)}; original tip {money(detail.receipt.quote.tipCents)}</p>
      <p>Original total {money(detail.receipt.totalCents)}</p>
      {detail.receipt.tenders.map((t,i)=><p key={i}>Cash {money(t.receivedCents)}; applied {money(t.appliedCents)}; change {money(t.changeCents)}</p>)}
      {detail.refunds.map(r=><p key={r.id}>Recorded cash refund {money(r.amountCents)}; reference {r.id}</p>)}
      {detail.refundCategoryEvidence&&<p>Verified receipt refund category: items {money(detail.refundCategoryEvidence.itemsCents)}, tax {money(detail.refundCategoryEvidence.taxCents)}, tip {money(detail.refundCategoryEvidence.tipCents)}.</p>}
      <h6>{detail.item.name} / {detail.item.variantName} cost basis</h6>
      <dl><dt>Original item sales</dt><dd>{money(detail.item.originalCents)}</dd><dt>Exactly attributable item refund</dt><dd>{money(detail.item.itemRefundCents)}</dd>
        <dt>Net item sales before tax and tips</dt><dd>{money(detail.item.netCents)}</dd><dt>Ingredient cost estimate</dt><dd>{money(detail.item.ingredientCents)}</dd>
        <dt>Net ingredient-only contribution estimate</dt><dd>{money(detail.item.contributionCents)}</dd></dl>
      {detail.item.components?detail.item.components.map(c=><div key={c.ingredientId} style={panel}><strong>{c.currentName??c.ingredientId}</strong><p>Original ingredient use: {c.quantity} {c.unit}; allocated cost {money(c.costCents)}.</p>
        <p>Purchase {c.sourceRef} / {c.purchaseDate}: {money(c.netCents)} for {c.netQuantity} {c.unit}.</p></div>):<p>Complete exact ingredient cost evidence is unavailable.</p>}
      {detail.item.itemRefundCents===null&&<p>Item refund allocation is unknown. No mixed-item refund is prorated.</p>}
      {!detail.reviewed&&<p>Contribution is withheld until the stop reconciliation is reviewed.</p>}
      <p>Ingredient-only estimate; labor, fees, overhead and physical refund or waste treatment are not inferred. Original receipt prices and usage remain unchanged.</p>
      <FoodTruckReceiptPrint key={detail.receipt.id} receipt={detail.receipt}/>
    </article>}
  </section>;
}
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
          <OriginalReceiptDetail tenant={tenant} stop={stop} traceKey={loaded.evidence!.key} line={line}/>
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
