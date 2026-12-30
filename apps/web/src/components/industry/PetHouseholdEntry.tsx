'use client';

import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,buttonStyles,semantic} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/';
const scopes=[
 {kind:'reports',path:'owner-reports',href:'/app/pet-reports',label:'Open my pet visit reports'},
 {kind:'waiver',path:'owner-waiver',href:'/app/pet-waivers',label:'Open my household waiver readings'},
 {kind:'timing',path:'owner-timing',href:'/app/pet-timing-requests',label:'Open my pet timing requests'},
 {kind:'new-visit',path:'owner-new-visit',href:'/app/pet-new-visit-requests',label:'Open my new visit requests'},
 {kind:'class',path:'owner-class',href:'/app/pet-class-requests',label:'Open my class requests and reports'},
 {kind:'readiness',path:'owner-readiness',href:'/app/pet-readiness',label:'Open my readiness requests'},
 {kind:'media',path:'private-media',href:'/app/pet-private-media',label:'Open my private pet files'},
] as const;
type Kind=typeof scopes[number]['kind'];
type Entry={active:number;attention:number;pending:number};
type Snapshot={scope:string;current:()=>boolean;expires:number;entries:Partial<Record<Kind,Entry>>};
const validCount=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=200;

function parseEntry(value:unknown,tenantId:string,recipientId:string):Entry|null{
 const x=value as (Entry&{tenantId:string;recipientId:string})|null;
 if(!x||Object.keys(x).length!==5||x.tenantId!==tenantId||x.recipientId!==recipientId||
   !validCount(x.active)||!validCount(x.attention)||!validCount(x.pending)||x.attention+x.pending>x.active||!x.active)return null;
 return {active:x.active,attention:x.attention,pending:x.pending};
}

// Entry discovery is a separate, read-only projection of the exact recipient
// endpoints. No client/pet names, visit IDs, report contents or access tokens are
// fetched here. Each destination must independently re-authorize the actual read.
export default function PetHouseholdEntry({exclude}:{exclude?:Kind}){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading}=useTenant();
 const tenantId=activeTenant?.id??'';
 const scope=JSON.stringify([user?.id,tenantId,activeRole]);
 const latest=useRef(scope);latest.current=scope;
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
 useEffect(()=>{
  setSnapshot(null);
  if(authLoading||loading||!user||!tenantId||activeRole!=='viewer')return;
  const recipientId=user.id,identity=captureIdentity(user);
  let stopped=false,controller:AbortController|null=null,refresh:number|undefined,expiry:number|undefined;
  const current=()=>!stopped&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId;
  function cancel(){
   controller?.abort();controller=null;
   if(refresh!==undefined)window.clearTimeout(refresh);
   if(expiry!==undefined)window.clearTimeout(expiry);
   refresh=undefined;expiry=undefined;
   setSnapshot(null);
  }
  async function read(){
   if(!current()||document.visibilityState!=='visible'||!navigator.onLine){cancel();return;}
   controller?.abort();
   if(refresh!==undefined)window.clearTimeout(refresh);
   const ctl=new AbortController();controller=ctl;
   const timeout=window.setTimeout(()=>ctl.abort(),5000);
   const selected=scopes.filter(s=>s.kind!==exclude);
   const results=await Promise.all(selected.map(async s=>{
    try{
     const res=await fetch(endpoint+s.path+'?entry=1',{credentials:'same-origin',cache:'no-store',redirect:'error',
      signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});
     if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))return null;
     const entry=parseEntry(await res.json(),tenantId,recipientId);
     return entry?{kind:s.kind,entry}:null;
    }catch{return null;}
   }));
   window.clearTimeout(timeout);
   if(controller!==ctl||!current()||document.visibilityState!=='visible'||!navigator.onLine)return;
   controller=null;
   const entries:Snapshot['entries']={};
   if(!ctl.signal.aborted)for(const result of results)if(result)entries[result.kind]=result.entry;
   if(expiry!==undefined)window.clearTimeout(expiry);
   if(Object.keys(entries).length){
    const expires=Date.now()+15_000;
    setSnapshot({scope,current,expires,entries});
    expiry=window.setTimeout(()=>setSnapshot(null),15_000);
    refresh=window.setTimeout(()=>void read(),10_000);
   }else setSnapshot(null);
  }
  const visibility=()=>{if(document.visibilityState==='visible')void read();else cancel();};
  const focus=()=>void read();
  window.addEventListener('offline',cancel);window.addEventListener('storage',cancel);
  window.addEventListener('focus',focus);window.addEventListener('online',focus);
  document.addEventListener('visibilitychange',visibility);
  void read();
  return ()=>{stopped=true;controller?.abort();if(refresh!==undefined)window.clearTimeout(refresh);if(expiry!==undefined)window.clearTimeout(expiry);
   window.removeEventListener('offline',cancel);window.removeEventListener('storage',cancel);
   window.removeEventListener('focus',focus);window.removeEventListener('online',focus);document.removeEventListener('visibilitychange',visibility);};
 },[scope,user,tenantId,activeRole,authLoading,loading,captureIdentity,exclude]);
 const entries=snapshot&&snapshot.scope===scope&&snapshot.current()&&Date.now()<snapshot.expires&&activeRole==='viewer'&&!loading&&!authLoading?snapshot.entries:{};
 if(!Object.keys(entries).length)return null;
 return <section aria-label="My household pet services" style={{...cardStyle,padding:14,display:'grid',gap:12,minWidth:0,marginBottom:12}}>
  <h2 style={{fontSize:18,margin:0,color:semantic.text}}>My household pet services</h2>
  <p style={{margin:0,color:semantic.textMuted}}>Only items this organization currently shares with your signed household account appear here.</p>
  <div style={{display:'grid',gap:8,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,220px),1fr))'}}>
   {scopes.map(s=>{const entry=entries[s.kind];if(!entry)return null;return <article key={s.kind} style={{display:'grid',gap:5,minWidth:0}}>
    <strong>{s.kind==='reports'?entry.active+' shared visit '+(entry.active===1?'report':'reports'):s.kind==='waiver'?entry.active+' shared waiver '+(entry.active===1?'reading':'readings'):entry.active+' authorized '+(s.kind==='class'?(entry.active===1?'class':'classes'):(s.kind==='new-visit'||s.kind==='readiness'||s.kind==='media')?(entry.active===1?'pet':'pets'):(entry.active===1?'visit':'visits'))}</strong>
    <span>{s.kind!=='timing'&&s.kind!=='new-visit'&&s.kind!=='class'&&s.kind!=='readiness'&&s.kind!=='media'?entry.attention+' awaiting your acknowledgment':entry.attention+' available to request · '+entry.pending+' pending staff verification'}</span>
    <Link href={s.href} prefetch={false} style={{...buttonStyles.secondary,minHeight:44,display:'flex',alignItems:'center',textDecoration:'none'}}>{s.label}</Link>
   </article>;})}
  </div>
 </section>;
}
