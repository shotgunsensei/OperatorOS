'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {pickupCodePattern} from './food-pickup-handoff';
import FoodTruckPickupDispositionBatch from './FoodTruckPickupDispositionBatch';
import type {FoodPickupStaffQueue,FoodPickupStaffState,FoodPickupRemovalInput,FoodPickupRemovalReason} from '@/lib/food-pickup-staff-queue';
const labels:Record<FoodPickupStaffState,string>={preparing:'Preparing',ready:'Ready for handoff',collected:'Collected',dismissed:'Removed without handoff',
 refunded:'Refund recorded - do not hand off','drawer-closed':'Drawer closed - no handoff',expired:'Pickup window expired','unavailable':'Source unavailable - review'};
const removalLabels:Record<FoodPickupRemovalReason,string>={customer_no_show:'Customer did not collect',customer_declined:'Customer declined the pickup',staff_verified_no_handoff:'Staff verified no handoff'};
const buttons={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const valid=(v:FoodPickupStaffQueue)=>v&&typeof v.truncated==='boolean'&&Array.isArray(v.entries)&&v.entries.length<=60&&new Set(v.entries.map(r=>r.code)).size===v.entries.length&&v.entries.every(r=>
  r&&typeof r.code==='string'&&pickupCodePattern.test(r.code)&&Object.hasOwn(labels,r.state)&&Number.isInteger(r.waitingMinutes)&&r.waitingMinutes>=0&&r.waitingMinutes<=240&&
  (r.removalReason===undefined||r.state==='dismissed'&&Object.hasOwn(removalLabels,r.removalReason))&&typeof r.canCollect==='boolean'&&typeof r.canDismiss==='boolean'&&r.canCollect===(r.state==='ready')&&r.canDismiss===!['collected','dismissed'].includes(r.state));
export default function FoodTruckPickupStaffQueue({tenant,station,revision,canUse,onChoose,onBatchBlocked,onBatchRecorded}:{tenant:string;station:string;revision:number;canUse:boolean;onBatchBlocked:(v:boolean)=>void;onBatchRecorded:()=>void;onChoose:(code:string,action:'collected'|'dismissed')=>void}){
 const [batchBlocked,setBatchBlocked]=useState(false),[removal,setRemoval]=useState<{code:string;state:'ready'|'preparing'}|null>(null),[reason,setReason]=useState<FoodPickupRemovalReason>('staff_verified_no_handoff'),[confirmed,setConfirmed]=useState(false);
 const [removalPending,setRemovalPending]=useState<{code:string;commandId:string;input:FoodPickupRemovalInput}|null>(null),[removalBusy,setRemovalBusy]=useState(false),[removalNotice,setRemovalNotice]=useState('');
 const removalLock=useRef(false),batchChange=useCallback((v:boolean)=>setBatchBlocked(v),[]);
 useEffect(()=>{onBatchBlocked(batchBlocked||removalBusy||!!removalPending);return()=>onBatchBlocked(false);},[batchBlocked,removalBusy,removalPending,onBatchBlocked]);
 const [queue,setQueue]=useState<FoodPickupStaffQueue|null>(null),[active,setActive]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const work=useRef<AbortController|null>(null),expiry=useRef<ReturnType<typeof setTimeout>|null>(null),fresh=useRef(false);
 const clear=useCallback(()=>{work.current?.abort();work.current=null;if(expiry.current)clearTimeout(expiry.current);expiry.current=null;fresh.current=false;setQueue(null);setBusy(false);},[]);
 const stop=useCallback(()=>{clear();setActive(false);setMessage('Queue paused. Refresh when online.');},[clear]);
 const load=useCallback(async()=>{
  clear();setMessage('');if(!navigator.onLine||document.hidden||getActiveTenantId()!==tenant){stop();return;}
  const controller=new AbortController();work.current=controller;setBusy(true);
  expiry.current=setTimeout(()=>{if(work.current===controller||fresh.current){clear();setActive(false);setMessage('Queue expired. Refresh current pickups.');}},12000);
  try{const value=await api.pickupStaffQueue(tenant,station,controller.signal);
   if(controller.signal.aborted||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
   if(!valid(value))throw Error('Unexpected staff queue');fresh.current=true;setQueue(value);setActive(true);
  }catch{if(!controller.signal.aborted){clear();setActive(false);setMessage('Could not verify the staff queue. Refresh before acting.');}}
  finally{if(work.current===controller){work.current=null;setBusy(false);}}
 },[tenant,station,clear,stop]);
 useEffect(()=>{const lost=()=>stop(),hidden=()=>{if(document.hidden)stop();};window.addEventListener('offline',lost);document.addEventListener('visibilitychange',hidden);
  return()=>{window.removeEventListener('offline',lost);document.removeEventListener('visibilitychange',hidden);work.current?.abort();if(expiry.current)clearTimeout(expiry.current);fresh.current=false;};},[stop]);
 const previousRevision=useRef(revision);
 useEffect(()=>{if(previousRevision.current!==revision){previousRevision.current=revision;if(active)void load();}},[revision,active,load]);
 async function reviewedRemoval(){if(removalLock.current||!canUse||batchBlocked||!navigator.onLine||document.hidden||getActiveTenantId()!==tenant)return;
   if(!removalPending&&(!fresh.current||!removal||!confirmed||!queue?.entries.some(r=>r.code===removal.code&&r.state===removal.state&&r.canDismiss)))return;
   removalLock.current=true;setRemovalBusy(true);setRemovalNotice('');let pending=removalPending;
   try{if(!pending){const commandId=crypto.randomUUID(),basis=removal!;
      const witness=await api.pickupDisposition(tenant,station,basis.code,{action:'dismissed',commandId});
      if(witness.state!=='not_recorded'||!witness.retryAllowed||witness.code!==basis.code||witness.commandId!==commandId||witness.tenantId!==tenant||witness.stationId!==station||!witness.actorId||!fresh.current||getActiveTenantId()!==tenant||document.hidden||!navigator.onLine)throw Error();
      pending={code:basis.code,commandId,input:{expectedActorId:witness.actorId,expectedState:basis.state,reason,confirmedNotHandedOff:true}};setRemovalPending(pending);}
     const r=await api.removeReviewedPickup(tenant,station,pending.code,pending.commandId,pending.input);
     if(r.code!==pending.code||r.commandId!==pending.commandId||r.actorId!==pending.input.expectedActorId||r.stationId!==station||r.action!=='dismissed'||JSON.stringify(r.input)!==JSON.stringify(pending.input))throw Error();
     setRemovalPending(null);setRemoval(null);setConfirmed(false);setRemovalNotice('Original pickup removal verified. No refund or payment change.');onBatchRecorded();void load();
   }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';if(pending&&(!code||code.endsWith('_RETRY')))setRemovalNotice('Removal unconfirmed. Retry the original reference only.');
     else{setRemovalPending(null);setRemoval(null);setConfirmed(false);setRemovalNotice('Could not confirm this exact pickup. Refresh and inspect current state before another decision.');void load();}}
   finally{removalLock.current=false;setRemovalBusy(false);}
 }
 const choose=(code:string,action:'collected'|'dismissed')=>{if(fresh.current&&canUse&&!batchBlocked&&!removalPending&&!removalBusy&&navigator.onLine&&!document.hidden&&getActiveTenantId()===tenant)onChoose(code,action);};
 return <details onToggle={e=>{if(!e.currentTarget.open)stop();}}><summary>Staff pickup queue</summary><section aria-label="Staff pickup queue" style={{...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'}}>
  <p>Private staff view, not the customer screen. Shows recent anonymous pickups, prep progress, blocked handoff reasons and recorded outcomes. Select a code to fill the existing disposition form, then verify the physical handoff before recording it.</p>
  <button type="button" style={buttons} disabled={busy} onClick={()=>void load()}>{queue?'Refresh staff queue':'Load staff queue'}</button>
  {message&&<p role="status">{message}</p>}{removalNotice&&<p role="status">{removalNotice}</p>}
  {removalPending?<button type="button" style={buttons} disabled={removalBusy||!canUse} onClick={()=>void reviewedRemoval()}>Retry original reviewed removal</button>:removal&&<section aria-label="Review pickup removal" style={{display:'grid',gap:8}}><strong>Pickup {removal.code} - {labels[removal.state]}</strong><p>Remove from the customer ready display only. This does not refund payment, change inventory or mark prep complete.</p>
    <label>Observed removal reason<select value={reason} onChange={e=>{setReason(e.target.value as FoodPickupRemovalReason);setConfirmed(false);}}>{Object.entries(removalLabels).filter(([v])=>v!=='customer_no_show'||removal.state==='ready').map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I verified this order was not handed to the customer.</label>
    <button type="button" style={buttons} disabled={!confirmed||removalBusy||!fresh.current||!canUse||batchBlocked} onClick={()=>void reviewedRemoval()}>Record removal without handoff</button>
    <button type="button" style={buttons} disabled={removalBusy} onClick={()=>{setRemoval(null);setConfirmed(false);}}>Cancel removal review</button></section>}
  {queue&&<>{queue.truncated&&<p>Only the first 60 recent pickups are shown. Check a specific code below if needed.</p>}
   {queue.entries.length===0&&<p>No recent pickups.</p>}
   {(['Ready','Preparing','Needs attention','Completed'] as const).map(group=>{
    const rows=queue.entries.filter(r=>group==='Ready'?r.state==='ready':group==='Preparing'?r.state==='preparing':group==='Completed'?['collected','dismissed'].includes(r.state):!['ready','preparing','collected','dismissed'].includes(r.state));
    if(!rows.length)return null;return <div key={group} role="group" aria-label={group} style={{display:'grid',gap:5}}><h4 style={{margin:0}}>{group} ({rows.length})</h4>
     {rows.map(r=><article key={r.code} aria-label={'Pickup '+r.code} style={{...cardStyle,padding:8,display:'grid',gap:6,minWidth:0}}><strong>{r.code}</strong><span>{labels[r.state]} | admitted {r.waitingMinutes} min ago</span>
      {r.removalReason&&<span>Recorded reason: {removalLabels[r.removalReason]}</span>}
      {r.canDismiss&&(r.state==='ready'||r.state==='preparing')&&<button type="button" style={buttons} disabled={!canUse||batchBlocked||removalBusy||!!removalPending} onClick={()=>{setRemoval({code:r.code,state:r.state as 'ready'|'preparing'});setReason('staff_verified_no_handoff');setConfirmed(false);setRemovalNotice('');}}>Review removal for {r.code}</button>}
      {r.canCollect&&<button type="button" style={buttons} disabled={!canUse||batchBlocked} onClick={()=>choose(r.code,'collected')}>Select {r.code} for handoff</button>}
      {r.canDismiss&&!r.canCollect&&r.state!=='preparing'&&<button type="button" style={buttons} disabled={!canUse||batchBlocked} onClick={()=>choose(r.code,'dismissed')}>Select {r.code} for removal</button>}
     </article>)}
    </div>;
   })}
  </>}
  <FoodTruckPickupDispositionBatch tenant={tenant} station={station} queue={queue} canUse={canUse&&!removalBusy&&!removalPending} onBlocked={batchChange} onRecorded={onBatchRecorded}/>
 </section></details>;
}
