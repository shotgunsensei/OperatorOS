'use client';

import {useRef,useState} from 'react';
import {foodRegisterApi as api,type FoodSafeDrop,type FoodSafeDropInput} from '@/lib/auth';
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
export default function FoodTruckSafeDrops({tenant,station,drawer}:{tenant:string;station:string;drawer:string}){
  const [page,setPage]=useState<{drops:FoodSafeDrop[];nextCursor:string|null}|null>(null);
  const [pending,setPending]=useState<{movement:string;id:string;input:FoodSafeDropInput}|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const run=async(task:()=>Promise<void>)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e instanceof Error?e.message:'The drop could not be verified.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=(after?:string)=>run(async()=>{
    const next=await api.safeDrops(tenant,station,drawer,after);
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
  return <details><summary>Safe-drop handoff</summary>
    <section aria-label="Safe-drop handoff" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
      <p>Only acknowledge a drop received outside this app. This does not move cash, change the till, or confirm a bank deposit.</p>
      {error&&<p role="alert">{error}</p>}
      <button type="button" disabled={busy||!!pending} onClick={()=>void load()}>Load recorded safe drops</button>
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
