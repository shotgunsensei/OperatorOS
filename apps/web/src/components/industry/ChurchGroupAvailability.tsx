'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/church-ops/industry-operations/small-group-availability';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
const validTime=(value:unknown)=>typeof value==='string'&&/^\d{2}:\d{2}$/.test(value);
const validDate=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value);
const utc=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value));
type Intent='plan-to-attend'|'cannot-attend';
const intentLabel=(v:Intent)=>v==='plan-to-attend'?'Plans to attend':'Cannot attend';
type IntentReceipt={id:string;grantId:string;grantVersion:number;requestId:string;intent:Intent;recordedAt:string};
type Release={id:string;version:number;deadline:string;current:boolean;canRevoke:boolean;intent:IntentReceipt|null};
type Candidate={approvalId:string;approvalVersion:number;memberId:string;memberVersion:number;name:string;release:Release|null};
type LeaderView={tenantId:string;groupId:string;groupVersion:number;meetingId:string;meetingVersion:number;recordedDate:string;recordedTime:string;deadlineLimit:string;members:Candidate[]};
type MemberMeeting={grantId:string;grantVersion:number;meetingId:string;recordedDate:string;recordedTime:string;deadline:string;intent:IntentReceipt|null};
type MemberView={tenantId:string;approvalId:string;groupId:string;groupTitle:string;activeMembership:true;meetings:MemberMeeting[]};
const box={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const,border:'1px solid currentColor',padding:12,borderRadius:8};
const control={width:'100%',minHeight:44,whiteSpace:'normal' as const,boxSizing:'border-box' as const};
type Access={role:'leader';groupId:string;meetingId:string}|{role:'member';groupId:string;approvalId:string};
function usePrivateRead(tenant:string,scope:string,access:Access,clear:()=>void,disabled:boolean){
 const latest=useRef(scope),clearRef=useRef(clear),busy=useRef<AbortController|null>(null),identity=useRef<string|null>(null);
 latest.current=scope;clearRef.current=clear;
 const [user,setUser]=useState<string|null>(null),[working,setWorking]=useState(false),[message,setMessage]=useState('');
 const accessPath='/access?'+new URLSearchParams(access);
 async function verify(signal:AbortSignal){
  if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
  const r=await fetch(base+accessPath,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenant}});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenant)throw Error();
  const v=await r.json();if(v.tenantId!==tenant||!uuid(v.actorId)||!uuid(v.membershipId)||Object.entries(access).some(([k,val])=>v[k]!==val))throw Error();
  return v.actorId+':'+v.membershipId;
 }
 useEffect(()=>{
  let init:AbortController|null=null;const reset=()=>{init?.abort();init=null;busy.current?.abort();busy.current=null;identity.current=null;setUser(null);clearRef.current();setWorking(false);setMessage('');};
  reset();const refresh=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)return;init?.abort();const c=new AbortController();init=c;void verify(c.signal).then(v=>{if(!c.signal.aborted&&document.visibilityState==='visible'&&navigator.onLine){identity.current=v;setUser(v);}}).catch(()=>{});};
  refresh();const hide=()=>{if(document.visibilityState!=='visible')reset();else refresh();};const invalidate=()=>{reset();};window.addEventListener('offline',invalidate);window.addEventListener('storage',invalidate);document.addEventListener('visibilitychange',hide);
  return()=>{init?.abort();busy.current?.abort();busy.current=null;identity.current=null;window.removeEventListener('offline',invalidate);window.removeEventListener('storage',invalidate);document.removeEventListener('visibilitychange',hide);};
 // The serialized scope and access path are the complete immutable binding.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[tenant,scope,accessPath]);
 async function run(op:(api:(p:string,b?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(disabled||!user||identity.current!==user||busy.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
  const c=new AbortController(),current=()=>!c.signal.aborted&&identity.current===user&&latest.current===scope&&getActiveTenantId()===tenant&&document.visibilityState==='visible'&&navigator.onLine;
  busy.current=c;setWorking(true);setMessage('');
  const check=async()=>{if(!current())throw Error();try{if(await verify(c.signal)!==user||!current())throw Error();}catch{if(current()){identity.current=null;setUser(null);clearRef.current();setMessage('');}throw Error();}};
  const api=async(p:string,b?:object)=>{await check();const r=await fetch(base+p,{method:b?'POST':'GET',signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(b?{'Content-Type':'application/json'}:{})},...(b?{body:JSON.stringify(b)}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Error();const v=await r.json();await check();if(v.actorId!==user.split(':')[0])throw Error();return v;};
  try{await op(api,current);}catch{if(current())setMessage('Current private availability evidence is unavailable or unconfirmed. Check the original receipt rather than sending again.');}
  finally{if(busy.current===c){busy.current=null;setWorking(false);}}
 }
 return {user,working,message,setMessage,run};
}
type LeadCommand={requestId:string;confirmed:true}&({action:'release';groupId:string;groupVersion:number;meetingId:string;meetingVersion:number;
 approvalId:string;approvalVersion:number;memberId:string;memberVersion:number;deadline:string}|{action:'revoke';grantId:string;grantVersion:number});
export function ChurchGroupAvailabilityLeader({tenant,groupId,meeting,disabled}:{tenant:string;groupId:string;meeting:{id:string;version:number;date:string;time:string};disabled:boolean}){
 const [view,setView]=useState<LeaderView|null>(null),[selection,setSelection]=useState(''),[deadline,setDeadline]=useState(''),[cmd,setCmd]=useState<LeadCommand|null>(null),[sent,setSent]=useState(false),[checked,setChecked]=useState(false);
 const clear=()=>{setView(null);setSelection('');setDeadline('');setCmd(null);setSent(false);setChecked(false);};
 const {user,working,message,setMessage,run}=usePrivateRead(tenant,JSON.stringify([tenant,groupId,meeting.id,meeting.version]),{role:'leader',groupId,meetingId:meeting.id},clear,disabled);
 const path='/leader/'+groupId+'/'+meeting.id;
 function load(){setView(null);setSelection('');void run(async(api,current)=>{
  const v=await api(path) as LeaderView;
  if(v.tenantId!==tenant||v.groupId!==groupId||v.meetingId!==meeting.id||v.meetingVersion!==meeting.version||v.recordedDate!==meeting.date||v.recordedTime!==meeting.time||
   !Number.isInteger(v.groupVersion)||!utc(v.deadlineLimit)||!Array.isArray(v.members)||v.members.some(m=>!uuid(m.approvalId)||!uuid(m.memberId)||!Number.isInteger(m.approvalVersion)||!Number.isInteger(m.memberVersion)||typeof m.name!=='string'||
   (m.release&&(!uuid(m.release.id)||!Number.isInteger(m.release.version)||!utc(m.release.deadline)||typeof m.release.current!=='boolean'||typeof m.release.canRevoke!=='boolean'))))throw Error();
  if(current())setView(v);
 });}
 function prepare(){
  const m=view?.members.find(r=>r.approvalId===selection);
  if(!view||!m||m.release||!deadline)return;
  const d=new Date(deadline+':00Z');if(!Number.isFinite(d.getTime())||d.getTime()>Date.parse(view.deadlineLimit))return;
  setCmd({action:'release',confirmed:true,requestId:crypto.randomUUID(),groupId,groupVersion:view.groupVersion,meetingId:meeting.id,meetingVersion:meeting.version,
    approvalId:m.approvalId,approvalVersion:m.approvalVersion,memberId:m.memberId,memberVersion:m.memberVersion,deadline:d.toISOString()});setChecked(false);setSent(false);
 }
 function perform(write:boolean){if(!cmd||(write&&(!checked||sent)))return;const c=cmd;setView(null);void run(async(api,current)=>{
  const {action,...body}=c;
  if(write){setSent(true);try{await api('/'+action,body);}catch{/* exact original readback only */}}
  const {receipt:r}=await api('/leader-receipt/'+c.requestId);
  if(!r||!uuid(r.id)||r.groupId!==groupId||r.meetingId!==meeting.id||
   (c.action==='release'?r.requestId!==c.requestId||r.version!==1||r.status!=='active'||r.groupVersion!==c.groupVersion||r.meetingVersion!==c.meetingVersion||
    r.approvalId!==c.approvalId||r.approvalVersion!==c.approvalVersion||r.memberId!==c.memberId||r.memberVersion!==c.memberVersion||r.deadline!==c.deadline:
    r.id!==c.grantId||r.version!==c.grantVersion+1||r.status!=='revoked'||r.revokeRequestId!==c.requestId))throw Error();
  if(current()){clear();setMessage(c.action==='release'?'Private availability release recorded. Receipt '+r.id:'Release revoked. No message sent. Receipt '+r.id);}
 });}
 if(!user)return null;
 return <section aria-label="Private meeting availability planning" style={box}>
  <h3>Private meeting availability planning (optional pilot)</h3>
  <p>Explicitly release only this recorded date and time to an exact approved adult member. Timezone is unverified; location is not recorded. An intent is not actual attendance, and nothing is sent.</p>
  <button type="button" style={control} disabled={disabled||working||!!cmd} onClick={load}>Load exact release-eligible memberships</button>
  {message&&<p role="status">{message}</p>}
  {view&&<><p>Recorded {view.recordedDate} at {view.recordedTime} (timezone unverified)</p>
   {view.members.filter(m=>m.release).map(m=><article key={m.memberId}><strong>{m.name}</strong><p>{m.release!.current?'Released':'Release no longer current'}; deadline {m.release!.deadline}</p>
    {m.release!.current&&<p>{m.release!.intent?intentLabel(m.release!.intent.intent):'No personal intent recorded'}</p>}
    {m.release!.canRevoke&&!cmd&&<button type="button" style={control} disabled={disabled||working} onClick={()=>{setCmd({action:'revoke',requestId:crypto.randomUUID(),confirmed:true,grantId:m.release!.id,grantVersion:m.release!.version});setSent(false);setChecked(false);}}>Review withdrawal of release for {m.name}</button>}</article>)}
   {!cmd&&<><label>Exact approved adult membership<select style={control} value={selection} onChange={e=>setSelection(e.target.value)}><option value="">Choose an approved member</option>{view.members.filter(m=>!m.release).map(m=><option key={m.approvalId} value={m.approvalId}>{m.name}</option>)}</select></label>
    <label>Response deadline (UTC, not local time)<input type="datetime-local" style={control} value={deadline} max={view.deadlineLimit.slice(0,16)} onChange={e=>setDeadline(e.target.value)}/></label>
    <button type="button" style={control} disabled={disabled||working||!selection||!deadline} onClick={prepare}>Review exact private schedule release</button></>}
  </>}
  {cmd&&<div style={box}><strong>{cmd.action==='release'?'Release recorded date/time for one member':'Revoke this exact release'}</strong>
   {!sent?<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> {cmd.action==='release'?'I authorize this exact private schedule and personal availability purpose only. No roster access or actual attendance.':'Withdraw this private schedule access and do not disclose its prior intent.'}</label>
    <button type="button" style={control} disabled={!checked||working||disabled} onClick={()=>perform(true)}>Confirm exact private release action</button></>:
    <button type="button" style={control} disabled={working||disabled} onClick={()=>perform(false)}>Check original release receipt</button>}
   <button type="button" style={control} disabled={working} onClick={clear}>Close review</button></div>}
 </section>;
}
export function ChurchGroupAvailabilityMember({tenant,approvalId,groupId,disabled}:{tenant:string;approvalId:string;groupId:string;disabled:boolean}){
 const [view,setView]=useState<MemberView|null>(null),[cmd,setCmd]=useState<{grantId:string;grantVersion:number;requestId:string;intent:Intent;confirmed:true}|null>(null),[checked,setChecked]=useState(false),[sent,setSent]=useState(false);
 const clear=()=>{setView(null);setCmd(null);setChecked(false);setSent(false);};
 const {user,working,message,setMessage,run}=usePrivateRead(tenant,JSON.stringify([tenant,approvalId,groupId]),{role:'member',groupId,approvalId},clear,disabled);
 const path='/member/'+approvalId;
 function validate(v:MemberView){
  if(v.tenantId!==tenant||v.approvalId!==approvalId||v.groupId!==groupId||v.activeMembership!==true||typeof v.groupTitle!=='string'||!Array.isArray(v.meetings)||v.meetings.some(m=>!uuid(m.grantId)||!uuid(m.meetingId)||
    !Number.isInteger(m.grantVersion)||!validDate(m.recordedDate)||!validTime(m.recordedTime)||!utc(m.deadline)||
    (m.intent&&(!uuid(m.intent.id)||m.intent.grantId!==m.grantId||m.intent.grantVersion!==m.grantVersion||!['plan-to-attend','cannot-attend'].includes(m.intent.intent)||!uuid(m.intent.requestId)||!utc(m.intent.recordedAt)))))throw Error();return v;
 }
 function load(){setView(null);void run(async(api,current)=>{const v=validate(await api(path));if(current())setView(v);});}
 function perform(write:boolean){if(!cmd||(write&&(!checked||sent)))return;const c=cmd;setView(null);void run(async(api,current)=>{
   if(write){setSent(true);try{await api('/intent',c);}catch{/* exact original readback only */}}
   const next=validate(await api(path)),receipt=next.meetings.find(m=>m.grantId===c.grantId&&m.grantVersion===c.grantVersion)?.intent;
   if(!receipt||receipt.requestId!==c.requestId||receipt.intent!==c.intent)throw Error();
   if(current()){setCmd(null);setChecked(false);setSent(false);setView(next);setMessage('Personal availability intent recorded. Receipt '+receipt.id+'. This is not attendance.');}
 });}
 if(!user)return null;
 return <section aria-label="My private released meetings" style={box}>
  <button type="button" style={control} disabled={disabled||working||!!cmd} onClick={load}>Check my privately released meeting dates</button>
  {message&&<p role="status">{message}</p>}
  {view&&<><h3>{view.groupTitle}: active approved membership</h3><p>Only dates/times deliberately released to you are shown. Timezone is unverified; no location is recorded. No group roster or messages.</p>
   {view.meetings.map(m=><article key={m.grantId} style={box}><strong>{m.recordedDate} at {m.recordedTime}</strong><small>Response deadline (UTC): {m.deadline}</small>
    {m.intent?<p>{intentLabel(m.intent.intent)}. Receipt {m.intent.id}. Not attendance.</p>:!cmd&&(['plan-to-attend','cannot-attend'] as const).map(i=><button type="button" key={i} style={control} disabled={disabled||working} onClick={()=>{setCmd({grantId:m.grantId,grantVersion:m.grantVersion,requestId:crypto.randomUUID(),intent:i,confirmed:true});setSent(false);setChecked(false);}}>{i==='plan-to-attend'?'I plan to attend':'I cannot attend'}</button>)}</article>)}
  </>}
  {cmd&&<div style={box}><strong>{intentLabel(cmd.intent)} (personal intent only)</strong>
   {!sent?<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> Record my one personal planning response for this exact released meeting. This is not actual attendance.</label>
    <button type="button" style={control} disabled={!checked||working||disabled} onClick={()=>perform(true)}>Confirm my availability intent</button></>:
    <button type="button" style={control} disabled={working||disabled} onClick={()=>perform(false)}>Check my original intent receipt</button>}
   <button type="button" style={control} disabled={working} onClick={clear}>Close review</button></div>}
 </section>;
}
