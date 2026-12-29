'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodReorderDeliveryBatchDesk,type FoodReorderDeliveryBatchLine,type FoodReorderDeliveryBatchInput,type FoodReorderDeliveryBatchReceipt} from '@/lib/auth';
import FoodTruckStockMeasurePad from './FoodTruckStockMeasurePad';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Draft={quantity:string;cost:string;date:string;source:string;checked:boolean};
type Marker={id:string;input:FoodReorderDeliveryBatchInput};
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const cents=(v:string)=>{if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(v))return null;const [w,f='']=v.split('.');return Number(w)*100+Number(f.padEnd(2,'0'));};
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const blank=():Draft=>({quantity:'',cost:'',date:'',source:'',checked:false});
export default function FoodTruckReorderDeliveryBatch({tenant,station,disabled,onBlocked,onRecorded}:{tenant:string;station:string;disabled:boolean;onBlocked:(blocked:boolean)=>void;onRecorded:()=>void}){
 const [desk,setDesk]=useState<FoodReorderDeliveryBatchDesk|null>(null),[selected,setSelected]=useState<FoodReorderDeliveryBatchLine[]>([]),[draft,setDraft]=useState<Record<string,Draft>>({});
 const [pending,setPending]=useState<Marker|null>(null),[receipt,setReceipt]=useState<FoodReorderDeliveryBatchReceipt|null>(null),[busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[message,setMessage]=useState('');
 const [invoiceDate,setInvoiceDate]=useState('');const measuredInputs=useRef(new Map<string,HTMLInputElement>());
 const lock=useRef(false),key='food-reorder-receiving-batch:'+tenant+':'+station;
 useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!Array.isArray(m.input?.entries)||m.input.entries.length<2||m.input.entries.length>12)throw Error('Invalid receiving marker');setPending(m);}}catch{setBlocked(true);}},[key]);
 useEffect(()=>onBlocked(busy||!!pending||blocked),[busy,pending,blocked,onBlocked]);
 async function refresh(after?:string){const d=await api.reorderDeliveryBatchDesk(tenant,station,after);if(getActiveTenantId()!==tenant)throw Error('Workspace changed.');setDesk(old=>({...d,entries:after?[...(old?.entries??[]),...d.entries]:d.entries}));}
 async function run(work:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');try{await work();}catch(e){setMessage(e&&typeof e==='object'&&'error' in e?String(e.error):e instanceof Error?e.message:'Could not confirm receiving records. Reconcile original invoice before repeating.');}finally{lock.current=false;setBusy(false);}}
 function toggle(r:FoodReorderDeliveryBatchLine){setSelected(old=>old.some(x=>x.reviewId===r.reviewId)?old.filter(x=>x.reviewId!==r.reviewId):[...old,r]);setDraft(old=>({...old,[r.reviewId]:blank()}));}
 function change(id:string,patch:Partial<Draft>){setDraft(old=>({...old,[id]:{...old[id],...patch}}));}
 const stale=selected.some(r=>!desk?.entries.some(x=>x.reviewId===r.reviewId&&x.canReceive&&x.basis===r.basis&&x.currentRevision===r.currentRevision&&x.remaining===r.remaining));
 const valid=selected.length>=2&&selected.length<=12&&!stale&&selected.every(r=>{const d=draft[r.reviewId],cost=cents(d?.cost??'');return d?.checked&&/^\d{1,9}$/.test(d.quantity)&&Number(d.quantity)>0&&Number(d.quantity)<=r.remaining&&cost!==null&&cost<=999999999&&/^20\d\d-\d\d-\d\d$/.test(d.date)&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(d.source.trim());})&&new Set(selected.map(r=>draft[r.reviewId].source.trim().toLowerCase())).size===selected.length;
 async function persist(m:Marker){
   let r;
   try{r=await api.receiveReorderDeliveryBatch(tenant,station,m.id,m.input);}catch(e){
     if(e&&typeof e==='object'&&'code' in e&&e.code==='STOCK_REORDER_CHANGED'){sessionStorage.removeItem(key);setPending(null);setSelected([]);setDraft({});await refresh();}
     throw e;
   }
   if(getActiveTenantId()!==tenant||r.id!==m.id||r.stationId!==station||r.receipts.length!==m.input.entries.length||r.receipts.some((v,i)=>{const e=m.input.entries[i];return v.ingredientId!==e.ingredientId||v.worksheetId!==e.worksheetId||v.basis!==e.input.basis||v.quantity!==e.input.quantity||v.netCents!==e.input.netCents||v.sourceRef!==e.input.sourceRef||v.purchaseDate!==e.input.purchaseDate||v.stockRevision!==e.input.stockRevision||v.movementRevision!==v.stockRevision+1;}))throw Error('Original delivery batch not confirmed. Retry the saved reference.');
   sessionStorage.removeItem(key);setPending(null);setReceipt(r);setSelected([]);setDraft({});setInvoiceDate('');onRecorded();await refresh();setMessage('Physical deliveries recorded together. No supplier payment or purchase order was sent.');
 }
 function submit(){if(!valid||disabled||busy||pending||blocked)return;
   const m={id:crypto.randomUUID(),input:{reviewed:true as const,entries:selected.map(r=>{const d=draft[r.reviewId];return {ingredientId:r.ingredientId,worksheetId:r.worksheetId,input:{basis:r.basis,stockRevision:r.currentRevision,quantity:Number(d.quantity),netCents:cents(d.cost)!,purchaseDate:d.date,sourceRef:d.source.trim(),witnessed:true as const}};}).sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))}};
   try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void run(()=>persist(m));
 }
 function download(){if(!receipt||getActiveTenantId()!==tenant)return;const url=URL.createObjectURL(new Blob([JSON.stringify(receipt,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='reorder-delivery-batch-'+receipt.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <details><summary>Receive multiple reviewed reorder lines</summary><section aria-label="Receive multiple reviewed reorder lines" style={panel}>
   <p>Receive two to twelve distinct measured ingredients against reviewed internal reorder worksheets. Every selected line requires its own actual usable quantity, net invoice goods cost, purchase date and unique invoice-line reference. Nothing orders stock or pays suppliers. A stale line rejects the whole batch.</p>
   {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Saved receiving recovery unavailable. Check original physical deliveries and inventory before recording again.</p>}
   {pending&&<button style={btn} type="button" disabled={busy||blocked} onClick={()=>void run(()=>persist(pending))}>Retry original multi-line delivery</button>}
   {!pending&&<button style={btn} type="button" disabled={disabled||busy||blocked} onClick={()=>void run(()=>refresh())}>{desk?'Refresh reviewed delivery stock':'Load reviewed delivery worksheets'}</button>}
   {!pending&&desk&&<><fieldset style={{minWidth:0}}><legend>Reviewed delivery lines ({selected.length}/12)</legend>
     {desk.entries.map(r=><label key={r.reviewId} style={{display:'block',minHeight:44}}><input type="checkbox" checked={selected.some(x=>x.reviewId===r.reviewId)} disabled={disabled||busy||blocked||!r.canReceive||(!selected.some(x=>x.reviewId===r.reviewId)&&(selected.length>=12||selected.some(x=>x.ingredientId===r.ingredientId)))} onChange={()=>toggle(r)}/> {r.name} / {r.sourceRef}: {r.remaining} {r.unit} remaining {r.cancelled?'(remainder cancelled)':r.canReceive?'':'(not receivable)'}</label>)}</fieldset>
     {desk.nextCursor&&<button type="button" style={btn} disabled={disabled||busy} onClick={()=>void run(()=>refresh(desk.nextCursor!))}>More reviewed delivery worksheets</button>}
   </>}
   {stale&&<p role="alert">One selected worksheet or stock revision changed. Clear batch and physically recheck every affected line.</p>}
   {!pending&&selected.length>0&&<section aria-label="Physical delivery shortcuts" style={panel}><p>For a single actual invoice date, optionally apply that date to selected lines. Each measured usable quantity, actual attributable net goods cost and unique invoice-line reference remains independent.</p><label>Observed common invoice date<input type="date" style={field} value={invoiceDate} disabled={disabled||busy||stale||blocked} onChange={e=>setInvoiceDate(e.target.value)}/></label><button type="button" style={btn} disabled={disabled||busy||stale||blocked||!/^20\d\d-\d\d-\d\d$/.test(invoiceDate)} onClick={()=>{setDraft(old=>{const next={...old};for(const r of selected)next[r.reviewId]={...old[r.reviewId],date:invoiceDate,checked:false};return next;});}}>Apply observed date to selected lines</button><button type="button" style={btn} disabled={disabled||busy||stale||blocked||!selected.some(r=>!/^\d{1,9}$/.test(draft[r.reviewId]?.quantity??'')||Number(draft[r.reviewId].quantity)<1||Number(draft[r.reviewId].quantity)>r.remaining)} onClick={()=>{const next=selected.find(r=>!/^\d{1,9}$/.test(draft[r.reviewId]?.quantity??'')||Number(draft[r.reviewId].quantity)<1||Number(draft[r.reviewId].quantity)>r.remaining);if(next)measuredInputs.current.get(next.reviewId)?.focus();}}>Go to next unmeasured delivery line</button></section>}
   {!pending&&selected.map(r=>{const d=draft[r.reviewId];return <article key={r.reviewId} style={panel}><h4>{r.name} / {r.sourceRef}</h4><p>Currently recorded {r.currentOnHand} {r.unit}, still planned {r.remaining} {r.unit}.</p>
     <label>Measured received quantity for {r.name}<input style={field} inputMode="numeric" maxLength={9} ref={el=>{if(el)measuredInputs.current.set(r.reviewId,el);else measuredInputs.current.delete(r.reviewId);}} value={d.quantity} disabled={disabled||busy||stale||blocked} onChange={e=>change(r.reviewId,{quantity:e.target.value,checked:false})}/></label><FoodTruckStockMeasurePad name={r.name} unit={r.unit} value={d.quantity} maximum={r.remaining} receiving disabled={disabled||busy||stale||blocked} change={v=>change(r.reviewId,{quantity:v,checked:false})}/>
     <label>Net invoice goods cost for {r.name} ($)<input style={field} inputMode="decimal" value={d.cost} disabled={disabled||busy} onChange={e=>change(r.reviewId,{cost:e.target.value,checked:false})}/></label>
     <label>Invoice date for {r.name}<input type="date" style={field} value={d.date} disabled={disabled||busy} onChange={e=>change(r.reviewId,{date:e.target.value,checked:false})}/></label>
     <label>Invoice line reference for {r.name}<input style={field} maxLength={48} value={d.source} disabled={disabled||busy} onChange={e=>change(r.reviewId,{source:e.target.value,checked:false})}/></label>
     <label><input type="checkbox" checked={d.checked} disabled={disabled||busy} onChange={e=>change(r.reviewId,{checked:e.target.checked})}/> I physically received the measured usable quantity and checked the invoice line for {r.name}.</label></article>;})}
   {!pending&&selected.length>0&&<><button type="button" style={btn} disabled={!valid||disabled||busy||blocked} onClick={submit}>Record reviewed multi-line physical delivery</button><button type="button" style={btn} disabled={disabled||busy} onClick={()=>{setSelected([]);setDraft({});setInvoiceDate('');}}>Clear delivery batch selections</button></>}
   {receipt&&<article><h4>Original receiving batch {receipt.id}</h4>{receipt.receipts.map(r=><p key={r.id}>{r.sourceRef}: {r.quantity} {r.unit} received for {money(r.netCents)}; {r.remaining} {r.unit} still planned.</p>)}<button type="button" style={btn} onClick={download}>Download original multi-line delivery record</button></article>}
 </section></details>;
}
