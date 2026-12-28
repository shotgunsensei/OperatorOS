'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPurchaseCostEstimate,type FoodReceiptCostBatchInput,type FoodReceiptCostBatchReceipt} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Row=FoodPurchaseCostEstimate['components'][number];
type Draft={date:string;source:string;cents:string;quantity:string;checked:boolean};
type Marker={id:string;input:FoodReceiptCostBatchInput};
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const blank=():Draft=>({date:'',source:'',cents:'',quantity:'',checked:false});
export default function FoodTruckReceiptCostBatch({tenant,station,drawer,receipt,report,disabled,onBusy,refresh}:{tenant:string;station:string;drawer:string;receipt:string;report:FoodPurchaseCostEstimate|null;disabled:boolean;onBusy:(busy:boolean)=>void;refresh:()=>Promise<void>}){
  const [selected,setSelected]=useState<Row[]>([]),[draft,setDraft]=useState<Record<string,Draft>>({});
  const [pending,setPending]=useState<Marker|null>(null),[saved,setSaved]=useState<FoodReceiptCostBatchReceipt|null>(null);
  const [busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[message,setMessage]=useState('');
  const lock=useRef(false),key='food-receipt-cost-batch:'+tenant+':'+station+':'+drawer+':'+receipt;
  useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!Array.isArray(m.input?.entries)||m.input.entries.length<2||m.input.entries.length>12)throw Error('Invalid recovery marker');setPending(m);}}catch{setBlocked(true);}},[key]);
  useEffect(()=>onBusy(busy||!!pending||blocked),[busy,pending,blocked,onBusy]);
  const available=report?.components.filter(c=>!c.evidence)??[];
  const stale=selected.some(row=>!available.some(c=>c.ingredientId===row.ingredientId&&c.unit===row.unit&&c.quantity===row.quantity));
  function toggle(row:Row){setSelected(old=>old.some(r=>r.ingredientId===row.ingredientId)?old.filter(r=>r.ingredientId!==row.ingredientId):[...old,row]);
    setDraft(old=>({...old,[row.ingredientId]:blank()}));}
  function change(id:string,patch:Partial<Draft>){setDraft(old=>({...old,[id]:{...old[id],...patch}}));}
  const valid=selected.length>=2&&selected.length<=12&&!stale&&selected.every(row=>{const d=draft[row.ingredientId];return d?.checked&&/^20\d\d-\d\d-\d\d$/.test(d.date)&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(d.source.trim())&&/^\d{1,9}$/.test(d.cents)&&/^\d{1,9}$/.test(d.quantity)&&Number(d.quantity)>0;});
  async function persist(m:Marker){
    if(lock.current||getActiveTenantId()!==tenant)return;lock.current=true;setBusy(true);setMessage('');
    try{
      const r=await api.recordReceiptCostBatch(tenant,station,drawer,receipt,m.id,m.input);
      if(getActiveTenantId()!==tenant||r.commandId!==m.id||r.stationId!==station||r.drawerId!==drawer||r.receiptId!==receipt||r.components.length!==m.input.entries.length||
        r.components.some((row,i)=>{const e=m.input.entries[i];return row.ingredientId!==e.ingredientId||row.evidence.unit!==e.unit||row.evidence.purchaseDate!==e.purchaseDate||row.evidence.sourceRef!==e.sourceRef||row.evidence.netCents!==e.netCents||row.evidence.netQuantity!==e.netQuantity;}))throw Error('Original batch evidence not confirmed.');
      sessionStorage.removeItem(key);setPending(null);setSelected([]);setDraft({});setSaved(r);await refresh();
      setMessage('Purchase evidence saved together. Any incomplete recipe cost remains unavailable.');
    }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';if(code==='REGISTER_COST_SOURCE_MISMATCH'||code==='REGISTER_COST_CONFLICT'){sessionStorage.removeItem(key);setPending(null);setSelected([]);setDraft({});await refresh();}setMessage(e instanceof Error?e.message:'Could not confirm the batch; retry the original reference before another entry.');}
    finally{lock.current=false;setBusy(false);}
  }
  function submit(){if(!valid||busy||pending||blocked||disabled)return;
    const m={id:crypto.randomUUID(),input:{reviewedSource:true as const,entries:selected.map(row=>{const d=draft[row.ingredientId];return {ingredientId:row.ingredientId,consumedQuantity:row.quantity,unit:row.unit,purchaseDate:d.date,sourceRef:d.source.trim(),netCents:Number(d.cents),netQuantity:Number(d.quantity)};}).sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))}};
    try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void persist(m);
  }
  return <details><summary>Attach multiple ingredient purchase records</summary><section aria-label="Attach multiple ingredient purchase records" style={panel}>
    <p>Record actual source references, net cents and purchased quantities for two to twelve ingredients used on this exact paid receipt. No inferred delivery-lot mapping, payment, tax or stock posting. Every selected source is saved together or none is saved.</p>
    {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Original batch recovery storage unavailable. Do not repeat the evidence record.</p>}
    {pending&&<button type="button" style={btn} disabled={busy||blocked} onClick={()=>void persist(pending)}>Retry original purchase evidence batch</button>}
    {!pending&&available.length>=2&&<fieldset style={{minWidth:0}}><legend>Ingredients without recorded cost evidence ({selected.length}/12)</legend>
      {available.map(row=><label key={row.ingredientId} style={{display:'block',minHeight:44}}><input type="checkbox" checked={selected.some(r=>r.ingredientId===row.ingredientId)} disabled={disabled||busy||blocked||(selected.length>=12&&!selected.some(r=>r.ingredientId===row.ingredientId))} onChange={()=>toggle(row)}/> {row.name}: used {row.quantity} {row.unit}</label>)}</fieldset>}
    {stale&&<p role="alert">A selected source changed or was already recorded. Clear and reopen exact recipe evidence.</p>}
    {!pending&&selected.map(row=>{const d=draft[row.ingredientId];return <article key={row.ingredientId} style={panel}><h4>{row.name} / used {row.quantity} {row.unit}</h4>
      <label>Purchase date for {row.name}<input type="date" style={field} value={d.date} disabled={disabled||busy} onChange={e=>change(row.ingredientId,{date:e.target.value,checked:false})}/></label>
      <label>Purchase source for {row.name}<input style={field} value={d.source} maxLength={48} disabled={disabled||busy} onChange={e=>change(row.ingredientId,{source:e.target.value,checked:false})}/></label>
      <label>Net cents for {row.name}<input style={field} inputMode="numeric" value={d.cents} maxLength={9} disabled={disabled||busy} onChange={e=>change(row.ingredientId,{cents:e.target.value,checked:false})}/></label>
      <label>Purchased {row.unit} for {row.name}<input style={field} inputMode="numeric" value={d.quantity} maxLength={9} disabled={disabled||busy} onChange={e=>change(row.ingredientId,{quantity:e.target.value,checked:false})}/></label>
      <label><input type="checkbox" checked={d.checked} disabled={disabled||busy} onChange={e=>change(row.ingredientId,{checked:e.target.checked})}/> I checked the original source for {row.name} and its exact unit, date and amount.</label></article>;})}
    {!pending&&selected.length>0&&<><button type="button" style={btn} disabled={!valid||disabled||busy||blocked} onClick={submit}>Record reviewed purchase evidence batch</button><button type="button" style={btn} disabled={disabled||busy} onClick={()=>{setSelected([]);setDraft({});}}>Clear batch selections</button></>}
    {saved&&<p>Original batch {saved.commandId}; {saved.components.length} immutable sources recorded.</p>}
  </section></details>;
}
