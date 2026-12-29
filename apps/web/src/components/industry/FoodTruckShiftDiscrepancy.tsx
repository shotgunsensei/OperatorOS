'use client';

import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodShiftDiscrepancy,type FoodShiftDiscrepancyClose,type FoodShiftDiscrepancyInput} from '@/lib/auth';
import type {StationCloseDay} from '@/lib/food-station-close-day';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {exactShiftDiscrepancyReceipt} from './food-shift-discrepancy-receipt';

const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const input={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const text=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const money=(value:number|string)=>{
  if(!/^-?\d+$/.test(String(value)))return 'Not available';
  const x=BigInt(value),m=x<0n?-x:x;
  return (x<0n?'−':'')+'$'+(m/100n).toLocaleString('en-US')+'.'+(m%100n).toString().padStart(2,'0');
};
type Work=()=>Promise<void>;
type StationSeal=StationCloseDay['sealed'][number];
function matchesSeal(close:FoodShiftDiscrepancyClose|undefined,seal:StationSeal) {
  return !!close&&close.closeAt===seal.closedAt&&Number.isSafeInteger(close.openingFloatCents)&&
    String(close.openingFloatCents)===seal.opening&&close.appliedCashCents===seal.cash&&
    close.movementNetCents===seal.movements&&close.refundedCashCents===seal.refunds&&
    close.expectedCents===seal.expected&&Number.isSafeInteger(close.countedCents)&&
    String(close.countedCents)===seal.counted&&close.varianceCents===seal.variance;
}

export default function FoodTruckShiftDiscrepancy({tenant,station,drawer,stationSeal,onBusyChange}:{tenant:string;station:string;drawer:string;stationSeal?:StationSeal;onBusyChange?:(drawer:string,busy:boolean)=>void}){
  const [report,setReport]=useState<FoodShiftDiscrepancy|null>(null);
  const [pending,setPending]=useState<Work|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const lock=useRef(false);
  const disabled=busy||!!pending;
  useEffect(()=>{onBusyChange?.(drawer,disabled);return()=>onBusyChange?.(drawer,false);},[drawer,disabled,onBusyChange]);
  const run=async(work:Work)=>{
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not confirm the shift discrepancy review.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=async()=>{
    setReport(null);
    if(getActiveTenantId()!==tenant)throw new Error('The workspace changed. Return to the original workspace to refresh.');
    const value=await api.shiftDiscrepancy(tenant,station,drawer);
    if(getActiveTenantId()!==tenant)throw new Error('The workspace changed. Return to the original workspace to refresh.');
    if(!value?.nonzero||!value.close||!/^[a-f0-9]{64}$/.test(value.basisDigest)||!Number.isSafeInteger(value.revision)||value.revision<0||
      (stationSeal&&(stationSeal.drawerId!==drawer||!matchesSeal(value.close,stationSeal)))){
      throw new Error(stationSeal?'This drawer no longer matches the verified station comparison. Compare sealed drawers again.':
        'Could not verify the sealed drawer evidence. Refresh before recording a review.');
    }
    setReport(value);
  };
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!report?.canReview||disabled)return;
    if(getActiveTenantId()!==tenant){
      setReport(null);setError('The workspace changed. Return to the original workspace to review this close.');return;
    }
    const f=new FormData(e.currentTarget),reason=text(f,'reason'),sourceRef=text(f,'source')||null;
    if(reason.length<5||f.get('reviewed')!=='on')return;
    const input:FoodShiftDiscrepancyInput={revision:report.revision,basisDigest:report.basisDigest,
      outcome:f.get('outcome')==='explained'?'explained':'followup_required',reason,sourceRef,reviewed:true};
    const command=crypto.randomUUID(), frozenClose=report.close;
    const same=async()=>{
      if(getActiveTenantId()!==tenant){
        setReport(null);throw new Error('The workspace changed. Return to the original workspace to retry.');
      }
      try{
        const saved=await api.reviewShiftDiscrepancy(tenant,station,drawer,command,input);
        if(getActiveTenantId()!==tenant){
          setReport(null);throw new Error('The workspace changed. Return to the original workspace to retry.');
        }
        if(!exactShiftDiscrepancyReceipt(saved,station,drawer,input,frozenClose)){
          throw new Error('Could not confirm the original audit entry. Retry the same review.');
        }
      }
      catch(e){
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(code&&!code.endsWith('_RETRY')){setPending(null);if(code==='SHIFT_DISCREPANCY_CHANGED')await load();}
        throw e;
      }
      setPending(null);setNotice('Audit entry saved. The sealed drawer variance is unchanged.');await load();
    };
    void run(async()=>{setPending(()=>same);setNotice('');await same();});
  }
  return <details>
    <summary>Blind-close discrepancy</summary>
    <section aria-label="Blind-close discrepancy" style={panel}>
      <h4>Blind-close discrepancy</h4>
      <p>Documents the original count and what was verified. It does not move cash, edit the close, or clear the variance.</p>
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original discrepancy review</button>}
      <button type="button" style={button} disabled={disabled} onClick={()=>void run(load)}>
        {report?'Refresh discrepancy review':'Load discrepancy review'}
      </button>
      {report&&<>
        <p>Original cashier: {report.operator.name??'Former or unavailable operator'}</p>
        <dl>
          <dt>Sealed expected</dt><dd>{money(report.close.expectedCents)}</dd>
          <dt>Sealed count</dt><dd>{money(report.close.countedCents)}</dd>
          <dt>Sealed variance</dt><dd>{money(report.close.varianceCents)}</dd>
        </dl>
        {!report.reviews.length&&<p>No manager audit entry has been recorded.</p>}
        {report.reviews.length>0&&<ol aria-label="Discrepancy review history">
          {report.reviews.map(review=><li key={review.revision} style={{overflowWrap:'anywhere'}}>
            <strong>Review {review.revision} · {review.outcome==='explained'?'Explained':'Follow-up required'}</strong>
            <p>{review.reason}</p>{review.sourceRef&&<p>Internal reference {review.sourceRef}</p>}
            <time dateTime={review.reviewedAt}>{new Date(review.reviewedAt).toLocaleString()}</time>
          </li>)}
        </ol>}
        {report.canReview&&<form key={report.revision} aria-label="Document discrepancy" style={panel} onSubmit={submit}>
          <label>Documented outcome<select name="outcome" style={input} defaultValue="followup_required" disabled={disabled}>
            <option value="followup_required">Follow-up required</option><option value="explained">Explained</option>
          </select></label>
          <label>Internal source reference (optional)<input name="source" style={input} maxLength={48} disabled={disabled}/></label>
          <label>Review reason<textarea name="reason" style={input} minLength={5} maxLength={240} required disabled={disabled}/></label>
          <p>Visible to the original cashier and managers. Do not enter personal or customer information.</p>
          <label><input name="reviewed" type="checkbox" required disabled={disabled}/> I checked the exact sealed close and the available evidence.</label>
          <button style={button} disabled={disabled}>Save discrepancy audit</button>
        </form>}
      </>}
    </section>
  </details>;
}
