'use client';

import {useEffect,useRef,useState} from 'react';
import {PetImportReversal} from './PetImportReversal';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {parsePetNativeImport,petImportReference,petImportUuid,type PetImportPreview,type PetImportReceipt} from '../../../../../packages/sdk/src/pet-native-migration.js';
import type {IndustryRecord} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/native-import';
const panel={...cardStyle,padding:'clamp(12px,3vw,20px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',maxWidth:'100%',minHeight:44,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&petImportUuid.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const integer=(v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=100;
const control=(v:string)=>/^(0|[1-9][0-9]?)$|^100$/.test(v)?Number(v):null;
type Source={namespace:string;csv:string;expectedHouseholds:number;expectedPets:number};
type Review={requestId:string;source:Source;preview:PetImportPreview};
const labels={create:'Create native record',link:'Link exact existing UUID',existing:'Already bound; no change',blocked:'Blocked; no import'};

function checkedPreview(raw:unknown,source:Source,tenant:string):PetImportPreview{
 const p=raw as PetImportPreview,local=parsePetNativeImport(source.csv);
 if(!p||p.tenantId!==tenant||p.namespace!==source.namespace||!hex(p.sourceDigest)||!hex(p.previewDigest)||
  p.households!==local.households||p.pets!==local.pets||p.repeated!==local.repeated||
  !Array.isArray(p.rows)||p.rows.length!==local.rows.length)throw Error('The preview did not match the exact local source.');
 const counts={created:0,linked:0,existing:0,blocked:0};
 for(const [index,row] of local.rows.entries()){
  const actual=p.rows[index];
  if(!actual||!Object.keys(row).every(k=>row[k as keyof typeof row]===actual[k as keyof typeof row])||
   !Object.hasOwn(labels,actual.action)||typeof actual.reason!=='string'||actual.reason.length>250||
   (actual.action==='link'||actual.action==='existing'?(!uuid(actual.recordId)||!Number.isInteger(actual.recordVersion)||actual.recordVersion!<=0):actual.recordId!==null||actual.recordVersion!==null))
   throw Error('The server preview has an unverified source row.');
  counts[actual.action==='create'?'created':actual.action==='link'?'linked':actual.action]++;
 }
 if(Object.keys(counts).some(k=>counts[k as keyof typeof counts]!==p[k as keyof typeof counts])||
  p.canCommit!==(counts.blocked===0&&counts.created+counts.linked>0))throw Error('Preview totals did not match the reviewed plan.');
 return p;
}
function checkedReceipt(raw:unknown,tenant:string,requestId:string,review?:Review):PetImportReceipt{
 const packet=raw as {tenantId?:string;receipt?:PetImportReceipt},r=packet?.receipt;
 if(packet?.tenantId!==tenant||!r||r.requestId!==requestId||!uuid(r.receiptId)||!petImportReference.test(r.namespace)||!hex(r.sourceDigest)||!hex(r.previewDigest)||!iso(r.recordedAt)||
  ![r.households,r.pets,r.repeated,r.created,r.linked,r.existing].every(integer)||!Array.isArray(r.rows)||r.rows.length!==r.households+r.pets||
  r.rows.some(x=>!x||!petImportReference.test(x.ref)||!['household','pet'].includes(x.kind)||!uuid(x.nativeId)||!uuid(x.bindingId)||
   !Number.isInteger(x.version)||x.version<1||typeof x.created!=='boolean'||typeof x.newBinding!=='boolean'||x.created&&!x.newBinding||
   (x.kind==='household'?x.householdId!==null:!uuid(x.householdId)||!r.rows.some(h=>h.kind==='household'&&h.nativeId===x.householdId)))||
  new Set(r.rows.map(x=>x.nativeId)).size!==r.rows.length||new Set(r.rows.map(x=>x.ref)).size!==r.rows.length||
  r.rows.filter(x=>x.kind==='household').length!==r.households||r.rows.filter(x=>x.kind==='pet').length!==r.pets||
  r.rows.filter(x=>x.created).length!==r.created||r.rows.filter(x=>x.newBinding&&!x.created).length!==r.linked||
  r.rows.filter(x=>!x.newBinding).length!==r.existing)throw Error('The exact saved receipt could not be verified.');
 if(review){
  const p=review.preview;
  if(r.sourceDigest!==p.sourceDigest||r.previewDigest!==p.previewDigest||r.namespace!==p.namespace||
   r.households!==p.households||r.pets!==p.pets||r.repeated!==p.repeated||r.created!==p.created||r.linked!==p.linked||r.existing!==p.existing||
   p.rows.some(x=>{const hit=r.rows.find(y=>y.ref===x.ref);return !hit||hit.kind!==x.kind||hit.created!==(x.action==='create')||
    hit.newBinding!==(x.action!=='existing')||(x.recordId!==null&&hit.nativeId!==x.recordId)||(x.recordVersion!==null&&hit.version!==x.recordVersion)||
    x.kind==='pet'&&hit.householdId!==r.rows.find(h=>h.ref===x.householdRef)?.nativeId;}))throw Error('Receipt does not match the exact approved import.');
 }
 return r;
}
async function request(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error('Organization changed.');
 const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal,
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error('The server did not confirm this exact request.');
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error('Organization changed.');
 return await response.json() as unknown;
}
export default function PetNativeImport({tenantId,canManage,ready,records,reload}:{tenantId:string;canManage:boolean;ready:boolean;records:IndustryRecord[];reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),[namespace,setNamespace]=useState(''),[csv,setCsv]=useState(''),[houses,setHouses]=useState(''),[pets,setPets]=useState('');
 const [review,setReview]=useState<Review|null>(null),[receipt,setReceipt]=useState<PetImportReceipt|null>(null),[confirmed,setConfirmed]=useState(false),
  [receiptId,setReceiptId]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[find,setFind]=useState('');
 const running=useRef<AbortController|null>(null);
 const visible=canManage&&!loading&&!!user&&getActiveTenantId()===tenantId;
 const scope=JSON.stringify([tenantId,user?.id,canManage]);
 const latest=useRef(scope);latest.current=scope;
 const invalidate=()=>{setReview(null);setConfirmed(false);setMessage('');};
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setBusy(false);setReview(null);setConfirmed(false);setReceipt(null);setMessage('');setCsv('');setNamespace('');setHouses('');setPets('');setReceiptId('');setFind('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);window.addEventListener('storage',clear);
  return ()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);window.removeEventListener('storage',clear);};
 },[scope]);
 async function run(work:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
  if(!visible||!user||running.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),current=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  running.current=ctl;setBusy(true);setMessage('');
  try{await work(ctl.signal,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'Could not verify the exact intake.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 function preview(){
  if(!ready||!petImportReference.test(namespace)||!csv)return;
  const h=control(houses),p=control(pets);if(h===null||p===null){setMessage('Enter independent household and pet source totals.');return;}
  const source={namespace,csv,expectedHouseholds:h,expectedPets:p};
  try{const local=parsePetNativeImport(csv);if(local.households!==h||local.pets!==p){setMessage('Independent totals differ from deduplicated source. Correct the batch before sending.');return;}}
  catch(e){setMessage(e instanceof Error?e.message:'Invalid source CSV.');return;}
  setReview(null);setReceipt(null);setConfirmed(false);
  void run(async(signal,current)=>{
   const result=checkedPreview(await request(tenantId,'/preview',signal,source),source,tenantId);
   if(current()){setReview({requestId:crypto.randomUUID(),source,preview:result});setMessage(result.canCommit?'Exact current native plan reviewed. Confirm only after checking every row.':result.blocked?'Blocked rows prevent the entire batch; nothing changed.':'All source references are already bound; nothing changed.');}
  });
 }
 function commit(){
  if(!review||!confirmed||!review.preview.canCommit||!ready)return;
  const exact=review;setConfirmed(false);setReceiptId(exact.requestId);setReview(null);
  void run(async(signal,current)=>{
   // One mutation only; recover an uncertain outcome using GET on its opaque
   // request ID rather than a second write, even after transport failure.
   let saved:PetImportReceipt;
   try{saved=checkedReceipt(await request(tenantId,'/commit',signal,{...exact.source,requestId:exact.requestId,sourceDigest:exact.preview.sourceDigest,previewDigest:exact.preview.previewDigest,confirmed:true}),tenantId,exact.requestId,exact);}
   catch{
    if(!current())return;
    try{saved=checkedReceipt(await request(tenantId,'/receipt?'+new URLSearchParams({requestId:exact.requestId}),signal),tenantId,exact.requestId,exact);}
    catch{if(current())setMessage('Import outcome unconfirmed. Keep the command ID and reopen its receipt before another import.');return;}
   }
   if(current()){setReceipt(saved);setCsv('');setMessage('Exact native intake receipt recorded. No financial or access records changed.');}
  });
 }
 function reopen(){
  if(!uuid(receiptId))return;
  const id=receiptId;setReview(null);setReceipt(null);setConfirmed(false);
  void run(async(signal,current)=>{const r=checkedReceipt(await request(tenantId,'/receipt?'+new URLSearchParams({requestId:id}),signal),tenantId,id);
   if(current()){setReceipt(r);setMessage('Exact historical import receipt reopened. Current native records may have changed since intake.');}});
 }
 if(!visible)return null;
 const matches=find.trim()?records.filter(r=>r.tenantId===tenantId&&r.status==='active'&&['household','pet_profile'].includes(r.kind)&&r.title.toLowerCase().includes(find.trim().toLowerCase())).slice(0,20):[];
 return <details aria-label="Reviewed native pet intake" style={panel}>
  <summary>Reviewed native household and pet CSV intake</summary>
  <p>Review up to 100 source rows. Only household and pet names, species, exact source references and optional native UUIDs are sent. This creates native records only after confirmation, with no payments, credits, grants, messages or automatic name matching.</p>
  <details><summary>CSV format and existing record lookup</summary>
   <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{'type,reference,household_ref,name,species,native_id\nhousehold,H-1,,Example household,,\npet,P-1,H-1,Example dog,Dog,\npet,P-2,H-1,Example cat,Cat,'}</pre>
   <p>Use a stable source-system namespace across batches. To link an existing native record, paste its exact UUID and use matching name, species and household. Existing dry-run headers may be used with empty pet_ref and opening_credits fields. Separate credit rows require financial reconciliation.</p>
   <label>Find exact active native record ID <input value={find} onChange={e=>setFind(e.target.value)} style={field}/></label>
   {matches.map(r=><p key={r.id}>{r.title} · {r.kind==='household'?'Household':records.find(h=>h.id===r.data.householdId)?.title??'Pet'}<br/><code>{r.id}</code></p>)}
  </details>
  <label>Source-system namespace<input value={namespace} onChange={e=>{setNamespace(e.target.value);invalidate();}} disabled={busy} maxLength={64} style={field}/></label>
  <label>Paste native intake CSV<textarea value={csv} onChange={e=>{setCsv(e.target.value);invalidate();}} disabled={busy} rows={7} maxLength={65536} style={field}/></label>
  <label>Independent household source total<input inputMode="numeric" value={houses} maxLength={3} disabled={busy} style={field} onChange={e=>{setHouses(e.target.value);invalidate();}}/></label>
  <label>Independent pet source total<input inputMode="numeric" value={pets} maxLength={3} disabled={busy} style={field} onChange={e=>{setPets(e.target.value);invalidate();}}/></label>
  <button style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||busy||!csv||!petImportReference.test(namespace)||control(houses)===null||control(pets)===null} onClick={preview}>Review exact native intake</button>
  {message&&<p role="status" style={{color:semantic.textMuted}}>{message}</p>}
  {review&&<section aria-label="Exact native intake plan" style={panel}>
   <p>Command ID (keep for recovery): <code>{review.requestId}</code></p>
   <p>{review.preview.households} households · {review.preview.pets} pets · {review.preview.repeated} exact repeats excluded</p>
   <p>{review.preview.created} to create · {review.preview.linked} existing UUIDs to bind · {review.preview.existing} already bound · {review.preview.blocked} blocked</p>
   {review.preview.rows.map(r=><article key={r.ref} style={panel}><strong>{r.ref} · {r.name} · {labels[r.action]}</strong><p>{r.kind==='pet'?r.species+' · Household ref '+r.householdRef:'Household'} · line {r.line}</p>
    {r.recordId&&<p>Exact native ID: <code>{r.recordId}</code> · version {r.recordVersion}</p>}<p>{r.reason}</p></article>)}
   <label><input type="checkbox" checked={confirmed} disabled={busy||!review.preview.canCommit} onChange={e=>setConfirmed(e.target.checked)}/> Confirm this exact all-or-none native intake plan; no financial or access changes.</label>
   <button style={button} disabled={!confirmed||!review.preview.canCommit||busy||!ready} onClick={commit}>Commit reviewed native intake</button>
  </section>}
  <label>Import command ID for receipt recovery<input value={receiptId} style={field} maxLength={36} disabled={busy} onChange={e=>{setReceiptId(e.target.value);setReceipt(null);}}/></label>
  <button style={button} disabled={!uuid(receiptId)||busy} onClick={reopen}>Reopen exact import receipt</button>
  {receipt&&<section aria-label="Recorded native intake receipt" style={panel}>
   <p><strong>Import receipt:</strong> {receipt.receiptId}<br/>Command ID: {receipt.requestId}<br/>Recorded at: {receipt.recordedAt}</p>
   <p>{receipt.households} households · {receipt.pets} pets · {receipt.created} created · {receipt.linked} linked · {receipt.existing} already bound · {receipt.repeated} repeats excluded.</p>
   <p>Historical source-to-native mappings at intake, not current balances or grants. No automatic removal; unused entirely newly created cohorts may be separately reviewed for explicit withdrawal. Keep the command ID above to reopen after refreshing the roster.</p>
   <button style={button} disabled={busy||!ready} onClick={reload}>Refresh native records</button>
   <PetImportReversal key={receipt.receiptId} tenantId={tenantId} original={receipt} ready={ready&&!busy} reload={reload}/>
   {receipt.rows.map(r=><p key={r.ref}>{r.ref} · {r.kind} · {r.created?'Created':r.newBinding?'Linked existing':'Already bound'}<br/>Native ID: <code>{r.nativeId}</code> · version {r.version}{r.householdId&&<> · Household ID: <code>{r.householdId}</code></>}</p>)}
  </section>}
 </details>;
}
