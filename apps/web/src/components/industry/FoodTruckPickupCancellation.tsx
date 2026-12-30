'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPickupAllocationDesk,type FoodPickupCancellationInput,type FoodPickupCancellationReceipt} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Ticket=FoodPickupAllocationDesk['tickets'][number];
type Marker={id:string;drawerId:string;orderId:string;input:FoodPickupCancellationInput};
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
export default function FoodTruckPickupCancellation({tenant,stop,station,ticket,disabled,onBlocked,onRecorded}:{tenant:string;stop:string;station:string;ticket:Ticket|undefined;disabled:boolean;onBlocked:(b:boolean)=>void;onRecorded:()=>Promise<void>}){
 const [reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Marker|null>(null),[receipt,setReceipt]=useState<FoodPickupCancellationReceipt|null>(null);
 const [busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[message,setMessage]=useState('');
 const lock=useRef(false),key='food-pickup-cancellation:'+tenant+':'+station+':'+stop;
 useEffect(()=>{setReason('');setConfirmed(false);},[ticket?.orderId,ticket?.version,ticket?.revision]);
 useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!m.input||m.input.reviewed!==true)throw Error('Invalid cancellation reference');setPending(m);}}catch{setBlocked(true);}},[key]);
 useEffect(()=>onBlocked(busy||!!pending||blocked),[busy,pending,blocked,onBlocked]);
 async function persist(m:Marker){
   if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
   try{
     const r=await api.cancelReservedPickup(tenant,stop,station,m.drawerId,m.orderId,m.id,m.input);
     if(getActiveTenantId()!==tenant||r.commandId!==m.id||r.stationId!==station||r.stopId!==stop||r.drawerId!==m.drawerId||r.orderId!==m.orderId||
       r.allocation.action!=='release'||r.allocation.revision!==m.input.revision+1||r.voidReceipt.orderId!==m.orderId||r.voidReceipt.version!==m.input.orderVersion+1||
       r.input.reason!==m.input.reason)throw Error('Original cancellation not confirmed. Retry the saved reference.');
     sessionStorage.removeItem(key);setPending(null);setReceipt(r);setReason('');setConfirmed(false);await onRecorded();
     setMessage('Original unpaid ticket cancelled and its reserved pickup window released. No cash changed.');
   }catch(e){
     const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
     if(['PICKUP_ALLOCATION_CHANGED','PICKUP_ALLOCATION_NOT_HELD','PICKUP_ALLOCATION_STOCK_CLAIM','PICKUP_ALLOCATION_OFFLINE','PICKUP_ALLOCATION_PLAN','REGISTER_VERSION_CONFLICT','REGISTER_ORDER_HAS_TENDER','REGISTER_DRAWER_CLOSED'].includes(code)){
       sessionStorage.removeItem(key);setPending(null);await onRecorded();
     }
     setMessage(e&&typeof e==='object'&&'error' in e?String(e.error):e instanceof Error?e.message:'Could not confirm original cancellation. Retry the saved reference.');
   }finally{lock.current=false;setBusy(false);}
 }
 function submit(){
   if(disabled||busy||pending||blocked||!ticket?.canCancel||!ticket.allocation||!confirmed||!reason.trim())return;
   const m={id:crypto.randomUUID(),drawerId:ticket.drawerId,orderId:ticket.orderId,input:{orderVersion:ticket.version,revision:ticket.revision,reason:reason.trim(),reviewed:true as const}};
   try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void persist(m);
 }
 if(!ticket?.canCancel&&!pending&&!receipt&&!blocked)return null;
 return <details><summary>Cancel reserved unpaid pickup</summary><section aria-label="Cancel reserved unpaid pickup" style={panel}>
  <p>Assigned cashier only. Cancel the exact wholly unpaid ticket and release its original reserved window together. This cannot cancel paid orders or refund cash.</p>
  {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Saved cancellation reference unavailable. Check the original held ticket before doing another action.</p>}
  {pending&&<button type="button" style={btn} disabled={busy||blocked} onClick={()=>void persist(pending)}>Retry original pickup cancellation</button>}
  {!pending&&ticket?.canCancel&&ticket.allocation&&<><p>Ticket {ticket.orderId.slice(-6).toUpperCase()} / originally reserved {ticket.allocation.localStart} local.</p>
   <label>Pickup cancellation reason<textarea style={field} maxLength={150} value={reason} disabled={disabled||busy||blocked} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
   <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||blocked} onChange={e=>setConfirmed(e.target.checked)}/> I verified this unpaid pickup should be cancelled and its slot released.</label>
   <button type="button" style={btn} disabled={disabled||busy||blocked||!confirmed||!reason.trim()} onClick={submit}>Cancel pickup and release reservation</button></>}
  {receipt&&<p>Original cancellation {receipt.commandId}; ticket {receipt.orderId.slice(-6).toUpperCase()}; released {receipt.allocation.localStart} local.</p>}
 </section></details>;
}
