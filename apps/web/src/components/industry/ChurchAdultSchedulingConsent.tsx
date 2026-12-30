'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/church-ops/industry-operations/volunteer-interest/scheduling-consent';
type Proof={id:string;version:number;code:string;through:string};
type Consent={id:string;version:number;requestId:string;qualificationId:string;qualificationVersion:number;code:string;expiresAt:string;revokeRequestId:string|null;status:'active'|'expired'|'revoked'|'review-required'};
type View={tenantId:string;accountId:string;proofs:Proof[];consents:Consent[];receipt?:Consent};
type Command={requestId:string;qualificationId:string;qualificationVersion:number;adultConfirmed:true;consentEdition:'adult-role-scheduling-consent-v1';consentConfirmed:true}|{requestId:string;consentId:string;consentVersion:number;confirmed:true};
const id=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const ver=(v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>0;
function valid(v:View,t:string){return v?.tenantId===t&&id(v.accountId)&&Array.isArray(v.proofs)&&v.proofs.length<=100&&v.proofs.every(p=>id(p.id)&&ver(p.version)&&typeof p.code==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(p.through))&&
 Array.isArray(v.consents)&&v.consents.length<=100&&v.consents.every(c=>id(c.id)&&id(c.requestId)&&id(c.qualificationId)&&ver(c.qualificationVersion)&&ver(c.version)&&typeof c.code==='string'&&Number.isFinite(Date.parse(c.expiresAt))&&['active','revoked','expired','review-required'].includes(c.status));}
export default function ChurchAdultSchedulingConsent({disabled=false}:{disabled?:boolean}){
 const [view,setView]=useState<View|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[selected,setSelected]=useState(''),[agree,setAgree]=useState(false);
 const active=useRef<AbortController|null>(null),scope=useRef<{tenant:string;account:string}|null>(null),pending=useRef<Command|null>(null);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;scope.current=null;pending.current=null;setView(null);setBusy(false);setAgree(false);setSelected('');setNotice('Reload your current account and exact role consents.');};
 const hide=()=>{if(document.visibilityState!=='visible')clear();};const timer=window.setInterval(()=>{if(scope.current&&getActiveTenantId()!==scope.current.tenant)clear();},1000);
 window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
 return()=>{active.current?.abort();window.clearInterval(timer);window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[]);
 async function run(cmd?:Command,receiptOnly=false){
  const tenant=getActiveTenantId();if(!tenant||active.current||disabled||!navigator.onLine||document.visibilityState!=='visible')return;
  if(scope.current&&scope.current.tenant!==tenant){setView(null);scope.current=null;pending.current=null;return;}
  const c=new AbortController();active.current=c;setView(null);setBusy(true);setNotice('');setAgree(false);setSelected('');
  const timer=window.setTimeout(()=>c.abort(),12000);
  async function read(body?:Command){const r=await fetch(base+(body&&'consentId'in body?'/revoke':''),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,method:body?'POST':'GET',headers:{'X-Tenant-Id':tenant!,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||c.signal.aborted||getActiveTenantId()!==tenant)throw Error();const v:View=await r.json();
   if(!valid(v,tenant!)||scope.current&&scope.current.account!==v.accountId||c.signal.aborted||getActiveTenantId()!==tenant)throw Error();scope.current={tenant:tenant!,account:v.accountId};return v;}
  try{
   if(cmd&&!receiptOnly){pending.current=cmd;try{await read(cmd);}catch{/* read current own records, never repeat silently */}}
   const v=await read();setView(v);const p=pending.current;
   if(p){const receipt=v.consents.find(x=>'consentId'in p?x.id===p.consentId&&x.revokeRequestId===p.requestId&&x.version===p.consentVersion+1:x.requestId===p.requestId&&x.qualificationId===p.qualificationId&&x.qualificationVersion===p.qualificationVersion);
    if(receipt){pending.current=null;setNotice('Exact role consent record verified: '+receipt.status+'.');}else setNotice('Original command unconfirmed. Reload its current status; no replacement consent will be sent.');}
  }catch{if(active.current===c)setNotice('The scheduling-consent pilot is unavailable or current authorization could not be verified.');}
  finally{window.clearTimeout(timer);if(active.current===c){active.current=null;setBusy(false);}}
 }
 const proof=view?.proofs.find(p=>p.id===selected);
 return <details style={{border:'1px solid currentColor',borderRadius:12,padding:12,marginBlock:12}}><summary>Adult operational scheduling consent</summary>
  <p>For a currently verified, linked adult role only. Consent allows consideration for this exact role code, not automatic assignment, notification, child access or safeguarding clearance. Expires no later than 30 days or the role proof expiry. Withdrawal does not erase historical evidence or cancel a shift.</p>
  <button type="button" disabled={disabled||busy} onClick={()=>void run(undefined,true)}>{pending.current?'Check original consent':'Load my eligible role consents'}</button>
  {notice&&<p role="status">{notice}</p>}
  {view&&!pending.current&&<>
   <label>Exact current operational role <select value={selected} onChange={e=>{setSelected(e.target.value);setAgree(false);}}><option value="">Choose verified role</option>{view.proofs.map(p=><option key={p.id} value={p.id}>{p.code} · evidence through {p.through}</option>)}</select></label>
   <label style={{display:'block'}}><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)}/> I am an adult and consent to consideration for this exact operational role during the stated period, or explicitly confirm withdrawal of an existing consent.</label>
   <button type="button" disabled={disabled||busy||!proof||!agree||view.consents.some(c=>c.code===proof.code&&c.status==='active')} onClick={()=>proof&&void run({requestId:crypto.randomUUID(),qualificationId:proof.id,qualificationVersion:proof.version,adultConfirmed:true,consentEdition:'adult-role-scheduling-consent-v1',consentConfirmed:true})}>Grant exact scheduling consent</button>
   <ul>{view.consents.map(c=><li key={c.id}>{c.code} · {c.status} · through {new Date(c.expiresAt).toLocaleString()} {['active','review-required','expired'].includes(c.status)&&<button type="button" disabled={disabled||busy||!agree} onClick={()=>void run({requestId:crypto.randomUUID(),consentId:c.id,consentVersion:c.version,confirmed:true})}>Withdraw exact consent</button>}</li>)}</ul>
  </>}
 </details>;
}
