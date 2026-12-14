'use client';

import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,type FoodSafeDrop,type FoodSafeDropInput} from '@/lib/auth';
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
type Selection=Pick<FoodSafeDrop,'id'|'amountCents'|'movedAt'>;
async function readSelected(tenant:string,station:string,drawer:string,selected:Selection,signal?:AbortSignal){
  const next=await api.exactSafeDrop(tenant,station,drawer,selected.id,signal),one=next.drops[0];
  if(next.drops.length!==1||next.nextCursor!==null||one.id!==selected.id||one.amountCents!==selected.amountCents||one.movedAt!==selected.movedAt)
    throw new Error('This safe drop no longer matches the cash movement audit. Reload the audit.');
  return next;
}
export default function FoodTruckSafeDrops({tenant,station,drawer,selected,onReturn}:{
  tenant:string;station:string;drawer:string;selected?:Selection;onReturn?:()=>void;
}){
  const [page,setPage]=useState<{drops:FoodSafeDrop[];nextCursor:string|null}|null>(null);
  const selectedHeading=useRef<HTMLHeadingElement>(null);
  const [pending,setPending]=useState<{movement:string;id:string;input:FoodSafeDropInput}|null>(null);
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
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e instanceof Error?e.message:'The drop could not be verified.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=(after?:string)=>run(async()=>{
    if(!after)setPage(null);
    const next=selected?await readSelected(tenant,station,drawer,selected):await api.safeDrops(tenant,station,drawer,after);
    setPage(prev=>({...next,drops:after?[...(prev?.drops??[]),...next.drops]:next.drops}));
  });
  const send=(entry:NonNullable<typeof pending>)=>run(async()=>{
    setPending(entry);
    try{
      const evidence=await api.acceptSafeDrop(tenant,station,drawer,entry.movement,entry.id,entry.input);
      setPage(prev=>prev?{...prev,drops:prev.drops.map(row=>row.id===entry.movement?{...row,evidence,canAccept:false}:row)}:null);
      setPending(null);
    }catch(e){
      if(e&&typeof e==='object'&&'code' in e&&['DROP_NOT_FOUND','DROP_INDEPENDENT_REQUIRED','DROP_BASIS_CHANGED','DROP_CONFLICT','REGISTER_MANAGER_REQUIRED'].includes(String(e.code)))setPending(null);
      throw e;
    }
  });
  return <details open={selected?true:undefined}><summary>{selected?'Selected handoff':'Safe-drop handoff'}</summary>
    <section aria-label={selected?'Selected safe-drop handoff':'Safe-drop handoff'} style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
      {selected&&<><h5 tabIndex={-1} ref={selectedHeading}>Selected safe drop</h5>
        <div><button type="button" disabled={!!pending} onClick={onReturn}>Back to cash movements</button></div></>}
      <p>Only acknowledge a drop received outside this app. This does not move cash, change the till, or confirm a bank deposit.</p>
      {selected&&busy&&!page&&<p role="status">Verifying the selected drop…</p>}
      {error&&<p role="alert">{error}</p>}
      <button type="button" disabled={busy||!!pending} onClick={()=>void load()}>{selected?'Reload selected safe drop':'Load recorded safe drops'}</button>
      {pending&&<button type="button" disabled={busy} onClick={()=>void send(pending)}>Retry same handoff receipt</button>}
      {page?.drops.length===0&&<p>No safe drops on this drawer.</p>}
      {page?.drops.map(drop=><article key={drop.id}>
        <p>Recorded drop {money(drop.amountCents)} · {new Date(drop.movedAt).toLocaleString()}</p>
        {drop.evidence?<p>Independent receipt recorded: {drop.evidence.sourceRef}</p>:<p>Awaiting independent manager receipt.</p>}
        {drop.canAccept&&<form aria-label={'Receive safe drop '+money(drop.amountCents)} style={{display:'grid',gap:8}} onSubmit={event=>{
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
