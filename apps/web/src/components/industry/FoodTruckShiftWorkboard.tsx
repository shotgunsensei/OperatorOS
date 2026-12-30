'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterStation,type FoodKitchenLane} from '@/lib/auth';
import FoodTruckOfflineIncident from './FoodTruckOfflineIncident';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
type Board={stations:FoodRegisterStation[];lanes:FoodKitchenLane[];registerChecked:boolean;kitchenChecked:boolean;loadedAt:string};
export default function FoodTruckShiftWorkboard({tenant,canManage,onRegister,onKitchen}:{tenant:string;canManage:boolean;onRegister:(stationId:string,history:boolean)=>void;onKitchen:(lane:FoodKitchenLane)=>void}){
 const [data,setData]=useState<Board|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>{request.current?.abort();request.current=null;},[tenant]);
 async function load(){
  if(request.current||getActiveTenantId()!==tenant||!navigator.onLine)return;const c=new AbortController();request.current=c;setBusy(true);setData(null);setError('');
  const current=()=>!c.signal.aborted&&request.current===c&&getActiveTenantId()===tenant;
  async function registers(){const all:FoodRegisterStation[]=[],seen=new Set<string>();let after:string|undefined;
   do{const p=await api.stations(tenant,after,c.signal);all.push(...p.stations);after=p.nextCursor??undefined;
    if(after&&seen.has(after))throw Error();if(after)seen.add(after);}while(after);
   return all;
  }
  async function kitchen(){const all:FoodKitchenLane[]=[],seen=new Set<string>();let after:string|undefined;
   do{const p=await api.kitchenLanes(tenant,after,c.signal);all.push(...p.lanes);after=p.nextCursor??undefined;
    if(after&&seen.has(after))throw Error();if(after)seen.add(after);}while(after);
   return all;
  }
  try{const [r,k]=await Promise.allSettled([registers(),kitchen()]);if(!current())return;
   if(r.status==='rejected'&&k.status==='rejected'){setError('Could not verify your assigned register or prep lanes. Refresh before starting work.');return;}
   setData({stations:r.status==='fulfilled'?r.value:[],lanes:k.status==='fulfilled'?k.value:[],registerChecked:r.status==='fulfilled',kitchenChecked:k.status==='fulfilled',loadedAt:new Date().toISOString()});
  }finally{if(request.current===c){request.current=null;setBusy(false);}}
 }
 const spots=data?[...new Set([...data.stations.map(s=>s.id),...data.lanes.map(l=>l.stationId)])].map(id=>({id,station:data.stations.find(s=>s.id===id),lanes:data.lanes.filter(l=>l.stationId===id)})):[];
 return <details><summary>Shift workboard — register, kitchen and close</summary><section aria-label="Shift workboard" style={panel}>
   <h2 style={{margin:0}}>Shift workboard</h2><p style={{margin:0,color:semantic.textMuted}}>Open the exact assigned truck, paid prep lane or manager shift review. These are current native assignments; an open drawer does not mean all tickets are complete.</p>
   <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy} onClick={()=>void load()}>{data?'Refresh current work stations':'Load my work stations'}</button>
   {error&&<p role="alert">{error}</p>}
   {data&&<><small>Checked {new Date(data.loadedAt).toLocaleTimeString()} — open the selected desk for current order and prep status.</small>
    {!data.registerChecked&&<p role="alert">Register assignments could not be verified; register actions are withheld.</p>}{!data.kitchenChecked&&<p role="alert">Prep assignments could not be verified; kitchen actions are withheld.</p>}
    {spots.length===0&&<p>No authorized register or prep assignment was found.</p>}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,250px),1fr))',gap:10}}>
    {spots.map(s=><article key={s.id} style={panel}>
      <h3 style={{margin:0}}>{s.station?.label??s.lanes[0]?.label??'Assigned station'}</h3>
      {s.station&&<><strong>{s.station.activeDrawer?'Drawer open':'No open drawer'}</strong>
       <small>{s.station.assignedToYou?'You are the assigned cashier.':canManage?'Manager review only; assigned cashier takes payment.':'Read-only station access.'}</small>
       {(s.station.assignedToYou||canManage)&&<button type="button" style={button} onClick={()=>{if(getActiveTenantId()===tenant)onRegister(s.id,false);}}>{s.station.assignedToYou?(s.station.activeDrawer?'Resume exact register':'Open exact register'):'Open station manager desk'}</button>}
       {canManage&&<button type="button" style={button} onClick={()=>{if(getActiveTenantId()===tenant)onRegister(s.id,true);}}>Review this station’s closed shifts</button>}
       {canManage&&s.station.activeDrawer&&<FoodTruckOfflineIncident key={s.station.activeDrawer.id} tenant={tenant} station={s.id} drawer={s.station.activeDrawer.id}/>}
      </>}
      {s.lanes.length>0&&<><strong>Authorized paid-ticket prep lanes</strong>{s.lanes.map(l=><button key={l.lane} type="button" style={button} onClick={()=>{if(getActiveTenantId()===tenant)onKitchen(l);}}>Open {l.lane==='hot'?'hot':'cold'} prep for this truck</button>)}</>}
    </article>)}
    </div></>}
 </section></details>;
}
