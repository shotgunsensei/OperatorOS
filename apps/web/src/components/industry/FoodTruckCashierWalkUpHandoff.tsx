'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCashierWalkUpDesk,type FoodExpoWalkUpInput,type FoodExpoWalkUpHandoff} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Marker={id:string;input:FoodExpoWalkUpInput};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal' as const};
export default function FoodTruckCashierWalkUpHandoff({tenant,station,drawer,receipt,order,disabled}:{tenant:string;station:string;drawer:string;receipt:string;order:string;disabled:boolean}){
 const key='operatoros:cashier-walkup:'+JSON.stringify([tenant,station,drawer,receipt,order]);
 const [desk,setDesk]=useState<FoodCashierWalkUpDesk|null>(null),[marker,setMarker]=useState<Marker|null>(null),[confirmed,setConfirmed]=useState(false),[loaded,setLoaded]=useState(false),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[saved,setSaved]=useState<FoodExpoWalkUpHandoff|null>(null);
 const lock=useRef(false);
 function readMarker(){const raw=sessionStorage.getItem(key);if(raw===null)return null;const m=JSON.parse(raw) as Marker;if(!m||!uuid(m.id)||!m.input||(m.input.assemblyId!==null&&!uuid(m.input.assemblyId))||!uuid(m.input.expectedActorId)||!hash(m.input.basis)||m.input.observedHandoff!==true)throw Error();return m;}
 useEffect(()=>{setLoaded(false);setDesk(null);setMarker(null);setConfirmed(false);setNotice('');setSaved(null);setBlocked(false);try{setMarker(readMarker());}catch{setBlocked(true);}finally{setLoaded(true);}},[key]);
 const current=()=>getActiveTenantId()===tenant&&navigator.onLine;
 const locked=disabled||busy||!loaded||blocked;
 async function run(task:()=>Promise<void>){if(locked||lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');try{await task();}catch(e){setNotice(e instanceof Error?e.message:'Exact walk-up handoff could not be verified.');}finally{lock.current=false;setBusy(false);}}
 async function load(){
  setDesk(null);setConfirmed(false);
  const r=await api.cashierWalkUpDesk(tenant,station,drawer,receipt);
  if(!current()||r.stationId!==station||r.drawerId!==drawer||r.receiptId!==receipt||r.orderId!==order||!uuid(r.currentActorId)||
   !['assembled','counter-ready','preparing','unavailable','handed-off'].includes(r.state)||(r.state==='assembled'&&(!hash(r.basis)||!uuid(r.assemblyId)))||
   (r.state==='counter-ready'&&(!hash(r.basis)||r.assemblyId!==null))||
   (r.state==='handed-off'&&!Number.isFinite(Date.parse(r.handedOffAt??''))))throw Error('Exact cashier receipt status could not be verified.');
  setDesk(r);
 }
 async function finish(m:Marker,readOnly:boolean){
  if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error('Original handoff reference changed.');
  const r=readOnly?await api.cashierWalkUpReceipt(tenant,station,drawer,receipt,m.id):await api.recordCashierWalkUp(tenant,station,drawer,receipt,m.id,m.input);
  if(!current()||r.id!==m.id||r.stationId!==station||r.drawerId!==drawer||r.receiptId!==receipt||r.orderId!==order||r.actorId!==m.input.expectedActorId||r.assemblyId!==m.input.assemblyId||r.basis!==m.input.basis||!Number.isFinite(Date.parse(r.handedOffAt))||
    JSON.stringify(readMarker())!==JSON.stringify(m))throw Error('Exact original handoff not confirmed.');
  sessionStorage.removeItem(key);setMarker(null);setSaved(r);setConfirmed(false);setDesk(null);setNotice('Original physical walk-up handoff recorded. Do not hand out this order again.');
 }
 function begin(){
  if(locked||lock.current||marker||!confirmed||(!desk||!['assembled','counter-ready'].includes(desk.state))||!desk.basis||(desk.state==='assembled'&&!desk.assemblyId)||!current())return;
  const m={id:crypto.randomUUID(),input:{basis:desk.basis,assemblyId:desk.assemblyId,expectedActorId:desk.currentActorId,observedHandoff:true as const}};
  try{if(readMarker())throw Error();sessionStorage.setItem(key,JSON.stringify(m));if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error();setMarker(m);void run(()=>finish(m,false));}
  catch{setBlocked(true);setNotice('Could not preserve the original handoff reference. No request was sent.');}
 }
 return <details open={marker?true:undefined}><summary>Serve assembled walk-up order</summary><section aria-label="Cashier walk-up handoff for paid receipt" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Ticket {order.slice(-6).toUpperCase()}. Check actual current readiness before giving the paid order to the customer. Counter-only items need no kitchen assembly; routed items require manager assembly. This action is for your own receipt and drawer, not a payment or pickup notification.</p>
  {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Original handoff storage could not be verified. Ask a manager to reconcile the exact receipt.</p>}
  {marker?<><p>Original handoff unconfirmed. Do not hand the order out twice.</p><button type="button" style={button} disabled={locked} onClick={()=>void run(()=>finish(marker,true))}>Check original cashier handoff</button><button type="button" style={button} disabled={locked} onClick={()=>void run(()=>finish(marker,false))}>Retry exact cashier handoff</button></>:
   <>{saved?<p>Physical handoff recorded {new Date(saved.handedOffAt).toLocaleString()}.</p>:<button type="button" style={button} disabled={locked} onClick={()=>void run(load)}>Check current assembled order</button>}
   {desk&&<>{desk.state==='handed-off'?<p>Already physically handed off {new Date(desk.handedOffAt!).toLocaleString()}. Do not repeat.</p>:(desk.state==='assembled'||desk.state==='counter-ready')?<>
    <strong>{desk.state==='counter-ready'?'Exact paid counter-only order verified; no kitchen assembly is required.':'Current assembled order verified.'}</strong><label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I physically handed this exact {desk.state==='counter-ready'?'counter-only':'assembled'} paid order to the walk-up customer.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={locked||!confirmed} onClick={begin}>Record cashier physical handoff</button>
   </>:<p>{desk.state==='preparing'?'Still preparing. Wait for every required lane and manager assembly.':'Current exact assembly unavailable or no longer eligible. Do not hand off from this screen.'}</p>}</>}</>}
 </section></details>;
}
