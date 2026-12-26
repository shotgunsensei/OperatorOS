'use client';
import {useEffect,useRef,useState,useCallback} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const base='/api/modules/church-ops/industry-operations/small-group-meeting-intent';
const panel={...cardStyle,display:'grid',gap:9,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7,padding:8,boxSizing:'border-box'} as const;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
type Choice='attending'|'not_attending';
const choices={attending:'Intend to attend',not_attending:'Do not intend to attend'};
type Window={date:string;time:string};type Receipt={id:string;revision:number;choice:Choice;priorId:string|null;recordedAt:string};
type Intent={id:string;version:number;window:Window;expiresAt:string;purpose:'Adult small group meeting';response:Receipt|null;canRespond:boolean};
type Desk={tenantId:string;actorId:string;groupId:string;meetingId:string;memberId:string;source:{sourceDigest:string;window:Window;rosterName:string}|null;priorId:string|null;canRelease:boolean;
 grant:{id:string;version:number;state:'current'|'stale'|'revoked';exactByMe:boolean;revokedByMe:boolean;response:Receipt|null}|null};
const validWindow=(w:Window)=>!!w&&/^20\d{2}-\d{2}-\d{2}$/.test(w.date)&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(w.time);
const validReceipt=(r:Receipt|null)=>r===null||!!r&&uuid(r.id)&&Number.isSafeInteger(r.revision)&&r.revision>0&&r.revision<=10&&Object.hasOwn(choices,r.choice)&&Number.isFinite(Date.parse(r.recordedAt));
const validIntent=(r:Intent)=>!!r&&uuid(r.id)&&Number.isSafeInteger(r.version)&&r.version>=1&&r.version<=11&&validWindow(r.window)&&Number.isFinite(Date.parse(r.expiresAt))&&Date.parse(r.expiresAt)>Date.now()&&r.purpose==='Adult small group meeting'&&validReceipt(r.response)&&typeof r.canRespond==='boolean';
async function api(t:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==t)throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',cache:'no-store',redirect:'error',credentials:'same-origin',signal,
  headers:{'X-Tenant-Id':t,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||signal.aborted||getActiveTenantId()!==t||!r.headers.get('cache-control')?.includes('no-store'))throw Error();return await r.json();
}
function Meeting({window:w}:{window:Window}){return <p>Adult small group meeting: {w.date} at {w.time} (recorded local time; no time zone, duration or location specified). Intent only, not attendance or a booking.</p>;}
export function ChurchGroupMeetingLeader({tenantId,groupId,meetingId,members}:{tenantId:string;groupId:string;meetingId:string;members:{id:string;name:string}[]}){
 return <Leader key={tenantId+'/'+groupId+'/'+meetingId} tenantId={tenantId} groupId={groupId} meetingId={meetingId} members={members}/>;
}
function Leader({tenantId,groupId,meetingId,members}:{tenantId:string;groupId:string;meetingId:string;members:{id:string;name:string}[]}){
 // These original scoped routes are intentionally outside AuthProvider. Bind
 // the UI to identity confirmed by the signed, tenant-scoped server response.
 const identity=useRef<string|null>(null);const [enabled,setEnabled]=useState(false),[member,setMember]=useState(''),[desk,setDesk]=useState<Desk|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);const clear=useCallback(()=>{running.current?.abort();running.current=null;setDesk(null);setChecked(false);setBusy(false);setMessage('');},[]);
 useEffect(()=>{clear();setEnabled(false);identity.current=null;const c=new AbortController();
  void api(tenantId,'/leader/availability?'+new URLSearchParams({groupId}),c.signal).then(v=>{if(!c.signal.aborted&&v.enabled===true&&v.tenantId===tenantId&&v.groupId===groupId&&uuid(v.actorId)){identity.current=v.actorId;setEnabled(true);}}).catch(()=>{});
  const hide=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)clear();};const reset=()=>{c.abort();identity.current=null;clear();setEnabled(false);};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',hide);window.addEventListener('storage',reset);
  return()=>{c.abort();identity.current=null;clear();document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',hide);window.removeEventListener('storage',reset);};
 },[tenantId,groupId,clear]);
 async function run(action:'load'|'release'|'revoke'){
  const actor=identity.current;if(!actor||running.current||!uuid(member)||document.visibilityState!=='visible'||!navigator.onLine)return;
  const c=new AbortController();running.current=c;setBusy(true);setMessage('');
  const ok=()=>!c.signal.aborted&&identity.current===actor&&getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
  const pair={groupId,meetingId,memberId:member};const query='?'+new URLSearchParams(pair);let made:string|undefined;
  try{
   if(action!=='load'){
    if(!desk||!checked)throw Error();
    const payload=action==='release'&&desk.canRelease&&desk.source?{...pair,action,grantId:made=crypto.randomUUID(),sourceDigest:desk.source.sourceDigest,priorId:desk.priorId,confirmed:true}:
     action==='revoke'&&desk.grant&&desk.grant.state!=='revoked'?{...pair,action,grantId:desk.grant.id,expectedVersion:desk.grant.version,confirmed:true}:null;
    if(!payload)throw Error();try{await api(tenantId,'/leader',c.signal,payload);}catch{/* exact GET recovery only */}
   }
   const v:Desk=await api(tenantId,'/leader'+query,c.signal);if(!ok()||v.tenantId!==tenantId||v.actorId!==actor||v.groupId!==groupId||v.meetingId!==meetingId||v.memberId!==member||v.source&&!validWindow(v.source.window)||v.grant&&(!uuid(v.grant.id)||!validReceipt(v.grant.response)))throw Error();
   setDesk(v);setChecked(false);
   if(action==='release')setMessage(v.grant?.id===made&&v.grant?.exactByMe&&v.grant?.state==='current'&&v.source?.sourceDigest===desk?.source?.sourceDigest?'Exact meeting intent request released. Nothing was sent.':'Release not confirmed. Recheck before another action.');
   if(action==='revoke')setMessage(v.grant?.id===desk?.grant?.id&&v.grant?.state==='revoked'&&v.grant?.revokedByMe?'Exact meeting intent access revoked.':'Revocation not confirmed.');
  }catch{if(ok()){setDesk(null);setChecked(false);setMessage('Could not confirm the exact meeting or approved member. Recheck.');}}finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 if(!enabled)return null;
 return <section aria-label="Adult group meeting intent release" style={panel}><h3>Ask an approved member about the meeting</h3><p>Only an exact approved adult membership with a current verified roster link can receive this date and time. No notice or attendance entry.</p>
  <label>Approved group member<select style={field} value={member} disabled={busy} onChange={e=>{clear();setMember(e.target.value);}}><option value="">Choose exact member</option>{members.map(m=><option value={m.id} key={m.id}>{m.name}</option>)}</select></label>
  <button style={button} disabled={busy||!uuid(member)} onClick={()=>void run('load')}>Review exact meeting and member</button>
  {desk&&<>{desk.source?<><p>Verified roster member: {desk.source.rosterName}</p><Meeting window={desk.source.window}/></>:<p>No eligible upcoming meeting or exact approved membership.</p>}
   {desk.grant&&<p>Authorization: {desk.grant.state}</p>}{desk.grant?.response&&<p>Current intent revision {desk.grant.response.revision}: {choices[desk.grant.response.choice]}</p>}
   {desk.canRelease&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact adult member and future meeting.</label><button style={button} disabled={!checked||busy} onClick={()=>void run('release')}>Release meeting intent request</button></>}
   {!desk.canRelease&&desk.grant?.state!=='revoked'&&desk.grant&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> Revoke this exact intent authorization.</label><button style={button} disabled={!checked||busy} onClick={()=>void run('revoke')}>Revoke meeting intent access</button></>}
  </>}{message&&<p role="status">{message}</p>}</section>;
}
export function ChurchGroupMeetingMember({tenantId}:{tenantId:string}){
 const identity=useRef<string|null>(null);const [data,setData]=useState<Intent[]|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[selection,setSelection]=useState<Record<string,Choice>>({}),[checked,setChecked]=useState<Record<string,boolean>>({});
 const running=useRef<AbortController|null>(null);const clear=useCallback(()=>{running.current?.abort();running.current=null;identity.current=null;setData(null);setBusy(false);setMessage('');setSelection({});setChecked({});},[]);
 const run=useCallback(async(answer?:{request:Intent;choice:Choice})=>{
  const actor=identity.current;if(answer&&!actor||running.current||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!navigator.onLine)return;
  const c=new AbortController();running.current=c;if(answer)setBusy(true);
  const ok=()=>!c.signal.aborted&&identity.current===actor&&getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
  let ref:string|undefined;try{
   if(answer){ref=crypto.randomUUID();try{await api(tenantId,'/mine',c.signal,{grantId:answer.request.id,expectedVersion:answer.request.version,responseId:ref,priorResponseId:answer.request.response?.id??null,choice:answer.choice,confirmed:true});}catch{/* exact GET recovery, no resend */}}
   const v=await api(tenantId,'/mine',c.signal);if(!ok()||v.tenantId!==tenantId||!uuid(v.recipientId)||actor&&v.recipientId!==actor||!Array.isArray(v.requests)||v.requests.length>40||!v.requests.every(validIntent))throw Error();
   identity.current=v.recipientId;setData(v.requests);if(answer){setChecked({});const found=v.requests.find((x:Intent)=>x.id===answer.request.id&&x.response?.id===ref&&x.response?.choice===answer.choice&&x.response?.revision===(answer.request.response?.revision??0)+1);
    setMessage(found?'Exact meeting intent recorded. This is not attendance.':'Intent not confirmed. Recheck before another response.');}
  }catch{if(ok())setData(null);}finally{if(running.current===c){running.current=null;setBusy(false);}}
 },[tenantId]);
 useEffect(()=>{clear();void run();const change=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)clear();else void run();};const timer=setInterval(()=>void run(),10000);
  document.addEventListener('visibilitychange',change);window.addEventListener('offline',change);window.addEventListener('online',change);window.addEventListener('storage',clear);
  return()=>{clearInterval(timer);clear();document.removeEventListener('visibilitychange',change);window.removeEventListener('offline',change);window.removeEventListener('online',change);window.removeEventListener('storage',clear);};
 },[run,clear]);
 const visible=data?.filter(x=>Date.parse(x.expiresAt)>Date.now())??[];if(!visible.length)return null;
 return <section aria-label="My adult group meeting intent" style={panel}><h2>My upcoming group meetings</h2><button style={button} disabled={busy} onClick={()=>void run()}>Refresh meeting intent requests</button>
  {visible.map(x=><article style={panel} key={x.id}><Meeting window={x.window}/>{x.response&&<p>Current intent revision {x.response.revision}: {choices[x.response.choice]}</p>}
   {x.canRespond&&<><label>My meeting intent<select style={field} value={selection[x.id]??(x.response?.choice==='attending'?'not_attending':'attending')} onChange={e=>{setSelection(p=>({...p,[x.id]:e.target.value as Choice}));setChecked(p=>({...p,[x.id]:false}));}}>
    <option value="attending">Intend to attend</option><option value="not_attending">Do not intend to attend</option></select></label>
   <label><input type="checkbox" checked={!!checked[x.id]} onChange={e=>setChecked(p=>({...p,[x.id]:e.target.checked}))}/> Confirm my intent for only this meeting; not attendance.</label>
   <button style={button} disabled={busy||!checked[x.id]||(selection[x.id]??(x.response?.choice==='attending'?'not_attending':'attending'))===x.response?.choice} onClick={()=>void run({request:x,choice:selection[x.id]??(x.response?.choice==='attending'?'not_attending':'attending')})}>Record meeting intent</button></>}
  </article>)}{message&&<p role="status">{message}</p>}</section>;
}
