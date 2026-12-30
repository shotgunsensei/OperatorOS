'use client';
import {useCallback,useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodExpoLine,type FoodExpoOrder,type FoodExpoBatchEntry} from '@/lib/auth';
import FoodTruckWalkUpHandoff from './FoodTruckWalkUpHandoff';
import {bagLabels,utensilLabels} from './FoodTruckPackingInstructions';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const card={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const input={boxSizing:'border-box',width:'100%',minHeight:44,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6,padding:8} satisfies CSSProperties;
const labels={preparing:'Preparing — wait for every lane','review-required':'Manager review required',refunded:'Refund recorded — do not assemble','pickup-ended':'Pickup disposition recorded',assembled:'Assembly confirmed','ready-to-assemble':'All routed lanes ready'};
const laneLabels={hot:'Hot prep',cold:'Cold prep'};
const laneStates={preparing:'Preparing',ready:'Ready','review-required':'Frozen lane data does not match','offline-review':'Offline disposition — review separately'};
const moneylessLine=(l:FoodExpoLine,i:number)=><li key={i} style={{overflowWrap:'anywhere',marginBottom:6}}><strong>{l.quantity} × {l.name}</strong> · {l.variantName}
  {!!l.modifiers.length&&<div>Modifiers: {l.modifiers.join(', ')}</div>}{l.allergyNotes&&<div style={{fontWeight:600}}>Allergy note: {l.allergyNotes}</div>}</li>;
type BatchMarker={id:string;station:string;entries:FoodExpoBatchEntry[]};
const batchKey=(tenant:string)=>'food-expo-batch-v1:'+tenant;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function loadBatch(tenant:string):BatchMarker|null{
  const raw=sessionStorage.getItem(batchKey(tenant));if(!raw)return null;
  const m=JSON.parse(raw) as BatchMarker;
  if(!uuid.test(m.id)||!uuid.test(m.station)||!Array.isArray(m.entries)||m.entries.length<2||m.entries.length>12||
    m.entries.some(e=>!uuid.test(e.drawerId)||!uuid.test(e.orderId)||!uuid.test(e.commandId)||!(/^[a-f0-9]{64}$/).test(e.basis)||e.observed!==true))throw Error('Invalid saved assembly batch');
  return m;
}
const orderKey=(o:Pick<FoodExpoOrder,'drawerId'|'orderId'>)=>o.drawerId+':'+o.orderId;
export default function FoodTruckExpo({tenant,stations}:{tenant:string;stations:{stationId:string;label:string}[]}){
  const [open,setOpen]=useState(false),[station,setStation]=useState(''),[page,setPage]=useState<{orders:FoodExpoOrder[];nextCursor:string|null;actor:string}|null>(null);
  const [problem,setProblem]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[offline,setOffline]=useState(false);
  const [review,setReview]=useState<{orderId:string;drawerId:string;basis:string}|null>(null),[observed,setObserved]=useState(false),[showCompleted,setShowCompleted]=useState(false);
  const [walkUpBlocked,setWalkUpBlocked]=useState(false);
  const [batchSelection,setBatchSelection]=useState<Record<string,string>>({}),[pendingBatch,setPendingBatch]=useState<BatchMarker|null>(null),[batchStorageBlocked,setBatchStorageBlocked]=useState(false);
  useEffect(()=>{try{const saved=loadBatch(tenant);setPendingBatch(saved);if(saved)setStation(saved.station);setBatchStorageBlocked(false);}catch{setBatchStorageBlocked(true);}},[tenant]);
  const inflight=useRef<AbortController|null>(null),write=useRef(false),epoch=useRef(0),older=useRef(false),reviewing=useRef(false);
  reviewing.current=!!review||Object.keys(batchSelection).length>0||!!pendingBatch;
  const load=useCallback(async(after?:string)=>{
    if(!station||!navigator.onLine||getActiveTenantId()!==tenant||inflight.current||write.current)return;
    const controller=new AbortController(),at=epoch.current;inflight.current=controller;
    setBusy(true);
    try{const result=await api.kitchenExpo(tenant,station,after,controller.signal);
      if(controller.signal.aborted||at!==epoch.current||getActiveTenantId()!==tenant)return;
      if(result.stationId!==station||result.orders.some(o=>o.stationId!==station||!o.receiptId||!o.orderId||!o.drawerId))throw Error('Wrong expo station');
      setPage(prior=>({orders:after?[...(prior?.orders??[]),...result.orders]:result.orders,nextCursor:result.nextCursor,actor:result.currentActorId}));setProblem('');
    }catch{if(!controller.signal.aborted&&at===epoch.current){setPage(null);setReview(null);setObserved(false);setProblem('Could not verify the current expo board. Refresh before assembling an order.');}}
    finally{if(inflight.current===controller){inflight.current=null;setBusy(false);}}
  },[tenant,station]);
  useEffect(()=>{
    if(!open||!station)return;
    const offlineNow=()=>{++epoch.current;inflight.current?.abort();inflight.current=null;setOffline(true);setPage(null);setReview(null);setObserved(false);setBusy(false);setNotice('');};
    const onlineNow=()=>{setOffline(false);void load();};
    window.addEventListener('offline',offlineNow);window.addEventListener('online',onlineNow);
    if(navigator.onLine){setOffline(false);void load();}else offlineNow();
    const timer=window.setInterval(()=>{if(!document.hidden&&!reviewing.current&&!older.current)void load();},10_000);
    return()=>{window.clearInterval(timer);window.removeEventListener('offline',offlineNow);window.removeEventListener('online',onlineNow);};
  },[open,station,load]);
  useEffect(()=>()=>{++epoch.current;inflight.current?.abort();inflight.current=null;},[tenant]);
  function changeStation(next:string){setBatchSelection({});older.current=false;++epoch.current;inflight.current?.abort();inflight.current=null;setPage(null);setReview(null);setObserved(false);setProblem('');setNotice('');setBusy(false);setStation(next);}
  const selected=page?.orders.find(o=>o.orderId===review?.orderId&&o.drawerId===review?.drawerId&&o.basis===review?.basis&&o.status==='ready-to-assemble');
  async function assemble(){
    if(!selected||!review||!observed||walkUpBlocked||pendingBatch||batchStorageBlocked||Object.keys(batchSelection).length||write.current||inflight.current||offline||!navigator.onLine||getActiveTenantId()!==tenant)return;
    write.current=true;setBusy(true);setProblem('');setNotice('');
    const command=crypto.randomUUID(),at=epoch.current;
    try{
      const saved=await api.assembleExpo(tenant,station,selected.drawerId,selected.orderId,command,review.basis);
      if(at!==epoch.current||getActiveTenantId()!==tenant)return;
      if(saved.id!==command||saved.stationId!==station||saved.drawerId!==selected.drawerId||saved.orderId!==selected.orderId||saved.receiptId!==selected.receiptId||saved.basis!==review.basis)throw Error('Wrong assembly confirmation');
      setNotice('Original assembly recorded. Refreshing current lane status; no pickup handoff or cash entry was made.');
    }catch{if(at===epoch.current){setNotice('Assembly was not confirmed by this screen. Review refreshed status before another attempt; no pickup handoff was made.');}}
    finally{write.current=false;setBusy(false);if(at===epoch.current){setReview(null);setObserved(false);setPage(null);void load();}}
  }
  async function recordBatch(marker?:BatchMarker){
    if(write.current||inflight.current||offline||!navigator.onLine||getActiveTenantId()!==tenant||batchStorageBlocked||walkUpBlocked)return;
    let saved=marker;
    if(!saved){
      const entries=(page?.orders??[]).filter(o=>o.status==='ready-to-assemble'&&o.basis===batchSelection[orderKey(o)])
        .map(o=>({drawerId:o.drawerId,orderId:o.orderId,commandId:crypto.randomUUID(),basis:o.basis!,observed:true as const}));
      if(entries.length!==Object.keys(batchSelection).length||entries.length<2||entries.length>12){setProblem('The selected orders changed. Clear and review the current orders.');return;}
      saved={id:crypto.randomUUID(),station,entries};
      try{sessionStorage.setItem(batchKey(tenant),JSON.stringify(saved));setPendingBatch(saved);}catch{setBatchStorageBlocked(true);return;}
    }
    const frozen=saved,at=epoch.current;write.current=true;setBusy(true);setNotice('');setProblem('');
    try{
      const result=await api.assembleExpoBatch(tenant,frozen.station,frozen.id,frozen.entries);
      if(at!==epoch.current||getActiveTenantId()!==tenant)return;
      if(result.id!==frozen.id||result.stationId!==frozen.station||result.assemblies.length!==frozen.entries.length||
        result.entries.length!==frozen.entries.length||!frozen.entries.every(e=>result.entries.some(r=>r.commandId===e.commandId&&r.drawerId===e.drawerId&&r.orderId===e.orderId&&r.basis===e.basis&&r.observed===true)&&
          result.assemblies.some(r=>r.id===e.commandId&&r.stationId===frozen.station&&r.drawerId===e.drawerId&&r.orderId===e.orderId&&r.basis===e.basis&&r.actorId===result.actorId)))throw Error('Wrong batch confirmation');
      sessionStorage.removeItem(batchKey(tenant));setPendingBatch(null);setBatchSelection({});setNotice('Original assembly batch recorded: '+result.assemblies.length+' tickets. No pickup or cash changes were made.');
    }catch(error){
      if(at===epoch.current){
        if(error&&typeof error==='object'&&'code' in error&&['EXPO_CHANGED','EXPO_ALREADY_ASSEMBLED'].includes(String(error.code))){
          // A definitive transactional rejection has no partial effects.
          try{sessionStorage.removeItem(batchKey(tenant));setPendingBatch(null);setBatchSelection({});}catch{setBatchStorageBlocked(true);}
          setProblem('The assembly batch was rejected in full. Review the refreshed orders before a new batch.');
        }else setProblem('Original batch confirmation is uncertain. Retry only this saved reference before further assembly.');
      }
    }finally{write.current=false;setBusy(false);if(at===epoch.current){setPage(null);void load();}}
  }
  return <details onToggle={e=>{setOpen(e.currentTarget.open);if(!e.currentTarget.open){++epoch.current;inflight.current?.abort();inflight.current=null;setPage(null);setReview(null);setObserved(false);setBusy(false);older.current=false;}}}>
    <summary>Manager expo — assemble orders across lanes</summary>
    {open&&<section aria-label="Manager expo" style={card}>
      <p>Review all routed lanes together for one paid ticket within the last 24 hours. Record physical assembly only after checking every Ready lane and any counter-only items. This does not mark pickup as collected, move cash, or certify allergen safety.</p>
      <label>Expo station<select style={input} value={station} disabled={busy||!!pendingBatch||batchStorageBlocked} onChange={e=>changeStation(e.currentTarget.value)}>
        <option value="">Choose a station</option>{stations.map(s=><option value={s.stationId} key={s.stationId}>{s.label}</option>)}
      </select></label>
      {station&&<button type="button" style={button} disabled={busy||offline} onClick={()=>{older.current=false;void load();}}>Refresh expo orders</button>}
      {offline&&<p role="alert">Offline. Previous lane status is hidden until the station is freshly verified.</p>}
      {batchStorageBlocked&&<p role="alert">Saved assembly batch storage is unavailable. Do not repeat an uncertain physical action.</p>}
      {pendingBatch&&<button type="button" style={button} disabled={busy||offline||batchStorageBlocked} onClick={()=>void recordBatch(pendingBatch)}>Retry original assembly batch ({pendingBatch.entries.length})</button>}
      {!pendingBatch&&Object.keys(batchSelection).length>0&&<div style={card} aria-label="Reviewed assembly batch">
        <strong>{Object.keys(batchSelection).length} individually checked orders selected.</strong>
        <button type="button" style={button} disabled={busy||offline||walkUpBlocked||Object.keys(batchSelection).length<2||batchStorageBlocked} onClick={()=>void recordBatch()}>Record checked assembly batch</button>
        <button type="button" style={button} disabled={busy} onClick={()=>setBatchSelection({})}>Clear assembly batch selection</button>
      </div>}
      {problem&&<p role="alert">{problem}</p>}{notice&&<p role="status">{notice}</p>}
      {page&&<FoodTruckWalkUpHandoff key={tenant+':walkup:'+station} tenant={tenant} station={station} actor={page.actor} orders={page.orders} disabled={busy||offline||!!pendingBatch||batchStorageBlocked||!!review||Object.keys(batchSelection).length>0} onBlocked={setWalkUpBlocked} onRecorded={()=>void load()}/>}
      {page&&<><label><input type="checkbox" checked={showCompleted} onChange={e=>setShowCompleted(e.target.checked)}/> Show assembled orders</label>
        {!page.orders.length&&<p>No recent paid orders with prep routing.</p>}
        {page.orders.filter(o=>showCompleted||o.status!=='assembled').map(o=><article key={o.receiptId} aria-label={'Expo ticket '+o.orderId.slice(-6).toUpperCase()} style={card}>
          <h4 style={{margin:0}}>Ticket {o.orderId.slice(-6).toUpperCase()} · {o.channel}</h4><small>Paid {new Date(o.paidAt).toLocaleString()}</small>
          <strong role="status">{labels[o.status]}</strong>
          {o.previous&&o.status!=='assembled'&&<p>Earlier assembly retained at {new Date(o.previous.assembledAt).toLocaleString()}; it is not current readiness.</p>}
          {o.lanes.map(l=><section key={l.lane} aria-label={laneLabels[l.lane]} style={{borderInlineStart:'3px solid '+semantic.border,paddingInlineStart:8}}>
            <strong>{laneLabels[l.lane]} — {laneStates[l.state]}</strong>{l.readyAt&&<small> · {new Date(l.readyAt).toLocaleTimeString()}</small>}
            <ul style={{paddingInlineStart:20}}>{l.lines.map(moneylessLine)}</ul>
          </section>)}
          {o.packing&&<section aria-label="Reviewed packing preference" style={{borderInlineStart:'3px solid #ffbf6b',paddingInlineStart:8}}><strong>Customer packing preference</strong><p>{bagLabels[o.packing.bags]} · {utensilLabels[o.packing.utensils]}</p><small>Review this current preference alongside the exact frozen items before assembly.</small></section>}
          {!!o.counterItems.length&&<section aria-label="Counter-only items"><strong>Counter-only items — check separately</strong><ul style={{paddingInlineStart:20}}>{o.counterItems.map(moneylessLine)}</ul></section>}
          {o.status==='assembled'&&o.previous&&<p>Assembly recorded {new Date(o.previous.assembledAt).toLocaleString()} · Ref {o.previous.id.slice(-6).toUpperCase()}</p>}
          {o.walkUpHandoff&&<p>Physical walk-up handoff recorded {new Date(o.walkUpHandoff.handedOffAt).toLocaleString()}. Do not hand this order out again; later lane or refund changes remain separate.</p>}
          {!o.walkUpHandoff&&o.status==='ready-to-assemble'&&o.basis&&<button type="button" style={button} disabled={busy||offline||walkUpBlocked||!!pendingBatch||batchStorageBlocked||Object.keys(batchSelection).length>0} onClick={()=>{setReview({orderId:o.orderId,drawerId:o.drawerId,basis:o.basis!});setObserved(false);}}>Review exact assembly</button>}
          {!o.walkUpHandoff&&o.status==='ready-to-assemble'&&o.basis&&!review&&!pendingBatch&&<label><input type="checkbox"
            disabled={busy||offline||walkUpBlocked||batchStorageBlocked||(!batchSelection[orderKey(o)]&&Object.keys(batchSelection).length>=12)}
            checked={batchSelection[orderKey(o)]===o.basis} onChange={e=>{const checked=e.target.checked;setBatchSelection(prev=>{const next={...prev};if(checked)next[orderKey(o)]=o.basis!;else delete next[orderKey(o)];return next;});}}/>
            Physically checked every displayed item, modifier, allergy note, lane/counter item and current packing instruction for batch assembly.</label>}
          {review?.orderId===o.orderId&&review.drawerId===o.drawerId&&<div style={card}>
            {selected?<><label><input type="checkbox" checked={observed} onChange={e=>setObserved(e.target.checked)}/> I physically checked the displayed items, modifiers, allergy notes, all lane/counter items and any current packing instruction.</label>
              <button type="button" style={button} disabled={!observed||busy||offline} onClick={()=>void assemble()}>Record assembled order</button></>:<p role="alert">The reviewed lane evidence changed. Review the current order again.</p>}
            <button type="button" style={button} disabled={busy} onClick={()=>{setReview(null);setObserved(false);}}>Cancel assembly review</button>
          </div>}
        </article>)}
        {page.orders.length>0&&!showCompleted&&page.orders.every(o=>o.status==='assembled')&&<p>All orders on this page already have current assembly confirmation.</p>}
        {page.nextCursor&&<button type="button" style={button} disabled={busy||offline} onClick={()=>{older.current=true;void load(page.nextCursor!);}}>Load older paid orders</button>}
      </>}
    </section>}
  </details>;
}
