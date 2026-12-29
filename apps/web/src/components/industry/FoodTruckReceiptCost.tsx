'use client';

import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPurchaseCostEstimate,type FoodPurchaseCostEvidence,type FoodReceiptConfigurationCost} from '@/lib/auth';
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
  const [report,setReport]=useState<FoodPurchaseCostEstimate|null>(null),[configurations,setConfigurations]=useState<FoodReceiptConfigurationCost|null>(null);
  const [edit,setEdit]=useState<string|null>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [batchBlocked,setBatchBlocked]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const active=useRef(false);
  const refresh=async()=>{setConfigurations(null);const value=await api.receiptCostEstimate(tenant,station,drawer,receipt);if(getActiveTenantId()===tenant)setReport(value);};
  const readConfigurations=async()=>{setConfigurations(null);const r=await api.receiptConfigurationCost(tenant,station,drawer,receipt);if(getActiveTenantId()!==tenant)return;if(r.stationId!==station||r.drawerId!==drawer||r.receiptId!==receipt||!Array.isArray(r.configurations)||!(['unavailable','missing_evidence','complete'].includes(r.status)))throw Error('Could not verify the exact sold configuration.');if(r.status==='complete'&&(!r.estimatedCents||r.estimatedCents!==report?.estimatedCents||r.configurations.some(c=>!Number.isSafeInteger(c.quantity)||c.quantity<1||!/^\d+$/.test(c.estimatedCents??'')||!/^\d+$/.test(c.averagePortionCents??'')||BigInt(c.averagePortionCents!)!==(2n*BigInt(c.estimatedCents!)+BigInt(c.quantity))/(2n*BigInt(c.quantity)))||r.configurations.reduce((sum,c)=>sum+BigInt(c.estimatedCents!),0n)!==BigInt(r.estimatedCents)))throw Error('Configuration cost did not reconcile to the original receipt estimate. Refresh purchase evidence.');setConfigurations(r);};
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
    {report&&<button type="button" style={button} disabled={busy||!!pending||batchBlocked||!!edit} onClick={()=>void run(readConfigurations)}>Load exact sold configuration cost per portion</button>}
    {configurations&&<section aria-label="Exact sold configuration costs" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}><p>Original sold recipe quantities only. Separate modifier selections have separate estimates; rounded average per portion is not an actual unit valuation. Extra waste is recorded separately.</p>{configurations.status!=='complete'?<p role="status">Cost per portion withheld: complete frozen recipe and purchase evidence are required.</p>:configurations.configurations.map(c=><article key={JSON.stringify([c.itemId,c.variantId,c.modifierIds])}><strong>{c.name} | {c.variantName}</strong><p>{c.modifierIds.length?'Exact options: '+c.modifierIds.join(', '):'Ordinary base recipe'} | {c.quantity} sold portions</p><p>Estimated ingredient total {money(c.estimatedCents)}; estimated average per portion {money(c.averagePortionCents)}</p></article>)}</section>}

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
