'use client';

import {PetOwnerPracticeFeedback} from './PetOwnerPracticeFeedback';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Purpose='homework'|'progress';
type Content={label:string;date:string;edition:number;instructions:string;publicVideo:string}|{label:string;date:string;successes:number;attempts:number};
type Receipt={id:string;recordedAt:string};
type Base={releaseId:string;reportDigest:string;purpose:Purpose};
type Meta={grantId:string;sourceDigest:string;expiresAt:string;receipt:Receipt|null};
type View=Base&({state:'none'}|{state:'available';sourceDigest:string;content:Content}|(Meta&({state:'released';content:Content}|{state:'revoked'|'expired'|'stale'})));
const endpoint='/api/modules/pet-service-manager/industry-operations/owner-reports';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const instant=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=100;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const button={...buttonStyles.secondary,minHeight:44};
function content(v:unknown,purpose:Purpose):v is Content{
 const r=v as Content|null;
 if(!r||!text(r.label,100)||typeof r.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.date))return false;
 if(purpose==='homework')return 'edition' in r&&Object.keys(r).length===5&&Number.isSafeInteger(r.edition)&&r.edition>0&&
  text(r.instructions,2000)&&typeof r.publicVideo==='string'&&(r.publicVideo===''||/^https:\/\/(?:www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}|vimeo\.com\/[1-9]\d{5,11})$/.test(r.publicVideo));
 return 'successes' in r&&Object.keys(r).length===4&&count(r.successes)&&count(r.attempts)&&r.attempts>0&&r.successes<=r.attempts;
}
function parse(v:unknown,base:Base,manager:boolean):View|null{
 const x=v as View|null;
 if(!x||x.releaseId!==base.releaseId||x.reportDigest!==base.reportDigest||x.purpose!==base.purpose)return null;
 if(x.state==='none')return Object.keys(x).length===4?x:null;
 if(x.state==='available')return manager&&Object.keys(x).length===6&&digest(x.sourceDigest)&&content(x.content,x.purpose)?x:null;
 const valid=digest(x.sourceDigest)&&uuid(x.grantId)&&instant(x.expiresAt)&&(x.receipt===null||
  !!x.receipt&&Object.keys(x.receipt).length===2&&uuid(x.receipt.id)&&instant(x.receipt.recordedAt)&&x.receipt.recordedAt<x.expiresAt);
 if(!valid)return null;
 if(x.state==='released')return Object.keys(x).length===9&&content(x.content,x.purpose)&&Date.parse(x.expiresAt)>Date.now()?x:null;
 return manager&&['revoked','expired','stale'].includes(x.state)&&Object.keys(x).length===8?x:null;
}
export function PetOwnerPractice({tenantId,releaseId,reportDigest,manager,purpose}:{tenantId:string;releaseId:string;reportDigest:string;manager:boolean;purpose:Purpose}){
 const {user,captureIdentity}=useAuth();
 const [saved,setSaved]=useState<{view:View;current:()=>boolean;expires:number}|null>(null);
 const [busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const scope=JSON.stringify([user?.id,tenantId,releaseId,reportDigest,manager,purpose]);const latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setSaved(null);setConfirmed(false);setBusy(false);setMessage('');}
  clear();
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.expires?old:null),1000);
  return ()=>{window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);
   document.removeEventListener('visibilitychange',hidden);running.current?.abort();running.current=null;};
 },[scope,user]);
 const v=saved&&saved.current()&&Date.now()<saved.expires?saved.view:null;
 const action=manager?v?.state==='available'?'release':v&&['released','stale','expired'].includes(v.state)?'revoke':null:
  v?.state==='released'&&!v.receipt?'ack':null;
 async function run(write=false){
  if(!user||running.current||getActiveTenantId()!==tenantId||write&&(!confirmed||!v||!action))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctl;
  setBusy(true);setConfirmed(false);setSaved(null);setMessage('');
  const current=()=>identity()&&!ctl.signal.aborted&&latest.current===original&&getActiveTenantId()===tenantId;
  const base={releaseId,reportDigest,purpose},path=endpoint+(manager?'/admin/practice':'/practice');
  const query='?'+new URLSearchParams(base);
  async function fetchExact(body?:object){
   if(!current())throw Error();
   const res=await fetch(path+(body?'':query),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!res.ok||!current()||!res.headers.get('cache-control')?.includes('no-store'))throw Error();
   return res.json();
  }
  try{
   if(write&&v&&v.state!=='none'){
    const body={...base,sourceDigest:v.sourceDigest,confirmed:true,...(manager?{action}:{}),...('grantId' in v?{grantId:v.grantId}:{})};
    try{await fetchExact(body);}catch{/* a lost response is recovered only by exact GET */}
   }
   const r=parse(await fetchExact(),base,manager);if(!current())return;if(!r)throw Error();
   const expires=r.state==='released'?Math.min(Date.now()+60_000,Date.parse(r.expiresAt)):Date.now()+60_000;
   setSaved({view:r,current,expires});
   if(write&&v&&v.state!=='none'){
    const matching=r.state!=='none'&&r.sourceDigest===v.sourceDigest&&(!('grantId' in v)||'grantId' in r&&r.grantId===v.grantId);
    const ok=matching&&(action==='revoke'?r.state==='revoked':r.state==='released'&&(action==='release'||!!r.receipt));
    setMessage(ok?(action==='release'?'Exact separate release confirmed. Nothing sent.':action==='revoke'?'Exact purpose access revoked.':'Exact household acknowledgment recorded.'):
     'Action not confirmed. Recheck before another write.');
   }else if(r.state==='none')setMessage(manager?'No independent current evidence is ready for this purpose.':'No separate release is currently available.');
  }catch{if(current())setMessage('The exact current handoff could not be verified. No action is confirmed.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 const name=purpose==='homework'?'practice':'progress';
 return <section aria-label={manager?'Owner '+name+' release':'Owner '+name+' handoff'} style={{...cardStyle,minWidth:0,padding:12,display:'grid',gap:8,overflowWrap:'anywhere',border:'1px solid '+semantic.border}}>
  <h4 style={{margin:0}}>{purpose==='homework'?'Approved at-home practice':'Verified training progress'}</h4>
  <button type="button" style={button} disabled={busy} onClick={()=>void run()}>{manager?'Check approved '+name:'Check for '+name}</button>
  {v&&(v.state==='available'||v.state==='released')&&<div style={{display:'grid',gap:5}}>
   <strong>{v.content.label} · {v.content.date}</strong>
   {'edition' in v.content?<><span>Approved edition {v.content.edition}</span><p style={{whiteSpace:'pre-wrap',margin:0}}>{v.content.instructions}</p>
    {v.content.publicVideo&&<p style={{margin:0,overflowWrap:'anywhere'}}>Public video reference (not loaded): {v.content.publicVideo}</p>}</>:
    <p style={{margin:0}}>Verified measurement: {v.content.successes} of {v.content.attempts} successful attempts.</p>}
  </div>}
  {v&&'grantId' in v&&<>
   <p style={{margin:0}}>Status: {v.state} · Authorization expires {v.expiresAt}</p>
   {v.receipt?<p style={{margin:0}}>{manager?'Household acknowledged on ':'You acknowledged on '}{v.receipt.recordedAt}.</p>:<p style={{margin:0}}>No household acknowledgment recorded.</p>}
  </>}
  {action&&<><p style={{margin:0}}>{manager?'Sharing is limited to this verified original report recipient and this exact purpose. A separate release lasts seven days.':'Acknowledging means you received this exact information, not that practice was completed.'}</p>
   <label><input type="checkbox" disabled={busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
    {action==='release'?' I explicitly approve this exact '+name+' for this household recipient.':action==='revoke'?' I confirm withdrawing this exact '+name+' access.':' I read this exact '+name+' handoff.'}</label>
   <button type="button" disabled={!confirmed||busy} style={buttonStyles.primary} onClick={()=>void run(true)}>
    {action==='release'?'Release exact '+name:action==='revoke'?'Revoke exact '+name:'Acknowledge '+name}</button></>}
  {purpose==='homework'&&v?.state==='released'&&v.receipt&&<PetOwnerPracticeFeedback key={v.grantId+v.sourceDigest} tenantId={tenantId} manager={manager} pin={{releaseId,reportDigest,purpose:'homework',grantId:v.grantId,sourceDigest:v.sourceDigest}}/>}
  {message&&<p role="status" style={{margin:0}}>{message}</p>}
 </section>;
}
