'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {pickupCodePattern} from './food-pickup-handoff';
import FoodTruckPickupDispositionBatch from './FoodTruckPickupDispositionBatch';
import type {FoodPickupStaffQueue,FoodPickupStaffState,FoodPickupRemovalInput,FoodPickupRemovalReason,FoodPickupRemovalReceipt} from '@/lib/food-pickup-staff-queue';
const labels:Record<FoodPickupStaffState,string>={preparing:'Preparing',ready:'Ready for handoff',collected:'Collected',dismissed:'Removed without handoff',
 refunded:'Refund recorded - do not hand off','drawer-closed':'Drawer closed - no handoff',expired:'Pickup window expired','unavailable':'Source unavailable - review'};
const removalLabels:Record<FoodPickupRemovalReason,string>={customer_no_show:'Customer did not collect',customer_declined:'Customer declined the pickup',staff_verified_no_handoff:'Staff verified no handoff'};
const buttons={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const valid=(v:FoodPickupStaffQueue)=>v&&typeof v.truncated==='boolean'&&Array.isArray(v.entries)&&v.entries.length<=60&&new Set(v.entries.map(r=>r.code)).size===v.entries.length&&v.entries.every(r=>
  r&&typeof r.code==='string'&&pickupCodePattern.test(r.code)&&Object.hasOwn(labels,r.state)&&Number.isInteger(r.waitingMinutes)&&r.waitingMinutes>=0&&r.waitingMinutes<=240&&
  (r.removalReason===undefined||r.state==='dismissed'&&Object.hasOwn(removalLabels,r.removalReason))&&typeof r.canCollect==='boolean'&&typeof r.canDismiss==='boolean'&&r.canCollect===(r.state==='ready')&&r.canDismiss===!['collected','dismissed'].includes(r.state));
type RemovalMarker={tenant:string;station:string;code:string;commandId:string;input:FoodPickupRemovalInput};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const removalKey=(tenant:string)=>'operatoros-food-reviewed-pickup-removal-v1:'+tenant;
function readRemoval(tenant:string):RemovalMarker|null{const raw=sessionStorage.getItem(removalKey(tenant));if(raw===null)return null;const m=JSON.parse(raw) as RemovalMarker;if(!m||m.tenant!==tenant||!uuid(m.station)||!uuid(m.commandId)||!pickupCodePattern.test(m.code)||!m.input||!uuid(m.input.expectedActorId)||!['ready','preparing','refunded','drawer-closed','expired'].includes(m.input.expectedState)||!Object.hasOwn(removalLabels,m.input.reason)||m.input.confirmedNotHandedOff!==true||(m.input.reason==='customer_no_show'&&m.input.expectedState!=='ready'||!['ready','preparing'].includes(m.input.expectedState)&&m.input.reason!=='staff_verified_no_handoff'))throw Error('Invalid removal marker');return m;}
const exactRemoval=(r:FoodPickupRemovalReceipt,m:RemovalMarker)=>r.code===m.code&&r.commandId===m.commandId&&r.actorId===m.input.expectedActorId&&r.stationId===m.station&&r.action==='dismissed'&&JSON.stringify(r.input)===JSON.stringify(m.input)&&Number.isFinite(Date.parse(r.recordedAt));
export default function FoodTruckPickupStaffQueue({tenant,station,revision,canUse,onChoose,onBatchBlocked,onBatchRecorded}:{tenant:string;station:string;revision:number;canUse:boolean;onBatchBlocked:(v:boolean)=>void;onBatchRecorded:()=>void;onChoose:(code:string,action:'collected'|'dismissed')=>void}){
 const [batchBlocked,setBatchBlocked]=useState(false),[removal,setRemoval]=useState<{code:string;state:FoodPickupRemovalInput['expectedState']}|null>(null),[reason,setReason]=useState<FoodPickupRemovalReason>('staff_verified_no_handoff'),[confirmed,setConfirmed]=useState(false);
 const [removalPending,setRemovalPending]=useState<RemovalMarker|null>(null),[removalBusy,setRemovalBusy]=useState(false),[removalNotice,setRemovalNotice]=useState('');
 const [removalBlocked,setRemovalBlocked]=useState(false),[removalRetry,setRemovalRetry]=useState(false);const details=useRef<HTMLDetailsElement>(null);
 const removalLock=useRef(false),batchChange=useCallback((v:boolean)=>setBatchBlocked(v),[]);
 useEffect(()=>{setRemovalPending(null);setRemovalRetry(false);setRemovalBlocked(false);setRemoval(null);try{const m=readRemoval(tenant);if(m){if(m.station===station){setRemovalPending(m);if(details.current)details.current.open=true;}else setRemovalBlocked(true);}}catch{setRemovalBlocked(true);}},[tenant,station]);
 useEffect(()=>{onBatchBlocked(batchBlocked||removalBusy||!!removalPending||removalBlocked);return()=>onBatchBlocked(false);},[batchBlocked,removalBusy,removalPending,removalBlocked,onBatchBlocked]);
 const [queue,setQueue]=useState<FoodPickupStaffQueue|null>(null),[active,setActive]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [watching,setWatching]=useState(false),watchRef=useRef(false);
 const endWatch=useCallback(()=>{watchRef.current=false;setWatching(false);},[]);
 const work=useRef<AbortController|null>(null),expiry=useRef<ReturnType<typeof setTimeout>|null>(null),fresh=useRef(false);
 const clear=useCallback(()=>{work.current?.abort();work.current=null;if(expiry.current)clearTimeout(expiry.current);expiry.current=null;fresh.current=false;setQueue(null);setBusy(false);},[]);
 const stop=useCallback(()=>{endWatch();clear();setActive(false);setMessage('Queue paused. Refresh when online.');},[clear,endWatch]);
 const load=useCallback(async()=>{
  clear();setMessage('');if(!navigator.onLine||document.hidden||getActiveTenantId()!==tenant){stop();return;}
  const controller=new AbortController();work.current=controller;setBusy(true);
  expiry.current=setTimeout(()=>{if(work.current===controller||fresh.current){endWatch();clear();setActive(false);setMessage('Queue expired. Refresh current pickups.');}},12000);
  try{const value=await api.pickupStaffQueue(tenant,station,controller.signal);
   if(controller.signal.aborted||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
   if(!valid(value))throw Error('Unexpected staff queue');fresh.current=true;setQueue(value);setActive(true);
  }catch{if(!controller.signal.aborted){endWatch();clear();setActive(false);setMessage('Could not verify the staff queue. Refresh before acting.');}}
  finally{if(work.current===controller){work.current=null;setBusy(false);}}
 },[tenant,station,clear,stop,endWatch]);
 useEffect(()=>{const lost=()=>stop(),hidden=()=>{if(document.hidden)stop();};window.addEventListener('offline',lost);document.addEventListener('visibilitychange',hidden);
  return()=>{window.removeEventListener('offline',lost);document.removeEventListener('visibilitychange',hidden);work.current?.abort();if(expiry.current)clearTimeout(expiry.current);fresh.current=false;};},[stop]);
 // Explicit foreground watch only. Each poll uses the same signed private endpoint,
 // and the existing expiry gate still removes any unverified/stale snapshot.
 useEffect(()=>{endWatch();clear();setActive(false);},[tenant,station,endWatch,clear]);
 const watchBlocked=!canUse||batchBlocked||!!removal||!!removalPending||removalBusy||removalBlocked;
 useEffect(()=>{if(watchBlocked)endWatch();},[watchBlocked,endWatch]);
 useEffect(()=>{
  if(!watching||watchBlocked||busy||!active||!queue)return;
  const timer=setTimeout(()=>{
   if(!watchRef.current)return;
   if(!details.current?.open||document.hidden||!navigator.onLine||getActiveTenantId()!==tenant){stop();return;}
   void load();
  },7000);
  return()=>clearTimeout(timer);
 },[watching,watchBlocked,busy,active,queue,tenant,load,stop]);
 function startWatch(){
  if(watchBlocked||busy||!navigator.onLine||document.hidden||getActiveTenantId()!==tenant||!details.current?.open)return;
  watchRef.current=true;setWatching(true);void load();
 }
 const previousRevision=useRef(revision);
 useEffect(()=>{if(previousRevision.current!==revision){previousRevision.current=revision;if(active)void load();}},[revision,active,load]);
 function finishRemoval(r:FoodPickupRemovalReceipt,m:RemovalMarker){if(getActiveTenantId()!==tenant||!exactRemoval(r,m)||JSON.stringify(readRemoval(tenant))!==JSON.stringify(m))throw Error('Exact original removal not verified');sessionStorage.removeItem(removalKey(tenant));setRemovalPending(null);setRemovalRetry(false);setRemoval(null);setConfirmed(false);setRemovalNotice('Original pickup removal verified. No refund or payment change.');onBatchRecorded();void load();}
 async function checkRemoval(){if(removalLock.current||!removalPending||!canUse||removalBlocked||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;removalLock.current=true;setRemovalBusy(true);setRemovalRetry(false);const m=removalPending;try{if(JSON.stringify(readRemoval(tenant))!==JSON.stringify(m))throw Error();const r=await api.reviewedPickupRemoval(tenant,station,m.code,m.commandId,{expectedActorId:m.input.expectedActorId,expectedState:m.input.expectedState});if(getActiveTenantId()!==tenant||document.hidden||!navigator.onLine||r.tenantId!==tenant||r.stationId!==station||r.actorId!==m.input.expectedActorId||r.code!==m.code||r.commandId!==m.commandId)throw Error();if(r.state==='recorded'&&r.receipt&&!r.retryAllowed){finishRemoval(r.receipt,m);return;}if(r.state!=='not_recorded'||r.receipt!==null)throw Error();setRemovalRetry(r.retryAllowed);setRemovalNotice(r.retryAllowed?'No record of this exact removal at this check. Verify no physical handoff and retry only the saved reference.':'No exact removal record and pickup no longer eligible. Ask a manager to reconcile the saved reference.');}catch{setRemovalNotice('Original removal unconfirmed. Do not record another disposition.');}finally{removalLock.current=false;setRemovalBusy(false);}}
 async function reviewedRemoval(){if(removalLock.current||!canUse||batchBlocked||removalBlocked||!navigator.onLine||document.hidden||getActiveTenantId()!==tenant)return;
   if(removalPending&&!removalRetry)return;
   if(!removalPending&&(!fresh.current||!removal||!confirmed||!queue?.entries.some(r=>r.code===removal.code&&r.state===removal.state&&r.canDismiss)))return;
   removalLock.current=true;setRemovalBusy(true);setRemovalNotice('');let pending=removalPending;
   try{if(!pending){const commandId=crypto.randomUUID(),basis=removal!;
      const witness=await api.pickupDisposition(tenant,station,basis.code,{action:'dismissed',commandId});
      if(witness.state!=='not_recorded'||!witness.retryAllowed||witness.code!==basis.code||witness.commandId!==commandId||witness.tenantId!==tenant||witness.stationId!==station||!uuid(witness.actorId)||!fresh.current||getActiveTenantId()!==tenant||document.hidden||!navigator.onLine)throw Error();
      pending={tenant,station,code:basis.code,commandId,input:{expectedActorId:witness.actorId,expectedState:basis.state,reason,confirmedNotHandedOff:true}};
      if(readRemoval(tenant))throw Error('Existing original removal');sessionStorage.setItem(removalKey(tenant),JSON.stringify(pending));if(JSON.stringify(readRemoval(tenant))!==JSON.stringify(pending))throw Error();setRemovalPending(pending);}
     else if(JSON.stringify(readRemoval(tenant))!==JSON.stringify(pending))throw Error('Original marker changed');
     setRemovalRetry(false);const r=await api.removeReviewedPickup(tenant,station,pending.code,pending.commandId,pending.input);finishRemoval(r,pending);
   }catch{try{const saved=readRemoval(tenant);if(saved&&saved.station===station)setRemovalPending(saved);else if(saved)setRemovalBlocked(true);}catch{setRemovalBlocked(true);}setRemovalNotice('Removal unconfirmed. Check the original saved reference before another disposition.');}
   finally{removalLock.current=false;setRemovalBusy(false);}
 }
 const choose=(code:string,action:'collected'|'dismissed')=>{if(fresh.current&&canUse&&!batchBlocked&&!removalPending&&!removalBusy&&!removalBlocked&&navigator.onLine&&!document.hidden&&getActiveTenantId()===tenant){endWatch();onChoose(code,action);}};
 return <details ref={details} onToggle={e=>{if(!e.currentTarget.open)stop();}}><summary>Staff pickup queue</summary><section aria-label="Staff pickup queue" style={{...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'}}>
  <p>Private staff view, not the customer screen. Shows recent anonymous pickups, prep progress, blocked handoff reasons and recorded outcomes. Select a code to fill the existing disposition form, then verify the physical handoff before recording it.</p>
  <button type="button" style={buttons} disabled={busy} onClick={()=>void load()}>{queue?'Refresh staff queue':'Load staff queue'}</button>
  <button type="button" style={buttons} disabled={!watching&&(watchBlocked||busy)} aria-pressed={watching} onClick={()=>watching?endWatch():startWatch()}>{watching?'Pause live pickup watch':'Watch live pickup queue'}</button>
  {watching&&<p role="status">Foreground live watch: refreshes current signed pickup states every seven seconds after a successful read. Select a customer code or pause to review a handoff; nothing is handed off automatically.</p>}
  {message&&<p role="status">{message}</p>}{removalNotice&&<p role="status">{removalNotice}</p>}
  {removalBlocked&&<p role="alert">Saved reviewed removal belongs to another station or is unreadable. Resolve the original reference before recording new dispositions.</p>}{removalPending?<><button type="button" style={buttons} disabled={removalBusy||!canUse} onClick={()=>void checkRemoval()}>Check original reviewed pickup removal</button>{removalRetry&&<button type="button" style={buttons} disabled={removalBusy||!canUse} onClick={()=>void reviewedRemoval()}>Retry original reviewed removal</button>}</>:removal&&<section aria-label="Review pickup removal" style={{display:'grid',gap:8}}><strong>Pickup {removal.code} - {labels[removal.state]}</strong><p>Remove from the customer ready display only. This does not refund payment, change inventory or mark prep complete.</p>
    <label>Observed removal reason<select value={reason} onChange={e=>{setReason(e.target.value as FoodPickupRemovalReason);setConfirmed(false);}}>{Object.entries(removalLabels).filter(([v])=>['ready','preparing'].includes(removal.state)?(v!=='customer_no_show'||removal.state==='ready'):v==='staff_verified_no_handoff').map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I verified this order was not handed to the customer.</label>
    <button type="button" style={buttons} disabled={!confirmed||removalBusy||!fresh.current||!canUse||batchBlocked||removalBlocked} onClick={()=>void reviewedRemoval()}>Record removal without handoff</button>
    <button type="button" style={buttons} disabled={removalBusy} onClick={()=>{setRemoval(null);setConfirmed(false);}}>Cancel removal review</button></section>}
  {queue&&<>{queue.truncated&&<p>Only the first 60 recent pickups are shown. Check a specific code below if needed.</p>}
   {queue.entries.length===0&&<p>No recent pickups.</p>}
   {(['Ready','Preparing','Needs attention','Completed'] as const).map(group=>{
    const rows=queue.entries.filter(r=>group==='Ready'?r.state==='ready':group==='Preparing'?r.state==='preparing':group==='Completed'?['collected','dismissed'].includes(r.state):!['ready','preparing','collected','dismissed'].includes(r.state));
    if(!rows.length)return null;return <div key={group} role="group" aria-label={group} style={{display:'grid',gap:5}}><h4 style={{margin:0}}>{group} ({rows.length})</h4>
     {rows.map(r=><article key={r.code} aria-label={'Pickup '+r.code} style={{...cardStyle,padding:8,display:'grid',gap:6,minWidth:0}}><strong>{r.code}</strong><span>{labels[r.state]} | admitted {r.waitingMinutes} min ago</span>
      {r.removalReason&&<span>Recorded reason: {removalLabels[r.removalReason]}</span>}
      {r.canDismiss&&(['ready','preparing','refunded','drawer-closed','expired'].includes(r.state))&&<button type="button" style={buttons} disabled={!canUse||batchBlocked||removalBusy||!!removalPending||removalBlocked} onClick={()=>{endWatch();setRemoval({code:r.code,state:r.state as FoodPickupRemovalInput['expectedState']});setReason('staff_verified_no_handoff');setConfirmed(false);setRemovalNotice('');}}>Review removal for {r.code}</button>}
      {r.canCollect&&<button type="button" style={buttons} disabled={!canUse||batchBlocked} onClick={()=>choose(r.code,'collected')}>Select {r.code} for handoff</button>}
      {r.canDismiss&&r.state==='unavailable'&&<button type="button" style={buttons} disabled={!canUse||batchBlocked} onClick={()=>choose(r.code,'dismissed')}>Select {r.code} for removal</button>}
     </article>)}
    </div>;
   })}
  </>}
  <FoodTruckPickupDispositionBatch tenant={tenant} station={station} queue={queue} canUse={canUse&&!watching&&!removalBusy&&!removalPending&&!removalBlocked} onBlocked={batchChange} onRecorded={onBatchRecorded}/>
 </section></details>;
}
