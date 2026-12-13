'use client';

import {useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,type FoodStopItemTrace} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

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

export default function FoodTruckStopItemTrace({tenant,stop}:{tenant:string;stop:string}){
  const [report,setReport]=useState<FoodStopItemTrace|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef(false);
  async function load(){
    if(active.current)return;active.current=true;setBusy(true);setError('');setReport(null);
    try{setReport(await api.stopItemTrace(tenant,stop));}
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
      {report.rows.map(row=><article key={[row.stationId,row.menuId,row.itemId,row.variantId].join(':')} style={panel}>
        <h5>{row.name} · {row.variantName}</h5>
        <p>{row.stationLabel} · Menu {row.menuId} · {row.quantity} sold across {row.receipts} {row.receipts===1?'receipt':'receipts'}</p>
        <dl>
          <dt>Original sales before tax and tips</dt><dd>{money(row.beforeTaxTipsCents)}</dd>
          <dt>Evidenced ingredient estimate</dt><dd>{money(row.ingredientCents)}</dd>
          <dt>Ingredient-only contribution estimate</dt><dd>{money(row.contributionCents)}</dd>
        </dl>
        {row.missingPrice>0&&<p>Item price cannot be attributed on {row.missingPrice} receipt(s).</p>}
        {row.missingCost>0&&<p>Complete ingredient evidence is missing on {row.missingCost} receipt(s).</p>}
      </article>)}
    </>}
  </section>;
}
