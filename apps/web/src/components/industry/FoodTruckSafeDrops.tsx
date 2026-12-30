'use client';

import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodSafeDrop,type FoodSafeDropInput,type FoodSafeDropHandoffSummary} from '@/lib/auth';
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
type Selection=Pick<FoodSafeDrop,'id'|'amountCents'|'movedAt'>;
type Draft={movement:string;id:string;input:FoodSafeDropInput};
type Pending=Draft&{actorId:string};
const uuid=/^[a-f0-9-]{36}$/i;
const validPending=(m:Pending):boolean=>!!m&&typeof m.actorId==='string'&&m.actorId.length>0&&uuid.test(m.movement)&&uuid.test(m.id)&&!!m.input&&m.input.independentlyReceived===true&&/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(m.input.sourceRef)&&Number.isSafeInteger(m.input.amountCents)&&m.input.amountCents>0&&Number.isFinite(Date.parse(m.input.movedAt))&&new Date(m.input.movedAt).toISOString()===m.input.movedAt;
type Receipt=NonNullable<FoodSafeDrop['evidence']>;
const validReceipt=(value:Receipt|null|undefined):value is Receipt=>!!value&&
  typeof value.sourceRef==='string'&&/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(value.sourceRef)&&
  typeof value.acceptedAt==='string'&&Number.isFinite(Date.parse(value.acceptedAt))&&
  new Date(value.acceptedAt).toISOString()===value.acceptedAt;

async function readSelected(tenant:string,station:string,drawer:string,selected:Selection,signal?:AbortSignal){
  const next=await api.exactSafeDrop(tenant,station,drawer,selected.id,signal),one=next.drops[0];
  if(next.drops.length!==1||next.nextCursor!==null||one.id!==selected.id||one.amountCents!==selected.amountCents||one.movedAt!==selected.movedAt)
    throw new Error('This safe drop no longer matches the cash movement audit. Reload the audit.');
  return next;
}
function DrawerHandoffSummary({tenant,station,drawer,sealedAt}:{tenant:string;station:string;drawer:string;sealedAt:string}){
  const [summary,setSummary]=useState<FoodSafeDropHandoffSummary|null>(null);
  const [error,setError]=useState(false);
  const [loading,setLoading]=useState(false);
  const pendingRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>{pendingRequest.current?.abort();},[]);
  async function checkHandoffs(){
    if(pendingRequest.current)return;
    const control=new AbortController();
    pendingRequest.current=control;
    setSummary(null);setError(false);setLoading(true);
    try{
      const next=await api.safeDropHandoffSummary(tenant,station,drawer,control.signal);
      if(control.signal.aborted)return;
      if(!next||next.drawerId!==drawer||next.sealedAt!==sealedAt||
        ![next.recordedDrops,next.receivedDrops,next.waitingDrops,next.recordedCents,next.receivedCents,next.waitingCents]
          .every(n=>Number.isSafeInteger(n)&&n>=0)||
        next.recordedDrops>10000||next.receivedDrops+next.waitingDrops!==next.recordedDrops||
        next.receivedCents+next.waitingCents!==next.recordedCents||
        (next.receivedDrops===0)!==(next.receivedCents===0)||(next.waitingDrops===0)!==(next.waitingCents===0))
        throw new Error('The summary does not match this sealed drawer.');
      setSummary(next);
    }catch{if(!control.signal.aborted)setError(true);}
    finally{
      if(pendingRequest.current===control)pendingRequest.current=null;
      if(!control.signal.aborted)setLoading(false);
    }
  }
  return <section aria-label="Drawer handoff totals" style={{display:'grid',gap:6}}>
    <button type="button" disabled={loading} onClick={()=>void checkHandoffs()}>Check handoff totals</button>
    {loading&&<p role="status">Checking all safe drops on this drawer…</p>}
    {error&&<p role="alert">Couldn’t verify the complete handoff. Check the totals again.</p>}
    {summary&&<dl aria-label="Verified safe-drop amounts" style={{overflowWrap:'anywhere'}}>
      <dt>Recorded safe drops</dt><dd>{summary.recordedDrops} · {money(summary.recordedCents)}</dd>
      <dt>Independently received</dt><dd>{summary.receivedDrops} · {money(summary.receivedCents)}</dd>
      <dt>Still awaiting a receipt</dt><dd>{summary.waitingDrops} · {money(summary.waitingCents)}</dd>
    </dl>}
    <p>Totals are as last checked. They don’t confirm a bank deposit or change the drawer balance.</p>
  </section>;
}
export default function FoodTruckSafeDrops({tenant,station,drawer,selected,onReturn,summarySealedAt,summaryRevision,onReceiptAttempt}:{
  tenant:string;station:string;drawer:string;selected?:Selection;onReturn?:()=>void;
  summarySealedAt?:string;summaryRevision?:number;onReceiptAttempt?:()=>void;
}){
  const [page,setPage]=useState<{drops:FoodSafeDrop[];nextCursor:string|null}|null>(null);
  const selectedHeading=useRef<HTMLHeadingElement>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [storageBlocked,setStorageBlocked]=useState(false),[notice,setNotice]=useState('');
  const markerKey='food-safe-drop-receipt-v1:'+tenant+':'+station+':'+drawer;
  const readMarker=()=>{const raw=sessionStorage.getItem(markerKey);if(!raw)return null;const m=JSON.parse(raw) as Pending;if(!validPending(m))throw Error('Invalid saved safe-drop reference.');return m;};
  const sameMarker=(a:Pending,b:Pending)=>a.actorId===b.actorId&&a.id===b.id&&a.movement===b.movement&&a.input.amountCents===b.input.amountCents&&a.input.movedAt===b.input.movedAt&&a.input.sourceRef===b.input.sourceRef;
  const clearMarker=(m:Pending)=>{try{const current=readMarker();if(current&&!sameMarker(current,m))throw Error();sessionStorage.removeItem(markerKey);setPending(null);}catch{setStorageBlocked(true);}};
  useEffect(()=>{try{setPending(readMarker());}catch{setStorageBlocked(true);}},[markerKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [canRetry,setCanRetry]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  useEffect(()=>{
    if(!selected)return;
    const ctl=new AbortController();
    selectedHeading.current?.focus();
    setPage(null);setBusy(true);setError('');
    void readSelected(tenant,station,drawer,selected,ctl.signal).then(next=>{
      if(!ctl.signal.aborted)setPage(next);
    }).catch(e=>{if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'The selected drop could not be verified.');})
    .finally(()=>{if(!ctl.signal.aborted)setBusy(false);});
    return ()=>ctl.abort();
  },[tenant,station,drawer,selected]);
  const run=async(task:()=>Promise<void>)=>{
    if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;
    lock.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e instanceof Error?e.message:'The drop could not be verified.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=(after?:string)=>run(async()=>{
    if(!after)setPage(null);
    const next=selected?await readSelected(tenant,station,drawer,selected):await api.safeDrops(tenant,station,drawer,after);
    setPage(prev=>({...next,drops:after?[...(prev?.drops??[]),...next.drops]:next.drops}));
  });
  function replaceDrop(movement:string,replace:(current:FoodSafeDrop)=>FoodSafeDrop){
    setPage(previous=>previous?{...previous,drops:previous.drops.map(row=>row.id===movement?replace(row):row)}:null);
  }
  const applyMatched=(entry:Pending,evidence:Receipt)=>{
    replaceDrop(entry.movement,row=>({...row,evidence,canAccept:false}));
    clearMarker(entry);setNotice('Original independent handoff receipt confirmed: '+evidence.sourceRef+'.');
    if(!page&&(!selected||selected.id===entry.movement))setPage({drops:[{id:entry.movement,amountCents:entry.input.amountCents,movedAt:entry.input.movedAt,evidence,canAccept:false}],nextCursor:null});
  };
  const originalBasis=async(entry:Draft)=>{
    const original=await api.safeDropCommandReceipt(tenant,station,drawer,entry.movement,entry.id);
    if(getActiveTenantId()!==tenant||original.stationId!==station||original.drawerId!==drawer||original.movementId!==entry.movement||original.commandId!==entry.id||original.amountCents!==entry.input.amountCents||original.movedAt!==entry.input.movedAt)
      throw Error('This safe drop no longer matches the original command.');
    if(typeof original.actorId!=='string'||!original.actorId)throw Error('Original manager could not be confirmed.');
    return original;
  };
  const checkOriginal=async(entry:Pending)=>{
    const original=await originalBasis(entry);
    if(original.actorId!==entry.actorId)throw Error('This saved handoff belongs to another manager.');
    if(original.state==='matched'&&validReceipt(original.evidence)&&original.evidence.sourceRef===entry.input.sourceRef){applyMatched(entry,original.evidence);return true;}
    if(original.state==='absent'&&original.evidence===null)return false;
    throw Error('Could not verify the original independent handoff receipt.');
  };
  const send=(draft:Draft|Pending,retry=false)=>run(async()=>{
    let entry:Pending;
    if('actorId' in draft){entry=draft;}
    else{
      const fresh=await originalBasis(draft);
      if(fresh.state!=='absent'||fresh.evidence!==null)throw Error('The safe drop already has another receipt.');
      entry={...draft,actorId:fresh.actorId};
    }
    try{
      const existing=readMarker();
      if(storageBlocked||existing&&!sameMarker(existing,entry))throw Error('A saved handoff is already awaiting recovery.');
      sessionStorage.setItem(markerKey,JSON.stringify(entry));
    }catch(e){setStorageBlocked(true);throw e;}
    onReceiptAttempt?.();setPending(entry);setCanRetry(false);setNotice('');
    if(retry&&await checkOriginal(entry))return;
    const evidence=await api.acceptSafeDrop(tenant,station,drawer,entry.movement,entry.id,{...entry.input,expectedActorId:entry.actorId});
    if(getActiveTenantId()!==tenant||!validReceipt(evidence)||evidence.sourceRef!==entry.input.sourceRef)
      throw new Error('Could not verify the original receipt. Check the same safe drop before retrying.');
    applyMatched(entry,evidence);
  });
  const checkReceipt=(entry:Pending)=>run(async()=>{
    setCanRetry(false);
    if(await checkOriginal(entry))return;
    setCanRetry(true);
    throw new Error('No receipt is recorded for this exact manager command at the time checked. Retry the original handoff or check it again.');
  });
  return <details open={selected?true:undefined}><summary>{selected?'Selected handoff':'Safe-drop handoff'}</summary>
    <section aria-label={selected?'Selected safe-drop handoff':'Safe-drop handoff'} style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
      {selected&&<><h5 tabIndex={-1} ref={selectedHeading}>Selected safe drop</h5>
        <div><button type="button" disabled={!!pending} onClick={onReturn}>Back to cash movements</button></div></>}
      <p>Only acknowledge a drop received outside this app. This does not move cash, change the till, or confirm a bank deposit.</p>
      {selected&&busy&&!page&&<p role="status">Verifying the selected drop…</p>}
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      {storageBlocked&&<p role="status">Saved handoff storage is unavailable or another exact command is pending. Reload this drawer before recording another receipt.</p>}
      {!selected&&summarySealedAt&&<DrawerHandoffSummary key={tenant+':'+station+':'+drawer+':'+summarySealedAt+':'+(summaryRevision??0)}
        tenant={tenant} station={station} drawer={drawer} sealedAt={summarySealedAt}/>}
      <button type="button" disabled={busy||!!pending} onClick={()=>void load()}>{selected?'Reload selected safe drop':'Load recorded safe drops'}</button>
      {pending&&<button type="button" disabled={busy} onClick={()=>void checkReceipt(pending)}>Check original handoff receipt</button>}
      {pending&&canRetry&&<button type="button" disabled={busy} onClick={()=>void send(pending,true)}>Retry same handoff receipt</button>}
      {page?.drops.length===0&&<p>No safe drops on this drawer.</p>}
      {page?.drops.map(drop=><article key={drop.id}>
        <p>Recorded drop {money(drop.amountCents)} · {new Date(drop.movedAt).toLocaleString()}</p>
        {drop.evidence?<p>Independent receipt recorded: {drop.evidence.sourceRef}</p>:<p>Awaiting independent manager receipt.</p>}
        {drop.canAccept&&!pending&&!storageBlocked&&<form aria-label={'Receive safe drop '+money(drop.amountCents)} style={{display:'grid',gap:8}} onSubmit={event=>{
          event.preventDefault();const data=new FormData(event.currentTarget);
          const sourceRef=String(data.get('source')??'').trim().toUpperCase();
          if(!/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(sourceRef)||data.get('confirmed')!=='yes')return;
          void send({movement:drop.id,id:crypto.randomUUID(),input:{sourceRef,amountCents:drop.amountCents,
            movedAt:drop.movedAt,independentlyReceived:true}});
        }}>
          <label>Internal handoff reference <input name="source" required minLength={6} maxLength={40} autoComplete="off"/></label>
          <label><input type="checkbox" name="confirmed" value="yes" required/> I independently received the recorded amount.</label>
          <button type="submit" disabled={busy||!!pending}>Record independent receipt</button>
        </form>}
      </article>)}
      {page?.nextCursor&&<button type="button" disabled={busy||!!pending} onClick={()=>void load(page.nextCursor??undefined)}>More safe drops</button>}
    </section>
  </details>;
}
