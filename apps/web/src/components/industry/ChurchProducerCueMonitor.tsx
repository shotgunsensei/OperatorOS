'use client';
import { useEffect,useRef,useState } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import {continuous,rememberMonitorBasis,type MonitorBasis} from './church-producer-monitor-continuity';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';

const reasons={'technical-check':'Technical check','crew-not-ready':'Crew not ready','safety-check':'Safety check'} as const;
type Hold={cueId:string;cueRevision:number;reason:keyof typeof reasons;recordedAt:string};
type Cue={id:string;revision:number;title:string};
type Snapshot={serviceId:string;serviceRevision:number;controlRevision:number;verifiedAt:string;current:Cue;next:Cue|null;held:boolean;hold?:Hold};
type Phase='checking'|'verified'|'disconnected'|'unavailable';
const board={...cardStyle,color:semantic.text,display:'grid',gap:space.md,minWidth:0,overflowWrap:'anywhere' as const};
const card={...cardStyle,background:semantic.bg,display:'grid',alignContent:'start',gap:space.sm,minWidth:0};
const cueTitle={fontSize:'clamp(1.22rem, 4vw, 1.75rem)',lineHeight:1.24,margin:0};
const meta={margin:0,color:semantic.textMuted,fontSize:'0.86rem'};
const base='/api/modules/church-ops/industry-operations/producer-control/mine/';
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const revision=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const cue=(value:unknown):value is Cue=>isRecord(value)&&typeof value.id==='string'&&revision(value.revision)&&typeof value.title==='string';
const iso=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&
  new Date(value).toISOString()===value;
export function isExactProducerMonitorSnapshot(value:unknown,serviceId:string):value is Snapshot {
  if(!isRecord(value)||value.serviceId!==serviceId||!revision(value.serviceRevision)||!revision(value.controlRevision)||
    !iso(value.verifiedAt)||typeof value.held!=='boolean'||
    !cue(value.current)||(value.next!==null&&(!cue(value.next)||value.next.id===value.current.id)))return false;
  const hold=value.hold;
  return hold===undefined||(
    value.held&&isRecord(hold)&&hold.cueId===value.current.id&&hold.cueRevision===value.current.revision&&
    typeof hold.reason==='string'&&Object.hasOwn(reasons,hold.reason)&&iso(hold.recordedAt)&&
    Date.parse(hold.recordedAt)<=Date.parse(value.verifiedAt));
}
function monitorBasis(snapshot:Snapshot):MonitorBasis{
  return {serviceRevision:snapshot.serviceRevision,controlRevision:snapshot.controlRevision,verifiedAt:Date.parse(snapshot.verifiedAt),
    current:{id:snapshot.current.id,revision:snapshot.current.revision},
    next:snapshot.next?{id:snapshot.next.id,revision:snapshot.next.revision}:null,held:snapshot.held,
    ...(snapshot.hold?{hold:{reason:snapshot.hold.reason,recordedAt:Date.parse(snapshot.hold.recordedAt)}}:{})};
}
export default function ChurchProducerCueMonitor({tenantId,serviceId,exit}:{tenantId:string;serviceId:string;exit:()=>void}){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[recent,setRecent]=useState<string|null>(null);
  const [phase,setPhase]=useState<Phase>('checking');
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus();},[]);
  const checkNow=useRef<(()=>void)|null>(null);
  useEffect(()=>{
    let disposed=false,revoked=false;
    let lastBasis:MonitorBasis|null=null;
    let controller:AbortController|null=null,timer:number|undefined,expiry:number|undefined,timeout:number|undefined;
    const clearTimers=()=>{window.clearTimeout(timer);window.clearTimeout(expiry);window.clearTimeout(timeout);};
    function disconnected(){
      setSnapshot(null);setPhase('disconnected');
    }
    function stop(){
      clearTimers();controller?.abort();controller=null;
    }
    function unavailable(){
      revoked=true;stop();lastBasis=null;setSnapshot(null);setRecent(null);setPhase('unavailable');
    }
    async function poll(){
      if(disposed||revoked||controller||!navigator.onLine||document.hidden)return;
      if(getActiveTenantId()!==tenantId){unavailable();return;}
      const running=controller=new AbortController();
      timeout=window.setTimeout(()=>running.abort(),2300);
      try {
        const response=await fetch(base+encodeURIComponent(serviceId)+'/monitor',{
          credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId},signal:running.signal,
        });
        if(disposed||controller!==running)return;
        if(getActiveTenantId()!==tenantId||[400,401,403,404,409,410].includes(response.status)){unavailable();return;}
        if(!response.ok)throw Error('The monitor could not be checked.');
        const value:unknown=await response.json();
        if(disposed||controller!==running)return;
        if(getActiveTenantId()!==tenantId){unavailable();return;}
        if(!isExactProducerMonitorSnapshot(value,serviceId))throw Error('Invalid monitor snapshot.');
        const basis=monitorBasis(value);
        if(!continuous(lastBasis,basis))throw Error('Out-of-order monitor snapshot.');
        // Keep only receipt comparison fields across reconnects, never disconnected cue labels.
        lastBasis=rememberMonitorBasis(lastBasis,basis);
        setSnapshot(value);setRecent(value.verifiedAt);setPhase('verified');
        window.clearTimeout(expiry);
        expiry=window.setTimeout(disconnected,6500);
      }catch{
        if(!disposed&&controller===running)disconnected();
      }finally{
        if(!disposed&&controller===running){
          window.clearTimeout(timeout);controller=null;
          if(!revoked&&navigator.onLine&&!document.hidden)timer=window.setTimeout(()=>void poll(),3500);
        }
      }
    }
    function reconnect(){
      if(revoked||disposed)return;
      stop();
      if(document.hidden||!navigator.onLine){disconnected();return;}
      disconnected();void poll();
    }
    checkNow.current=()=>{
      if(disposed||revoked||controller)return;
      if(document.hidden||!navigator.onLine){disconnected();return;}
      stop();setSnapshot(null);setPhase('checking');void poll();
    };
    function changed(event:StorageEvent){if(event.key==='activeTenantId')unavailable();}
    window.addEventListener('online',reconnect);window.addEventListener('offline',reconnect);
    document.addEventListener('visibilitychange',reconnect);window.addEventListener('storage',changed);
    if(!navigator.onLine||document.hidden)disconnected();else void poll();
    return ()=>{
      disposed=true;checkNow.current=null;stop();
      window.removeEventListener('online',reconnect);window.removeEventListener('offline',reconnect);
      document.removeEventListener('visibilitychange',reconnect);window.removeEventListener('storage',changed);
    };
  },[tenantId,serviceId]);
  return <section aria-label="Private Now/Next monitor" style={board}>
    <h2 ref={heading} tabIndex={-1} style={{margin:0}}>Private Now/Next monitor</h2>
    <p style={meta}>Read-only for the active named producer. These are verified run-sheet labels, not playback or a public display.</p>
    {phase==='checking'&&<p role="status" style={{...card,margin:0}}>Checking the exact cue…</p>}
    {phase==='unavailable'&&<p role="status" style={{...card,margin:0}}>No active cue or current monitor access. Return to the service list to check again.</p>}
    {phase==='disconnected'&&<p role="status" style={{...card,display:'block',borderInlineStart:'4px solid '+semantic.accentWarning,margin:0}}>Disconnected. Cue labels hidden.{recent?' Last verified: ':''}
      {recent&&<time dateTime={recent}>{recent}</time>}</p>}
    {phase==='verified'&&snapshot&&<div style={{display:'grid',gap:space.md,minWidth:0}}>
      <p style={meta}>Verified at <time dateTime={snapshot.verifiedAt}>{snapshot.verifiedAt}</time> · Run sheet v{snapshot.serviceRevision} · Control v{snapshot.controlRevision}</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))',gap:space.sm}}>
        <article aria-label="Current verified cue" style={{...card,borderInlineStart:'4px solid '+(snapshot.held?semantic.accentWarning:semantic.accentSuccess)}}>
          <h3 style={cueTitle}>Now: {snapshot.current.title}</h3>
          <p style={meta}>Cue v{snapshot.current.revision}{snapshot.held?' · Held':''}</p>
          {snapshot.hold?<section aria-label="Verified cue hold" style={{borderTop:'1px solid '+semantic.border,paddingTop:space.sm}}>
            <strong style={{color:semantic.accentWarning}}>{reasons[snapshot.hold.reason]}</strong>
            <p style={{margin:'4px 0'}}>Pause recorded at <time dateTime={snapshot.hold.recordedAt}>{snapshot.hold.recordedAt}</time>. This cue remains held.</p>
            {snapshot.hold.reason==='safety-check'&&<p style={{margin:0}}>Wait for independent manager clearance.</p>}
          </section>:snapshot.held&&<p style={{margin:0}}>Hold details could not be verified. This cue remains held.</p>}
        </article>
        <article aria-label="Next verified cue" style={card}>
          {snapshot.next?<><h3 style={cueTitle}>Next: {snapshot.next.title}</h3><p style={meta}>Cue v{snapshot.next.revision}</p></>:<p style={meta}>No next queued cue.</p>}
        </article>
      </div>
    </div>}
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={phase==='checking'||phase==='unavailable'}
        onClick={()=>checkNow.current?.()}>Check cue status now</button>
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} onClick={exit}>Close monitor</button>
    </div>
  </section>;
}
