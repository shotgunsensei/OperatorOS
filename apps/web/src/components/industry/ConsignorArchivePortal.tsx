'use client';
import ConsignorRecipientLookup from './ConsignorRecipientLookup';
import ConsignorSelfWithdrawal from './ConsignorSelfWithdrawal';
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/consignment/industry-operations/consignor-portal/statement-history';
const panel={...cardStyle,display:'grid',padding:12,gap:9,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7,padding:8,boxSizing:'border-box'} as const;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
type Document={month:string;periodStart:string;periodThrough:string;openingCents:number;salePayableCents:number;recordedPaidCents:number;recordedReturnCents:number;adjustmentCents:number;closingCents:number};
type Grant={grantId:string;expiresAt:string;document:Document};
type Review={tenantId:string;statementId:string;statementVersion:number;recipientId:string;state:'available'|'released'|'stale'|'unavailable';canRelease:boolean;priorGrantId:string|null;
 grant:{id:string;version:number;expiresAt:string;receiptDigest:string;commandId:string|null;revokedByMe:boolean}|null;recipient?:{userId:string;name:string;email:string;membershipId:string;accessId:string};
 receiptId?:string;receiptDigest?:string;consignorId?:string;consignorVersion?:number;document?:Document};
function validDocument(d:unknown):d is Document{
 const x=d as Document|null;
 if(!x||Object.keys(x).length!==9||!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(x.month)||!day(x.periodStart)||!day(x.periodThrough)||x.periodStart!==x.month+'-01')return false;
 const [year,month]=x.month.split('-').map(Number);
 if(new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)!==x.periodThrough)return false;
 if(![x.openingCents,x.salePayableCents,x.recordedPaidCents,x.recordedReturnCents,x.adjustmentCents,x.closingCents].every(Number.isSafeInteger)||x.salePayableCents<0||x.recordedPaidCents<0||x.recordedReturnCents<0)return false;
 return BigInt(x.openingCents)+BigInt(x.salePayableCents)-BigInt(x.recordedPaidCents)-BigInt(x.recordedReturnCents)+BigInt(x.adjustmentCents)===BigInt(x.closingCents);
}
function validGrant(g:unknown):g is Grant{const x=g as Grant|null;return !!x&&Object.keys(x).length===3&&uuid(x.grantId)&&iso(x.expiresAt)&&Date.parse(x.expiresAt)>Date.now()&&validDocument(x.document);}
async function api(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||signal.aborted||getActiveTenantId()!==tenant||!r.headers.get('cache-control')?.includes('no-store'))throw Error();const v=await r.json();if(signal.aborted||getActiveTenantId()!==tenant)throw Error();return v;
}
function Archived({doc}:{doc:Document}){return <article style={panel}><h4>Archived period {doc.month}</h4><p>{doc.periodStart} through {doc.periodThrough} UTC</p>
 <p>Opening: {money(doc.openingCents)}</p><p>Recorded sale payable: {money(doc.salePayableCents)}</p><p>Recorded paid: {money(doc.recordedPaidCents)}</p>
 <p>Recorded returns: {money(doc.recordedReturnCents)}</p><p>Recorded adjustments: {money(doc.adjustmentCents)}</p>
 <p><strong>Balance at historical period close: {money(doc.closingCents)}</strong></p><small>This is a historical statement, not current balance, payout authority or a new payment. No stock data is included.</small></article>;}
export function ConsignorArchiveRelease({tenant,statement}:{tenant:string;statement:IndustryRecord}){
 const {user,captureIdentity}=useAuth();const [enabled,setEnabled]=useState(false),[recipient,setRecipient]=useState(''),[saved,setSaved]=useState<{view:Review;current:()=>boolean}|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null),scope=JSON.stringify([tenant,user?.id,statement.id,statement.version,recipient]),latest=useRef(scope);latest.current=scope;
 const current=saved?.current()&&saved.view.recipientId===recipient.trim()&&getActiveTenantId()===tenant?saved.view:null;
 useEffect(()=>{setEnabled(false);if(!user)return;const ctl=new AbortController(),identity=captureIdentity(user);
  void api(tenant,'/admin/availability',ctl.signal).then(v=>{if(identity()&&!ctl.signal.aborted&&v.tenantId===tenant&&v.enabled===true)setEnabled(true);}).catch(()=>{});return ()=>ctl.abort();},[tenant,user,captureIdentity]);
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setSaved(null);setConfirmed(false);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return ()=>{window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);running.current?.abort();running.current=null;};},[scope,user]);
 async function run(action:'review'|'release'|'revoke'){
  const recipientId=recipient.trim();if(!user||!uuid(recipientId)||running.current||!enabled||action!=='review'&&!confirmed)return;
  const ctrl=new AbortController(),identity=captureIdentity(user),key=scope;running.current=ctrl;setBusy(true);setMessage('');
  const alive=()=>identity()&&!ctrl.signal.aborted&&latest.current===key&&getActiveTenantId()===tenant;
  const pair={statementId:statement.id,statementVersion:statement.version,recipientId};const q='?'+new URLSearchParams({statementId:statement.id,statementVersion:String(statement.version),recipientId});
  let commandId:string|undefined;
  try{
   if(action==='release'){
    const v=current;if(!v?.canRelease||!v.recipient||!v.receiptDigest||!v.receiptId||!v.consignorId||!v.consignorVersion)throw Error();commandId=crypto.randomUUID();
    try{await api(tenant,'/admin',ctrl.signal,{...pair,action:'release',receiptId:v.receiptId,receiptDigest:v.receiptDigest,consignorId:v.consignorId,consignorVersion:v.consignorVersion,
      membershipId:v.recipient.membershipId,accessId:v.recipient.accessId,priorGrantId:v.priorGrantId,commandId,confirmed:true});}catch{/* read-only exact recovery, never resend */}
   }
   if(action==='revoke'){
    if(!current?.grant||current.grant.version!==1)throw Error();
    try{await api(tenant,'/admin',ctrl.signal,{action:'revoke',statementId:statement.id,recipientId,grantId:current.grant.id,expectedVersion:1,confirmed:true});}catch{/* read-only exact recovery */}
   }
   const v=await api(tenant,'/admin'+q,ctrl.signal) as Review;
   if(!alive()||v.tenantId!==tenant||v.statementId!==statement.id||v.statementVersion!==statement.version||v.recipientId!==recipientId||!['available','released','stale','unavailable'].includes(v.state)||typeof v.canRelease!=='boolean'||
    v.grant!==null&&(!uuid(v.grant.id)||![1,2].includes(v.grant.version)||!iso(v.grant.expiresAt)||!digest(v.grant.receiptDigest))||
    v.document&&(!validDocument(v.document)||v.receiptId!==statement.id||!digest(v.receiptDigest)||v.consignorId!==statement.data.consignorId||
      Object.entries(v.document).some(([field,value])=>statement.data[field]!==value))||
    ((v.canRelease||v.state==='released')&&!v.document))throw Error();
   setSaved({view:v,current:alive});setConfirmed(false);
   if(action==='release')setMessage(v.state==='released'&&v.grant?.commandId===commandId&&v.grant?.receiptDigest===current?.receiptDigest?'Exact archived statement access released. Nothing was sent.':'Release not confirmed. Recheck before another action.');
   if(action==='revoke')setMessage(v.grant?.id===current?.grant?.id&&v.grant?.version===2&&v.grant.revokedByMe?'Exact archived statement access revoked.':'Revocation not confirmed. Recheck before another action.');
  }catch{if(alive()){setSaved(null);setConfirmed(false);setMessage('The exact archived statement or recipient could not be verified. Recheck before continuing.');}}finally{if(running.current===ctrl){running.current=null;setBusy(false);}}
 }
 if(!enabled)return null;
 return <section aria-label="Private archived statement release" style={panel}><h4>Historical statement access</h4><p>Release only this independently verified archived statement, even when current stock has changed. This grants no current stock or payout access. Nothing is paid or sent.</p>
  <ConsignorRecipientLookup key={tenant+':'+statement.id} tenant={tenant} disabled={busy} onSelect={setRecipient}/>
  <label>Verified statement recipient account ID<input style={field} value={recipient} maxLength={36} disabled={busy} autoComplete="off" onChange={e=>setRecipient(e.target.value)}/></label>
  <button style={button} disabled={busy||!uuid(recipient.trim())} onClick={()=>void run('review')}>Review archived statement</button>
  {current&&<>{current.recipient&&<p>Verified recipient: {current.recipient.name} ({current.recipient.email})</p>}{current.document&&<Archived doc={current.document}/>}
  {current.state==='unavailable'&&<p>No exact verified archive is available for this statement.</p>}
  {current.state==='stale'&&<p>Prior statement-history authorization is stale. Revoke it before sharing again.</p>}
  {current.grant&&<p>Authorization: {current.state}; expires {current.grant.expiresAt}</p>}
  {current.canRelease&&current.document&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I verified this recipient belongs to the exact consignor and approve sharing only this archived statement.</label><button style={button} disabled={busy||!confirmed} onClick={()=>void run('release')}>Release exact archived statement</button></>}
  {!current.canRelease&&current.grant?.version===1&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> Withdraw this exact archived statement authorization.</label><button style={button} disabled={busy||!confirmed} onClick={()=>void run('revoke')}>Revoke archived statement access</button></>}</>}
  {message&&<p role="status">{message}</p>}</section>;
}
function useArchiveAccess(entry:boolean){
 const {user,loading:authLoading,captureIdentity}=useAuth(),{activeTenant,activeRole,loading}=useTenant();const tenant=activeTenant?.id??'';
 const key=JSON.stringify([tenant,user?.id,activeRole]),latest=useRef(key);latest.current=key;
 const [saved,setSaved]=useState<{value:true|Grant[];current:()=>boolean;expires:number}|null>(null);
 const eligible=!!user&&activeRole==='viewer'&&!!tenant&&!authLoading&&!loading;
 useEffect(()=>{
  setSaved(null);if(!eligible||!user)return;let stopped=false,ctl:AbortController|null=null,timer:number|undefined,expiry:number|undefined;
  const identity=captureIdentity(user),current=()=>!stopped&&identity()&&latest.current===key&&getActiveTenantId()===tenant;
  const clear=()=>{ctl?.abort();ctl=null;if(timer!==undefined)window.clearTimeout(timer);if(expiry!==undefined)window.clearTimeout(expiry);setSaved(null);};
  async function read(){
   if(!current()||document.visibilityState!=='visible'||!navigator.onLine){clear();return;}
   ctl?.abort();if(timer!==undefined)window.clearTimeout(timer);const req=new AbortController();ctl=req;const timeout=window.setTimeout(()=>req.abort(),5000);let result:true|Grant[]|null=null;
   try{const v=await api(tenant,entry?'?entry=1':'',req.signal);if(v&&Object.keys(v).length===3&&v.tenantId===tenant&&v.recipientId===user!.id){
    if(entry&&v.active===1)result=true;
    if(!entry&&Array.isArray(v.grants)&&v.grants.length>0&&v.grants.length<=12&&v.grants.every(validGrant)&&new Set(v.grants.map((g:Grant)=>g.grantId)).size===v.grants.length)result=v.grants;
   }}catch{/* fail closed */}window.clearTimeout(timeout);
   if(ctl!==req||!current()||document.visibilityState!=='visible'||!navigator.onLine)return;
   ctl=null;if(expiry!==undefined)window.clearTimeout(expiry);
   if(result&&!req.signal.aborted){setSaved({value:result,current,expires:Date.now()+15000});expiry=window.setTimeout(()=>setSaved(null),15000);timer=window.setTimeout(()=>void read(),10000);}else setSaved(null);
  }
  const visible=()=>{if(document.visibilityState==='visible')void read();else clear();};const focus=()=>void read();
  const accessChanged=()=>{clear();void read();};window.addEventListener('consignor-access-changed',accessChanged);window.addEventListener('offline',clear);window.addEventListener('storage',clear);window.addEventListener('focus',focus);window.addEventListener('online',focus);document.addEventListener('visibilitychange',visible);void read();
  return ()=>{stopped=true;ctl?.abort();if(timer!==undefined)window.clearTimeout(timer);if(expiry!==undefined)window.clearTimeout(expiry);window.removeEventListener('consignor-access-changed',accessChanged);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);window.removeEventListener('focus',focus);window.removeEventListener('online',focus);document.removeEventListener('visibilitychange',visible);};
 },[entry,key,tenant,user,captureIdentity,eligible]);
 return eligible&&saved?.current()&&Date.now()<saved.expires?saved.value:null;
}
export function ConsignorArchiveEntry(){const access=useArchiveAccess(true);if(access!==true)return null;return <section aria-label="My archived statement history" style={panel}><h2 style={{margin:0,fontSize:18}}>My archived statement history</h2><p>One or more immutable archived statements are specifically shared with this account.</p><Link href="/app/consignor-statements" prefetch={false} style={button}>Open my archived statements</Link></section>;}
export function ConsignorArchiveHistory(){const access=useArchiveAccess(false);if(!Array.isArray(access))return null;return <section aria-label="Shared archived statement history" style={panel}><h2>My archived statement history</h2><p>Only separately released, verified historical statements. No current stock, balance or payment authority is implied.</p>{access.filter(g=>Date.parse(g.expiresAt)>Date.now()).map(g=><div key={g.grantId}><ConsignorSelfWithdrawal scope="archive" grantId={g.grantId}><Archived doc={g.document}/><small>Authorization expires: {g.expiresAt}</small></ConsignorSelfWithdrawal></div>)}</section>;}
