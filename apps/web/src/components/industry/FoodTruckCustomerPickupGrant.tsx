'use client';

import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCustomerPickupGrant} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

type PendingIssue={grantId:string;tokenHash:string;token:string};
const panel={...cardStyle,padding:12,minWidth:0,display:'grid',gap:8} as const;
const button={...buttonStyles.secondary,minHeight:44} as const;
const input={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6,padding:8} as const;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function validGrant(value:unknown,state:'issued'|'revoked',id?:string):value is FoodCustomerPickupGrant{
  if(typeof value!=='object'||value===null)return false;
  const g=value as FoodCustomerPickupGrant;
  return uuid.test(g.grantId)&&(!id||g.grantId===id)&&g.state===state&&typeof g.expiresAt==='string'&&Number.isFinite(Date.parse(g.expiresAt))
    &&(state==='revoked'||Date.parse(g.expiresAt)>Date.now());
}
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const privateLink=(token:string)=>'https://operatoros.net/pickup-status#'+token;

/** Deliberate sharing from the exact original paid receipt. The un-hashed
 * secret never enters the server issue request, web storage or logs. */
export default function FoodTruckCustomerPickupGrant({tenant,station,receiptId}:{tenant:string;station:string;receiptId:string}){
  const [grant,setGrant]=useState<FoodCustomerPickupGrant|null|undefined>(undefined);
  const [busy,setBusy]=useState(false),[offline,setOffline]=useState(false),[problem,setProblem]=useState(''),[message,setMessage]=useState('');
  const [link,setLink]=useState(''),[pendingIssue,setPendingIssue]=useState<PendingIssue|null>(null);
  const [pendingRevoke,setPendingRevoke]=useState<string|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<PendingIssue|null>(null);
  const clearIssue=()=>{pending.current=null;setPendingIssue(null);};
  useEffect(()=>{
    const clear=(lost:boolean)=>{
      active.current?.abort();active.current=null;pending.current=null;
      setLink('');setPendingIssue(null);setPendingRevoke(null);setGrant(undefined);
      setBusy(false);setProblem('');setMessage('');setOffline(lost);
    };
    const lost=()=>clear(true),online=()=>clear(false),hidden=()=>{if(document.hidden)clear(!navigator.onLine);};
    if(!navigator.onLine)lost();
    window.addEventListener('offline',lost);window.addEventListener('online',online);
    document.addEventListener('visibilitychange',hidden);
    return ()=>{active.current?.abort();active.current=null;pending.current=null;
      window.removeEventListener('offline',lost);window.removeEventListener('online',online);document.removeEventListener('visibilitychange',hidden);};
  },[tenant,station,receiptId]);
  useEffect(()=>{
    if(!link)return;
    const timer=setTimeout(()=>setLink(''),60_000);
    return ()=>clearTimeout(timer);
  },[link]);
  useEffect(()=>{
    if(!grant)return;
    const timer=setTimeout(()=>{setLink('');setGrant(undefined);},Math.min(2_147_483_647,Math.max(0,Date.parse(grant.expiresAt)-Date.now())));
    return ()=>clearTimeout(timer);
  },[grant]);
  const canRun=()=>!active.current&&!offline&&navigator.onLine&&!document.hidden&&getActiveTenantId()===tenant;
  const start=()=>{const c=new AbortController();active.current=c;setBusy(true);setMessage('');setProblem('');return c;};
  const current=(c:AbortController)=>active.current===c&&!c.signal.aborted&&navigator.onLine&&!document.hidden&&getActiveTenantId()===tenant;
  const finish=(c:AbortController)=>{if(active.current===c){active.current=null;setBusy(false);}};
  async function check(){
    if(!canRun()||pending.current||pendingRevoke)return;
    const c=start();setLink('');setGrant(undefined);
    try{
      const result=await api.customerPickupGrant(tenant,station,receiptId,c.signal);
      if(!current(c))return;
      if(result.grant!==null&&!validGrant(result.grant,'issued'))throw Error();
      setGrant(result.grant);
    }catch{if(current(c))setProblem('No verified sharing access. First add this paid pickup, or check with a manager.');}
    finally{finish(c);}
  }
  async function issue(action:'issue'|'verify',fresh:boolean){
    if(!canRun()||pendingRevoke||(fresh&&(pending.current||grant!==null)))return;
    const c=start();setLink('');
    try{
      if(fresh){
        const grantId=crypto.randomUUID(),secret=hex(crypto.getRandomValues(new Uint8Array(32)));
        const tokenHash=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secret))));
        if(!current(c))return;
        pending.current={grantId,tokenHash,token:grantId+'.'+secret};setPendingIssue(pending.current);
      }
      const saved=pending.current;
      if(!saved||!current(c))return;
      const response=await api.customerPickupGrantCommand(tenant,station,receiptId,action,{grantId:saved.grantId,tokenHash:saved.tokenHash},c.signal);
      if(!current(c))return;
      if(!validGrant(response,'issued',saved.grantId))throw Error();
      setGrant(response);setLink(privateLink(saved.token));clearIssue();
      setMessage('Private status link confirmed. Give it only to the customer.');
    }catch{
      if(current(c))setProblem(pending.current?'Original sharing request unconfirmed. Check the exact request before sharing or retrying.':'Could not start a secure sharing request.');
    }finally{finish(c);}
  }
  async function revoke(action:'revoke'|'verify-revoked'){
    if(!canRun()||pending.current)return;
    const id=pendingRevoke??grant?.grantId;
    if(!id)return;
    const c=start();setLink('');setPendingRevoke(id);
    try{
      const response=await api.customerPickupGrantCommand(tenant,station,receiptId,action,{grantId:id},c.signal);
      if(!current(c))return;
      if(!validGrant(response,'revoked',id))throw Error();
      setPendingRevoke(null);setGrant(undefined);setMessage('Private status link revoked. Check sharing access before issuing another.');
    }catch{if(current(c))setProblem('Revocation is unconfirmed. Check the exact original revocation; do not create another link.');}
    finally{finish(c);}
  }
  return <section aria-label="Private customer pickup status" style={panel}>
    <h4 style={{margin:0}}>Share private pickup status</h4>
    <p>Optional. Only the customer with the private link can check whether this paid order is ready. No name, contact, payment or order details are shared. Access expires within 45 minutes and ends when the pickup is collected, refunded, dismissed or no longer eligible.</p>
    <button type="button" style={button} disabled={busy||offline||!!pendingIssue||!!pendingRevoke} onClick={()=>void check()}>Check sharing access</button>
    {grant===null&&!pendingIssue&&!pendingRevoke&&<button type="button" style={button} disabled={busy||offline} onClick={()=>void issue('issue',true)}>Issue private status link</button>}
    {pendingIssue&&<div style={{display:'grid',gap:6}}>
      <button type="button" style={button} disabled={busy||offline} onClick={()=>void issue('verify',false)}>Check original sharing request</button>
      <button type="button" style={button} disabled={busy||offline} onClick={()=>void issue('issue',false)}>Retry the same sharing request</button>
    </div>}
    {grant&&<div>Sharing active until {new Date(grant.expiresAt).toLocaleTimeString()}. A previously issued link cannot be recovered from the server.</div>}
    {link&&grant&&!pendingRevoke&&<div style={{display:'grid',gap:6}}>
      <label>Private status link<input style={input} value={link} readOnly autoComplete="off" spellCheck={false}/></label>
      <button type="button" style={button} disabled={busy||offline} onClick={()=>{if(!navigator.clipboard){setProblem('Copy unavailable. Select the private link above.');return;}void navigator.clipboard.writeText(link).then(()=>setMessage('Private link copied. Give it only to the customer.'),()=>setProblem('Copy unavailable. Select the private link above.'));}}>Copy private status link</button>
      <button type="button" style={button} onClick={()=>setLink('')}>Hide private link</button>
    </div>}
    {grant&&!pendingRevoke&&!pendingIssue&&<button type="button" style={button} disabled={busy||offline} onClick={()=>void revoke('revoke')}>Revoke private status link</button>}
    {pendingRevoke&&<div style={{display:'grid',gap:6}}>
      <button type="button" style={button} disabled={busy||offline} onClick={()=>void revoke('verify-revoked')}>Check original revocation</button>
      <button type="button" style={button} disabled={busy||offline} onClick={()=>void revoke('revoke')}>Retry the same revocation</button>
    </div>}
    {offline&&<p role="status">Offline. Sharing access is not verified.</p>}
    {message&&<p role="status">{message}</p>}
    {problem&&<p role="alert">{problem}</p>}
  </section>;
}
