'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/native-import';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44},field={width:'100%',minHeight:44,boxSizing:'border-box'} as const;
const reasons={source_name_error:'Source display name error',source_species_error:'Source species error',source_name_and_species_error:'Source name and species error'} as const;
type Reason=keyof typeof reasons;type Species=''|'Dog'|'Cat'|'Other';
type Source={importRequestId:string;nativeId:string;correctedName:string;correctedSpecies:Species;reason:Reason};
type Historical={receiptId:string;requestId:string;namespace:string;rows:{nativeId:string;ref:string;kind:'household'|'pet';householdId:string|null;version:number;bindingId:string;created:boolean;newBinding:boolean}[]};
type Preview=Source&{tenantId:string;receiptId:string;namespace:string;ref:string;kind:'household'|'pet';bindingId:string;oldName:string;oldSpecies:Species;originalVersion:number;newVersion:number;retainedPets:number;reviewDigest:string};
type Receipt=Omit<Preview,'tenantId'|'retainedPets'>&{correctionReceiptId:string;commandId:string;recordedAt:string;currentVersion:number;currentName:string;currentSpecies:Species};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const hex=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const name=(x:unknown)=>typeof x==='string'&&x.length>0&&x.length<=100&&x.trim()===x&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(x)&&!/^[=+@-]/.test(x);
const same=(a:Source,b:Source)=>a.importRequestId===b.importRequestId&&a.nativeId===b.nativeId&&a.correctedName===b.correctedName&&a.correctedSpecies===b.correctedSpecies&&a.reason===b.reason;
export function PetImportCorrection({tenantId,ready,records,reload}:{tenantId:string;ready:boolean;records:IndustryRecord[];reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[original,setOriginal]=useState<{v:Historical;valid:()=>boolean;expires:number}|null>(null),[review,setReview]=useState<{v:Preview;valid:()=>boolean;expires:number}|null>(null),[saved,setSaved]=useState<{v:Receipt;valid:()=>boolean;expires:number}|null>(null);
 const [requestId,setRequestId]=useState(''),[nativeId,setNativeId]=useState(''),[correctedName,setCorrectedName]=useState(''),[correctedSpecies,setCorrectedSpecies]=useState<Species>(''),[reason,setReason]=useState<Reason|' '>(' ');
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[confirm,setConfirm]=useState(false),[recoveryId,setRecoveryId]=useState('');
 const intent=useRef<{source:Source;preview:Preview;commandId:string}|null>(null);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const historical=visible&&original?.valid()&&original.expires>Date.now()?original.v:null,preview=visible&&review?.valid()&&review.expires>Date.now()?review.v:null,receipt=visible&&saved?.valid()&&saved.expires>Date.now()?saved.v:null;
 const row=historical?.rows.find(r=>r.nativeId===nativeId&&r.created&&r.newBinding&&r.version===1);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setOriginal(null);setReview(null);setSaved(null);setMessage('');setConfirm(false);setRequestId('');setNativeId('');setCorrectedName('');setCorrectedSpecies('');setReason(' ');setRecoveryId('');intent.current=null;};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>{setOriginal(old=>old&&old.expires>Date.now()?old:null);setReview(old=>old&&old.expires>Date.now()?old:null);setSaved(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setMessage('');setConfirm(false);
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.json() as {error?:unknown};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=300?raw.error:'Correction unavailable. Reopen current evidence.');return raw;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Correction unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function reopen(){
  const p=requestId.trim();if(!uuid(p))return;setOriginal(null);setReview(null);setSaved(null);setNativeId('');
  void run(async(call,live)=>{const v=await call('/receipt?requestId='+p) as {tenantId:string;receipt:Historical},r=v.receipt;
   if(v.tenantId!==tenantId||!r||!uuid(r.receiptId)||r.requestId!==p||typeof r.namespace!=='string'||!Array.isArray(r.rows)||r.rows.length<1||r.rows.length>100||new Set(r.rows.map(x=>x.nativeId)).size!==r.rows.length||
    r.rows.some(x=>!uuid(x.nativeId)||!uuid(x.bindingId)||typeof x.ref!=='string'||!['household','pet'].includes(x.kind)||typeof x.created!=='boolean'||typeof x.newBinding!=='boolean'||!Number.isSafeInteger(x.version)||x.version<1))throw Error('Original import receipt does not match the requested command.');
   if(live())setOriginal({v:r,valid:live,expires:Date.now()+180000});});
 }
 function choose(id:string){setNativeId(id);setReview(null);setConfirm(false);setReason(' ');const n=records.find(x=>x.id===id&&x.tenantId===tenantId);setCorrectedName(n?.title??'');setCorrectedSpecies(n?.data.species==='Dog'||n?.data.species==='Cat'||n?.data.species==='Other'?n.data.species:'');}
 function check(){
  if(!row||!historical||reason===' '||!name(correctedName.trim())||row.kind==='pet'&&!correctedSpecies||row.kind==='household'&&correctedSpecies!=='')return;
  const p={importRequestId:historical.requestId,nativeId:row.nativeId,correctedName:correctedName.trim(),correctedSpecies,reason};setReview(null);setSaved(null);
  void run(async(call,live)=>{const v=await call('/correction/preview',p) as Preview;
   if(v.tenantId!==tenantId||!same(v,p)||v.receiptId!==historical.receiptId||v.namespace!==historical.namespace||v.ref!==row.ref||v.kind!==row.kind||v.bindingId!==row.bindingId||
    v.originalVersion!==row.version||v.newVersion!==row.version+1||!name(v.oldName)||!hex(v.reviewDigest)||!Number.isSafeInteger(v.retainedPets)||v.retainedPets<0||v.retainedPets>100)throw Error('Source correction review does not match the original import.');
   if(live())setReview({v,valid:live,expires:Date.now()+120000});});
 }
 function commit(){
  if(!preview||!confirm||intent.current)return;
  const source={importRequestId:preview.importRequestId,nativeId:preview.nativeId,correctedName:preview.correctedName,correctedSpecies:preview.correctedSpecies,reason:preview.reason};
  intent.current={source,preview,commandId:crypto.randomUUID()};setRecoveryId(intent.current.commandId);setReview(null);void recover(true);
 }
 async function recover(write=false){
  const expected=intent.current,commandId=expected?.commandId??recoveryId.trim();if(!uuid(commandId))return;
  await run(async(call,live)=>{if(write&&expected){try{await call('/correction',{...expected.source,commandId,reviewDigest:expected.preview.reviewDigest,confirmed:true});}catch{/* Read exact original command only. */}}
   const v=await call('/correction/receipt?commandId='+commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact source correction receipt found. Reopen the original import before a new review.');}return;}
   if(v.tenantId!==tenantId||!r||r.commandId!==commandId||!uuid(r.correctionReceiptId)||!uuid(r.receiptId)||!uuid(r.nativeId)||!uuid(r.bindingId)||r.newVersion!==r.originalVersion+1||r.currentVersion<r.newVersion||
    !name(r.correctedName)||!name(r.oldName)||!hex(r.reviewDigest)||!Number.isFinite(Date.parse(r.recordedAt))||
    expected&&(!same(r,expected.source)||r.reviewDigest!==expected.preview.reviewDigest||r.bindingId!==expected.preview.bindingId||r.receiptId!==expected.preview.receiptId))throw Error('Exact source correction receipt not confirmed.');
   if(live()){intent.current=null;setSaved({v:r,valid:live,expires:Date.now()+120000});setOriginal(null);setMessage('Corrected exact imported native identity. Original import and source mapping retained; no records deleted, reassigned or credited.');reload();}
  });
 }
 if(!visible)return null;
 return <details aria-label="Correct unused imported pet intake identity" style={panel}><summary>Correct unused imported pet intake identity</summary>
  <p>Correct a display-name or species error only on unused records created by your exact original import. Existing linked or subsequently used records require individual review. Original source mapping and import evidence stay unchanged; the correction records a new canonical source identity so future matching CSV rows reuse the same native UUID.</p>
  <label>Original native import command ID<input value={requestId} style={field} maxLength={36} onChange={e=>{setRequestId(e.target.value);setOriginal(null);setReview(null);setConfirm(false);}}/></label>
  <button type="button" style={button} disabled={!ready||busy||!uuid(requestId.trim())||!!intent.current} onClick={reopen}>Load original created records</button>
  {historical&&<><label>Exact imported record<select style={field} value={nativeId} onChange={e=>choose(e.target.value)}><option value="">Choose created native record</option>{historical.rows.filter(r=>r.created&&r.newBinding&&r.version===1).map(r=><option value={r.nativeId} key={r.nativeId}>{r.ref} | {records.find(x=>x.id===r.nativeId)?.title??r.kind}</option>)}</select></label>
   {row&&<><label>Corrected display name<input style={field} maxLength={100} value={correctedName} onChange={e=>{setCorrectedName(e.target.value);setReview(null);setConfirm(false);}}/></label>
    {row.kind==='pet'&&<label>Corrected species<select value={correctedSpecies} style={field} onChange={e=>{setCorrectedSpecies(e.target.value as Species);setReview(null);setConfirm(false);}}><option value="">Choose species</option><option>Dog</option><option>Cat</option><option>Other</option></select></label>}
    <label>Correction reason<select value={reason} style={field} onChange={e=>{setReason(e.target.value as Reason|' ');setReview(null);setConfirm(false);}}><option value=" ">Choose exact source error</option>{Object.entries(reasons).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <button type="button" style={button} disabled={!ready||busy||!name(correctedName.trim())||reason===' '||!!intent.current} onClick={check}>Review exact source identity correction</button></>}
  </>}
  {preview&&<section role="region" aria-label="Exact import correction preview" style={panel}><strong>{preview.ref} | {preview.kind}</strong>
   <p>{preview.oldName}{preview.oldSpecies?' ('+preview.oldSpecies+')':''} to {preview.correctedName}{preview.correctedSpecies?' ('+preview.correctedSpecies+')':''}</p>
   <p>Same native UUID {preview.nativeId}. Historical import preserved; {preview.retainedPets} original imported child records retained.</p>
   <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm this exact unused source identity correction.</label>
   <button type="button" style={button} disabled={!ready||busy||!confirm||!!intent.current} onClick={commit}>Apply exact import identity correction</button></section>}
  <label>Correction command ID for receipt recovery<input style={field} value={recoveryId} maxLength={36} disabled={!!intent.current||busy} onChange={e=>setRecoveryId(e.target.value)}/></label>
  <button type="button" style={button} disabled={!ready||busy||!uuid(recoveryId.trim())} onClick={()=>void recover()}>Recover exact correction receipt</button>
  {receipt&&<section role="region" aria-label="Recorded import identity correction" style={panel}><strong>{receipt.ref}: {receipt.oldName} to {receipt.correctedName}</strong>
   <p>Original receipt {receipt.receiptId}; correction receipt {receipt.correctionReceiptId}. Native ID retained at {receipt.nativeId}. Current name {receipt.currentName}.</p></section>}
  {message&&<p role="status">{message}</p>}
 </details>;
}
