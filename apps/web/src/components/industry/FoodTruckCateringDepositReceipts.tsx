'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCateringDepositReceipt,type FoodCateringDepositReceiptInput,type FoodCateringDepositReceipts} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const hash=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const uuid=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const ref=(s:unknown)=>typeof s==='string'&&/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(s);
const methods=['external_bank','external_processor','external_cash_receipt'];
type Marker={id:string;input:FoodCateringDepositReceiptInput};
const valid=(m:Marker)=>!!m?.input&&uuid(m.id)&&uuid(m.input.expectedActorId)&&hash(m.input.basis)&&ref(m.input.reference)&&
 Number.isInteger(m.input.observedCents)&&m.input.observedCents>0&&m.input.observedCents<=100000000&&Number.isFinite(Date.parse(m.input.observedAt))&&
 methods.includes(m.input.method)&&m.input.witnessedExternalReceipt===true;
const matches=(r:FoodCateringDepositReceipt,m:Marker,inquiry:string,quote:string)=>r.id===m.id&&r.inquiryId===inquiry&&r.quoteId===quote&&
 r.actorId===m.input.expectedActorId&&r.basis===m.input.basis&&r.reference===m.input.reference&&r.observedAt===m.input.observedAt&&
 r.observedCents===m.input.observedCents&&r.method===m.input.method;
export default function FoodTruckCateringDepositReceipts({tenant,inquiry,quote,disabled}:{tenant:string;inquiry:string;quote:string;disabled:boolean}){
 const key='food-catering-deposit-observation:'+tenant+':'+inquiry+':'+quote;
 const [desk,setDesk]=useState<FoodCateringDepositReceipts|null>(null),[pending,setPending]=useState<Marker|null>(null),[busy,setBusy]=useState(false),
 [ready,setReady]=useState(false),[blocked,setBlocked]=useState(false),[message,setMessage]=useState('');
 const lock=useRef(false);
 useEffect(()=>{setReady(false);setPending(null);setBlocked(false);try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!valid(m))throw Error();setPending(m);}}catch{setBlocked(true);}finally{setReady(true);}},[key]);
 const current=()=>getActiveTenantId()===tenant&&navigator.onLine&&!disabled;
 async function load(){const v=await api.cateringDepositReceipts(tenant,inquiry,quote);
  if(!current()||v.inquiryId!==inquiry||v.quoteId!==quote||!uuid(v.actorId)||!hash(v.basis)||!uuid(v.acceptanceId)||
    !Array.isArray(v.entries)||v.entries.length>100||!Number.isInteger(v.planRevision)||v.planRevision<1||
    ![v.quoteSubtotalCents,v.planTargetCents,v.observedCents,v.unobservedTargetCents,v.subtotalLessObservedCents].every(n=>Number.isInteger(n)&&n>=0&&n<=100000000)||
    v.planTargetCents<1||v.planTargetCents>v.quoteSubtotalCents||v.actualOutstandingCents!==null||
    v.planTargetCents-v.observedCents!==v.unobservedTargetCents||v.quoteSubtotalCents-v.observedCents!==v.subtotalLessObservedCents||
    v.entries.some(r=>r.inquiryId!==inquiry||r.quoteId!==quote||r.acceptanceId!==v.acceptanceId||r.planRevision!==v.planRevision||
     r.planTargetCents!==v.planTargetCents||r.quoteSubtotalCents!==v.quoteSubtotalCents||!Number.isInteger(r.observedCents)||r.observedCents<1||!ref(r.reference))||
    v.entries.reduce((n,r)=>n+r.observedCents,0)!==v.observedCents)throw Error('Wrong finance evidence');
  setDesk(v);return v;
 }
 async function run(fn:()=>Promise<void>){if(lock.current||!current()||blocked||!ready)return;lock.current=true;setBusy(true);setMessage('');try{await fn();}
  catch{setMessage('Could not confirm the exact external evidence. No invoice or collection was issued. Retain the original observation reference.');}
  finally{lock.current=false;setBusy(false);}}
 async function persist(m:Marker,readOnly=false){await run(async()=>{if(!valid(m)||sessionStorage.getItem(key)!==JSON.stringify(m))throw Error();
  const fresh=await load();if(fresh.actorId!==m.input.expectedActorId)throw Error();
  let r=fresh.entries.find(e=>e.id===m.id);if(!r){if(readOnly){setMessage('No matching receipt observation was recorded; retry the exact original reference only.');return;}
   if(!fresh.canRecord||fresh.basis!==m.input.basis||m.input.observedCents>fresh.unobservedTargetCents)throw Error();
   r=await api.recordCateringDepositReceipt(tenant,inquiry,quote,m.id,m.input);}
  if(!current()||!matches(r,m,inquiry,quote))throw Error();
  const checked=await load();if(!checked.entries.some(e=>matches(e,m,inquiry,quote)))throw Error();
  sessionStorage.removeItem(key);setPending(null);setMessage('External receipt observation recorded exactly once. No payment, invoice or actual balance was created.');
 });}
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!desk?.canRecord||pending||busy||blocked||!current())return;
  const f=new FormData(e.currentTarget),n=String(f.get('amount')??''),raw=String(f.get('time')??''),reference=String(f.get('reference')??'').trim().toUpperCase();
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(n)||!raw||!ref(reference)||f.get('witnessed')!=='on')return;
  const [d,p='']=n.split('.'),observedCents=Number(d)*100+Number(p.padEnd(2,'0'));
  if(observedCents<1||observedCents>desk.unobservedTargetCents)return;
  const dt=new Date(raw);if(!Number.isFinite(dt.valueOf()))return;
  const m:Marker={id:crypto.randomUUID(),input:{expectedActorId:desk.actorId,basis:desk.basis,reference,observedCents,observedAt:dt.toISOString(),
   method:String(f.get('method')) as FoodCateringDepositReceiptInput['method'],witnessedExternalReceipt:true}};
  if(!valid(m)||m.input.observedAt<desk.acceptedAt||m.input.observedAt>desk.asOf){setMessage('Use the exact local receipt time since witnessed acceptance. Reload the evidence if needed.');return;}
  try{if(sessionStorage.getItem(key)!==null)throw Error();sessionStorage.setItem(key,JSON.stringify(m));setPending(m);void persist(m);}catch{setBlocked(true);}
 }
 return <details><summary>Reconcile external catering deposit receipts</summary><section aria-label="External catering deposit observations" style={{...cardStyle,padding:12,display:'grid',gap:8}}>
  <p>A different manager may witness an external receipt after acceptance. Keep card numbers, bank details and customer information out of the reference. The actual invoice, tax, fees and outstanding balance remain unknown.</p>
  {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Original observation storage could not be confirmed; recording is blocked.</p>}
  <button type="button" style={button} disabled={!ready||busy||disabled||blocked||!!pending} onClick={()=>void run(async()=>{await load();})}>Load exact accepted quote and deposit target</button>
  {pending&&<><button style={button} type="button" disabled={busy||disabled||blocked} onClick={()=>void persist(pending,true)}>Check original receipt observation</button>
   <button type="button" style={button} disabled={busy||disabled||blocked} onClick={()=>void persist(pending)}>Retry original observation</button></>}
  {desk&&<><strong>Observed external deposits: {money(desk.observedCents)} of {money(desk.planTargetCents)} reviewed target</strong>
   <p>Target not yet supported by observed receipts: {money(desk.unobservedTargetCents)}. Approved pre-tax subtotal less observed receipts: {money(desk.subtotalLessObservedCents)} (comparison only, not payable balance).</p>
   {desk.canRecord&&!pending&&<form key={desk.basis} onSubmit={submit} style={{display:'grid',gap:8}}>
    <label>External receipt reference<input name="reference" required minLength={6} maxLength={40} disabled={busy||disabled}/></label>
    <label>Amount observed ($)<input name="amount" type="number" min=".01" max={(desk.unobservedTargetCents/100).toFixed(2)} step=".01" required disabled={busy||disabled}/></label>
    <label>Receipt time (local time)<input name="time" type="datetime-local" required disabled={busy||disabled}/></label>
    <label>Source<select name="method" disabled={busy||disabled}><option value="external_bank">External bank receipt</option><option value="external_processor">External processor receipt</option><option value="external_cash_receipt">External cash receipt</option></select></label>
    <label><input name="witnessed" type="checkbox" required disabled={busy||disabled}/> I checked the exact underlying external receipt; I am not collecting money here.</label>
    <button style={button} disabled={busy||disabled}>Record external receipt observation</button>
   </form>}
   {!desk.canRecord&&<p>Another authorized manager is required, or the reviewed target is already fully observed.</p>}
   {desk.entries.map(r=><article key={r.id}><strong>{money(r.observedCents)} · {r.reference}</strong><p>{r.observedAt} · {r.method} · Review by {r.actorId}</p></article>)}
  </>}
 </section></details>;
}
