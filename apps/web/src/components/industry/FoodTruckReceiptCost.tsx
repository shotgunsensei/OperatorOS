'use client';

import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodPurchaseCostEstimate,type FoodPurchaseCostEvidence} from '@/lib/auth';
import FoodTruckReceiptCostBatch from './FoodTruckReceiptCostBatch';
import {buttonStyles} from '@/lib/design-tokens';

const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} as const;
const money=(cents:string|null)=>{
  if(cents===null||!/^\d+$/.test(cents))return 'Not available';
  const value=BigInt(cents);
  return '$'+(value/100n).toString()+'.'+(value%100n).toString().padStart(2,'0');
};
type Component=FoodPurchaseCostEstimate['components'][number];
type Pending={id:string;evidence:FoodPurchaseCostEvidence};

export default function FoodTruckReceiptCost({tenant,station,drawer,receipt}:{tenant:string;station:string;drawer:string;receipt:string}) {
  const [report,setReport]=useState<FoodPurchaseCostEstimate|null>(null);
  const [edit,setEdit]=useState<string|null>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [batchBlocked,setBatchBlocked]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const active=useRef(false);
  const refresh=async()=>setReport(await api.receiptCostEstimate(tenant,station,drawer,receipt));
  async function run(task:()=>Promise<void>){
    if(active.current)return;
    active.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e instanceof Error?e.message:'Could not confirm the purchase evidence.');}
    finally{active.current=false;setBusy(false);}
  }
  const save=(next:Pending)=>void run(async()=>{
    setPending(next);
    try{await api.recordReceiptCost(tenant,station,drawer,receipt,next.id,next.evidence);}
    catch(e){
      if(e&&typeof e==='object'&&'code' in e&&typeof e.code==='string'&&!e.code.endsWith('_RETRY')){
        setPending(null);
        await refresh();
      }
      throw e;
    }
    setPending(null);setEdit(null);setReport(null);
    await refresh();
  });
  const submit=(event:FormEvent<HTMLFormElement>,component:Component)=>{
    event.preventDefault();
    if(pending||active.current||batchBlocked)return;
    const data=new FormData(event.currentTarget),amount=String(data.get('cents')??''),quantity=String(data.get('quantity')??'');
    if(!/^\d{1,9}$/.test(amount)||!/^\d{1,9}$/.test(quantity)||Number(quantity)<1){
      setError('Enter whole net cents and a positive whole base-unit quantity.');return;
    }
    save({id:component.ingredientId,evidence:{commandId:crypto.randomUUID(),unit:component.unit,
      purchaseDate:String(data.get('date')??''),sourceRef:String(data.get('ref')??'').trim(),
      netCents:Number(amount),netQuantity:Number(quantity)}});
  };
  return <section aria-label="Purchase evidence and recipe estimate" style={{display:'grid',gap:8,minWidth:0}}>
    <h4>Purchase evidence and recipe estimate</h4>
    <p>Record purchase references only, not invoices or personal details. This estimate is not a margin or accounting report.</p>
    {error&&<p role="alert">{error}</p>}
    {pending&&<p role="status">Purchase evidence is unconfirmed. Retry the same evidence before starting another entry.</p>}
    {pending&&<button type="button" style={button} disabled={busy} onClick={()=>save(pending)}>Retry original purchase evidence</button>}
    <button type="button" style={button} disabled={busy||!!pending||batchBlocked} onClick={()=>void run(refresh)}>{report?'Refresh recipe estimate':'Load recipe estimate'}</button>
    {report?.status==='untracked'&&<p>No verified recipe usage for this original receipt. Estimate unavailable.</p>}
    {report?.status==='missing_evidence'&&<p>Estimate withheld until every used ingredient has verified-unit purchase evidence.</p>}
    {report?.status==='complete'&&<p>Estimated ingredient cost {money(report.estimatedCents)}</p>}
    <FoodTruckReceiptCostBatch tenant={tenant} station={station} drawer={drawer} receipt={receipt} report={report} disabled={busy||!!pending||!!edit} onBusy={setBatchBlocked} refresh={refresh}/>
    {report?.components.map(component=><article key={component.ingredientId} style={{overflowWrap:'anywhere'}}>
      <strong>{component.name}</strong><p>Used {component.quantity} {component.unit}</p>
      {component.evidence?<p>Purchase {component.evidence.sourceRef} · {component.evidence.purchaseDate} · {money(String(component.evidence.netCents))} for {component.evidence.netQuantity} {component.unit}</p>
      :edit!==component.ingredientId&&<button type="button" style={button} disabled={busy||!!pending||batchBlocked} onClick={()=>setEdit(component.ingredientId)}>Attach purchase evidence</button>}
      {component.estimatedCents!==null&&<p>Estimated used cost {money(component.estimatedCents)}</p>}
      {!component.evidence&&edit===component.ingredientId&&<form aria-label={'Purchase evidence for '+component.name} onSubmit={e=>submit(e,component)} style={{display:'grid',gap:8}}>
        <label>Source reference <input name="ref" maxLength={48} required disabled={busy||!!pending||batchBlocked}/></label>
        <label>Purchase date <input name="date" type="date" min="2000-01-01" max="2099-12-31" required disabled={busy||!!pending||batchBlocked}/></label>
        <label>Net purchase cents <input name="cents" inputMode="numeric" maxLength={9} required disabled={busy||!!pending||batchBlocked}/></label>
        <label>Net quantity ({component.unit}) <input name="quantity" inputMode="numeric" maxLength={9} required disabled={busy||!!pending||batchBlocked}/></label>
        <label><input type="checkbox" required disabled={busy||!!pending||batchBlocked}/> I checked the source date, cents, and unit. Saved evidence cannot be edited.</label>
        <button style={button} disabled={busy||!!pending||batchBlocked}>Save purchase evidence</button>
        <button type="button" style={button} disabled={busy||!!pending||batchBlocked} onClick={()=>setEdit(null)}>Cancel evidence entry</button>
      </form>}
    </article>)}
  </section>;
}
