'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {creditHeader,parsePetCreditReview,type CreditReview,type CreditReviewReceipt} from '../../../../../packages/sdk/src/pet-credit-review.js';
import type {IndustryRecord} from './useIndustryRecords';
import {petImportUuid} from '../../../../../packages/sdk/src/pet-native-migration.js';
const endpoint='/api/modules/pet-service-manager/industry-operations/native-import/credits';
const panel={...cardStyle,padding:'clamp(12px,3vw,20px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',maxWidth:'100%',minHeight:44,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const hex=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
type Source={importRequestId:string;asOf:string;csv:string;expectedCredits:number};
function inspect(view:CreditReview,tenant:string,source?:Source){
 if(!view||view.tenantId!==tenant||!hex(view.sourceDigest)||!hex(view.previewDigest)||!Array.isArray(view.rows)||!Array.isArray(view.reversal)||!petImportUuid.test(view.importRequestId))throw Error('Review could not be verified.');
 if(source){const local=parsePetCreditReview(source.csv);if(view.importRequestId!==source.importRequestId||view.asOf!==source.asOf||view.sourceTotal!==source.expectedCredits||view.repeated!==local.repeated||view.rows.length!==local.rows.length||
  local.rows.some((r,i)=>Object.keys(r).some(k=>r[k as keyof typeof r]!==view.rows[i][k as keyof typeof r])))throw Error('The review differs from the source.');}
 if(view.verifiedRows!==view.rows.filter(r=>r.nativeUnits!==null).length||
  view.nativeTotal!==(view.verifiedRows===view.rows.length?view.rows.reduce((n,r)=>n+(r.nativeUnits??0),0):null)||
  view.rows.some(r=>r.nativeUnits===null?r.delta!==null||r.state!=='unverified':r.delta!==r.units-r.nativeUnits||r.state!==(r.delta===0?'matched':'discrepancy')))throw Error('Review totals are inconsistent.');
 return view;
}
function Results({view}:{view:CreditReview}){
 return <section style={panel} aria-label="Credit comparison and correction readiness">
  <p>Source credits: {view.sourceTotal} | verified native credits: {view.nativeTotal??'Incomplete - do not total'} | {view.verifiedRows}/{view.rows.length} verified | {view.repeated} duplicate rows excluded.</p>
  {view.rows.map(r=><article key={r.ref} style={panel}><strong>{r.ref}: {r.state}</strong><p>{r.service} | {r.validFrom} to {r.validThrough}<br/>Household {r.householdRef}, pet {r.petRef}, package <code>{r.packageId}</code></p><p>Source {r.units} | native {r.nativeUnits??'Unverified'} | difference {r.delta??'Unknown'}</p><p>{r.reason}</p></article>)}
  <h4>Correction / reversal readiness (no deletion)</h4>
  <p>Existing linked records must be retained. For created records, first resolve dependent native objects through their own authorized workflows, then review the current record and retained source mapping individually. No automatic rollback or credit adjustment is authorized.</p>
  {view.reversal.map(r=><article key={r.ref} style={panel}><strong>{r.ref}: {r.state.replaceAll('_',' ')}</strong><p><code>{r.nativeId}</code> | Original version {r.originalVersion}; current {r.currentVersion??'missing'}</p>
   {r.dependencies.length===0?<p>No directly referenced records found in bounded native review; not a deletion clearance.</p>:<ul>{r.dependencies.map(d=><li key={d.id}>{d.kind} — {d.status}, version {d.version}<br/><code>{d.id}</code></li>)}</ul>}</article>)}
 </section>;
}
export default function PetCreditReviewDesk({tenantId,canManage,ready,records=[]}:{tenantId:string;canManage:boolean;ready:boolean;records?:IndustryRecord[]}){
 const {user,loading,captureIdentity}=useAuth(),[importId,setImportId]=useState(''),[csv,setCsv]=useState(''),[total,setTotal]=useState('0'),[asOf,setAsOf]=useState(new Date().toISOString().slice(0,10));
 const [preview,setPreview]=useState<{source:Source;view:CreditReview;id:string}|null>(null),[receipt,setReceipt]=useState<CreditReviewReceipt|null>(null),[command,setCommand]=useState(''),[find,setFind]=useState(''),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,canManage]),latest=useRef(scope);latest.current=scope;
 const visible=canManage&&!loading&&!!user&&getActiveTenantId()===tenantId;
 function invalidate(){setPreview(null);setConfirm(false);setReceipt(null);setMessage('');}
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setPreview(null);setConfirm(false);setReceipt(null);setMessage('');setImportId('');setCsv('');setTotal('0');setCommand('');setFind('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();active.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,current:()=>boolean)=>Promise<void>){
  if(!visible||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),current=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{if(!current())throw Error('Organization changed.');const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!current())throw Error('Exact request was not confirmed; preview again or reopen the receipt.');return response.json() as Promise<unknown>;};
  try{await fn(call,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'Review unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function review(){
  if(!ready||!petImportUuid.test(importId)||!/^(0|[1-9][0-9]{0,4}|100000)$/.test(total))return;
  try{if(parsePetCreditReview(csv).total!==Number(total))throw Error('Independent source total differs.');}catch(e){setMessage(e instanceof Error?e.message:'Invalid source.');return;}
  const source={importRequestId:importId,asOf,csv,expectedCredits:Number(total)};invalidate();
  void run(async(call,current)=>{const view=inspect(await call('/preview',source) as CreditReview,tenantId,source);if(current()){setPreview({source,view,id:crypto.randomUUID()});setMessage('Exact review only. Discrepancies can be recorded without posting any credits.');}});
 }
 function verify(raw:unknown,id:string,exact?:CreditReview){
  const body=raw as {tenantId:string;receipt:CreditReviewReceipt},r=body?.receipt;
  if(body?.tenantId!==tenantId||!r||r.requestId!==id||!petImportUuid.test(r.receiptId)||!Number.isFinite(Date.parse(r.recordedAt))||
   exact&&(r.sourceDigest!==exact.sourceDigest||r.previewDigest!==exact.previewDigest))throw Error('Exact receipt unavailable.');
  inspect(r,tenantId);return r;
 }
 function record(){
  if(!preview||!confirm||!ready)return;const exact=preview;setCommand(exact.id);setPreview(null);setConfirm(false);
  void run(async(call,current)=>{let saved:CreditReviewReceipt;try{saved=verify(await call('/record',{...exact.source,requestId:exact.id,sourceDigest:exact.view.sourceDigest,previewDigest:exact.view.previewDigest,confirmed:true}),exact.id,exact.view);}
   catch{if(!current())return;try{saved=verify(await call('/receipt?requestId='+exact.id),exact.id,exact.view);}catch{if(current())setMessage('Outcome unconfirmed. Preserve the command ID and reopen before another review.');return;}}
   if(current()){setReceipt(saved);setMessage('Immutable review recorded; no native credits, records or grants changed.');}});
 }
 if(!visible)return null;
 return <details style={panel} aria-label="Opening credit migration review"><summary>Opening-credit reconciliation and import reversal readiness</summary>
  <p>Use the command ID from your earlier native intake receipt. Compare a source balance to the exact currently mapped native pet package using current UTC date. Blank CSV permits a reversal-readiness review alone.</p>
  <label>Prior import command ID<input style={field} value={importId} disabled={busy} onChange={e=>{setImportId(e.target.value);invalidate();}}/></label>
  <label>Current UTC source snapshot date<input style={field} type="date" value={asOf} disabled={busy} onChange={e=>{setAsOf(e.target.value);invalidate();}}/></label>
  <details><summary>Opening credit CSV format</summary><pre style={{whiteSpace:'pre-wrap'}}>{creditHeader}</pre><p>Use exact mapped household and pet source refs, native package UUID, service (training/walking/in_home), original valid dates and unallocated credits.</p></details>
   <details><summary>Find exact native package UUID</summary><label>Package label search<input style={field} value={find} onChange={e=>setFind(e.target.value)}/></label>
   {find.trim()&&records.filter(r=>r.tenantId===tenantId&&r.kind==='visit_package'&&r.status==='issued'&&r.title.toLowerCase().includes(find.trim().toLowerCase())).slice(0,20).map(r=><p key={r.id}>{r.title} | {records.find(p=>p.id===r.data.petId&&p.tenantId===tenantId)?.title??'Pet'} | {String(r.data.serviceType??'Undated')}<br/><code>{r.id}</code></p>)}</details>
  <label>Opening credit CSV<textarea style={field} rows={6} maxLength={65536} value={csv} disabled={busy} onChange={e=>{setCsv(e.target.value);invalidate();}}/></label>
  <label>Independent source credit total<input style={field} inputMode="numeric" value={total} disabled={busy} onChange={e=>{setTotal(e.target.value);invalidate();}}/></label>
  <button style={button} disabled={!ready||busy||!petImportUuid.test(importId)} onClick={review}>Compare exact native balances and dependencies</button>
  {message&&<p role="status">{message}</p>}
  {preview&&<><p>Review command ID: <code>{preview.id}</code></p><Results view={preview.view}/><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm this exact comparison as a review only.</label><button style={button} disabled={!confirm||busy||!ready} onClick={record}>Record immutable migration review</button></>}
  <label>Credit review command ID<input style={field} value={command} disabled={busy} onChange={e=>{setCommand(e.target.value);setReceipt(null);}}/></label>
  <button style={button} disabled={busy||!petImportUuid.test(command)} onClick={()=>{setPreview(null);setReceipt(null);void run(async(call,current)=>{const saved=verify(await call('/receipt?requestId='+command),command);if(current()){setReceipt(saved);setMessage('Historical review reopened; current records may differ.');}});}}>Reopen migration review receipt</button>
  {receipt&&<><p>Receipt <code>{receipt.receiptId}</code> | {receipt.recordedAt}</p><Results view={receipt}/></>}
 </details>;
}
