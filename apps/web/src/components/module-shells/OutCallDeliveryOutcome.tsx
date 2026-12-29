'use client';

import {OutCallPersonalObservation} from './OutCallPersonalObservation';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';
type Choice={id:string;scheduledAt:string;status:string};
type Category='scheduled'|'processing'|'canceled'|'test_completed'|'service_completed'|'setup_failed'|'failed'|'unconfirmed';
type Outcome={id:string;status:string;category:Category;scheduledAt:string;startedAt:string|null;completedAt:string|null;canceledAt:string|null;updatedAt:string};
const guidance:Record<Category,{title:string;body:string}>={
 scheduled:{title:'Still scheduled',body:'Your existing request remains scheduled. Use the call list to cancel it only if it is still pending; do not create a duplicate.'},
 processing:{title:'Delivery not confirmed yet',body:'The platform has started processing this request. Check this same record again instead of requesting another call.'},
 canceled:{title:'Cancellation recorded',body:'The existing request was canceled. This is not a delivery confirmation.'},
 test_completed:{title:'Test adapter completed',body:'This was a test-adapter outcome. No actual telephone delivery is established.'},
 service_completed:{title:'Calling service completed the request',body:'The retained calling-service outcome is completed. This does not establish that you personally answered or heard the message.'},
 setup_failed:{title:'Setup or access blocked the request',body:'Review verified-self safety, phone ownership, and provider readiness before considering a new request. No automatic retry is made.'},
 failed:{title:'Failure recorded',body:'The recorded call failed. Check the existing request with support if you need to understand why; no replacement is scheduled here.'},
 unconfirmed:{title:'Outcome unconfirmed',body:'Do not request a replacement call. Ask support to reconcile this exact request before you try again.'},
};
const outcomeAccent:Record<Category,string>={scheduled:'#c4b5fd',processing:'#c4b5fd',canceled:'#a8a29e',test_completed:'#a5b4fc',service_completed:'#6ee7b7',setup_failed:'#fdba74',failed:'#fca5a5',unconfirmed:'#fbbf24'};
const time=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const field={width:'100%',minHeight:44,minWidth:0,boxSizing:'border-box' as const};
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function OutCallDeliveryOutcome({tenantId,userId,calls,recordId,onRefresh,canWrite=false}:{tenantId:string;userId:string;calls:Choice[];recordId?:string;onRefresh:()=>Promise<void>;canWrite?:boolean}){
 const [selected,setSelected]=useState(recordId??''),[busy,setBusy]=useState(false),[outcome,setOutcome]=useState<{call:Outcome;checkedAt:string}>(),[error,setError]=useState('');
 const scope=JSON.stringify([tenantId,userId,recordId]),latest=useRef(scope);latest.current=scope;
 const sequence=useRef(0);
 useEffect(()=>{sequence.current++;setSelected(recordId??'');setOutcome(undefined);setBusy(false);setError('');
  const clear=()=>{sequence.current++;setOutcome(undefined);setBusy(false);setError('');};
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{sequence.current++;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};
 },[scope,recordId]);
 const exact=!!selected&&calls.some(c=>c.id===selected);
 async function check(){
  if(!exact||busy||getActiveTenantId()!==tenantId)return;
  const id=selected,original=scope,attempt=++sequence.current;setOutcome(undefined);setError('');setBusy(true);
  const current=()=>sequence.current===attempt&&latest.current===original&&getActiveTenantId()===tenantId;
  try{
   const result=await moduleShellApi.outcall.callOutcome(id) as {tenantId:string;userId:string;call:Outcome;checkedAt:string;providerContacted:boolean};
   if(!current())return;const c=result?.call;
   if(result.tenantId!==tenantId||result.userId!==userId||result.providerContacted!==false||c?.id!==id||!Object.hasOwn(guidance,c.category)||
     !['scheduled','processing','completed','failed','canceled'].includes(c.status)||!time(c.scheduledAt)||!time(c.updatedAt)||!time(result.checkedAt)||
     [c.startedAt,c.completedAt,c.canceledAt].some(v=>v!==null&&!time(v)))throw Error('The exact owner-bound outcome could not be verified.');
   setOutcome({call:c,checkedAt:result.checkedAt});await onRefresh();
  }catch(e){if(current()){setOutcome(undefined);setError(e instanceof Error?e.message:'The exact saved call could not be verified. Do not request another call based on this check.');}}
  finally{if(current())setBusy(false);}
 }
 const shown=outcome&&exact&&outcome.call.id===selected&&getActiveTenantId()===tenantId?outcome:undefined;
 return <section aria-label="Actual callback outcome" style={panel}>
  <header style={{display:'grid',gap:4}}><small style={{color:'#c4b5fd',fontWeight:850,letterSpacing:'.12em'}}>RETAINED DELIVERY / EXACT REQUEST</small><h2 style={{margin:0}}>Check an actual callback outcome</h2></header>
  <p style={{margin:0,color:semantic.textMuted}}>Choose an existing request, then check its retained delivery evidence. No call, SMS, provider probe or new charge is initiated.</p>
  <label>Saved callback request<select style={field} value={selected} disabled={busy} onChange={e=>{sequence.current++;setSelected(e.target.value);setOutcome(undefined);setError('');}}>
   <option value="">Choose an existing request</option>{calls.map(c=><option key={c.id} value={c.id}>{time(c.scheduledAt)?new Date(c.scheduledAt).toLocaleString():'Unverified date'} / {c.status} / {c.id.slice(-8)}</option>)}
  </select></label>
  <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!exact||busy} onClick={()=>void check()}>{busy?'Checking existing record':'Check exact callback outcome'}</button>
  {error&&<p role="alert">{error}</p>}
  {shown&&<section aria-label="Verified retained callback evidence" style={{...panel,border:'1px solid '+outcomeAccent[shown.call.category],borderInlineStart:'4px solid '+outcomeAccent[shown.call.category]}}>
   <strong style={{color:outcomeAccent[shown.call.category],fontSize:20}}>{guidance[shown.call.category].title}</strong><p style={{margin:0}}>{guidance[shown.call.category].body}</p>
   <dl style={{display:'grid',gap:space.xs,margin:0}}><dt>Scheduled</dt><dd style={{margin:0}}>{new Date(shown.call.scheduledAt).toLocaleString()}</dd>
   {shown.call.startedAt&&<><dt>Platform began processing</dt><dd style={{margin:0}}>{new Date(shown.call.startedAt).toLocaleString()}</dd></>}
   {shown.call.completedAt&&<><dt>Terminal outcome recorded</dt><dd style={{margin:0}}>{new Date(shown.call.completedAt).toLocaleString()}</dd></>}
   {shown.call.canceledAt&&<><dt>Cancellation recorded</dt><dd style={{margin:0}}>{new Date(shown.call.canceledAt).toLocaleString()}</dd></>}
   <dt>Last record update</dt><dd style={{margin:0}}>{new Date(shown.call.updatedAt).toLocaleString()}</dd><dt>Checked at</dt><dd style={{margin:0}}>{new Date(shown.checkedAt).toLocaleString()}</dd></dl>
   <OutCallPersonalObservation key={shown.call.id+':'+shown.call.updatedAt} tenantId={tenantId} userId={userId} call={shown.call} canWrite={canWrite}/>
   <small>Private support reference: {shown.call.id}. Retained platform evidence only; the provider was not contacted.</small>
  </section>}
 </section>;
}
