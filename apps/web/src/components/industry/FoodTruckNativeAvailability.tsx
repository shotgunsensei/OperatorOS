'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterNativeAvailability,type FoodRegisterReviewedStop,type FoodRegisterItem,type FoodPickupWindowOccupancy} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const same=(a:FoodRegisterReviewedStop,b:FoodRegisterReviewedStop)=>a.stopId===b.stopId&&a.planRevision===b.planRevision&&a.menuId===b.menuId&&a.windowStart===b.windowStart&&a.windowEnd===b.windowEnd;
const integer=(v:number)=>Number.isInteger(v)&&v>=0&&v<=10000;
export default function FoodTruckNativeAvailability({tenant,station,stop,menu,cart,disabled,onChoose}:{
 tenant:string;station:string;stop:FoodRegisterReviewedStop;menu:FoodRegisterItem[];cart:{itemId:string;quantity:number}[];
 disabled:boolean;onChoose?:(windows:FoodPickupWindowOccupancy[],slot:string)=>void}){
 const [value,setValue]=useState<FoodRegisterNativeAvailability|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const ctl=useRef<AbortController|null>(null),timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 function clear(){ctl.current?.abort();ctl.current=null;if(timer.current)clearTimeout(timer.current);timer.current=null;setValue(null);setBusy(false);}
 useEffect(()=>{const lost=()=>clear(),hidden=()=>{if(document.hidden)clear();};window.addEventListener('offline',lost);document.addEventListener('visibilitychange',hidden);
  return()=>{ctl.current?.abort();if(timer.current)clearTimeout(timer.current);window.removeEventListener('offline',lost);document.removeEventListener('visibilitychange',hidden);};},[]);
 const current=()=>getActiveTenantId()===tenant&&navigator.onLine&&!document.hidden;
 async function check(){
  if(disabled||busy||ctl.current||!current())return;
  clear();const c=new AbortController();ctl.current=c;setBusy(true);setError('');
  try{const v=await api.nativeAvailability(tenant,station,c.signal);
    if(c.signal.aborted||ctl.current!==c||!current()||v.stationId!==station||!v.stop||!same(v.stop,stop)||
      !Number.isFinite(Date.parse(v.snapshotAt))||
      (v.caps!==null&&(!Array.isArray(v.caps)||v.caps.length>100||new Set(v.caps.map(x=>x.itemId)).size!==v.caps.length||
      v.caps.some(x=>!menu.some(i=>i.id===x.itemId)||![x.allowance,x.used,x.remaining].every(integer)||x.allowance-x.used!==x.remaining)))||
      (v.windows!==null&&(!Array.isArray(v.windows)||v.windows.length>100||new Set(v.windows.map(x=>x.start)).size!==v.windows.length||
      v.windows.some(x=>![x.limit,x.remaining].every(integer)||!Number.isInteger(x.used)||x.used<0||x.remaining!==Math.max(0,x.limit-x.used)||
      typeof x.future!=='boolean'||!/^\d{2}:\d{2}$/.test(x.start)||!/^\d{2}:\d{2}$/.test(x.end)||
      !Number.isFinite(Date.parse(x.windowStart))||!Number.isFinite(Date.parse(x.windowEnd))||x.windowStart>=x.windowEnd))))throw Error();
    setValue(v);timer.current=setTimeout(()=>{setValue(null);setError('Snapshot expired. Check again before relying on it.');timer.current=null;},15_000);
  }catch{if(!c.signal.aborted&&ctl.current===c)setError('Could not confirm this exact stop. Refresh the reviewed stop or try again.');}
  finally{if(ctl.current===c){ctl.current=null;setBusy(false);}}
 }
 return <details style={{...cardStyle,padding:10,minWidth:0}}><summary>Check remaining native stock and pickup windows</summary>
  <p>No reservation is made here. Only the atomic native hold confirms the remaining quantities and window.</p>
  <button type="button" style={button} disabled={busy||disabled} onClick={()=>void check()}>Check current stop availability</button>
  {error&&<p role="status">{error}</p>}
  {value&&<div style={{display:'grid',gap:8,minWidth:0}}>
    <small>Checked {new Date(value.snapshotAt).toLocaleTimeString()} · expires after 15 seconds</small>
    {value.caps===null?<p>Native item allowance is unconfirmed; do not infer stock.</p>:value.caps.length===0?<p>No active native cap is recorded. This does not establish inventory.</p>:
    <section aria-label="Native stock allowance snapshot">{value.caps.map(x=>{const draft=cart.filter(r=>r.itemId===x.itemId).reduce((n,r)=>n+r.quantity,0);
      return <article key={x.itemId}><strong>{menu.find(i=>i.id===x.itemId)?.name} · {x.remaining} left under native cap</strong>
      {draft>x.remaining&&<p role="status">Draft requests {draft}; reduce the quantity or recheck stock before holding.</p>}</article>;})}</section>}
    {value.windows===null?<p>Pickup window availability is unconfirmed.</p>:
    <section aria-label="Native pickup window snapshot">{value.windows.map(w=><div key={w.start} style={{display:'flex',gap:6,flexWrap:'wrap',alignItems:'center'}}>
      <span>{w.start}–{w.end} · {!w.future?'Ended':w.remaining===0?'Full':w.remaining+' pickup spaces left'}</span>
      {onChoose&&w.future&&w.remaining>0&&<button type="button" style={button} disabled={disabled} onClick={()=>{if(current()&&value.windows)onChoose(value.windows,w.start);}}>Use {w.start}</button>}
    </div>)}</section>}
  </div>}
 </details>;
}
