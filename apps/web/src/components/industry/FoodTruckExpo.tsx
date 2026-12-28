'use client';
import {useCallback,useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodExpoLine,type FoodExpoOrder} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const card={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const input={boxSizing:'border-box',width:'100%',minHeight:44,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6,padding:8} satisfies CSSProperties;
const labels={preparing:'Preparing — wait for every lane','review-required':'Manager review required',refunded:'Refund recorded — do not assemble','pickup-ended':'Pickup disposition recorded',assembled:'Assembly confirmed','ready-to-assemble':'All routed lanes ready'};
const laneLabels={hot:'Hot prep',cold:'Cold prep'};
const laneStates={preparing:'Preparing',ready:'Ready','review-required':'Frozen lane data does not match','offline-review':'Offline disposition — review separately'};
const moneylessLine=(l:FoodExpoLine,i:number)=><li key={i} style={{overflowWrap:'anywhere',marginBottom:6}}><strong>{l.quantity} × {l.name}</strong> · {l.variantName}
  {!!l.modifiers.length&&<div>Modifiers: {l.modifiers.join(', ')}</div>}{l.allergyNotes&&<div style={{fontWeight:600}}>Allergy note: {l.allergyNotes}</div>}</li>;
export default function FoodTruckExpo({tenant,stations}:{tenant:string;stations:{stationId:string;label:string}[]}){
  const [open,setOpen]=useState(false),[station,setStation]=useState(''),[page,setPage]=useState<{orders:FoodExpoOrder[];nextCursor:string|null}|null>(null);
  const [problem,setProblem]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[offline,setOffline]=useState(false);
  const [review,setReview]=useState<{orderId:string;drawerId:string;basis:string}|null>(null),[observed,setObserved]=useState(false),[showCompleted,setShowCompleted]=useState(false);
  const inflight=useRef<AbortController|null>(null),write=useRef(false),epoch=useRef(0),older=useRef(false),reviewing=useRef(false);
  reviewing.current=!!review;
  const load=useCallback(async(after?:string)=>{
    if(!station||!navigator.onLine||getActiveTenantId()!==tenant||inflight.current||write.current)return;
    const controller=new AbortController(),at=epoch.current;inflight.current=controller;
    setBusy(true);
    try{const result=await api.kitchenExpo(tenant,station,after,controller.signal);
      if(controller.signal.aborted||at!==epoch.current||getActiveTenantId()!==tenant)return;
      if(result.stationId!==station||result.orders.some(o=>o.stationId!==station||!o.receiptId||!o.orderId||!o.drawerId))throw Error('Wrong expo station');
      setPage(prior=>({orders:after?[...(prior?.orders??[]),...result.orders]:result.orders,nextCursor:result.nextCursor}));setProblem('');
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
  function changeStation(next:string){older.current=false;++epoch.current;inflight.current?.abort();inflight.current=null;setPage(null);setReview(null);setObserved(false);setProblem('');setNotice('');setBusy(false);setStation(next);}
  const selected=page?.orders.find(o=>o.orderId===review?.orderId&&o.drawerId===review?.drawerId&&o.basis===review?.basis&&o.status==='ready-to-assemble');
  async function assemble(){
    if(!selected||!review||!observed||write.current||inflight.current||offline||!navigator.onLine||getActiveTenantId()!==tenant)return;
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
  return <details onToggle={e=>{setOpen(e.currentTarget.open);if(!e.currentTarget.open){++epoch.current;inflight.current?.abort();inflight.current=null;setPage(null);setReview(null);setObserved(false);setBusy(false);older.current=false;}}}>
    <summary>Manager expo — assemble orders across lanes</summary>
    {open&&<section aria-label="Manager expo" style={card}>
      <p>Review all routed lanes together for one paid ticket within the last 24 hours. Record physical assembly only after checking every Ready lane and any counter-only items. This does not mark pickup as collected, move cash, or certify allergen safety.</p>
      <label>Expo station<select style={input} value={station} disabled={busy} onChange={e=>changeStation(e.currentTarget.value)}>
        <option value="">Choose a station</option>{stations.map(s=><option value={s.stationId} key={s.stationId}>{s.label}</option>)}
      </select></label>
      {station&&<button type="button" style={button} disabled={busy||offline} onClick={()=>{older.current=false;void load();}}>Refresh expo orders</button>}
      {offline&&<p role="alert">Offline. Previous lane status is hidden until the station is freshly verified.</p>}
      {problem&&<p role="alert">{problem}</p>}{notice&&<p role="status">{notice}</p>}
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
          {!!o.counterItems.length&&<section aria-label="Counter-only items"><strong>Counter-only items — check separately</strong><ul style={{paddingInlineStart:20}}>{o.counterItems.map(moneylessLine)}</ul></section>}
          {o.status==='assembled'&&o.previous&&<p>Assembly recorded {new Date(o.previous.assembledAt).toLocaleString()} · Ref {o.previous.id.slice(-6).toUpperCase()}</p>}
          {o.status==='ready-to-assemble'&&o.basis&&<button type="button" style={button} disabled={busy||offline} onClick={()=>{setReview({orderId:o.orderId,drawerId:o.drawerId,basis:o.basis!});setObserved(false);}}>Review exact assembly</button>}
          {review?.orderId===o.orderId&&review.drawerId===o.drawerId&&<div style={card}>
            {selected?<><label><input type="checkbox" checked={observed} onChange={e=>setObserved(e.target.checked)}/> I physically checked the displayed items, modifiers, allergy notes and all lane/counter items.</label>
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
