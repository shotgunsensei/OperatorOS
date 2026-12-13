'use client';

import { useEffect, useRef, useState } from 'react';
import { foodRegisterApi as api, type FoodRegisterAvailabilityCommand, type FoodRegisterMenu } from '@/lib/auth';
import { buttonStyles } from '@/lib/design-tokens';

const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
type Pending={itemId:string;command:FoodRegisterAvailabilityCommand};
const code=(e:unknown)=>e&&typeof e==='object'&&'code' in e?e.code:null;

export default function FoodTruckAvailability({tenant,station,epoch,updated}:{
  tenant:string;station:string;epoch:number;updated:()=>void;
}) {
  const [expanded,setExpanded]=useState(false);
  const [menu,setMenu]=useState<FoodRegisterMenu|null>(null);
  const [reload,setReload]=useState(0);
  const [pending,setPending]=useState<Pending|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const lock=useRef(false);

  useEffect(()=>{
    if(!expanded)return;
    const controller=new AbortController();
    api.menu(tenant,station,controller.signal).then(value=>{
      if(!controller.signal.aborted)setMenu(value);
    }).catch(e=>{
      if(controller.signal.aborted)return;
      setMenu(null);
      setError(code(e)==='REGISTER_MENU_NOT_FOUND'?'Publish a menu before changing availability.':'Could not load the active menu.');
    }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[expanded,tenant,station,epoch,reload]);

  const refresh=()=>{setLoading(true);setReload(value=>value+1);};
  async function change(next:Pending) {
    if(lock.current)return;
    lock.current=true;setPending(next);setBusy(true);setError('');setNotice('');
    try {
      await api.setAvailability(tenant,station,next.itemId,next.command);
      setPending(null);
      setNotice(next.command.countedUnits!==undefined?'Physical count recorded. Checkout limits did not change.':
        next.command.soldOut?'Marked sold out for new tickets.':'Restocked for new tickets.');
      refresh();updated();
    } catch(e) {
      if (['REGISTER_AVAILABILITY_CHANGED','REGISTER_AVAILABILITY_MENU_CHANGED','REGISTER_AVAILABILITY_NOT_FOUND',
        'REGISTER_AVAILABILITY_COMMAND_CONFLICT','REGISTER_MANAGER_REQUIRED'].includes(String(code(e)))) {
        setPending(null);setError('Availability changed or you no longer have access. Check the refreshed menu before trying again.');
        refresh();updated();
      } else setError('The result is unconfirmed. Retry the same change.');
    } finally {lock.current=false;setBusy(false);}
  }

  const statuses=new Map(menu?.availability.map(item=>[item.itemId,item]));
  return <details onToggle={event=>{
    const open=event.currentTarget.open;
    setExpanded(open);
    if(open)setLoading(true);
  }}>
    <summary>Item availability</summary>
    {expanded&&<section aria-label="Item availability" style={{display:'grid',gap:8,minWidth:0}}>
      <p style={{margin:0}}>Sold-out items cannot be added to new tickets at this register. Held tickets and their prices stay unchanged. Physical counts are observations, not remaining quantities or checkout limits.</p>
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert">{error}</p>}
      {loading&&<p role="status">Loading availability…</p>}
      <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        <button type="button" style={button} disabled={busy||loading||!!pending} onClick={()=>{setError('');refresh();}}>Refresh availability</button>
        {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void change(pending)}>Retry availability change</button>}
      </div>
      {!loading&&menu?.definition.items.map(item=>{
        const current=statuses.get(item.id);
        const soldOut=current?.soldOut??false;
        return <div key={item.id} style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:8}}>
          <span>{item.name} · {soldOut?'Sold out':'Not marked sold out'}</span>
          <span>{current?.countedUnits!==undefined&&current.countedAt?
            `Counted ${current.countedUnits} at ${new Date(current.countedAt).toLocaleString()}`:'No current physical count'}</span>
          <form style={{display:'flex',flexWrap:'wrap',gap:8,alignItems:'end'}} onSubmit={event=>{
            event.preventDefault();
            const value=String(new FormData(event.currentTarget).get('units')??'');
            if(!/^\d{1,5}$/.test(value)||Number(value)>10000)return;
            void change({itemId:item.id,command:{expectedMenuId:menu.id,revision:current?.revision??0,
              soldOut,countedUnits:Number(value),commandId:crypto.randomUUID()}});
          }}>
            <label>Counted units for {item.name}<input name="units" type="number" inputMode="numeric" required min={0} max={10000} step={1}/></label>
            <button type="submit" style={button} disabled={busy||!!pending}>Record count for {item.name}</button>
          </form>
          <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void change({
            itemId:item.id,command:{expectedMenuId:menu.id,revision:current?.revision??0,soldOut:!soldOut,commandId:crypto.randomUUID()},
          })}>{soldOut?'Restock ':'Mark sold out: '}{item.name}</button>
        </div>;
      })}
    </section>}
  </details>;
}
