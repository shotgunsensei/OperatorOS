'use client';

import {useEffect,useState} from 'react';
import {foodRegisterApi as api} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {PickupMenuPreview} from '@/lib/food-pickup-menu-board';

const usd=(value:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100);
const utc=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:'clamp(10px, 3vw, 18px)'} as const;

export default function FoodTruckPickupMenuPreview({tenant,stop,station}:{tenant:string;stop:string;station:string}){
  const [open,setOpen]=useState(false);
  const [error,setError]=useState(false);
  const [offline,setOffline]=useState(false);
  const [view,setView]=useState<PickupMenuPreview|null>(null);
  useEffect(()=>{
    if(!open)return;
    let active:AbortController|undefined;
    let next:ReturnType<typeof setTimeout>|undefined, expiry:ReturnType<typeof setTimeout>|undefined;

    function stopRefresh(){
      active?.abort();
      active=undefined;
      clearTimeout(next);clearTimeout(expiry);
    }
    async function refresh(){
      if(!navigator.onLine){connectionChanged();return;}
      const request=new AbortController();
      active=request;
      try{
        const result=await api.pickupMenuPreview(tenant,stop,station,request.signal);
        if(request.signal.aborted||!navigator.onLine)return;
        setView(result);setError(false);clearTimeout(expiry);
        // No subsequent response means the current menu must stop looking live.
        expiry=setTimeout(()=>{setView(null);setError(true);},8000);
      }catch{
        if(!request.signal.aborted){setView(null);setError(true);}
      }finally{if(!request.signal.aborted)next=setTimeout(()=>void refresh(),3500);}
    }
    function connectionChanged(){
      stopRefresh();
      setView(null);setError(false);setOffline(!navigator.onLine);
      if(navigator.onLine)void refresh();
    }

    window.addEventListener('offline',connectionChanged);
    window.addEventListener('online',connectionChanged);
    connectionChanged();
    return()=>{
      window.removeEventListener('offline',connectionChanged);
      window.removeEventListener('online',connectionChanged);
      stopRefresh();
    };
  },[open,tenant,stop,station]);
  return <section aria-label="Private pickup menu preview" style={panel}>
    <button type="button" aria-expanded={open} style={{...buttonStyles.secondary,minHeight:46}} onClick={()=>{
      setView(null);setError(false);setOpen(value=>!value);
    }}>{open?'Close private pickup menu preview':'Preview pickup menu for staff'}</button>
    {open&&<>
      <p>Private preview only. It cannot place orders, reserve pickup, or take payment.</p>
      {offline?<p role="status">Offline. Reconnect to verify the staff menu.</p>:
        error?<p role="status">Preview unavailable. Current menu and availability are withheld.</p>:
        !view?<p role="status">Checking the current reviewed stop menu…</p>:
        view.status==='unavailable'?<p role="status">No current preview: the reviewed stop or menu is no longer confirmed.</p>:<>
          <h5>{view.stopLabel} · {view.menuLabel}</h5>
          <p>{utc(view.start)} to {utc(view.end)}</p>
          <p>Base prices only. Selected add-ons and applicable tax are not included.</p>
          {view.status==='upcoming'&&<p>Upcoming menu. Availability is not known in advance.</p>}
          <ul>{view.items.map((item,index)=><li key={index}>
            <strong>{item.label}</strong>
            {item.soldOut===true&&<p>Marked sold out</p>}
            {item.soldOut===false&&<p>Not marked sold out (stock not guaranteed)</p>}
            <ul>{item.variants.map((variant,i)=><li key={i}>{variant.label} · {usd(variant.baseCents)}</li>)}</ul>
          </li>)}</ul>
        </>}
    </>}
  </section>;
}
