'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';
type Category='unconfirmed'|'processing'|'due'|'upcoming';
type QueueRow={id:string;status:string;category:Category;scheduledAt:string;startedAt:string|null;updatedAt:string;currentProfileName:string|null};
type Queue={tenantId:string;userId:string;checkedAt:string;rows:QueueRow[];hasMore:boolean;providerContacted:false};
const groups:Record<Category,{label:string;next:string}>={
 unconfirmed:{label:'Needs outcome reconciliation',next:'Open the existing record. Do not request a replacement while delivery is uncertain.'},
 processing:{label:'Processing',next:'Open the existing record for its retained delivery evidence. No replacement call.'},
 due:{label:'Due, still scheduled',next:'No delivery has been confirmed. Open the original pending request instead of making a duplicate.'},
 upcoming:{label:'Upcoming',next:'Open the original record to review or cancel it if still scheduled.'},
};
const validTime=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const field={minHeight:44,whiteSpace:'normal' as const};
const statusAccent:Record<Category,string>={unconfirmed:'#fbbf24',processing:'#c4b5fd',due:'#fdba74',upcoming:'#6ee7b7'};
export function OutCallWorkQueue({tenantId,userId,openRecord}:{tenantId:string;userId:string;openRecord:(id:string)=>void}){
 const [queue,setQueue]=useState<Queue>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const scope=JSON.stringify([tenantId,userId]),latest=useRef(scope);latest.current=scope;
 const sequence=useRef(0),running=useRef(false);
 useEffect(()=>{
  const clear=()=>{sequence.current++;running.current=false;setQueue(undefined);setBusy(false);setError('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{sequence.current++;running.current=false;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};
 },[scope]);
 async function load(){
  if(running.current||getActiveTenantId()!==tenantId)return;
  const attempt=++sequence.current,owner=scope;running.current=true;setBusy(true);setQueue(undefined);setError('');
  const current=()=>sequence.current===attempt&&latest.current===owner&&getActiveTenantId()===tenantId;
  try{
   const result=await moduleShellApi.outcall.workQueue() as Queue;
   if(!current())return;
   if(result.tenantId!==tenantId||result.userId!==userId||result.providerContacted!==false||!validTime(result.checkedAt)||
    !Array.isArray(result.rows)||result.rows.length>100||typeof result.hasMore!=='boolean'||new Set(result.rows.map(r=>r.id)).size!==result.rows.length||
    result.rows.some(r=>!r.id||!Object.hasOwn(groups,r.category)||!validTime(r.scheduledAt)||!validTime(r.updatedAt)||
      (r.startedAt!==null&&!validTime(r.startedAt))||(r.currentProfileName!==null&&typeof r.currentProfileName!=='string')||
      (r.category==='processing'?r.status!=='processing':r.category==='unconfirmed'?false:r.status!=='scheduled')))
    throw Error('The exact owner-bound queue could not be verified.');
   setQueue(result);
  }catch(e){if(current())setError(e instanceof Error?e.message:'The current callback work queue could not be read.');}
  finally{if(current()){running.current=false;setBusy(false);}}
 }
 const shown=queue&&getActiveTenantId()===tenantId&&queue.tenantId===tenantId&&queue.userId===userId?queue:undefined;
 return <section aria-label="Outstanding callback work" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <header style={{display:'grid',gap:4}}><small style={{color:'#c4b5fd',fontWeight:850,letterSpacing:'.12em'}}>SAVED WORK / PRIORITY QUEUE</small><h2 style={{margin:0}}>Outstanding callback work</h2></header>
  <p style={{margin:0,color:semantic.textMuted}}>Find your still-pending callbacks and uncertain deliveries, including older requests outside the recent history page.</p>
  <button type="button" style={{...buttonStyles.primary,...field}} disabled={busy} onClick={()=>void load()}>{busy?'Reading saved requests':'Review current outstanding callbacks'}</button>
  {error&&<p role="alert">{error}</p>}
  {shown&&<>
   <p role="status">{shown.rows.length} outstanding requests shown. Checked {new Date(shown.checkedAt).toLocaleString()}. No provider contact or new call.</p>
   {shown.hasMore&&<p>This is the first 100 prioritized requests, not the complete queue. Review the original records and refresh.</p>}
   {!shown.rows.length&&<p>No outstanding scheduled, processing or unconfirmed requests were found for this owner.</p>}
   {(Object.keys(groups) as Category[]).map(category=>{
    const rows=shown.rows.filter(r=>r.category===category);if(!rows.length)return null;
    return <section key={category} aria-label={groups[category].label} style={{display:'grid',gap:space.xs,minWidth:0}}><header style={{borderLeft:'4px solid '+statusAccent[category],padding:'8px 10px',background:'#171426'}}><h3 style={{margin:0,fontSize:16,color:statusAccent[category]}}>{groups[category].label} ({rows.length})</h3></header>
     {rows.map(row=><article key={row.id} style={{...cardStyle,padding:space.sm,display:'grid',gap:space.xs,minWidth:0,borderInlineStart:'3px solid '+statusAccent[category]}}>
      <strong>{new Date(row.scheduledAt).toLocaleString()} / {row.id.slice(-8)}</strong>
      <span>{row.currentProfileName?'Current linked profile: '+row.currentProfileName:'Current linked profile unavailable'}</span>
      <small>Last updated {new Date(row.updatedAt).toLocaleString()}. {groups[category].next}</small>
      <button type="button" style={{...buttonStyles.secondary,...field}} onClick={()=>{if(getActiveTenantId()===tenantId&&latest.current===scope)openRecord(row.id);}}>Open exact outstanding request</button>
     </article>)}
    </section>;
   })}
  </>}
 </section>;
}
