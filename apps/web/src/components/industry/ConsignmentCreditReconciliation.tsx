'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const path='/api/modules/consignment/industry-operations/store-credit-reconciliation',money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'}),safe=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const keys=['entryCount','openingCents','issueCents','useCents','reverseIssueCents','reverseUseCents','closingCents'] as const;
type Money=Record<typeof keys[number],number>;type Line=Money&{accountCode:string;revision:number};type Preview={from:string;through:string;digest:string;lines:Line[];totals:Money&{accountCount:number}};
function verify(value:Preview,from:string,through:string){
 if(!value||value.from!==from||value.through!==through||typeof value.digest!=='string'||! /^[a-f0-9]{64}$/.test(value.digest)||!Array.isArray(value.lines)||value.lines.length>200||new Set(value.lines.map(r=>r.accountCode)).size!==value.lines.length||!value.totals||value.totals.accountCount!==value.lines.length)return false;
 const sums:Money={entryCount:0,openingCents:0,issueCents:0,useCents:0,reverseIssueCents:0,reverseUseCents:0,closingCents:0};
 for(const r of value.lines){if(!/^CR-[0-9A-F]{16}$/.test(r.accountCode)||!safe(r.revision)||r.revision<1||r.revision>250||r.entryCount>r.revision||!keys.every(k=>safe(r[k]))||r.openingCents+r.issueCents-r.useCents-r.reverseIssueCents+r.reverseUseCents!==r.closingCents)return false;for(const k of keys)sums[k]+=r[k];}
 return keys.every(k=>safe(sums[k])&&sums[k]===value.totals[k]);
}
export default function ConsignmentCreditReconciliation({tenantId,locked,onOpenAccount}:{tenantId:string;locked:boolean;onOpenAccount:(code:string)=>void}){
 const today=new Date().toISOString().slice(0,10),[from,setFrom]=useState(today.slice(0,8)+'01'),[through,setThrough]=useState(today),[view,setView]=useState<Preview|null>(null),[page,setPage]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const request=useRef<AbortController|null>(null);useEffect(()=>()=>request.current?.abort(),[]);
 const ready=!!from&&!!through&&from<=through&&Date.parse(through)-Date.parse(from)<=30*86400000&&through<=today;
 function change(){setView(null);setError('');setPage(0);}
 async function run(download=false){
  if(request.current||!ready||getActiveTenantId()!==tenantId||(download&&!view))return;const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');if(!download){setView(null);setPage(0);}
  try{const query=new URLSearchParams({from,through,...(download?{digest:view!.digest}:{})});const response=await fetch(path+(download?'.csv':'')+'?'+query,{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok)throw Error('Credit history changed, exceeds the review bound, or could not be verified. No partial totals are inferred.');
   if(!download){const result=await response.json();if(!verify(result,from,through))throw Error('Credit evidence did not match the exact account balances.');setView(result);return;}
   if(response.headers.get('X-Consignment-Credit-Digest')!==view!.digest)throw Error('The downloaded report does not match the reviewed credit digest.');
   const blob=await response.blob();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='consignment-credit-'+from+'-'+through+'.csv';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId){setError(e instanceof Error?e.message:'Credit reconciliation unavailable.');if(download)setView(null);}}finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <details style={panel}><summary>Reconcile recorded customer credit across accounts</summary><p>Review a bounded UTC period using retained externally evidenced customer credit records only. This is separate from consignor balances, actual payment, checkout tender and original account authorization.</p>
 <label>Credit records from<input type="date" value={from} max={today} disabled={busy} onChange={e=>{change();setFrom(e.target.value);}}/></label><label>Credit records through<input type="date" value={through} max={today} disabled={busy} onChange={e=>{change();setThrough(e.target.value);}}/></label>
 <button type="button" style={buttonStyles.secondary} disabled={busy||!ready} onClick={()=>void run()}>Verify recorded credit reconciliation</button>{error&&<p role="alert">{error}</p>}
 {view&&<section style={panel} aria-label="Verified recorded credit reconciliation"><strong>{view.totals.accountCount} account(s) · {view.totals.entryCount} entries in period</strong><span>Opening recorded credit {money(view.totals.openingCents)}</span><span>Recorded issues {money(view.totals.issueCents)} · external uses {money(view.totals.useCents)}</span><span>Reversed issues {money(view.totals.reverseIssueCents)} · reversed uses {money(view.totals.reverseUseCents)}</span><strong>Closing recorded credit {money(view.totals.closingCents)}</strong>
 <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void run(true)}>Download exact reviewed credit CSV</button>
 {view.lines.slice(page*20,page*20+20).map(r=><section key={r.accountCode} style={panel}><strong>{r.accountCode}</strong><span>Opening {money(r.openingCents)} · closing {money(r.closingCents)}</span><small>Issues {money(r.issueCents)} · uses {money(r.useCents)} · reversals {money(r.reverseIssueCents)} issue / {money(r.reverseUseCents)} use</small><button type="button" style={buttonStyles.secondary} disabled={locked||busy} onClick={()=>onOpenAccount(r.accountCode)}>Open this exact credit account</button></section>)}
 {view.lines.length>20&&<div><button type="button" disabled={page===0} onClick={()=>setPage(i=>i-1)}>Previous accounts</button> Page {page+1} <button type="button" disabled={(page+1)*20>=view.lines.length} onClick={()=>setPage(i=>i+1)}>Next accounts</button></div>}
 </section>}</details>;
}
