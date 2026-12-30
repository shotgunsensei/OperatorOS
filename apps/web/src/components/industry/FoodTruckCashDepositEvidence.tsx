'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import type {FoodCashCustodyManifestReceipt,FoodCashDepositEvidenceDesk,FoodCashDepositEvidenceInput,FoodCashDepositEvidenceReceipt} from '@/lib/food-shift-journal';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const ref=(v:unknown)=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(v);
const utcDay=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00.000Z'))&&new Date(v+'T00:00:00.000Z').toISOString().slice(0,10)===v;
function cents(text:string){if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(text))return null;const [a,b='']=text.split('.'),n=Number(a)*100+Number(b.padEnd(2,'0'));return Number.isSafeInteger(n)&&n>0&&n<=999999999?n:null;}
type Marker={id:string;input:FoodCashDepositEvidenceInput};
function validMarker(m:Marker,manifest:FoodCashCustodyManifestReceipt){const i=m?.input;return !!i&&id(m.id)&&id(i.expectedActorId)&&i.manifestId===manifest.id&&hash(i.basis)&&ref(i.reference)&&
 Number.isSafeInteger(i.amountCents)&&i.amountCents>0&&i.amountCents<=manifest.snapshot.preparedCents&&utcDay(i.observedUtcDate)&&typeof i.note==='string'&&i.note.length>=5&&i.note.length<=240&&i.reviewed===true;}
function exact(r:FoodCashDepositEvidenceReceipt,m:Marker,manifest:FoodCashCustodyManifestReceipt){const i=m.input;return r.id===m.id&&r.stationId===manifest.stationId&&
 r.drawerId===manifest.drawerId&&r.manifestId===manifest.id&&r.actorId===i.expectedActorId&&r.basis===i.basis&&r.reference===i.reference&&
 r.amountCents===i.amountCents&&r.observedUtcDate===i.observedUtcDate&&r.note===i.note&&r.verification==='manager-observed-external-receipt';}
export default function FoodTruckCashDepositEvidence({tenant,manifest}:{tenant:string;manifest:FoodCashCustodyManifestReceipt}){
 const {stationId:station,drawerId:drawer}=manifest,key='food-deposit-evidence-v1:'+tenant+':'+manifest.id,lock=useRef(false);
 const [desk,setDesk]=useState<FoodCashDepositEvidenceDesk|null>(null),[pending,setPending]=useState<Marker|null>(null),[ready,setReady]=useState(false),
 [blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[checked,setChecked]=useState(false);
 useEffect(()=>{setReady(false);setPending(null);setBlocked(false);try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!validMarker(m,manifest))throw Error();setPending(m);}}catch{setBlocked(true);}finally{setReady(true);}},[key,manifest.id]);
 const current=()=>getActiveTenantId()===tenant&&navigator.onLine;
 async function load(){const v=await api.cashDepositEvidence(tenant,station,drawer);if(!current()||v.stationId!==station||v.drawerId!==drawer||v.manifestId!==manifest.id||
  v.preparedCents!==manifest.snapshot.preparedCents||!id(v.actorId)||!hash(v.basis)||!utcDay(v.earliestUtcDate)||!Number.isSafeInteger(v.remainingCents)||v.remainingCents<0||
  typeof v.canRecord!=='boolean'||!Array.isArray(v.reviews)||v.reviews.length>100)throw Error('Unverified deposit evidence');
  let rest=v.preparedCents;const refs=new Set([manifest.reference,manifest.snapshot.remainingDrawer.reference,...manifest.snapshot.drops.map(d=>d.reference)]);
  for(const [i,r] of v.reviews.entries()){if(!id(r.id)||!id(r.actorId)||r.actorId===manifest.actorId||!hash(r.basis)||r.stationId!==station||r.drawerId!==drawer||
   r.manifestId!==manifest.id||r.sequence!==i+1||r.preparedCents!==v.preparedCents||r.verification!=='manager-observed-external-receipt'||!ref(r.reference)||refs.has(r.reference)||
   !Number.isSafeInteger(r.amountCents)||r.amountCents<=0||r.amountCents>rest||r.remainingCents!==rest-r.amountCents||!utcDay(r.observedUtcDate)||
   r.observedUtcDate<v.earliestUtcDate||!Number.isFinite(Date.parse(r.recordedAt))||typeof r.note!=='string')throw Error('Unverified deposit history');
   rest=r.remainingCents;refs.add(r.reference);}
  if(rest!==v.remainingCents||v.canRecord&&(v.actorId===manifest.actorId||rest===0))throw Error('Unverified remaining custody amount');
  setDesk(v);setChecked(false);return v;
 }
 async function run(fn:()=>Promise<void>){if(lock.current||!current()||!ready||blocked)return;lock.current=true;setBusy(true);setMessage('');try{await fn();}catch{setMessage('Exact outside deposit evidence could not be verified. No bank transaction is initiated. Check the original retained reference before recording anything else.');}finally{lock.current=false;setBusy(false);}}
 async function save(m:Marker,readOnly=false){await run(async()=>{if(!validMarker(m,manifest))throw Error();const fresh=await load();if(fresh.actorId!==m.input.expectedActorId)throw Error('Wrong manager');
  let saved=fresh.reviews.find(r=>r.id===m.id);
  if(!saved){if(readOnly){setMessage('No matching observation is recorded at this check. Retry the exact saved reference only if the outside receipt was independently observed.');return;}
    if(!fresh.canRecord||fresh.basis!==m.input.basis||m.input.amountCents>fresh.remainingCents)throw Error('Changed basis');
    if(sessionStorage.getItem(key)!==JSON.stringify(m))throw Error('Changed marker');
    saved=await api.recordCashDepositEvidence(tenant,station,drawer,m.id,m.input);}
  if(!current()||!exact(saved,m,manifest)||sessionStorage.getItem(key)!==JSON.stringify(m))throw Error('Wrong original result');
  const verified=await load();if(!verified.reviews.some(r=>exact(r,m,manifest)))throw Error('Unconfirmed history');
  sessionStorage.removeItem(key);setPending(null);setMessage('Original external receipt observation recorded and reconciled to this internal package. No bank account was accessed and no cash or ledger amount changed.');
 });}
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!desk?.canRecord||!checked||busy||pending||blocked||!current())return;
  const f=new FormData(e.currentTarget),amountCents=cents(String(f.get('amount')??'')),reference=String(f.get('reference')??'').trim().toUpperCase();
  const date=String(f.get('date')??''),note=String(f.get('note')??'').trim();
  if(!amountCents||amountCents>desk.remainingCents||!ref(reference)||!utcDay(date)||date<desk.earliestUtcDate||date>new Date().toISOString().slice(0,10)||note.length<5||note.length>240)return;
  const m={id:crypto.randomUUID(),input:{expectedActorId:desk.actorId,manifestId:manifest.id,basis:desk.basis,reference,amountCents,observedUtcDate:date,note,reviewed:true as const}};
  try{if(sessionStorage.getItem(key)!==null)throw Error();sessionStorage.setItem(key,JSON.stringify(m));setPending(m);void save(m);}catch{setBlocked(true);}
 }
 function download(){if(!desk||!current())return;void run(async()=>{const fresh=await load();if(fresh.basis!==desk.basis)throw Error();const url=URL.createObjectURL(new Blob([JSON.stringify({format:'operatoros-cash-deposit-observation-v1',notBankVerified:true,...fresh},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='deposit-evidence-'+manifest.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});}
 return <section aria-label="External deposit receipt reconciliation" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4 style={{margin:0}}>Reconcile separately observed deposit receipts</h4><p>A different manager records the amount and opaque reference from an outside bank receipt actually observed. This matches internal custody, not sales, electronic bank verification, a funds transfer, or an accounting posting. Never include account numbers or customer data.</p>
  {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">The saved original observation is unavailable. Resolve it before recording another.</p>}
  <button type="button" style={button} disabled={!ready||busy||blocked||!!pending} onClick={()=>void run(async()=>{await load();})}>Review deposit evidence against package</button>
  {pending&&<><button type="button" style={button} disabled={busy||blocked} onClick={()=>void save(pending,true)}>Check original deposit observation</button><button type="button" style={button} disabled={busy||blocked} onClick={()=>void save(pending)}>Retry exact observed deposit evidence</button></>}
  {desk&&<><p>Prepared custody {money(desk.preparedCents)} · Matched observed receipts {money(desk.preparedCents-desk.remainingCents)}</p>
   <strong>Custody still without matched deposit evidence {money(desk.remainingCents)}</strong>
   {desk.reviews.map(r=><article key={r.id} style={{...cardStyle,padding:8}}><strong>{money(r.amountCents)} · {r.reference}</strong><p>Observed receipt date {r.observedUtcDate} UTC. {r.note}</p><small>Observation {r.id} · {r.recordedAt}</small></article>)}
   {desk.reviews.length>0&&<button type="button" style={button} disabled={busy||!!pending} onClick={download}>Download verified custody observation journal</button>}
   {!desk.canRecord&&desk.remainingCents>0&&<p>A manager independent of the original cashier and package preparer is required, or the observation limit has been reached.</p>}
   {desk.canRecord&&!pending&&<form onSubmit={submit} style={{display:'grid',gap:8}} onChange={()=>setChecked(false)}>
    <label>Outside receipt amount (USD)<input name="amount" inputMode="decimal" required maxLength={10} disabled={busy}/></label>
    <label>Opaque external receipt reference<input name="reference" required minLength={6} maxLength={40} disabled={busy}/></label>
    <label>Observed receipt date (UTC)<input name="date" type="date" min={desk.earliestUtcDate} max={new Date().toISOString().slice(0,10)} required disabled={busy}/></label>
    <label>Independent observation note<textarea name="note" minLength={5} maxLength={240} required disabled={busy}/></label>
    <label><input type="checkbox" checked={checked} onChange={e=>{e.stopPropagation();setChecked(e.currentTarget.checked);}} disabled={busy}/> I independently observed this exact receipt and confirm this amount belongs only to the specified custody package.</label>
    <button style={button} disabled={!checked||busy||blocked}>Record immutable external receipt observation</button>
   </form>}
  </>}
 </section>;
}
