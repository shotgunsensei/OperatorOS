import React from 'react';
import {AlertTriangle,CheckCircle2,Clock3} from 'lucide-react';
import type {RealtimeHealthView} from './callcommand-realtime-health';
const display=(v:string|null)=>v?`${v.replace('T',' ').slice(0,19)} UTC`:'Not verified';
export default function CallCommandRealtimeHealth({health,href}:{health:RealtimeHealthView;href:string}){
 const recorded=health.state==='previously_connected',Icon=recorded?CheckCircle2:health.state==='failed'?AlertTriangle:Clock3;
 return <section aria-label="Live AI connection evidence" style={{display:'grid',gap:9,marginTop:16,padding:13,border:'1px solid rgba(94,234,212,.18)',borderRadius:10,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{margin:0}}>Live AI connection evidence</h3><div style={{display:'flex',alignItems:'flex-start',gap:8,color:recorded?'#6ee7b7':'#fde68a'}}><Icon size={18} style={{flexShrink:0}}/><strong>{health.label}</strong></div><p style={{margin:0}}>{health.detail}</p>
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,210px),1fr))',gap:8}}>
   <div><small>Last recorded organization AI connection</small><div>{display(health.lastConnectedAt)}</div></div>
   <div><small>Last completed AI call in loaded general history</small><div>{display(health.lastCompletedAt)}</div></div>
   {health.lastFailureAt&&<div><small>Last recorded general AI call failure</small><div>{display(health.lastFailureAt)}</div></div>}
  </div>{health.error&&<div style={{color:'#fde68a'}}>{health.error.detail}{health.error.code&&<div>Diagnostic reference: <code>{health.error.code}</code></div>}{health.carrierOutcome&&<div>{health.carrierOutcome}. Carrier status alone does not verify AI delivery.</div>}</div>}
  <a href={href} style={{color:'#5eead4',display:'inline-flex',alignItems:'center',minHeight:44}}>Review real call history</a>
 </section>;
}
