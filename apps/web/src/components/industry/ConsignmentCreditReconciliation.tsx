'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {creditPeriodEvidence,readCreditLedger,type CreditLedger,type CreditEntry} from './consignment-credit-proof';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const path='/api/modules/consignment/industry-operations/store-credit-reconciliation',money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'}),safe=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const keys=['entryCount','openingCents','issueCents','useCents','reverseIssueCents','reverseUseCents','closingCents'] as const;
type Money=Record<typeof keys[number],number>;type Line=Money&{accountCode:string;revision:number};type Preview={from:string;through:string;digest:string;lines:Line[];totals:Money&{accountCount:number}};
function exactCsv(v:Preview){
 const header=['row_type','from_utc','through_utc','source_sha256','opaque_account_code','history_revision','entry_count','opening_credit_cents','recorded_issue_cents','recorded_external_use_cents','reversed_issue_cents','reversed_use_cents','closing_recorded_credit_cents'];
 const fields=(r:Money)=>keys.map(k=>r[k]);
 return [header,['summary',v.from,v.through,v.digest,'','',...fields(v.totals)],...v.lines.map(r=>['account',v.from,v.through,v.digest,r.accountCode,r.revision,...fields(r)])].map(r=>r.join(',')).join('\r\n')+'\r\n';
}
function verify(value:Preview,from:string,through:string){
 if(!value||value.from!==from||value.through!==through||typeof value.digest!=='string'||! /^[a-f0-9]{64}$/.test(value.digest)||!Array.isArray(value.lines)||value.lines.length>200||new Set(value.lines.map(r=>r.accountCode)).size!==value.lines.length||!value.totals||value.totals.accountCount!==value.lines.length)return false;
 const sums:Money={entryCount:0,openingCents:0,issueCents:0,useCents:0,reverseIssueCents:0,reverseUseCents:0,closingCents:0};
 for(const r of value.lines){if(!/^CR-[0-9A-F]{16}$/.test(r.accountCode)||!safe(r.revision)||r.revision<1||r.revision>250||r.entryCount>r.revision||!keys.every(k=>safe(r[k]))||r.openingCents+r.issueCents-r.useCents-r.reverseIssueCents+r.reverseUseCents!==r.closingCents)return false;for(const k of keys)sums[k]+=r[k];}
 return keys.every(k=>safe(sums[k])&&sums[k]===value.totals[k]);
}
export default function ConsignmentCreditReconciliation({tenantId,locked,onOpenAccount}:{tenantId:string;locked:boolean;onOpenAccount:(code:string,original:CreditLedger)=>void}){
 const today=new Date().toISOString().slice(0,10),[from,setFrom]=useState(today.slice(0,8)+'01'),[through,setThrough]=useState(today),[view,setView]=useState<Preview|null>(null),[page,setPage]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[audit,setAudit]=useState<{digest:string;account:string;ledger:CreditLedger;entries:CreditEntry[]}|null>(null);
 const request=useRef<AbortController|null>(null);useEffect(()=>()=>request.current?.abort(),[]);
 const ready=!!from&&!!through&&from<=through&&Date.parse(through)-Date.parse(from)<=30*86400000&&through<=today;
 function change(){setView(null);setAudit(null);setError('');setPage(0);}
 async function run(download=false){
  if(request.current||!ready||getActiveTenantId()!==tenantId||(download&&!view))return;const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');if(!download){setView(null);setAudit(null);setPage(0);}
  try{const query=new URLSearchParams({from,through,...(download?{digest:view!.digest}:{})});const response=await fetch(path+(download?'.csv':'')+'?'+query,{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok)throw Error('Credit history changed, exceeds the review bound, or could not be verified. No partial totals are inferred.');
   if(!download){const result=await response.json();if(!verify(result,from,through))throw Error('Credit evidence did not match the exact account balances.');setView(result);return;}
   if(response.headers.get('X-Consignment-Credit-Digest')!==view!.digest)throw Error('The downloaded report does not match the reviewed credit digest.');
   const text=await response.text();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;if(!response.headers.get('Content-Type')?.startsWith('text/csv')||text!==exactCsv(view!))throw Error('Credit export rows do not match the reviewed original period. No CSV was downloaded.');const blob=new Blob([text],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='consignment-credit-'+from+'-'+through+'.csv';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId){setError(e instanceof Error?e.message:'Credit reconciliation unavailable.');if(download){setView(null);setAudit(null);}}}finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 async function auditAccount(line:Line){
  if(request.current||locked||!view||getActiveTenantId()!==tenantId)return;const source=view,ctl=new AbortController();request.current=ctl;setBusy(true);setAudit(null);setError('');
  try{const response=await fetch('/api/modules/consignment/industry-operations/store-credit/'+encodeURIComponent(line.accountCode),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});const raw=await response.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   const ledger=readCreditLedger(raw,line.accountCode),proof=ledger&&creditPeriodEvidence(ledger,source.from,source.through);if(!response.ok||!ledger||!proof||ledger.revision!==line.revision||!keys.every(k=>proof.amounts[k]===line[k]))throw Error('Original account history does not match the reviewed period. Refresh reconciliation before opening its history.');
   setAudit({digest:source.digest,account:line.accountCode,ledger,entries:proof.entries});
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Exact period account evidence unavailable.');}finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <details style={panel}><summary>Reconcile recorded customer credit across accounts</summary><p>Review a bounded UTC period using retained externally evidenced customer credit records only. This is separate from consignor balances, actual payment, checkout tender and original account authorization.</p>
 <label>Credit records from<input type="date" value={from} max={today} disabled={busy} onChange={e=>{change();setFrom(e.target.value);}}/></label><label>Credit records through<input type="date" value={through} max={today} disabled={busy} onChange={e=>{change();setThrough(e.target.value);}}/></label>
 <button type="button" style={buttonStyles.secondary} disabled={busy||!ready} onClick={()=>void run()}>Verify recorded credit reconciliation</button>{error&&<p role="alert">{error}</p>}
 {view&&<section style={panel} aria-label="Verified recorded credit reconciliation"><strong>{view.totals.accountCount} account(s) · {view.totals.entryCount} entries in period</strong><span>Opening recorded credit {money(view.totals.openingCents)}</span><span>Recorded issues {money(view.totals.issueCents)} · external uses {money(view.totals.useCents)}</span><span>Reversed issues {money(view.totals.reverseIssueCents)} · reversed uses {money(view.totals.reverseUseCents)}</span><strong>Closing recorded credit {money(view.totals.closingCents)}</strong>
 <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void run(true)}>Download exact reviewed credit CSV</button>
 {view.lines.slice(page*20,page*20+20).map(r=><section key={r.accountCode} style={panel}><strong>{r.accountCode}</strong><span>Opening {money(r.openingCents)} · closing {money(r.closingCents)}</span><small>Issues {money(r.issueCents)} · uses {money(r.useCents)} · reversals {money(r.reverseIssueCents)} issue / {money(r.reverseUseCents)} use</small><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={locked||busy} onClick={()=>void auditAccount(r)}>Verify exact account period entries</button>{audit&&audit.account===r.accountCode&&audit.digest===view.digest&&<section aria-label="Verified original credit account period evidence" style={panel}><strong>Verified exact account revision {audit.ledger.revision}</strong><small>Original period amount and entry classifications match independently read native history. Current recorded balance may include later entries.</small>{audit.entries.length?<ul>{audit.entries.map(e=><li key={e.id}>#{e.revision} {e.kind} {money(e.delta)} · {e.recordedAt.slice(0,10)} UTC · evidence {e.reference}{e.originalId&&<small> · original entry {e.originalId}</small>}</li>)}</ul>:<p>No entries in this period; opening credit derived from earlier records.</p>}<button type="button" style={buttonStyles.secondary} disabled={locked||busy} onClick={()=>onOpenAccount(r.accountCode,audit.ledger)}>Open this exact credit account</button></section>}</section>)}
 {view.lines.length>20&&<div><button type="button" disabled={page===0} onClick={()=>setPage(i=>i-1)}>Previous accounts</button> Page {page+1} <button type="button" disabled={(page+1)*20>=view.lines.length} onClick={()=>setPage(i=>i+1)}>Next accounts</button></div>}
 </section>}</details>;
}
