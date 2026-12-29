'use client';

import { useEffect, useRef, useState } from 'react';
import { foodRegisterApi as api, getActiveTenantId, type FoodRegisterAvailabilityCommand, type FoodRegisterMenu } from '@/lib/auth';
import FoodTruckAvailabilityBatch from './FoodTruckAvailabilityBatch';
import type {FoodPrepAvailabilityHandoff} from './food-prep-availability-handoff';
import { buttonStyles } from '@/lib/design-tokens';

const searchText=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase();
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
type Pending={itemId:string;command:FoodRegisterAvailabilityCommand};
const code=(e:unknown)=>e&&typeof e==='object'&&'code' in e?e.code:null;
const countIssue='Could not verify this exact physical count. Check the saved count before entering another observation.';
function confirmsCount(menu:FoodRegisterMenu,{itemId,command}:Pending){
  if(!menu||menu.id!==command.expectedMenuId||command.countedUnits===undefined||!Array.isArray(menu.definition?.items)||
    menu.definition.items.filter(row=>row?.id===itemId).length!==1||!Array.isArray(menu.availability))return false;
  const matched=menu.availability.filter(row=>row?.itemId===itemId);
  const row=matched[0];
  return matched.length===1&&row.revision===command.revision+1&&row.soldOut===command.soldOut&&
    row.countedUnits===command.countedUnits&&typeof row.countedAt==='string'&&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(row.countedAt)&&
    Number.isFinite(Date.parse(row.countedAt))&&new Date(row.countedAt).toISOString().slice(0,19)===row.countedAt.slice(0,19);
}


export default function FoodTruckAvailability({tenant,station,epoch,updated,prepHandoff,onClearPrepHandoff}:{
  tenant:string;station:string;epoch:number;updated:()=>void;prepHandoff?:FoodPrepAvailabilityHandoff;onClearPrepHandoff?:()=>void;
}) {
  const [expanded,setExpanded]=useState(false);
  const detailsRef=useRef<HTMLDetailsElement>(null);
  const [view,setView]=useState<{key:string;menu?:FoodRegisterMenu;error?:string}>();
  const [reload,setReload]=useState(0);
  const [pending,setPending]=useState<Pending|null>(null);
  const [batchBlocked,setBatchBlocked]=useState(false);
  const [query,setQuery]=useState('');
  const [soldOnly,setSoldOnly]=useState(false);
  const search=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const lock=useRef(false);
  const readback=useRef<AbortController|null>(null);
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;readback.current?.abort();};},[]);

  const key=JSON.stringify([tenant,station,epoch,reload]);
  const currentView=view?.key===key?view:undefined;
  const loading=expanded&&!currentView;
  const menu=currentView?.menu;

  useEffect(()=>{
    if(!expanded)return;
    const controller=new AbortController();
    api.menu(tenant,station,controller.signal).then(value=>{
      if(!controller.signal.aborted)setView({key,menu:value});
    }).catch(e=>{
      if(controller.signal.aborted)return;
      setView({key,error:code(e)==='REGISTER_MENU_NOT_FOUND'?'Publish a menu before changing availability.':'Could not load the active menu.'});
    });
    return()=>controller.abort();
  },[expanded,tenant,station,key]);

  const refresh=()=>setReload(value=>value+1);
  useEffect(()=>{if(prepHandoff?.stationId!==station)return;if(detailsRef.current)detailsRef.current.open=true;setExpanded(true);setQuery('');setSoldOnly(false);setReload(n=>n+1);},[prepHandoff?.requestId,station]);
  const currentPrep=prepHandoff&&menu&&prepHandoff.stationId===station&&menu.id===prepHandoff.menuId&&prepHandoff.items.every(i=>menu.definition.items.some(m=>m.id===i.itemId&&m.name===i.name))?prepHandoff:undefined;

  async function checkCount(next:Pending,viewKey:string,direct=false){
    const ctl=new AbortController();readback.current=ctl;
    try{
      if(getActiveTenantId()!==tenant)throw new Error(countIssue);
      const current=await api.menu(tenant,station,ctl.signal);
      if(!mounted.current||ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenant||!confirmsCount(current,next))throw new Error(countIssue);
      setView({key:viewKey,menu:current});setPending(null);setError('');
      setNotice(direct?'Physical count recorded. Checkout limits did not change.':'Verified the retained physical count. Checkout limits did not change.');
      updated();
    }catch{
      if(mounted.current&&!ctl.signal.aborted)setError(countIssue);
    }finally{if(readback.current===ctl)readback.current=null;}
  }
  async function checkPendingCount(next:Pending){
    if(lock.current||getActiveTenantId()!==tenant)return;
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{await checkCount(next,key);}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  }
  async function change(next:Pending) {
    if(lock.current||batchBlocked||getActiveTenantId()!==tenant)return;
    lock.current=true;setPending(next);setBusy(true);setError('');setNotice('');
    const isCount=next.command.countedUnits!==undefined;
    try {
      const saved=await api.setAvailability(tenant,station,next.itemId,next.command);
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      const receiptMatches=saved?.itemId===next.itemId&&saved.soldOut===next.command.soldOut&&saved.revision===next.command.revision+1;
      if(isCount){await checkCount(next,key,receiptMatches);return;}
      if(!receiptMatches){
        setError('The result is unconfirmed. Retry the same change.');
        return;
      }
      setPending(null);
      setNotice(next.command.soldOut?'Marked sold out for new tickets.':'Restocked for new tickets.');
      refresh();updated();
    } catch(e) {
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      if (['REGISTER_AVAILABILITY_CHANGED','REGISTER_AVAILABILITY_MENU_CHANGED','REGISTER_AVAILABILITY_NOT_FOUND',
        'REGISTER_AVAILABILITY_COMMAND_CONFLICT','REGISTER_MANAGER_REQUIRED'].includes(String(code(e)))) {
        setPending(null);setError('Availability changed or you no longer have access. Check the refreshed menu before trying again.');
        refresh();updated();
      } else if(isCount)await checkCount(next,key);
      else setError('The result is unconfirmed. Retry the same change.');
    } finally {lock.current=false;if(mounted.current)setBusy(false);}
  }

  const statuses=new Map(menu?.availability.map(item=>[item.itemId,item]));
  const words=searchText(query).trim().split(/\s+/).filter(Boolean);
  const visible=menu?.definition.items.filter(item=>{
    if(soldOnly&&statuses.get(item.id)?.soldOut!==true)return false;
    const name=searchText(item.name);
    return words.every(word=>name.includes(word));
  })?.sort((a,b)=>Number(!!currentPrep?.items.some(i=>i.itemId===b.id))-Number(!!currentPrep?.items.some(i=>i.itemId===a.id)));

  return <details ref={detailsRef} id={'prep-availability-'+station} tabIndex={-1} onToggle={event=>{
    const open=event.currentTarget.open;
    setExpanded(open);
    if(open)refresh();
  }}>
    <summary>Item availability</summary>
    {expanded&&<section aria-label="Item availability" style={{display:'grid',gap:8,minWidth:0}}>
      <p style={{margin:0}}>Sold-out items cannot be added to new tickets at this register. Held tickets and their prices stay unchanged. Physical counts are observations, not remaining quantities or checkout limits.</p>
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert">{error}</p>}
      {currentView?.error&&<p role="alert">{currentView.error}</p>}
      {loading&&<p role="status">Loading availability…</p>}
      <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        <button type="button" style={button} disabled={busy||loading||!!pending||batchBlocked} onClick={()=>{setError('');refresh();}}>Refresh availability</button>
        {pending?.command.countedUnits!==undefined&&<button type="button" style={button} disabled={busy}
          onClick={()=>void checkPendingCount(pending)}>Check saved physical count</button>}
        {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void change(pending)}>Retry availability change</button>}
      </div>
      <div style={{display:'flex',alignItems:'end',flexWrap:'wrap',gap:8}}>
        <label style={{display:'grid',gap:4,minWidth:0}}>Find menu item
          <input ref={search} type="search" value={query} maxLength={100} autoComplete="off"
            style={{minWidth:0,minHeight:44}} onChange={event=>setQuery(event.target.value)}/>
        </label>
        {query&&<button type="button" style={button} onClick={()=>{setQuery('');search.current?.focus();}}>Clear menu item search</button>}
        <button type="button" style={button} aria-pressed={soldOnly} onClick={()=>setSoldOnly(value=>!value)}>Show sold-out items only</button>
      </div>
      {prepHandoff&&<article style={{display:'grid',gap:8,padding:12,border:'1px solid #ba8840',borderRadius:8}}>
        <strong>Review recorded prep shortfall</strong>
        {!currentPrep?<p>{loading?'Checking the exact active menu…':'The original planned menu or items changed. Review a new prep plan before using these candidates.'}</p>:<><p>Recorded snapshot {new Date(currentPrep.observedAt).toLocaleString()}. A shortfall in this planned quantity is not proof of no sellable portions. Check every size and option physically before changing an item-level status.</p>{currentPrep.items.map(i=><p key={i.itemId} style={{margin:0}}>{i.name} · {statuses.get(i.itemId)?.soldOut?'Already sold out':'Available for new tickets at last read'} · Review {i.ingredients.join(', ')}</p>)}</>}
        <button type="button" style={button} disabled={busy||!!pending||batchBlocked} onClick={onClearPrepHandoff}>Clear prep shortage review</button>
      </article>}
      <FoodTruckAvailabilityBatch prepHandoff={currentPrep} tenant={tenant} station={station} menu={menu} disabled={busy||!!pending||loading} onBusy={setBatchBlocked} refresh={()=>{refresh();updated();}}/>
      {visible?.length===0&&<p role="status">{soldOnly?(words.length?'No sold-out items match this search.':'No items are currently marked sold out.'):
        (words.length?'No menu items match this search.':'This menu has no items.')}</p>}
      {menu&&visible?.map(item=>{
        const current=statuses.get(item.id);
        const soldOut=current?.soldOut??false;
        return <div key={menu.id+':'+item.id} style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:8}}>
          <span>{item.name} · {soldOut?'Sold out':'Not marked sold out'}</span>
          <span>{pending?.itemId===item.id&&pending.command.countedUnits!==undefined?'Latest physical count not yet verified':
            current?.countedUnits!==undefined&&current.countedAt?
              `Counted ${current.countedUnits} at ${new Date(current.countedAt).toLocaleString()}`:'No current physical count'}</span>
          <form style={{display:'flex',flexWrap:'wrap',gap:8,alignItems:'end'}} onSubmit={event=>{
            event.preventDefault();
            const value=String(new FormData(event.currentTarget).get('units')??'');
            if(!/^\d{1,5}$/.test(value)||Number(value)>10000)return;
            void change({itemId:item.id,command:{expectedMenuId:menu.id,revision:current?.revision??0,
              soldOut,countedUnits:Number(value),commandId:crypto.randomUUID()}});
          }}>
            <label>Counted units for {item.name}<input name="units" type="number" inputMode="numeric" required min={0} max={10000} step={1}/></label>
            <button type="submit" style={button} disabled={busy||!!pending||batchBlocked}>Record count for {item.name}</button>
          </form>
          <button type="button" style={button} disabled={busy||!!pending||batchBlocked} onClick={()=>void change({
            itemId:item.id,command:{expectedMenuId:menu.id,revision:current?.revision??0,soldOut:!soldOut,commandId:crypto.randomUUID()},
          })}>{soldOut?'Restock ':'Mark sold out: '}{item.name}</button>
        </div>;
      })}
    </section>}
  </details>;
}
