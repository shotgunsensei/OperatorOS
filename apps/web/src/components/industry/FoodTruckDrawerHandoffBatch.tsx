'use client';
import CashDenominationCounter from './CashDenominationCounter';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import type {FoodShiftHandoff,FoodShiftHandoffBatchInput,FoodShiftHandoffBatchReceipt} from '@/lib/food-shift-journal';
import type {StationCloseDay} from '@/lib/food-station-close-day';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;input:FoodShiftHandoffBatchInput};
type Draft={amount:string;reference:string;note:string;checked:boolean};
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={width:'100%',boxSizing:'border-box',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const amount=(s:string)=>{if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(s))return null;const [w,f='']=s.split('.');return Number(w)*100+Number(f.padEnd(2,'0'));};
export default function FoodTruckDrawerHandoffBatch({tenant,station,report}:{tenant:string;station:string;report:StationCloseDay|null}){
 const [chosen,setChosen]=useState<string[]>([]),[review,setReview]=useState<FoodShiftHandoff[]|null>(null),[draft,setDraft]=useState<Record<string,Draft>>({});
 const [pending,setPending]=useState<Marker|null>(null),[receipt,setReceipt]=useState<FoodShiftHandoffBatchReceipt|null>(null),[busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[message,setMessage]=useState('');
 const lock=useRef(false),key='food-drawer-handoff-batch:'+tenant+':'+station;
 useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!Array.isArray(m.input?.entries)||m.input.entries.length<2||m.input.entries.length>8)throw Error('Invalid saved batch');setPending(m);}}catch{setBlocked(true);}},[key]);
 useEffect(()=>{setChosen([]);setReview(null);setDraft({});},[report]);
 async function run(work:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');try{await work();}catch(e){setMessage(e instanceof Error?e.message:'Could not confirm custody batch. Reconcile before repeating any physical handoff.');}finally{lock.current=false;setBusy(false);}}
 async function load(){if(!report||chosen.length<2||chosen.length>8||pending||blocked)return;
   const rows=await Promise.all(chosen.map(id=>api.shiftDrawerHandoff(tenant,station,id)));
   if(getActiveTenantId()!==tenant||rows.some((r,index)=>!r.canReceive||r.receipt||r.snapshot.stationId!==station||r.snapshot.drawerId!==chosen[index]||!report.sealed.some(seal=>seal.drawerId===r.snapshot.drawerId&&seal.closedAt===r.snapshot.closedAt&&seal.counted===String(r.snapshot.countedCents))))throw Error('A selected drawer is already received, unavailable or changed. Review each original sealed drawer again.');
   setReview(rows);setDraft(Object.fromEntries(rows.map(r=>[r.snapshot.drawerId,{amount:'',reference:'',note:'',checked:false}])));setReceipt(null);
 }
 function update(id:string,patch:Partial<Draft>){setDraft(old=>({...old,[id]:{...old[id],...patch}}));}
 const entries=review?.map(r=>{const row=draft[r.snapshot.drawerId],receivedCents=amount(row?.amount??'');return {drawerId:r.snapshot.drawerId,basis:r.basis,receivedCents,reference:row?.reference.trim().toUpperCase()??'',note:row?.note.trim()??'',witnessed:row?.checked===true,counted:r.snapshot.countedCents};});
 const ready=!!entries&&entries.length>=2&&entries.every(e=>e.receivedCents!==null&&e.receivedCents<=999999999&&/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(e.reference)&&e.witnessed&&(e.receivedCents===e.counted||e.note.length>=5))&&new Set(entries.map(e=>e.reference)).size===entries.length;
 async function persist(marker:Marker){
   const r=await api.receiveShiftDrawerHandoffBatch(tenant,station,marker.id,marker.input);
   if(getActiveTenantId()!==tenant||r.id!==marker.id||r.stationId!==station||r.receipts.length!==marker.input.entries.length||r.receipts.some((x,i)=>{const e=marker.input.entries[i];return x.drawerId!==e.drawerId||x.basis!==e.basis||x.receivedCents!==e.receivedCents||x.reference!==e.reference||x.note!==e.note||x.differenceCents!==x.receivedCents-x.evidence.countedCents;}))throw Error('Original batch not confirmed. Retry the saved reference.');
   try{sessionStorage.removeItem(key);setPending(null);}catch{setBlocked(true);}
   setReceipt(r);setReview(null);setChosen([]);setDraft({});setMessage('Verified custody records saved together. No drawer balance or bank deposit changed.');
 }
 function submit(){if(!ready||!entries||pending||blocked||busy)return;
   const marker={id:crypto.randomUUID(),input:{entries:entries.map(({drawerId,basis,receivedCents,reference,note})=>({drawerId,basis,receivedCents:receivedCents!,reference,note,witnessed:true as const})).sort((a,b)=>a.drawerId.localeCompare(b.drawerId))}};
   try{sessionStorage.setItem(key,JSON.stringify(marker));setPending(marker);}catch{setBlocked(true);return;}
   void run(()=>persist(marker));
 }
 function download(){if(!receipt||getActiveTenantId()!==tenant)return;const url=URL.createObjectURL(new Blob([JSON.stringify(receipt,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='drawer-custody-batch-'+receipt.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <details><summary>Receive multiple sealed drawers</summary><section aria-label="Receive multiple sealed drawers" style={panel}>
   <p>Independently verify two to eight physically received sealed cash drawers. Each amount and bag reference must be checked separately; one changed or already received drawer rejects the entire batch. Never repeat a physical handoff due to a network error.</p>
   {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Saved custody recovery storage is unavailable. Reconcile the original physical handoff before recording anything else.</p>}
   {pending&&<button type="button" style={btn} disabled={busy||blocked} onClick={()=>void run(()=>persist(pending))}>Retry original drawer custody batch</button>}
   {!pending&&!review&&report&&<><fieldset style={{minWidth:0}}><legend>Sealed drawers to review ({chosen.length}/8)</legend>{report.sealed.map(r=><label key={r.drawerId} style={{display:'block',minHeight:44}}><input type="checkbox" checked={chosen.includes(r.drawerId)} disabled={busy||blocked||(!chosen.includes(r.drawerId)&&chosen.length>=8)} onChange={()=>setChosen(old=>old.includes(r.drawerId)?old.filter(i=>i!==r.drawerId):[...old,r.drawerId])}/> Drawer {r.drawerId.slice(-8)} closed {new Date(r.closedAt).toLocaleString()} / counted {money(Number(r.counted))}</label>)}</fieldset>
   <button type="button" style={btn} disabled={busy||blocked||chosen.length<2} onClick={()=>void run(load)}>Review selected sealed drawers</button></>}
   {!report&&!pending&&<p>Compare the station daily close first.</p>}
   {review&&<>{review.map(r=>{const id=r.snapshot.drawerId,d=draft[id];return <article key={id} style={panel}><h4>Drawer {id.slice(-8)}</h4><p>Cashier counted {money(r.snapshot.countedCents)}; original close variance {money(r.snapshot.varianceCents)}.</p>
     <CashDenominationCounter key={r.basis} touchCount purpose="custody" maximumCents={999999999} disabled={busy||!!pending}
       onUse={value=>update(id,{amount:value,checked:false})}/>
     <label>Actual received for {id.slice(-8)} ($)<input style={field} inputMode="decimal" value={d.amount} disabled={busy||!!pending} onChange={e=>update(id,{amount:e.target.value,checked:false})}/></label>
     <label>Bag reference for {id.slice(-8)}<input style={field} maxLength={40} value={d.reference} disabled={busy||!!pending} onChange={e=>update(id,{reference:e.target.value,checked:false})}/></label>
     <label>Difference note for {id.slice(-8)}<textarea style={field} maxLength={240} value={d.note} disabled={busy||!!pending} onChange={e=>update(id,{note:e.target.value,checked:false})}/></label>
     <label><input type="checkbox" checked={d.checked} disabled={busy||!!pending} onChange={e=>update(id,{checked:e.target.checked})}/> Personally verified physical custody of drawer {id.slice(-8)}</label>
     {amount(d.amount)!==null&&<p>Custody difference {money(amount(d.amount)!-r.snapshot.countedCents)}</p>}
   </article>;})}<button type="button" style={btn} disabled={!ready||busy||!!pending||blocked} onClick={submit}>Record verified drawer custody batch</button></>}
   {receipt&&<article><h4>Original custody batch {receipt.id}</h4>{receipt.receipts.map(r=><p key={r.id}>Drawer {r.drawerId.slice(-8)} / {r.reference}: received {money(r.receivedCents)}, custody difference {money(r.differenceCents)}. Receipt {r.id}</p>)}<button type="button" style={btn} onClick={download}>Download original drawer custody batch</button></article>}
 </section></details>;
}
