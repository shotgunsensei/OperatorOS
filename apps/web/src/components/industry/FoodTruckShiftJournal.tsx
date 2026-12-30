'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import type {FoodShiftJournal,FoodShiftJournalInput,FoodShiftJournalReview} from '@/lib/food-shift-journal';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const statusText=(s:FoodShiftJournalInput['status'])=>s==='external-followup-pending'?'External follow-up pending':'No external tender observed by reviewer';
function download(review:FoodShiftJournalReview){
  const file=new Blob([JSON.stringify({format:'operatoros-food-shift-journal-v1',...review},null,2)],{type:'application/json'});
  const url=URL.createObjectURL(file),link=document.createElement('a');link.href=url;link.download='shift-journal-'+review.drawerId+'-'+review.id+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function FoodTruckShiftJournal({tenant,station,drawer}:{tenant:string;station:string;drawer:string}){
  const [report,setReport]=useState<FoodShiftJournal|null>(null),[pending,setPending]=useState<{id:string;input:FoodShiftJournalInput}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const lock=useRef(false);
  const run=async(task:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setMessage('');try{if(getActiveTenantId()!==tenant)throw Error('The workspace changed.');await task();}catch(e){setMessage(e instanceof Error?e.message:'Could not confirm the journal.');}finally{lock.current=false;setBusy(false);}};
  const load=async()=>{const value=await api.shiftJournal(tenant,station,drawer);if(getActiveTenantId()!==tenant||value.snapshot.drawerId!==drawer||value.snapshot.stationId!==station)throw Error('The reviewed shift changed.');setReport(value);};
  const older=async()=>{if(!report?.nextCursor)return;const page=await api.shiftJournal(tenant,station,drawer,report.nextCursor);if(getActiveTenantId()!==tenant||page.basis!==report.basis)throw Error('The journal changed. Refresh before loading older reviews.');setReport({...report,reviews:[...report.reviews,...page.reviews],nextCursor:page.nextCursor});};
  const persist=async(command:{id:string;input:FoodShiftJournalInput})=>{
    try{const saved=await api.recordShiftJournal(tenant,station,drawer,command.id,command.input);
      if(getActiveTenantId()!==tenant||saved.id!==command.id||saved.drawerId!==drawer||saved.stationId!==station||saved.basis!==command.input.basis||saved.previousId!==command.input.previousId||saved.status!==command.input.status||saved.note!==command.input.note)throw Error('Original journal not confirmed; retry the same reference.');
      setPending(null);await load();setMessage('Immutable journal review saved. No payment or cash balance changed.');
    }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';if(code&&!code.endsWith('_RETRY')){setPending(null);setReport(null);}throw e;}
  };
  const submit=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();if(!report?.canReview||pending||busy)return;const data=new FormData(e.currentTarget),note=String(data.get('note')??'').trim();if(note.length<5||data.get('reviewed')!=='on')return;
    const command={id:crypto.randomUUID(),input:{basis:report.basis,previousId:report.reviews[0]?.id??null,status:data.get('external')==='no-external-tender-observed'?'no-external-tender-observed' as const:'external-followup-pending' as const,note,reviewed:true as const}};
    setPending(command);void run(()=>persist(command));};
  const s=report?.snapshot;
  return <details><summary>Shift settlement journal</summary><section aria-label="Shift settlement journal" style={{...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'}}>
    <p>Compare the sealed native cash ledger with exact paid receipt, tip, tax, discount, refund and movement evidence. Card tender, processor fees and bank deposits are not recorded by this cash register.</p>
    {message&&<p role="status">{message}</p>}
    <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(load)}>{report?'Refresh shift journal':'Review exact journal'}</button>
    {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void run(()=>persist(pending))}>Retry original journal reference</button>}
    {s&&report&&<>
      <dl style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) minmax(0,1fr)',gap:6,margin:0}}>
        {([['Gross item sales',s.subtotalCents],['Discounts',s.discountCents],['Net items before tax',s.taxableCents],['Original tax',s.taxCents],['Original tips',s.tipCents],['Cash received',s.receivedCents],['Change given',s.changeCents],['Applied cash',s.appliedCashCents],['Cash refunds',s.refundedCashCents],['Cash movement net',s.movementNetCents],['Opening float',s.openingFloatCents],['Expected close',s.expectedCents],['Counted close',s.countedCents],['Original variance',s.varianceCents]] as const).map(([label,amount])=><div key={label}><dt>{label}</dt><dd style={{margin:0,fontWeight:700}}>{money(amount)}</dd></div>)}
      </dl>
      <p>{s.sales.length} paid receipts; {s.postings.length} cash postings; {s.refunds.length} refunds; {s.movements.length} movements. No unresolved native tenders on this sealed drawer.</p>
      {s.refundedCashCents>0&&(s.refundCategories?<p>Documented refund allocation: items {money(s.refundCategories.itemsCents)}, tax {money(s.refundCategories.taxCents)}, tips {money(s.refundCategories.tipCents)}.</p>:<p>Refund allocation pending evidence. No net tax or tip refund inferred.</p>)}
      <details><summary>Native entry references</summary>{s.sales.map(r=><p key={r.receiptId}>Receipt {r.receiptId}: {money(r.totalCents)}</p>)}{s.refunds.map(r=><p key={r.refundId}>Refund {r.refundId}: {money(r.amountCents)}</p>)}{s.movements.map(m=><p key={m.movementId}>{m.kind} {m.movementId}: {money(m.amountCents)}</p>)}</details>
      {report.reviews.length>0&&<p>{report.reviews[0].basis===report.basis?'Latest review matches current exact native evidence.':'Native evidence changed since the latest review; record a new review without editing the old one.'}</p>}
      {report.canReview?<form onSubmit={submit} style={{display:'grid',gap:8}}>
        <label>External settlement status <select name="external" style={{display:'block',width:'100%',minHeight:44,background:semantic.bg,color:semantic.text}} disabled={busy||!!pending}><option value="external-followup-pending">Pending separate verification</option><option value="no-external-tender-observed">No external tender personally observed</option></select></label>
        <label>Review note or correction (no customer/payment details)<textarea name="note" required minLength={5} maxLength={240} disabled={busy||!!pending} style={{display:'block',width:'100%',minHeight:74,boxSizing:'border-box'}}/></label>
        <label><input type="checkbox" name="reviewed" required disabled={busy||!!pending}/> I independently reviewed this exact sealed cashier journal. External payments and fees remain unverified.</label>
        <button style={button} disabled={busy||!!pending}>{report.reviews.length?'Record new immutable review':'Seal manager journal review'}</button>
      </form>:<p>A manager other than the original cashier must seal a review.</p>}
      {report.reviews.map(r=><article key={r.id}><p><strong>{statusText(r.status)}</strong> — {new Date(r.reviewedAt).toLocaleString()}</p><p>{r.note}</p><p>Journal reference {r.id}; evidence {r.basis.slice(0,12)}; {r.previousId?'supersedes '+r.previousId:'first review'}.</p>
        <button type="button" style={button} onClick={()=>download(r)}>Download immutable journal {r.id.slice(-6)} (JSON)</button></article>)}
      {report.nextCursor&&<button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(older)}>Load older immutable reviews</button>}
    </>}
  </section></details>;
}
