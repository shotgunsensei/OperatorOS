'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodNativePosCapDesk,type FoodNativePosCapInput,type FoodNativePosCap} from '@/lib/auth';
import FoodTruckNativePosReconciliation from './FoodTruckNativePosReconciliation';
import FoodTruckNativePosBatch from './FoodTruckNativePosBatch';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

type Command={id:string;input:FoodNativePosCapInput};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const instant=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function validCommand(c:Command){
 return !!c&&uuid.test(c.id)&&!!c.input&&uuid.test(c.input.menuId)&&uuid.test(c.input.expectedActorId??'')&&
 Number.isSafeInteger(c.input.planRevision)&&c.input.planRevision>0&&c.input.planRevision<=2147483647&&
 /^[A-Za-z0-9_-]{1,48}$/.test(c.input.itemId)&&Number.isSafeInteger(c.input.quantity)&&c.input.quantity>=0&&c.input.quantity<=10000&&
 instant(c.input.windowStart)&&instant(c.input.windowEnd)&&c.input.windowStart<c.input.windowEnd&&c.input.confirmNativeEnforcement===true;
}
export default function FoodTruckNativePosCap({tenant,stop,station,revision,menuId,windowStart,windowEnd}:{
 tenant:string;stop:string;station:string;revision:number;menuId:string;windowStart:string;windowEnd:string;
}){
 const [desk,setDesk]=useState<FoodNativePosCapDesk|null>(null);
 const [item,setItem]=useState(''),[quantity,setQuantity]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<Command|null>(null);
 const [ready,setReady]=useState(false),[unreadable,setUnreadable]=useState(false),[notice,setNotice]=useState('');
 const key='operatoros:food-native-pos-single:'+JSON.stringify([tenant,stop,station]);
 const [batchPending,setBatchPending]=useState(false);
 const [singleAdjustPending,setSingleAdjustPending]=useState<string[]>([]);
 const lock=useRef(false);
 function readMarker(){const raw=sessionStorage.getItem(key);if(raw===null)return null;const c=JSON.parse(raw) as Command;if(!validCommand(c))throw Error('Saved limit reference is invalid.');return c;}
 useEffect(()=>{setReady(false);setPending(null);setUnreadable(false);try{setPending(readMarker());}catch{setUnreadable(true);}finally{setReady(true);}},[key]);

 const sameDesk=(d:FoodNativePosCapDesk)=>getActiveTenantId()===tenant&&d.stopId===stop&&d.stationId===station&&d.planRevision===revision&&d.menuId===menuId&&d.windowStart===windowStart&&d.windowEnd===windowEnd&&uuid.test(d.actorId);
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
 async function checkOriginal(command:Command){
  if(getActiveTenantId()!==tenant||JSON.stringify(readMarker())!==JSON.stringify(command))throw Error('The saved original limit cannot be verified.');
  const receipt=await api.nativePosCapReceipt(tenant,stop,station,command.id);
  if(getActiveTenantId()!==tenant||receipt.actorId!==command.input.expectedActorId||!sameCap(receipt.cap,command.id,command.input))throw Error('The exact actor-bound original limit receipt did not match.');
  sessionStorage.removeItem(key);setPending(null);setItem('');setQuantity('');setConfirmed(false);
  setNotice('Original native allowance verified: '+receipt.cap.itemId+' · '+receipt.cap.quantity+' units. No additional limit was submitted.');
  try{await read();}catch{setDesk(null);setError('Original limit verified. Refresh the current reviewed service window before another change.');}
 }
 async function activate(command:Command){
  if(getActiveTenantId()!==tenant||JSON.stringify(readMarker())!==JSON.stringify(command))throw Error('Organization or original reference changed. Reopen this reviewed menu.');
  const receipt=await api.activateNativePosCap(tenant,stop,station,command.id,command.input);
  if(getActiveTenantId()!==tenant||!sameCap(receipt,command.id,command.input))throw Error('The exact limit receipt could not be confirmed.');
  await checkOriginal(command);
 }
 function submit(e:FormEvent){
  e.preventDefault();
  if(!ready||unreadable||!desk?.activationEnabled||!sameDesk(desk)||pending||batchPending||singleAdjustPending.length>0||lock.current||!confirmed||!desk.items.some(i=>i.id===item)||!/^\d{1,5}$/.test(quantity)||Number(quantity)>10000)return;
  const command={id:crypto.randomUUID(),input:{menuId,planRevision:revision,itemId:item,quantity:Number(quantity),windowStart,windowEnd,confirmNativeEnforcement:true as const,expectedActorId:desk.actorId}};
  try{sessionStorage.setItem(key,JSON.stringify(command));if(JSON.stringify(readMarker())!==JSON.stringify(command))throw Error();setPending(command);setNotice('');void run(()=>activate(command));}
  catch{setUnreadable(true);setError('Could not preserve the original allowance reference. No request was sent.');}
 }
 return <section aria-label="Native register stock limit" style={{...cardStyle,display:'grid',gap:10,minWidth:0}}>
  <h4>Native register stock limit</h4>
  <p>Optional manager enforcement for this exact current service window. The entered quantity is a new independent allowance across all variants of one item; zero blocks new tickets. This does not use physical counts or private pickup planning. Untendered voids release the allowance; paid or refunded tickets remain consumed. Offline capture is unavailable while a limit is active.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{unreadable&&<p role="alert">Original allowance recovery storage could not be verified. Do not submit a new allowance; reconcile the existing limit with a manager.</p>}
  {pending?<><p role="status">Original limit awaits exact confirmation. No second limit will be submitted.</p><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||unreadable} onClick={()=>void run(()=>activate(pending))}>Retry original native limit</button><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||unreadable} onClick={()=>void run(()=>checkOriginal(pending))}>Check original native limit</button></>:<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||batchPending||!ready||unreadable} onClick={()=>void run(async()=>{await read();})}>{desk?'Refresh native limits':'Review native limits'}</button>}
  {desk&&<>
    <ul>{desk.caps.map(cap=><li key={cap.id}>{desk.items.find(i=>i.id===cap.itemId)?.name??cap.itemId} — {cap.quantity} units maximum at activation ({cap.windowStart} to {cap.windowEnd})<FoodTruckNativePosReconciliation tenant={tenant} cap={cap} disabled={batchPending||busy||!!pending||!ready||unreadable||singleAdjustPending.some(id=>id!==cap.id)} onBlocked={blocked=>setSingleAdjustPending(ids=>blocked?[...new Set([...ids,cap.id])]:ids.filter(id=>id!==cap.id))}/></li>)}</ul>
    {desk.activationEnabled&&ready&&!unreadable&&!pending&&!batchPending&&!singleAdjustPending.length&&<form aria-label="Enable native POS limit" style={{display:'grid',gap:8}} onSubmit={submit}>
      <label>Menu item<select required value={item} onChange={e=>setItem(e.target.value)} disabled={busy}><option value="">Choose item</option>{desk.items.filter(i=>!desk.caps.some(c=>c.itemId===i.id&&c.menuId===menuId&&c.planRevision===revision)).map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
      <label>Maximum units<input required type="number" min={0} max={10000} step={1} inputMode="numeric" value={quantity} onChange={e=>setQuantity(e.target.value)} disabled={busy}/></label>
      <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy}/> Enforce this exact quantity on native online tickets in this window. I have independently reviewed this allowance.</label>
      <button type="submit" disabled={busy||!confirmed||!item||quantity===''} style={{...buttonStyles.primary,minHeight:44}}>Enable native POS limit</button>
    </form>}
    <FoodTruckNativePosBatch tenant={tenant} desk={desk} disabled={busy||!!pending||!ready||unreadable||singleAdjustPending.length>0} onBlocked={setBatchPending} onRecorded={read}/>
  </>}
 </section>;
}
