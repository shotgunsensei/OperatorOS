'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import ChurchResourceTurnover from './ChurchResourceTurnover';

const path='/api/modules/church-ops/industry-operations/resource-turnover/my-current';
type Entry={reservationId:string;reservationVersion:number;resourceId:string;resourceVersion:number;status:'assigned'|'checked-out'|'reset-reported';setupAt:number;canCheckout:boolean;canReset:boolean};
type Queue={tenantId:string;manager:boolean;unavailableCount:number;current:Entry[]};
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
const version=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0;
function valid(q:Queue,tenant:string,manager:boolean){
 return q?.tenantId===tenant&&q.manager===manager&&Number.isInteger(q.unavailableCount)&&q.unavailableCount>=0&&
  Array.isArray(q.current)&&q.current.length+q.unavailableCount<=100&&new Set(q.current.map(x=>x.reservationId)).size===q.current.length&&
  q.current.every(x=>id(x.reservationId)&&id(x.resourceId)&&version(x.resourceVersion)&&version(x.reservationVersion)&&
   ['assigned','checked-out','reset-reported'].includes(x.status)&&Number.isFinite(x.setupAt)&&typeof x.canCheckout==='boolean'&&typeof x.canReset==='boolean');
}
const btn={minHeight:44,width:'100%',whiteSpace:'normal' as const};
export default function ChurchResourceWorkday({tenantId,records,canManage,disabled,reload}:{
 tenantId:string;records:readonly IndustryRecord[];canManage:boolean;disabled:boolean;reload:()=>void;
}){
 const {user,captureIdentity}=useAuth();
 const [queue,setQueue]=useState<Queue|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const running=useRef<AbortController|null>(null);
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setQueue(null);setSelected('');setBusy(false);setNote('');};
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  clear();
  return()=>{running.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[tenantId,user,canManage]);
 async function load(){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user);running.current=c;
  const current=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  setQueue(null);setSelected('');setBusy(true);setNote('');
  try{
   const r=await fetch(path,{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId},signal:c.signal});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error();
   const q=await r.json() as Queue;
   if(!current()||!valid(q,tenantId,canManage))throw Error();
   setQueue(q);
  }catch{if(current())setNote('Could not verify your currently assigned room or equipment work. Refresh and try again.');}
  finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 if(!user)return null;
 const exact=(e:Entry)=>{
  const reservation=records.find(r=>r.tenantId===tenantId&&r.id===e.reservationId&&r.version===e.reservationVersion&&r.kind==='resource_reservation'&&r.status==='approved'&&r.data.resourceId===e.resourceId);
  const resource=records.find(r=>r.tenantId===tenantId&&r.id===e.resourceId&&r.version===e.resourceVersion&&r.kind==='church_resource'&&r.status==='active');
  return reservation&&resource?{reservation,resource}:null;
 };
 return <section aria-label="My assigned resource work" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',border:'1px solid currentColor',borderRadius:8,padding:12}}>
  <h4>My assigned room and equipment work</h4>
  <p>Find your own currently assigned setup and return duties across the resource schedule, not every booking. Open a duty to verify its exact current evidence and record an observed action. Nothing is completed automatically.</p>
  <button type="button" style={btn} disabled={disabled||busy} onClick={()=>void load()}>Load my assigned resource duties</button>
  {note&&<p role="status">{note}</p>}
  {queue&&<><p>{queue.current.length} current duties. {queue.unavailableCount>0?queue.unavailableCount+' previous assignments are no longer current; ask the coordinator to review them.':''}</p>
   {queue.current.map(e=>{
    const pair=exact(e);
    return <article key={e.reservationId} aria-label={pair?.reservation.title??'Changed assigned booking'} style={{display:'grid',gap:6,border:'1px solid currentColor',borderRadius:8,padding:8}}>
     {!pair?<><p>Workspace source changed or is not loaded. Refresh the existing resource schedule.</p><button type="button" style={btn} onClick={()=>{setQueue(null);setSelected('');reload();}}>Refresh resource records</button></>:<>
      <strong>{pair.reservation.title} - {pair.resource.title}</strong>
      <span>{String(pair.reservation.data.date)} {String(pair.reservation.data.setupStart)} through {String(pair.reservation.data.resetDate||pair.reservation.data.date)} {String(pair.reservation.data.resetEnd)} ({String(pair.resource.data.campusTimeZone)})</span>
      <span>{e.canCheckout?'Setup/checkout available at last review':e.canReset?'Observed return ready to report':e.status==='reset-reported'?'Awaiting independent manager review':'Assigned; exact checkout timing must be verified'}</span>
      <button type="button" style={btn} disabled={disabled||busy} onClick={()=>setSelected(selected===e.reservationId?'':e.reservationId)}>{selected===e.reservationId?'Close this resource duty':'Open my exact resource duty'}</button>
      {selected===e.reservationId&&<ChurchResourceTurnover key={e.reservationId+':'+e.reservationVersion+':'+e.resourceVersion}
       resource={pair.resource} reservation={pair.reservation} canManage={canManage} disabled={disabled} onCompleted={()=>{setQueue(null);setSelected('');reload();}}/>}
     </>}
    </article>;
   })}
  </>}
 </section>;
}
