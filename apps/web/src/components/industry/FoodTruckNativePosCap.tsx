'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodNativePosCapDesk,type FoodNativePosCapInput,type FoodNativePosCap} from '@/lib/auth';
import FoodTruckNativePosReconciliation from './FoodTruckNativePosReconciliation';
import FoodTruckNativePosBatch from './FoodTruckNativePosBatch';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

export default function FoodTruckNativePosCap({tenant,stop,station,revision,menuId,windowStart,windowEnd}:{
 tenant:string;stop:string;station:string;revision:number;menuId:string;windowStart:string;windowEnd:string;
}){
 const [desk,setDesk]=useState<FoodNativePosCapDesk|null>(null);
 const [item,setItem]=useState(''),[quantity,setQuantity]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<{id:string;input:FoodNativePosCapInput}|null>(null);
 const [batchPending,setBatchPending]=useState(false);
 const [singleAdjustPending,setSingleAdjustPending]=useState<string[]>([]);
 const lock=useRef(false);
 const sameDesk=(d:FoodNativePosCapDesk)=>getActiveTenantId()===tenant&&d.stopId===stop&&d.stationId===station&&d.planRevision===revision&&d.menuId===menuId&&d.windowStart===windowStart&&d.windowEnd===windowEnd;
 const sameCap=(cap:FoodNativePosCap,id:string,input:FoodNativePosCapInput)=>cap.id===id&&cap.stopId===stop&&cap.stationId===station&&cap.planRevision===input.planRevision&&cap.menuId===input.menuId&&cap.windowStart===input.windowStart&&cap.windowEnd===input.windowEnd&&cap.itemId===input.itemId&&cap.quantity===input.quantity;
 async function read(){
  if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reopen this reviewed menu.');
  const value=await api.nativePosCaps(tenant,stop,station);
  if(!sameDesk(value))throw Error('The exact stop or menu changed. Reopen the reviewed menu.');
  setDesk(value);return value;
 }
 async function run(work:()=>Promise<void>){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');
  try{await work()}catch(e){setError(e instanceof Error?e.message:e&&typeof e==='object'&&'error'in e&&typeof e.error==='string'?e.error:'The native POS limit could not be verified. Keep the original reference.');}
  finally{lock.current=false;setBusy(false);}
 }
 async function activate(command:{id:string;input:FoodNativePosCapInput}){
  if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reopen this reviewed menu.');
  const receipt=await api.activateNativePosCap(tenant,stop,station,command.id,command.input);
  if(getActiveTenantId()!==tenant||!sameCap(receipt,command.id,command.input))throw Error('The exact limit receipt could not be confirmed.');
  const latest=await read();
  if(!latest.caps.some(cap=>sameCap(cap,command.id,command.input)))throw Error('The native POS limit could not be read back. Retry the exact command.');
  setPending(null);setItem('');setQuantity('');setConfirmed(false);
 }
 function submit(e:FormEvent){
  e.preventDefault();
  if(!desk?.activationEnabled||!sameDesk(desk)||pending||batchPending||singleAdjustPending.length>0||lock.current||!confirmed||!desk.items.some(i=>i.id===item)||!/^\d{1,5}$/.test(quantity)||Number(quantity)>10000)return;
  const command={id:crypto.randomUUID(),input:{menuId,planRevision:revision,itemId:item,quantity:Number(quantity),windowStart,windowEnd,confirmNativeEnforcement:true as const}};
  setPending(command);void run(()=>activate(command));
 }
 return <section aria-label="Native register stock limit" style={{...cardStyle,display:'grid',gap:10,minWidth:0}}>
  <h4>Native register stock limit</h4>
  <p>Optional manager enforcement for this exact current service window. The entered quantity is a new independent allowance across all variants of one item; zero blocks new tickets. This does not use physical counts or private pickup planning. Untendered voids release the allowance; paid or refunded tickets remain consumed. Offline capture is unavailable while a limit is active.</p>
  {error&&<p role="alert">{error}</p>}
  {pending?<><p role="status">Original limit awaits exact confirmation. No second limit will be submitted.</p><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void run(()=>activate(pending))}>Retry original native limit</button><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void run(async()=>{const latest=await read();if(latest.caps.some(cap=>sameCap(cap,pending.id,pending.input)))setPending(null);else throw Error('Original limit is not verified. Retry only the same reference.');})}>Check original native limit</button></>:<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||batchPending} onClick={()=>void run(async()=>{await read();})}>{desk?'Refresh native limits':'Review native limits'}</button>}
  {desk&&<>
    <ul>{desk.caps.map(cap=><li key={cap.id}>{desk.items.find(i=>i.id===cap.itemId)?.name??cap.itemId} — {cap.quantity} units maximum at activation ({cap.windowStart} to {cap.windowEnd})<FoodTruckNativePosReconciliation tenant={tenant} cap={cap} disabled={batchPending||busy||!!pending||singleAdjustPending.some(id=>id!==cap.id)} onBlocked={blocked=>setSingleAdjustPending(ids=>blocked?[...new Set([...ids,cap.id])]:ids.filter(id=>id!==cap.id))}/></li>)}</ul>
    {desk.activationEnabled&&!pending&&!batchPending&&!singleAdjustPending.length&&<form aria-label="Enable native POS limit" style={{display:'grid',gap:8}} onSubmit={submit}>
      <label>Menu item<select required value={item} onChange={e=>setItem(e.target.value)} disabled={busy}><option value="">Choose item</option>{desk.items.filter(i=>!desk.caps.some(c=>c.itemId===i.id&&c.menuId===menuId&&c.planRevision===revision)).map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
      <label>Maximum units<input required type="number" min={0} max={10000} step={1} inputMode="numeric" value={quantity} onChange={e=>setQuantity(e.target.value)} disabled={busy}/></label>
      <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy}/> Enforce this exact quantity on native online tickets in this window. I have independently reviewed this allowance.</label>
      <button type="submit" disabled={busy||!confirmed||!item||quantity===''} style={{...buttonStyles.primary,minHeight:44}}>Enable native POS limit</button>
    </form>}
    <FoodTruckNativePosBatch tenant={tenant} desk={desk} disabled={busy||!!pending||singleAdjustPending.length>0} onBlocked={setBatchPending} onRecorded={read}/>
  </>}
 </section>;
}
