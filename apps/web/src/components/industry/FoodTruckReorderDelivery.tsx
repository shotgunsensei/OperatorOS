'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodReorderDeliveryDesk,type FoodReorderDeliveryInput,type FoodReorderDeliveryCancellationInput,type FoodReorderWorksheet} from '@/lib/auth';
import FoodTruckStockMeasurePad from './FoodTruckStockMeasurePad';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;input:FoodReorderDeliveryInput};
type CancelMarker={id:string;input:FoodReorderDeliveryCancellationInput};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const},field={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:semantic.bg,color:semantic.text};
const money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const cents=(v:string)=>{const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(v.trim());return m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):null;};
function ReceivedPackageTally({unit,remaining,disabled,onUse}:{unit:string;remaining:number;disabled:boolean;onUse:(v:string)=>void}){
 const [packages,setPackages]=useState(''),[perPackage,setPerPackage]=useState(''),[loose,setLoose]=useState('0'),[rejected,setRejected]=useState('0'),[confirmed,setConfirmed]=useState(false);
 const count=(s:string)=>/^\d{1,9}$/.test(s)?Number(s):null;
 const p=count(packages),q=count(perPackage),l=count(loose),r=count(rejected);
 const gross=p!==null&&q!==null&&q>0&&l!==null&&p<=Math.floor((999999999-l)/q)?p*q+l:null;
 const usable=gross!==null&&r!==null&&r<=gross?gross-r:null;
 const valid=usable!==null&&usable>=1&&usable<=remaining;
 const change=(setter:(v:string)=>void,value:string)=>{setter(value);setConfirmed(false);};
 return <details><summary>Count delivery cases and loose units</summary><section aria-label="Review physically received packages" style={{...cardStyle,display:'grid',gap:8,padding:10,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Use the actual label quantity per identical package in the ingredient's native unit ({unit}) and count the packages delivered. Add any loose units and exclude physically rejected or damaged units. No density, invoice allocation, purchasing or supplier refund is inferred.</p>
  <label>Packages physically received<input inputMode="numeric" maxLength={9} style={field} value={packages} disabled={disabled} onChange={e=>change(setPackages,e.target.value)}/></label>
  <div role="group" aria-label="Quick received package count" style={{display:'flex',flexWrap:'wrap',gap:6}}>{[1,2,3,5,10,20].map(n=><button type="button" key={n} style={button} aria-pressed={packages===String(n)} disabled={disabled} onClick={()=>change(setPackages,String(n))}>{n}</button>)}</div>
  <label>Verified {unit} per package<input inputMode="numeric" maxLength={9} style={field} value={perPackage} disabled={disabled} onChange={e=>change(setPerPackage,e.target.value)}/></label>
  <label>Additional loose {unit}<input inputMode="numeric" maxLength={9} style={field} value={loose} disabled={disabled} onChange={e=>change(setLoose,e.target.value)}/></label>
  <label>Rejected or damaged {unit} excluded<input inputMode="numeric" maxLength={9} style={field} value={rejected} disabled={disabled} onChange={e=>change(setRejected,e.target.value)}/></label>
  {usable!==null?<p role="status">{gross} {unit} delivered minus {r} excluded = <strong>{usable} usable {unit}</strong>. {usable>remaining?'This exceeds the remaining reviewed plan; resolve the discrepancy before receiving.':''}</p>:<p>Enter whole nonnegative counts and a positive verified quantity per package. Rejected units cannot exceed the delivered total.</p>}
  <label><input type="checkbox" checked={confirmed} disabled={disabled||!valid} onChange={e=>setConfirmed(e.target.checked)}/> I physically checked the package counts, label quantities, loose units and excluded units.</label>
  <button type="button" style={button} disabled={disabled||!valid||!confirmed} onClick={()=>{if(valid&&usable!==null){onUse(String(usable));setConfirmed(false);}}}>Use reviewed usable delivery quantity</button>
  <p>Applying this tally sets only the existing native quantity input. The exact attributable invoice cost still requires separate review. Excluded units are not a stock receipt or waste movement.</p>
 </section></details>;
}
export default function FoodTruckReorderDelivery({tenant,station,ingredient,worksheet,refresh}:{tenant:string;station:string;ingredient:string;worksheet:FoodReorderWorksheet;refresh:()=>Promise<void>}){
  const [desk,setDesk]=useState<FoodReorderDeliveryDesk|null>(null),[pending,setPending]=useState<Marker|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[blocked,setBlocked]=useState(false);
  const [cancelPending,setCancelPending]=useState<CancelMarker|null>(null);
  const [quantity,setQuantity]=useState(''),[reviewed,setReviewed]=useState(false);
  const lock=useRef(false),storage='food-reorder-delivery-v1:'+tenant+':'+station+':'+ingredient+':'+worksheet.worksheetId;
  useEffect(()=>{try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!m.input||!(/^[a-f0-9]{64}$/).test(m.input.basis)||m.input.witnessed!==true)throw Error('Invalid marker');setPending(m);}}catch{setBlocked(true);}},[storage]);
  useEffect(()=>{try{const raw=sessionStorage.getItem(storage+':cancel');if(raw){const m=JSON.parse(raw) as CancelMarker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!m.input||!(/^[a-f0-9]{64}$/).test(m.input.basis)||m.input.confirmed!==true)throw Error('Invalid marker');setCancelPending(m);}}catch{setBlocked(true);}},[storage]);
  async function load(){const v=await api.reorderDeliveries(tenant,station,ingredient,worksheet.worksheetId);
    if(getActiveTenantId()!==tenant||v.worksheetId!==worksheet.worksheetId||v.reviewId!==worksheet.reviewId||v.unit!==worksheet.unit||v.plannedQuantity!==worksheet.reorderQuantity)throw Error('Wrong delivery desk');setDesk(v);setQuantity('');setReviewed(false);}
  async function run(task:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{await task();}catch{setMessage('Could not confirm original delivery. Refresh or retry the exact saved reference; do not receive stock twice.');}finally{lock.current=false;setBusy(false);}}
  async function persist(m:Marker){
    const r=await api.receiveReorderDelivery(tenant,station,ingredient,worksheet.worksheetId,m.id,m.input);
    if(getActiveTenantId()!==tenant||r.id!==m.id||r.movementId!==m.id||r.stationId!==station||r.ingredientId!==ingredient||r.worksheetId!==worksheet.worksheetId||r.reviewId!==worksheet.reviewId||
      r.basis!==m.input.basis||r.stockRevision!==m.input.stockRevision||r.movementRevision!==m.input.stockRevision+1||r.quantity!==m.input.quantity||r.netCents!==m.input.netCents||
      r.purchaseDate!==m.input.purchaseDate||r.sourceRef!==m.input.sourceRef)throw Error('Wrong delivery receipt');
    sessionStorage.removeItem(storage);setPending(null);await load();await refresh();setMessage('Physical delivery recorded once with actual invoice cost. No supplier payment or accounting allocation was made.');
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!desk?.canReceive||pending||cancelPending||busy||blocked)return;
    const f=new FormData(e.currentTarget),quantity=Number(f.get('quantity')),netCents=cents(String(f.get('cost')??'')),purchaseDate=String(f.get('date')??''),sourceRef=String(f.get('reference')??'').trim();
    if(!Number.isInteger(quantity)||quantity<1||quantity>desk.remaining||netCents===null||netCents>999999999||!purchaseDate||!sourceRef||f.get('witnessed')!=='on')return;
    const m={id:crypto.randomUUID(),input:{basis:desk.basis,stockRevision:desk.currentRevision,quantity,netCents,purchaseDate,sourceRef,witnessed:true as const}};
    try{sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void run(()=>persist(m));}
  async function persistCancel(m:CancelMarker){
    const r=await api.cancelReorderRemainder(tenant,station,ingredient,worksheet.worksheetId,m.id,m.input);
    if(getActiveTenantId()!==tenant||r.id!==m.id||r.stationId!==station||r.ingredientId!==ingredient||r.worksheetId!==worksheet.worksheetId||r.reviewId!==worksheet.reviewId||
      r.basis!==m.input.basis||r.expectedReceived!==m.input.expectedReceived||r.expectedRemaining!==m.input.expectedRemaining||r.reason!==m.input.reason)throw Error('Wrong cancellation receipt');
    sessionStorage.removeItem(storage+':cancel');setCancelPending(null);await load();await refresh();
    setMessage('Unreceived internal plan remainder cancelled. No stock, invoice amount, supplier order or payment was changed.');
  }
  function cancel(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!desk||desk.remaining<=0||desk.cancellation||pending||cancelPending||busy||blocked)return;
    const f=new FormData(e.currentTarget),reason=String(f.get('cancelReason')??'').trim();if(reason.length<5||f.get('confirmed')!=='on')return;
    const m={id:crypto.randomUUID(),input:{basis:desk.basis,expectedReceived:desk.received,expectedRemaining:desk.remaining,reason,confirmed:true as const}};
    try{sessionStorage.setItem(storage+':cancel',JSON.stringify(m));setCancelPending(m);}catch{setBlocked(true);return;}
    void run(()=>persistCancel(m));
  }
  return <details><summary>Receive physical reorder delivery</summary><section aria-label="Receive physical reorder delivery" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <p>Record the actual received usable quantity against this reviewed plan, and the net invoice goods price for that exact quantity. Partial deliveries are supported. Do not enter an estimate, fees, tax or a supplier payment.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>void run(load)}>Review remaining delivery quantity</button>
    {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Original delivery storage unavailable; receiving blocked.</p>}
    {pending&&<button type="button" style={button} disabled={busy||blocked||!!cancelPending} onClick={()=>void run(()=>persist(pending))}>Retry original delivery receipt</button>}
    {cancelPending&&<button type="button" style={button} disabled={busy||blocked||!!pending} onClick={()=>void run(()=>persistCancel(cancelPending))}>Retry original remainder cancellation</button>}
    {desk&&<><p>Planned {desk.plannedQuantity} {desk.unit}; received {desk.received}; remaining {desk.cancellation?0:desk.remaining}; current ledger {desk.currentOnHand??'not counted'}.</p>
      {desk.canReceive&&<form key={desk.currentRevision} onSubmit={submit} style={{display:'grid',gap:8}}>
        <label>Physically received quantity ({desk.unit})<input name="quantity" type="number" min={1} max={desk.remaining} required value={quantity} onChange={e=>{setQuantity(e.target.value);setReviewed(false);}} disabled={busy||!!pending||!!cancelPending||blocked} style={field}/></label><FoodTruckStockMeasurePad name="delivery quantity" unit={desk.unit} value={quantity} maximum={desk.remaining} receiving disabled={busy||!!pending||!!cancelPending||blocked} change={v=>{setQuantity(v);setReviewed(false);}}/>
        <ReceivedPackageTally key={desk.currentRevision+':'+desk.remaining} unit={desk.unit} remaining={desk.remaining} disabled={busy||!!pending||!!cancelPending||blocked} onUse={v=>{setQuantity(v);setReviewed(false);}}/>
        <label>Net invoice goods cost ($)<input name="cost" onChange={()=>setReviewed(false)} inputMode="decimal" required disabled={busy||!!pending||!!cancelPending||blocked} style={field}/></label>
        <label>Invoice purchase date<input name="date" onChange={()=>setReviewed(false)} type="date" required disabled={busy||!!pending||!!cancelPending||blocked} style={field}/></label>
        <label>Unique invoice line reference<input name="reference" onChange={()=>setReviewed(false)} required maxLength={48} disabled={busy||!!pending||!!cancelPending||blocked} style={field}/></label>
        <label><input type="checkbox" name="witnessed" checked={reviewed} onChange={e=>setReviewed(e.target.checked)} required disabled={busy||!!pending||!!cancelPending||blocked}/> I physically received the stated usable units and checked the actual attributable net goods cost.</label>
        <button style={button} disabled={busy||!!pending||!!cancelPending||blocked||!reviewed||!/^\d{1,9}$/.test(quantity)||Number(quantity)<1||Number(quantity)>desk.remaining}>Record physical delivery and cost</button>
      </form>}
      {desk.cancellation?<article><strong>Unreceived remainder cancelled: {desk.cancellation.expectedRemaining} {desk.unit}</strong><p>{desk.cancellation.reason}; receipt {desk.cancellation.id}. Previously received quantities and cost remain unchanged.</p></article>:
        desk.remaining>0&&<details><summary>Cancel unreceived plan remainder</summary><form onSubmit={cancel} style={{display:'grid',gap:8}}>
          <p>Close this internal plan for {desk.remaining} unreceived {desk.unit}. This does not cancel any supplier purchase order or authorize a refund.</p>
          <label>Reason for cancelling unreceived remainder<textarea name="cancelReason" required minLength={5} maxLength={240} style={field} disabled={busy||!!pending||!!cancelPending||blocked}/></label>
          <label><input type="checkbox" name="confirmed" required disabled={busy||!!pending||!!cancelPending||blocked}/> I verified this remaining quantity will not be received against this internal plan.</label>
          <button style={button} disabled={busy||!!pending||!!cancelPending||blocked}>Record unreceived remainder cancellation</button>
        </form></details>}
      {desk.receipts.map(r=><article key={r.id}><strong>{r.quantity} {r.unit} received - {money(r.netCents)}</strong><p>Invoice {r.sourceRef}, {r.purchaseDate}; movement {r.movementId}; stock after receipt {r.onHand}.</p></article>)}
    </>}
  </section></details>;
}
