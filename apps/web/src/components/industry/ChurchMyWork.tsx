'use client';
import Link from 'next/link';
import ChurchScopedDoorWork from './ChurchScopedDoor';
import { HeartHandshake, Users, CalendarDays, ClipboardCheck, ListChecks, ArrowRight, RefreshCw } from 'lucide-react';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';

const endpoint='/api/modules/church-ops/industry-operations/my-work';
const action={display:'inline-flex',alignItems:'center',justifyContent:'center',gap:8,minHeight:44,borderRadius:10,padding:'10px 12px',background:'#5b3b91',color:'#fff',fontWeight:750,textDecoration:'none',boxSizing:'border-box' as const,border:'1px solid #8b6ec0',whiteSpace:'normal' as const};
const destinations={
 volunteer:{icon:Users,title:'Volunteer assignments',href:'/church-volunteer',label:'Open my assignments',total:'planned duties',attention:'awaiting my response'},
 groups:{icon:HeartHandshake,title:'My small groups',href:'/church-small-groups',label:'Open my assigned groups',total:'active groups I lead',attention:'planned meetings'},
 'service-followups':{icon:ListChecks,title:'Service follow-ups',href:'/church-followups',label:'Open my service follow-ups',total:'open assigned tasks',attention:'awaiting acknowledgement'},
 'newcomer-followups':{icon:HeartHandshake,title:'Newcomer follow-ups',href:'/church-newcomer-followups',label:'Open my newcomer follow-ups',total:'open internal tasks',attention:'awaiting acknowledgement'},
 readiness:{icon:ClipboardCheck,title:'Service readiness',href:'/app/apps/church-ops',label:'Open service readiness workspace',total:'current readiness duties',attention:'available for me to work'},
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
 return <main style={{maxWidth:'62rem',margin:'auto',padding:'clamp(10px,3vw,20px)',display:'grid',gap:14,minWidth:0,overflowWrap:'anywhere'}}>
   <header style={{padding:'clamp(16px,4vw,28px)',color:'#fff',border:'1px solid #8b6ec0',borderRadius:18,backgroundImage:'linear-gradient(90deg,rgba(30,20,52,.98),rgba(42,27,71,.82) 62%,rgba(32,22,58,.54)),url(/app-brand/church-ops-hero.webp)',backgroundSize:'cover',backgroundPosition:'center right'}}>
     <div style={{display:'flex',alignItems:'center',gap:10}}><span aria-hidden="true" style={{width:48,height:48,flexShrink:0,background:'center / contain no-repeat url(/app-brand/church-ops-mark.svg)'}}/>
       <small style={{fontWeight:800,letterSpacing:'.12em',color:'#e4d7ff'}}>CHURCH OPS / PERSONAL WORKDAY</small></div>
     <h1 style={{margin:'10px 0',fontSize:'clamp(26px,5vw,38px)'}}>My Church work</h1><p style={{maxWidth:520,lineHeight:1.5}}>One private starting point for duties and groups already assigned to your signed-in account. Each workspace checks your current permission independently. This page does not grant access.</p>
     <button type="button" disabled={busy} onClick={()=>void load()} style={action}><RefreshCw aria-hidden="true" size={17}/>{busy?'Loading my current Church work':'Load my current Church work'}</button>
   </header>
   {error&&<p role="alert">{error}</p>}
   <ChurchScopedDoorWork/>
   {data&&<><p role="status">Checked {new Date(data.checkedAt).toLocaleString()}. Counts reflect the last authorized load, not live attendance or permissions.</p>
    {lanes?.length===0&&<p>No current scoped assignments were found. Ask your coordinator if you expected work.</p>}
    {lanes&&lanes.length>0&&<section aria-label="Current work priorities" style={{border:'1px solid #8b6ec0',borderRadius:12,padding:12,display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
     <CalendarDays aria-hidden="true" size={22} color="#a98be8"/><div><strong>{lanes.filter(l=>l.attention>0).length} work areas with recorded next steps</strong><p style={{margin:'4px 0'}}>Open an assigned workspace below. No tasks or permissions are changed from this page.</p></div>
    </section>}
    <section aria-label="Assigned workspaces" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,240px),1fr))',gap:12}}>
    {lanes?.map(lane=>{
     const dest=destinations[lane.key],Icon=dest.icon;
     return <article key={lane.key} aria-label={dest.title} style={{border:'1px solid '+(lane.attention?'#aa88e6':'#8a7e9f'),borderLeft:lane.attention?'4px solid #aa88e6':'1px solid #8a7e9f',borderRadius:12,padding:14,display:'grid',gap:8,minWidth:0,alignContent:'start'}}>
       <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><Icon aria-hidden="true" color="#aa88e6" size={23}/><small>{lane.attention?'Recorded next steps':'No recorded next step'}</small></div>
       <h2 style={{fontSize:19,margin:0}}>{dest.title}</h2><p style={{margin:0}}>{lane.total} {dest.total}. {lane.attention} {dest.attention}.</p>
       <Link href={dest.href} style={action}>{dest.label}<ArrowRight aria-hidden="true" size={16}/></Link>
     </article>;
    })}
    </section>
    {data.workspaceAccess!=='none'&&<section aria-label="Existing module access" style={{border:'1px solid #8a7e9f',borderRadius:12,padding:15}}>
      <h2 style={{margin:'0 0 8px'}}>Church Ops workspace</h2>
      <p>Existing {data.workspaceAccess==='viewer'?'read-only':data.workspaceAccess==='manager'?'manager':'staff'} module access.</p>
      <Link href="/app/apps/church-ops" style={action}>Open Church Ops<ArrowRight aria-hidden="true" size={16}/></Link>
    </section>}
   </>}
 </main>;
}
