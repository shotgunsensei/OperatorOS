'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import type {FoodShiftHandoff,FoodShiftHandoffInput,FoodShiftHandoffReceipt} from '@/lib/food-shift-journal';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import CashDenominationCounter from './CashDenominationCounter';
import FoodTruckShiftHandoffFollowup from './FoodTruckShiftHandoffFollowup';
type Marker={id:string;input:FoodShiftHandoffInput};
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const amount=(s:string)=>{if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(s))return null;const [whole,fraction='']=s.split('.');return Number(whole)*100+Number(fraction.padEnd(2,'0'));};
const markerKey=(tenant:string,station:string,drawer:string)=>'food-drawer-handoff-v1:'+tenant+':'+station+':'+drawer;
function download(r:FoodShiftHandoffReceipt){
  const url=URL.createObjectURL(new Blob([JSON.stringify({format:'operatoros-food-drawer-handoff-v1',...r},null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='drawer-handoff-'+r.id+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function FoodTruckShiftHandoff({tenant,station,drawer}:{tenant:string;station:string;drawer:string}){
  const [report,setReport]=useState<FoodShiftHandoff|null>(null),[pending,setPending]=useState<Marker|null>(null),[storageBlocked,setStorageBlocked]=useState(false);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[value,setValue]=useState(''),[witnessed,setWitnessed]=useState(false);
  const lock=useRef(false),key=markerKey(tenant,station,drawer);
  useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const saved=JSON.parse(raw) as Marker;
    if(!/^[a-f0-9-]{36}$/i.test(saved.id)||!saved.input||!(/^[a-f0-9]{64}$/).test(saved.input.basis)||saved.input.witnessed!==true)throw Error('Invalid marker');setPending(saved);}}
    catch{setStorageBlocked(true);}},[key]);
  async function load(){const s=await api.shiftDrawerHandoff(tenant,station,drawer);if(getActiveTenantId()!==tenant||s.snapshot.stationId!==station||s.snapshot.drawerId!==drawer)throw Error('Drawer scope changed.');setReport(s);}
  async function run(fn:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{await fn();}catch(e){setMessage(e instanceof Error?e.message:'Could not confirm original sealed drawer custody.');}finally{lock.current=false;setBusy(false);}}
  async function persist(m:Marker){
    const r=await api.receiveShiftDrawerHandoff(tenant,station,drawer,m.id,m.input);
    if(getActiveTenantId()!==tenant||r.id!==m.id||r.stationId!==station||r.drawerId!==drawer||r.basis!==m.input.basis||
      r.receivedCents!==m.input.receivedCents||r.reference!==m.input.reference||r.note!==m.input.note)throw Error('Original custody receipt is not confirmed. Retry the saved reference.');
    try{sessionStorage.removeItem(key);setPending(null);}catch{setStorageBlocked(true);}
    await load();setMessage('Original sealed drawer custody recorded. No cash balance, safe drop or bank deposit changed.');
  }
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!report?.canReceive||pending||storageBlocked||busy||!witnessed||lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;
    const receivedCents=amount(value),data=new FormData(e.currentTarget),reference=String(data.get('reference')??'').trim().toUpperCase(),note=String(data.get('note')??'').trim();
    if(receivedCents===null||receivedCents>999999999||!(/^[A-Z0-9][A-Z0-9-]{5,39}$/).test(reference)||data.get('witnessed')!=='on'||
      (receivedCents!==report.snapshot.countedCents&&note.length<5)){setMessage('Enter the actual witnessed amount, sealed bag reference and a note for any difference.');return;}
    const m={id:crypto.randomUUID(),input:{basis:report.basis,receivedCents,reference,note,witnessed:true as const}};
    try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setStorageBlocked(true);return;}
    void run(()=>persist(m));
  }
  const r=report?.receipt,s=report?.snapshot,difference=s&&amount(value)!==null?amount(value)!-s.countedCents:null;
  return <details><summary>Sealed drawer custody handoff</summary><section aria-label="Sealed drawer custody handoff" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <p>An independent manager records the actual physical cash remaining in the sealed drawer after its cashier close. Do not include prior safe drops or enter card or bank funds. This does not change the original cash ledger.</p>
    {message&&<p role="status">{message}</p>}{storageBlocked&&<p role="alert">Saved custody storage is unavailable. Do not repeat a physical handoff.</p>}
    <button type="button" style={button} disabled={busy} onClick={()=>void run(load)}>Review counted drawer</button>
    {pending&&<button type="button" style={button} disabled={busy||storageBlocked} onClick={()=>void run(()=>persist(pending))}>Retry original drawer custody receipt</button>}
    {s&&<><p>Original expected close: {money(s.expectedCents)}; cashier counted {money(s.countedCents)}; cash-count variance {money(s.varianceCents)}.</p>
      {r?<article><strong>{r.differenceCents===0?'Received amount matches cashier count':'Handoff difference recorded - investigate separately'}</strong>
        <p>Physically received {money(r.receivedCents)}; custody difference {money(r.differenceCents)}; sealed bag {r.reference}.</p><p>{r.note}</p>
        <p>Receipt {r.id} at {new Date(r.receivedAt).toLocaleString()}</p><button type="button" style={button} onClick={()=>download(r)}>Download original custody receipt</button>{r.differenceCents!==0&&<FoodTruckShiftHandoffFollowup key={r.id} tenant={tenant} station={station} drawer={drawer} receipt={r}/>}</article>:
      report?.canReceive?<form onSubmit={submit} style={{display:'grid',gap:8}}>
        <CashDenominationCounter key={report.basis} touchCount purpose="custody" maximumCents={999999999} disabled={busy||!!pending||storageBlocked}
          onUse={v=>{setValue(v);setWitnessed(false);}}/>
        <label>Actual cash physically received ($)<input required inputMode="decimal" value={value} onChange={e=>{setValue(e.target.value);setWitnessed(false);}} disabled={busy||!!pending||storageBlocked} style={{width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg}}/></label>
        {difference!==null&&<p>Difference from cashier count: {money(difference)}</p>}
        <label>Sealed bag / internal reference<input name="reference" onChange={()=>setWitnessed(false)} required minLength={6} maxLength={40} disabled={busy||!!pending||storageBlocked} style={{width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg}}/></label>
        <label>Custody note (required for a difference)<textarea name="note" onChange={()=>setWitnessed(false)} maxLength={240} required={difference!==null&&difference!==0} disabled={busy||!!pending||storageBlocked} style={{width:'100%',minHeight:60,boxSizing:'border-box'}}/></label>
        <label><input type="checkbox" name="witnessed" checked={witnessed} onChange={e=>setWitnessed(e.target.checked)} required disabled={busy||!!pending||storageBlocked}/> I independently verified the actual remaining cash and took custody of this sealed drawer.</label>
        <button style={button} disabled={busy||!!pending||storageBlocked}>Record independent drawer custody</button>
      </form>:<p>The original cashier cannot receive their own drawer custody.</p>}
    </>}
  </section></details>;
}
