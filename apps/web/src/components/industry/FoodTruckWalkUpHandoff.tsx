'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodExpoOrder,type FoodExpoWalkUpHandoff,type FoodExpoWalkUpInput} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Marker={command:string;station:string;drawer:string;order:string;receipt:string;input:FoodExpoWalkUpInput};
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal' as const};
export default function FoodTruckWalkUpHandoff({tenant,station,actor,orders,disabled,onRecorded,onBlocked}:{tenant:string;station:string;actor:string;orders:FoodExpoOrder[];disabled:boolean;onRecorded:()=>void;onBlocked:(v:boolean)=>void}){
 const key='operatoros-food-walk-up-handoff:'+tenant;
 const [marker,setMarker]=useState<Marker|null>(null),[loaded,setLoaded]=useState(false),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[receipt,setReceipt]=useState<FoodExpoWalkUpHandoff|null>(null);
 const [review,setReview]=useState<FoodExpoOrder|null>(null),[confirmed,setConfirmed]=useState(false),lock=useRef(false);
 function readMarker(){
  const raw=sessionStorage.getItem(key);if(raw===null)return null;const m=JSON.parse(raw) as Marker;
  if(!m||!uuid(m.command)||!uuid(m.station)||!uuid(m.drawer)||!uuid(m.order)||!uuid(m.receipt)||!m.input||!hash(m.input.basis)||!uuid(m.input.assemblyId)||!uuid(m.input.expectedActorId)||m.input.observedHandoff!==true)throw Error();
  return m;
 }
 useEffect(()=>{setLoaded(false);setMarker(null);setBlocked(false);setReview(null);setConfirmed(false);setNotice('');setReceipt(null);
  try{setMarker(readMarker());}catch{setBlocked(true);}finally{setLoaded(true);}},[key,station,actor]);
 useEffect(()=>{onBlocked(!loaded||blocked||busy||!!marker);return()=>onBlocked(false);},[loaded,blocked,busy,marker,onBlocked]);
 const available=orders.filter(o=>o.stationId===station&&o.channel==='walk-up'&&o.canWalkUpHandoff&&o.status==='assembled'&&o.previous&&o.basis&&o.previous.basis===o.basis&&!o.walkUpHandoff);
 const current=review&&available.find(o=>o.drawerId===review.drawerId&&o.orderId===review.orderId&&o.receiptId===review.receiptId&&o.basis===review.basis&&o.previous?.id===review.previous?.id);
 const locked=disabled||busy||!loaded||blocked||!uuid(actor)||getActiveTenantId()!==tenant;
 async function execute(m:Marker,readOnly:boolean){
  if(locked||lock.current||m.station!==station||m.input.expectedActorId!==actor||!navigator.onLine)return;
  lock.current=true;setBusy(true);setNotice('');
  try{
   if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error('Original walk-up handoff reference changed.');
   const r=readOnly?await api.expoWalkUpHandoff(tenant,station,m.drawer,m.order,m.command):await api.recordExpoWalkUpHandoff(tenant,station,m.drawer,m.order,m.command,m.input);
   if(getActiveTenantId()!==tenant||r.id!==m.command||r.stationId!==station||r.drawerId!==m.drawer||r.orderId!==m.order||r.receiptId!==m.receipt||r.actorId!==actor||r.assemblyId!==m.input.assemblyId||r.basis!==m.input.basis||!Number.isFinite(Date.parse(r.handedOffAt))||JSON.stringify(readMarker())!==JSON.stringify(m))throw Error('Exact recorded handoff not verified.');
   sessionStorage.removeItem(key);setMarker(null);setReview(null);setConfirmed(false);setReceipt(r);setNotice('Original physical walk-up handoff recorded. No payment, refund or pickup action changed.');onRecorded();
  }catch(e){setNotice(e instanceof Error?e.message:'Could not verify the original handoff. Check the saved reference before another handoff.');}
  finally{lock.current=false;setBusy(false);}
 }
 function begin(){
  if(!current||!current.previous||!current.basis||!confirmed||locked||marker||lock.current)return;
  const m={command:crypto.randomUUID(),station,drawer:current.drawerId,order:current.orderId,receipt:current.receiptId,input:{basis:current.basis,assemblyId:current.previous.id,expectedActorId:actor,observedHandoff:true as const}};
  try{if(readMarker())throw Error();sessionStorage.setItem(key,JSON.stringify(m));if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error();setMarker(m);void execute(m,false);}catch{setBlocked(true);setNotice('Could not save original handoff reference. No request was sent.');}
 }
 if(!available.length&&!marker&&!blocked&&!receipt&&!review)return null;
 return <section aria-label="Walk-up customer order handoff" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4 style={{margin:0}}>Walk-up customer handoff</h4><p>Record physical handoff only after the correct assembled walk-up order was actually given to its customer. This is private manager evidence, not a customer notification or new payment.</p>
  {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Saved walk-up handoff could not be verified. Reconcile before repeating.</p>}
  {marker?<><p>Original handoff ticket {marker.order.slice(-6).toUpperCase()} unconfirmed. Do not hand the order out again.</p>{marker.station!==station||marker.input.expectedActorId!==actor?<p role="alert">Reopen the original station and operator to verify this reference.</p>:<>
    <button type="button" style={button} disabled={locked} onClick={()=>void execute(marker,true)}>Check original walk-up handoff</button><button type="button" style={button} disabled={locked} onClick={()=>void execute(marker,false)}>Retry exact walk-up handoff</button></>}</>:
    <>{available.map(o=><article key={o.receiptId} style={cardStyle}><strong>Ticket {o.orderId.slice(-6).toUpperCase()}</strong><p>{o.lanes.flatMap(l=>l.lines).concat(o.counterItems).map(l=>l.quantity+' × '+l.name).join(' · ')}</p><button type="button" style={button} disabled={locked} onClick={()=>{setReview(o);setConfirmed(false);}}>Review walk-up handoff {o.orderId.slice(-6).toUpperCase()}</button></article>)}
    {review&&<div><strong>Review ticket {review.orderId.slice(-6).toUpperCase()}</strong>{!current?<p role="alert">The exact assembly changed or order is unavailable. No handoff will be recorded.</p>:<><label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I physically handed this exact assembled order to the walk-up customer.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={locked||!confirmed} onClick={begin}>Record physical walk-up handoff</button></>}<button type="button" style={button} disabled={busy} onClick={()=>{setReview(null);setConfirmed(false);}}>Cancel handoff review</button></div>}</>}
  {receipt&&<p>Recorded handoff ticket {receipt.orderId.slice(-6).toUpperCase()} · {new Date(receipt.handedOffAt).toLocaleString()}.</p>}
 </section>;
}
