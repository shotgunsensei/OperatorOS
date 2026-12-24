'use client';

import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

const endpoint='/api/modules/consignment/industry-operations/consignor-portal';
const url='/app/consignor-statements';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const panel={...cardStyle,padding:12,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const secondary={...buttonStyles.secondary,minHeight:44};
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7,padding:8,boxSizing:'border-box'} as const;
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const totals=['openingCents','salePayableCents','recordedPaidCents','recordedReturnCents','adjustmentCents','closingCents'] as const;
type Statement=Record<typeof totals[number],number>&{month:string;periodStart:string;periodThrough:string};
type Document={statement:Statement;inventory:{asOf:string;lines:{label:string;sku:string|null;stage:'Received'|'On floor';askingCents:number}[]}};
type Pair={statementId:string;statementVersion:number;recipientId:string};
type Grant={id:string;version:number;expiresAt:string;snapshot:string};
type Manager=Pair&{tenantId:string;grant:Grant|null;state:'available'|'released'|'expired'|'revoked'|'stale';canRelease:boolean;
 recipient?:{userId:string;name:string;email:string;membershipId:string;accessId:string};consignorId?:string;consignorVersion?:number;
 sourceDigest?:string;snapshot?:string;priorGrantId?:string|null;document?:Document};
type OwnerGrant={grantId:string;expiresAt:string;document:Document};
function validDocument(v:unknown):v is Document{
 const d=v as Document|null;if(!d||Object.keys(d).length!==2)return false;
 const s=d.statement,i=d.inventory;if(!s||!i||Object.keys(s).length!==9||Object.keys(i).length!==2||
 !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(s.month)||s.periodStart!==s.month+'-01'||!day(s.periodStart)||!day(s.periodThrough)||
 !totals.every(k=>Number.isSafeInteger(s[k]))||s.salePayableCents<0||s.recordedPaidCents<0||s.recordedReturnCents<0||
 BigInt(s.openingCents)+BigInt(s.salePayableCents)-BigInt(s.recordedPaidCents)-BigInt(s.recordedReturnCents)+BigInt(s.adjustmentCents)!==BigInt(s.closingCents)||
 !day(i.asOf)||!Array.isArray(i.lines)||i.lines.length>25)return false;
 const [year,month]=s.month.split('-').map(Number);if(new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)!==s.periodThrough)return false;
 return i.lines.every(x=>!!x&&Object.keys(x).length===4&&text(x.label,72)&&(x.sku===null||text(x.sku,48))&&['Received','On floor'].includes(x.stage)&&positive(x.askingCents)&&x.askingCents<=99_999_999);
}
function matches(p:Pair,v:Manager){return p.statementId===v.statementId&&p.statementVersion===v.statementVersion&&p.recipientId===v.recipientId;}
function managerValue(v:unknown,p:Pair,t:string):Manager|null{
 const x=v as Manager|null;if(!x||x.tenantId!==t||!matches(p,x)||!['available','released','expired','revoked','stale'].includes(x.state)||typeof x.canRelease!=='boolean')return null;
 const g=x.grant;if(g!==null&&(!g||!uuid(g.id)||![1,2].includes(g.version)||!iso(g.expiresAt)||!sha(g.snapshot)))return null;
 if(x.state==='stale')return g&&!x.canRelease?x:null;
 if(x.state==='released'&&(!g||g.version!==1||x.canRelease||g.snapshot!==x.snapshot)||x.state!=='released'&&!x.canRelease)return null;
 const who=x.recipient;
 return who&&who.userId===p.recipientId&&uuid(who.membershipId)&&uuid(who.accessId)&&text(who.name,200)&&text(who.email,320)&&
 uuid(x.consignorId)&&positive(x.consignorVersion)&&sha(x.sourceDigest)&&sha(x.snapshot)&&
 (x.priorGrantId===null||uuid(x.priorGrantId))&&validDocument(x.document)?x:null;
}
async function api(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(getActiveTenantId()!==tenant||signal.aborted)throw Error();
 const res=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||signal.aborted||getActiveTenantId()!==tenant||!res.headers.get('cache-control')?.includes('no-store'))throw Error();
 const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenant)throw Error();return data;
}
function DocumentView({value}:{value:Document}){
 const s=value.statement;
 return <>
  <h4 style={{margin:0}}>Archived statement: {s.month}</h4>
  <p style={{margin:0}}>{s.periodStart} through {s.periodThrough} UTC. Historical close, not a current payment amount.</p>
  <ul style={{paddingLeft:18,margin:0}}>
   {([['Opening balance',s.openingCents],['Consignor share from recorded sales',s.salePayableCents],['Recorded payouts',s.recordedPaidCents],
    ['Recorded reversals',s.recordedReturnCents],['Recorded adjustments',s.adjustmentCents],['Balance at period close',s.closingCents]] as const)
    .map(([label,cents])=><li key={label}>{label}: {money(cents)}</li>)}
  </ul>
  <h4 style={{margin:0}}>Reviewed active stock as of {value.inventory.asOf} UTC</h4>
  <p style={{margin:0}}>{value.inventory.lines.length} active items. Asking prices are not payouts.</p>
  <ul style={{paddingLeft:18,margin:0}}>{value.inventory.lines.map((r,i)=><li key={i}>{r.label} · {r.sku??'Reference unavailable'} · {r.stage} · {money(r.askingCents)} asking</li>)}</ul>
 </>
}
export function ConsignorRelease({tenant,statement}:{tenant:string;statement:IndustryRecord}){
 const {user,captureIdentity}=useAuth();
 const [enabled,setEnabled]=useState(false),[recipient,setRecipient]=useState(''),[view,setView]=useState<Manager|null>(null);
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const p:Pair|null=uuid(recipient.trim())?{statementId:statement.id,statementVersion:statement.version,recipientId:recipient.trim()}:null;
 const scope=JSON.stringify([tenant,user?.id,p]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  setEnabled(false);if(!user||getActiveTenantId()!==tenant)return;
  const ctl=new AbortController(),identity=captureIdentity(user);
  void api(tenant,'/admin/availability',ctl.signal).then(v=>{if(identity()&&!ctl.signal.aborted&&v.tenantId===tenant&&v.enabled===true)setEnabled(true);}).catch(()=>{});
  return ()=>ctl.abort();
 },[user,tenant,captureIdentity]);
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;setView(null);setConfirmed(false);setBusy(false);setMessage('');}
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);running.current?.abort();running.current=null;};
 },[scope,user]);
 const currentView=p&&view&&matches(p,view)&&getActiveTenantId()===tenant?view:null;
 async function run(action:'review'|'release'|'revoke'){
  if(!p||!enabled||!user||running.current||getActiveTenantId()!==tenant)return;
  if(action==='release'&&(!confirmed||!currentView?.canRelease||!currentView.recipient||!currentView.document))return;
  if(action==='revoke'&&(!confirmed||currentView?.grant?.version!==1))return;
  const ctrl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctrl;
  setBusy(true);setView(null);setConfirmed(false);setMessage('');
  const alive=()=>identity()&&!ctrl.signal.aborted&&latest.current===original&&getActiveTenantId()===tenant;
  const q='?'+new URLSearchParams(Object.entries(p).map(([k,value])=>[k,String(value)]));
  try{
   if(action==='release')try{await api(tenant,'/admin',ctrl.signal,{...p,action,consignorId:currentView!.consignorId,consignorVersion:currentView!.consignorVersion,
    sourceDigest:currentView!.sourceDigest,snapshot:currentView!.snapshot,priorGrantId:currentView!.priorGrantId,membershipId:currentView!.recipient!.membershipId,
    accessId:currentView!.recipient!.accessId,confirmed:true});}catch{/* Read the exact result, never retry the write. */}
   if(action==='revoke')try{await api(tenant,'/admin',ctrl.signal,{action,grantId:currentView!.grant!.id,expectedVersion:currentView!.grant!.version,recipientId:p.recipientId,confirmed:true});}catch{/* Exact read only. */}
   const r=managerValue(await api(tenant,'/admin'+q,ctrl.signal),p,tenant);if(!alive())return;if(!r)throw Error();
   setView(r);
   if(action==='release')setMessage(r.state==='released'&&r.grant?.snapshot===currentView?.snapshot?'Exact document authorization released. Nothing was sent.':'Release not confirmed. Recheck before another action.');
   else if(action==='revoke')setMessage(r.grant?.id===currentView?.grant?.id&&r.grant?.version===2?'Exact document access revoked.':'Revocation not confirmed. Recheck before another action.');
   else if(r.state==='stale')setMessage('The prior authorization is no longer current. Revoke it before reviewing a new snapshot.');
  }catch{if(alive())setMessage('The exact statement, current stock or recipient could not be verified. No action confirmed.');}
  finally{if(running.current===ctrl){running.current=null;setBusy(false);}}
 }
 if(!enabled)return null;
 return <section aria-label="Private consignor document release" style={panel}>
  <h4 style={{margin:0}}>Consignor portal authorization</h4>
  <p style={{margin:0}}>One existing viewer account with no shop access. Review the complete statement and up to 25 valid active stock items. The exact authorization expires in seven days or stops if the source, date or membership changes. Nothing is sent.</p>
  <label>Verified consignor account user ID<input style={field} value={recipient} maxLength={36} autoComplete="off" disabled={busy} onChange={e=>setRecipient(e.target.value)}/></label>
  <button type="button" style={secondary} disabled={busy||!p} onClick={()=>void run('review')}>Review consignor account and document</button>
  {currentView&&<>
   {currentView.recipient&&currentView.document&&<><p>Recipient: {currentView.recipient.name} · {currentView.recipient.email}</p><DocumentView value={currentView.document}/></>}
   {currentView.grant&&<p>Document authorization: {currentView.state} · Expires {currentView.grant.expiresAt}</p>}
   {currentView.canRelease&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I verified this account belongs to this exact consignor and approve sharing every displayed field for this snapshot.</label>
    <button type="button" style={buttonStyles.primary} disabled={busy||!confirmed} onClick={()=>void run('release')}>Release exact consignor document</button></>}
   {!currentView.canRelease&&currentView.grant?.version===1&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I confirm withdrawing this exact authorization.</label>
    <button type="button" style={secondary} disabled={busy||!confirmed} onClick={()=>void run('revoke')}>Revoke exact consignor document</button></>}
  </>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
type View={value:OwnerGrant|true;expires:number;current:()=>boolean;scope:string};
function useCurrentPortal(mode:'entry'|'document'){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading,tenants,switchTenant}=useTenant();
 const tenant=activeTenant?.id??'';
 const scope=JSON.stringify([tenant,user?.id,activeRole]),latest=useRef(scope);latest.current=scope;
 const [requested,setRequested]=useState<string|null>(null),[saved,setSaved]=useState<View|null>(null),[busy,setBusy]=useState(false),[checked,setChecked]=useState(false);
 const [refresh,setRefresh]=useState(0);
 const eligible=!!user&&!!tenant&&activeRole==='viewer'&&!authLoading&&!loading;
 useEffect(()=>{
  setSaved(null);setChecked(false);setBusy(false);
  if(!eligible||!user||(mode==='document'&&requested!==scope))return;
  let stopped=false,controller:AbortController|null=null,timer:number|undefined,expiry:number|undefined;
  const identity=captureIdentity(user),who=user.id;
  const current=()=>!stopped&&identity()&&latest.current===scope&&getActiveTenantId()===tenant;
  function cancel(){controller?.abort();controller=null;if(timer!==undefined)window.clearTimeout(timer);if(expiry!==undefined)window.clearTimeout(expiry);
   timer=undefined;expiry=undefined;setSaved(null);setBusy(false);setChecked(false);}
  async function read(){
   if(!current()||document.visibilityState!=='visible'||!navigator.onLine){cancel();return;}
   controller?.abort();if(timer!==undefined)window.clearTimeout(timer);
   const ctl=new AbortController();controller=ctl;const limit=window.setTimeout(()=>ctl.abort(),5000);setBusy(true);
   let value:View['value']|null=null;
   try{
    const r=await api(tenant,mode==='entry'?'?entry=1':'',ctl.signal);
    if(r&&Object.keys(r).length===3&&r.tenantId===tenant&&r.recipientId===who){
     if(mode==='entry'&&r.active===1)value=true;
     if(mode==='document'&&r.grant&&Object.keys(r.grant).length===3&&uuid(r.grant.grantId)&&iso(r.grant.expiresAt)&&Date.parse(r.grant.expiresAt)>Date.now()&&validDocument(r.grant.document))value=r.grant;
    }
   }catch{/* fail closed */}
   window.clearTimeout(limit);
   if(controller!==ctl||!current()||document.visibilityState!=='visible'||!navigator.onLine)return;
   controller=null;setBusy(false);setChecked(true);
   if(expiry!==undefined)window.clearTimeout(expiry);
   if(value&&!ctl.signal.aborted){
    setSaved({value,expires:Date.now()+15000,current,scope});
    expiry=window.setTimeout(()=>setSaved(null),15000);
    timer=window.setTimeout(()=>void read(),10000);
   }else setSaved(null);
  }
  const visible=()=>{if(document.visibilityState==='visible')void read();else cancel();};
  const focus=()=>void read();
  window.addEventListener('offline',cancel);window.addEventListener('storage',cancel);window.addEventListener('focus',focus);window.addEventListener('online',focus);
  document.addEventListener('visibilitychange',visible);void read();
  return ()=>{stopped=true;controller?.abort();if(timer!==undefined)window.clearTimeout(timer);if(expiry!==undefined)window.clearTimeout(expiry);
   window.removeEventListener('offline',cancel);window.removeEventListener('storage',cancel);window.removeEventListener('focus',focus);window.removeEventListener('online',focus);document.removeEventListener('visibilitychange',visible);};
 },[mode,scope,tenant,user,captureIdentity,eligible,requested,refresh]);
 const shown=eligible&&saved?.scope===scope&&saved.current()&&Date.now()<saved.expires?saved.value:null;
 return {shown,user,tenant,tenants,eligible,busy,checked,load:()=>{setRequested(scope);setRefresh(n=>n+1);},switchShop:(id:string)=>{setSaved(null);setRequested(null);setChecked(false);void switchTenant(id);}};
}
export function ConsignorPortalEntry(){
 const portal=useCurrentPortal('entry');if(portal.shown!==true)return null;
 return <section aria-label="My consignor documents" style={panel}>
  <h2 style={{margin:0,fontSize:18}}>My consignor documents</h2><p style={{margin:0}}>One current document is explicitly shared with this signed account.</p>
  <Link href={url} prefetch={false} style={secondary}>Open my consignor statement and stock</Link>
 </section>;
}
export default function ConsignorPortal(){
 const portal=useCurrentPortal('document'),grant=portal.shown&&portal.shown!==true?portal.shown:null;
 return <main style={{maxWidth:'44rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:14,minWidth:0}}>
  <h1 style={{margin:0}}>My consignor statement and stock</h1>
  <p>Only an exact current statement and stock snapshot explicitly released to this verified account is available. It is not a shop workspace or a request for payment.</p>
  {portal.user&&<label>Shop<select value={portal.tenant} style={field} onChange={e=>portal.switchShop(e.target.value)}>
   <option value="">Choose shop</option>{portal.tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  <button type="button" style={buttonStyles.primary} disabled={!portal.eligible||portal.busy} onClick={portal.load}>Check my current document</button>
  {!grant&&<p role="status">{portal.checked?'No current consignor document is available. Ask the shop to review access.':'Check access to the selected shop.'}</p>}
  {grant&&Date.parse(grant.expiresAt)>Date.now()&&<article aria-label="Shared consignor document" style={panel}>
   <DocumentView value={grant.document}/><p>Authorization expires: {grant.expiresAt}</p>
  </article>}
  <p style={{color:semantic.textMuted}}>This page refreshes current access while visible, clears on disconnection or organization change, and does not store the document offline.</p>
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
