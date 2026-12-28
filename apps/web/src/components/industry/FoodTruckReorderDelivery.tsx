'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodReorderDeliveryDesk,type FoodReorderDeliveryInput,type FoodReorderWorksheet} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;input:FoodReorderDeliveryInput};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const},field={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:semantic.bg,color:semantic.text};
const money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const cents=(v:string)=>{const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(v.trim());return m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):null;};
export default function FoodTruckReorderDelivery({tenant,station,ingredient,worksheet,refresh}:{tenant:string;station:string;ingredient:string;worksheet:FoodReorderWorksheet;refresh:()=>Promise<void>}){
  const [desk,setDesk]=useState<FoodReorderDeliveryDesk|null>(null),[pending,setPending]=useState<Marker|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[blocked,setBlocked]=useState(false);
  const lock=useRef(false),storage='food-reorder-delivery-v1:'+tenant+':'+station+':'+ingredient+':'+worksheet.worksheetId;
  useEffect(()=>{try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!m.input||!(/^[a-f0-9]{64}$/).test(m.input.basis)||m.input.witnessed!==true)throw Error('Invalid marker');setPending(m);}}catch{setBlocked(true);}},[storage]);
  async function load(){const v=await api.reorderDeliveries(tenant,station,ingredient,worksheet.worksheetId);
    if(getActiveTenantId()!==tenant||v.worksheetId!==worksheet.worksheetId||v.reviewId!==worksheet.reviewId||v.unit!==worksheet.unit||v.plannedQuantity!==worksheet.reorderQuantity)throw Error('Wrong delivery desk');setDesk(v);}
  async function run(task:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{await task();}catch{setMessage('Could not confirm original delivery. Refresh or retry the exact saved reference; do not receive stock twice.');}finally{lock.current=false;setBusy(false);}}
  async function persist(m:Marker){
    const r=await api.receiveReorderDelivery(tenant,station,ingredient,worksheet.worksheetId,m.id,m.input);
    if(getActiveTenantId()!==tenant||r.id!==m.id||r.movementId!==m.id||r.stationId!==station||r.ingredientId!==ingredient||r.worksheetId!==worksheet.worksheetId||r.reviewId!==worksheet.reviewId||
      r.basis!==m.input.basis||r.stockRevision!==m.input.stockRevision||r.movementRevision!==m.input.stockRevision+1||r.quantity!==m.input.quantity||r.netCents!==m.input.netCents||
      r.purchaseDate!==m.input.purchaseDate||r.sourceRef!==m.input.sourceRef)throw Error('Wrong delivery receipt');
    sessionStorage.removeItem(storage);setPending(null);await load();await refresh();setMessage('Physical delivery recorded once with actual invoice cost. No supplier payment or accounting allocation was made.');
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!desk?.canReceive||pending||busy||blocked)return;
    const f=new FormData(e.currentTarget),quantity=Number(f.get('quantity')),netCents=cents(String(f.get('cost')??'')),purchaseDate=String(f.get('date')??''),sourceRef=String(f.get('reference')??'').trim();
    if(!Number.isInteger(quantity)||quantity<1||quantity>desk.remaining||netCents===null||netCents>999999999||!purchaseDate||!sourceRef||f.get('witnessed')!=='on')return;
    const m={id:crypto.randomUUID(),input:{basis:desk.basis,stockRevision:desk.currentRevision,quantity,netCents,purchaseDate,sourceRef,witnessed:true as const}};
    try{sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void run(()=>persist(m));}
  return <details><summary>Receive physical reorder delivery</summary><section aria-label="Receive physical reorder delivery" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <p>Record the actual received usable quantity against this reviewed plan, and the net invoice goods price for that exact quantity. Partial deliveries are supported. Do not enter an estimate, fees, tax or a supplier payment.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>void run(load)}>Review remaining delivery quantity</button>
    {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Original delivery storage unavailable; receiving blocked.</p>}
    {pending&&<button type="button" style={button} disabled={busy||blocked} onClick={()=>void run(()=>persist(pending))}>Retry original delivery receipt</button>}
    {desk&&<><p>Planned {desk.plannedQuantity} {desk.unit}; received {desk.received}; remaining {desk.remaining}; current ledger {desk.currentOnHand??'not counted'}.</p>
      {desk.canReceive&&<form key={desk.currentRevision} onSubmit={submit} style={{display:'grid',gap:8}}>
        <label>Physically received quantity ({desk.unit})<input name="quantity" type="number" min={1} max={desk.remaining} required disabled={busy||!!pending||blocked} style={field}/></label>
        <label>Net invoice goods cost ($)<input name="cost" inputMode="decimal" required disabled={busy||!!pending||blocked} style={field}/></label>
        <label>Invoice purchase date<input name="date" type="date" required disabled={busy||!!pending||blocked} style={field}/></label>
        <label>Unique invoice line reference<input name="reference" required maxLength={48} disabled={busy||!!pending||blocked} style={field}/></label>
        <label><input type="checkbox" name="witnessed" required disabled={busy||!!pending||blocked}/> I physically received the stated usable units and checked the actual attributable net goods cost.</label>
        <button style={button} disabled={busy||!!pending||blocked}>Record physical delivery and cost</button>
      </form>}
      {desk.receipts.map(r=><article key={r.id}><strong>{r.quantity} {r.unit} received - {money(r.netCents)}</strong><p>Invoice {r.sourceRef}, {r.purchaseDate}; movement {r.movementId}; stock after receipt {r.onHand}.</p></article>)}
    </>}
  </section></details>;
}
