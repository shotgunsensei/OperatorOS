'use client';
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';

const endpoint='/api/modules/church-ops/industry-operations/my-work';
const destinations={
 volunteer:{title:'Volunteer assignments',href:'/church-volunteer',label:'Open my assignments',total:'planned duties',attention:'awaiting my response'},
 groups:{title:'My small groups',href:'/church-small-groups',label:'Open my assigned groups',total:'active groups I lead',attention:'planned meetings'},
 'service-followups':{title:'Service follow-ups',href:'/church-followups',label:'Open my service follow-ups',total:'open assigned tasks',attention:'awaiting acknowledgement'},
 'newcomer-followups':{title:'Newcomer follow-ups',href:'/church-newcomer-followups',label:'Open my newcomer follow-ups',total:'open internal tasks',attention:'awaiting acknowledgement'},
 readiness:{title:'Service readiness',href:'/app/apps/church-ops',label:'Open service readiness workspace',total:'current readiness duties',attention:'available for me to work'},
} as const;
type LaneKey=keyof typeof destinations;
type Lane={key:LaneKey;total:number;attention:number};
type Work={tenantId:string;lanes:Lane[];workspaceAccess:'none'|'viewer'|'user'|'manager';checkedAt:string};
function valid(value:unknown,tenant:string):value is Work{
 if(!value||typeof value!=='object')return false;
 const data=value as Work;
 return data.tenantId===tenant&&['none','viewer','user','manager'].includes(data.workspaceAccess)&&Number.isFinite(Date.parse(data.checkedAt))&&
   Array.isArray(data.lanes)&&data.lanes.length<=5&&new Set(data.lanes.map(l=>l.key)).size===data.lanes.length&&data.lanes.every(l=>
    !!l&&Object.hasOwn(destinations,l.key)&&Number.isInteger(l.total)&&l.total>=0&&l.total<=200&&Number.isInteger(l.attention)&&l.attention>=0&&
    l.attention<=(l.key==='groups'?200:l.total));
}
export default function ChurchMyWork(){
 const [data,setData]=useState<Work|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{
  const clear=()=>{active.current?.abort();active.current=null;setData(null);setBusy(false);setError('Scope or connection changed. Load your work again.');};
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();active.current=null;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};
 },[]);
 async function load(){
  if(active.current)return;
  const tenant=getActiveTenantId();
  setData(null);setError('');
  if(!tenant){setError('Sign in and select your organization first.');return;}
  if(!navigator.onLine){setError('Reconnect before reviewing current assigned work.');return;}
  const c=new AbortController();active.current=c;setBusy(true);
  const current=()=>!c.signal.aborted&&active.current===c&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  try{
   const res=await fetch(endpoint,{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant},signal:c.signal});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error('Scoped Church work is not available for this account.');
   const result:unknown=await res.json();
   if(!current()||!valid(result,tenant))throw Error('Could not verify your exact current organization work.');
   setData(result);
  }catch(e){if(current())setError(e instanceof Error?e.message:'Unable to verify your current work.');}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 const lanes=data?[...data.lanes].sort((a,b)=>Number(b.attention>0)-Number(a.attention>0)):null;
 return <main style={{maxWidth:'52rem',margin:'auto',padding:'1rem',display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
   <header><h1>My Church work</h1><p>One private starting point for duties and groups already assigned to your signed-in account. Each workspace checks your current permission independently. This page does not grant access.</p></header>
   <button type="button" disabled={busy} onClick={()=>void load()} style={{minHeight:44}}>Load my current Church work</button>
   {error&&<p role="alert">{error}</p>}
   {data&&<><p role="status">Checked {new Date(data.checkedAt).toLocaleString()}. Counts reflect the last authorized load, not live attendance or permissions.</p>
    {lanes?.length===0&&<p>No current scoped assignments were found. Ask your coordinator if you expected work.</p>}
    <section aria-label="Assigned workspaces" style={{display:'grid',gap:12}}>
    {lanes?.map(lane=>{
     const dest=destinations[lane.key];
     return <article key={lane.key} aria-label={dest.title} style={{border:'1px solid currentColor',borderRadius:8,padding:12,display:'grid',gap:4}}>
       <h2>{dest.title}</h2><p>{lane.total} {dest.total}. {lane.attention} {dest.attention}.</p><Link href={dest.href}>{dest.label}</Link>
     </article>;
    })}
    </section>
    {data.workspaceAccess!=='none'&&<section aria-label="Existing module access"><h2>Church Ops workspace</h2>
      <p>Existing {data.workspaceAccess==='viewer'?'read-only':data.workspaceAccess==='manager'?'manager':'staff'} module access.</p>
      <Link href="/app/apps/church-ops">Open Church Ops</Link>
    </section>}
   </>}
 </main>;
}
