'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPaidWasteInput,type FoodPaidWasteReview,type FoodPaidWasteSaved} from '@/lib/auth';
import FoodTruckStockMeasurePad from './FoodTruckStockMeasurePad';
import {buttonStyles,semantic,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const input={boxSizing:'border-box',width:'100%',minHeight:44,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6,padding:8} satisfies CSSProperties;
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,padding:12,overflowWrap:'anywhere'} satisfies CSSProperties;
const guidance=(err:unknown)=>err&&typeof err==='object'&&'error' in err&&typeof err.error==='string'?err.error:'Could not verify extra waste. Check the saved evidence before trying again.';
type Pending={id:string;input:FoodPaidWasteInput};
export default function FoodTruckPaidWaste({tenant,station,drawer,receipt}:{tenant:string;station:string;drawer:string;receipt:string}){
  const [review,setReview]=useState<FoodPaidWasteReview|null>(null),[pending,setPending]=useState<Pending|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[retry,setRetry]=useState(false);
  const [counts,setCounts]=useState<Record<string,string>>({}),[reviewed,setReviewed]=useState(false),inputs=useRef(new Map<string,HTMLInputElement>());
  const lock=useRef(false);
  const run=async(work:()=>Promise<void>)=>{if(lock.current||getActiveTenantId()!==tenant)return;lock.current=true;setBusy(true);setError('');try{await work();}catch(err){setError(guidance(err));}finally{lock.current=false;setBusy(false);}};
  const inScope=(saved:FoodPaidWasteSaved)=>saved.stationId===station&&saved.drawerId===drawer&&saved.receiptId===receipt;
  const exact=(saved:FoodPaidWasteSaved,p:Pending)=>inScope(saved)&&saved.commandId===p.id&&saved.basis===p.input.basis&&saved.reason===p.input.reason&&
    saved.measurements.length===p.input.measurements.length&&saved.measurements.every((m,i)=>{
      const expected=p.input.measurements[i];return m.ingredientId===expected.ingredientId&&m.unit===expected.unit&&m.revision===expected.revision&&m.quantity===expected.quantity&&m.priorOnHand-m.quantity===m.onHand;
    });
  const check=()=>void run(async()=>{
    const result=await api.paidWasteReview(tenant,station,drawer,receipt);
    if(getActiveTenantId()!==tenant)return;
    if(result.receiptId!==receipt||result.state==='ready'&&(result.stationId!==station||result.drawerId!==drawer)||result.state==='recorded'&&!inScope(result.saved))throw Error('Wrong receipt');
    setReview(result);setRetry(false);setCounts({});setReviewed(false);
    if(pending){
      if(result.state==='recorded'){
        setNotice(exact(result.saved,pending)?'Original extra-waste batch verified; no second stock entry made.':'This receipt already has a different recorded batch. Check its evidence; nothing else was recorded.');setPending(null);
      }else if(result.state==='ready'&&result.basis===pending.input.basis){setRetry(true);setNotice('No batch was found at this check. Only retry the same measured quantities, not another physical adjustment.');}
      else{setPending(null);setNotice('Stock changed. The original attempt cannot be assumed recorded. Review fresh balances and physically remeasure before another request.');}
    }
  });
  const save=(attempt:Pending)=>void run(async()=>{
    setPending(attempt);setRetry(false);setNotice('');
    try{
      const saved=await api.recordPaidWaste(tenant,station,drawer,receipt,attempt.id,attempt.input);
      if(getActiveTenantId()!==tenant)return;
      if(!exact(saved,attempt))throw Error('Mismatched extra-waste receipt');
      setReview({state:'recorded',receiptId:receipt,saved});setPending(null);setNotice('Measured additional waste recorded once. The original sold recipe and payment are unchanged.');
    }catch(err){setNotice('Do not adjust stock again until the existing receipt evidence is checked.');throw err;}
  });
  const submit=(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(review?.state!=='ready'||pending||lock.current)return;
    const form=new FormData(event.currentTarget),why=String(form.get('reason')??'').trim(),measurements:FoodPaidWasteInput['measurements']=[];
    for(const row of review.ingredients){
      const raw=String(form.get(row.ingredientId)??'').trim();if(!raw)continue;
      if(!/^\d{1,9}$/.test(raw)||Number(raw)<1||row.onHand===null||Number(raw)>row.onHand){setError('Enter positive whole measured units within recorded stock; count physically first if the balance is wrong.');return;}
      measurements.push({ingredientId:row.ingredientId,unit:row.unit,revision:row.revision,quantity:Number(raw)});
    }
    if(!measurements.length||!why||form.get('additionalOnly')!=='on'){setError('Select at least one measured ingredient, explain the incident and confirm the additional-only check.');return;}
    measurements.sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId));save({id:crypto.randomUUID(),input:{basis:review.basis,reason:why,additionalOnly:true,measurements}});
  };
  return <details><summary>Record measured extra waste or remake</summary>
    <section aria-label="Paid receipt extra waste" style={panel}>
      <p>Use this only for additional raw ingredients physically wasted or consumed in an extra remake of this original paid order. The sold recipe has already been deducted. Do not re-enter that quantity, previously recorded waste, or amounts already reconciled by a later physical count. One linked incident batch per original receipt. No refund, receipt change, or ingredient cost is calculated here.</p>
      {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
      <button type="button" style={button} disabled={busy} onClick={check}>{review||pending?'Check saved waste and latest stock':'Review paid recipe and stock'}</button>
      {pending&&retry&&<button type="button" style={button} disabled={busy} onClick={()=>save(pending)}>Retry same measured waste</button>}
      {review?.state==='unavailable'&&<p>Extra waste unavailable for this receipt: complete originally deducted recipe evidence (up to 12 ingredients) and current native stock are required.</p>}
      {review?.state==='recorded'&&<article aria-label="Original extra waste record" style={panel}>
        <h4>Saved extra-waste batch</h4><p>Reason: {review.saved.reason}</p><p>Recorded {new Date(review.saved.recordedAt).toLocaleString()} · Ref {review.saved.commandId.slice(-6).toUpperCase()}</p>
        {review.saved.measurements.map(m=><p key={m.ingredientId}>{m.name}: extra {m.quantity} {m.unit} · balance {m.priorOnHand} → {m.onHand} {m.unit}. Original sale used {m.originalQuantity} {m.unit} separately.</p>)}
      </article>}
      {review?.state==='ready'&&!pending&&<form key={review.basis} aria-label="Record extra measured waste" onSubmit={submit} style={{display:'grid',gap:8,minWidth:0}}>
        <button type="button" style={button} disabled={busy||!review.ingredients.some(r=>r.onHand!==null&&r.onHand>0&&!counts[r.ingredientId])} onClick={()=>{const next=review.ingredients.find(r=>r.onHand!==null&&r.onHand>0&&!counts[r.ingredientId]);if(next)inputs.current.get(next.ingredientId)?.focus();}}>Go to next unmeasured extra loss</button>
        {review.ingredients.map(row=><div key={row.ingredientId} style={panel}>
          <strong>{row.name}</strong><p>Original sale already deducted {row.originalQuantity} {row.unit} · Recorded stock {row.onHand} {row.unit}</p>
          <label>Extra measured {row.name} ({row.unit})<input name={row.ingredientId} ref={el=>{if(el)inputs.current.set(row.ingredientId,el);else inputs.current.delete(row.ingredientId);}} value={counts[row.ingredientId]??''} onChange={e=>{setCounts(old=>({...old,[row.ingredientId]:e.target.value}));setReviewed(false);}} style={input} inputMode="numeric" placeholder="Leave blank if no extra waste" maxLength={9} disabled={busy}/></label><FoodTruckStockMeasurePad positiveOnly name={row.name} unit={row.unit} maximum={row.onHand??0} value={counts[row.ingredientId]??''} disabled={busy||!row.onHand} change={v=>{setCounts(old=>({...old,[row.ingredientId]:v}));setReviewed(false);}}/>
        </div>)}
        <label>Incident reason<input style={input} name="reason" onChange={()=>setReviewed(false)} maxLength={160} placeholder="Spill, additional remake, etc. No personal details" required disabled={busy}/></label>
        <label><input name="additionalOnly" type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)} required disabled={busy}/> I measured only additional physically used/wasted ingredients and verified they were not deducted as the sale, other waste, or a subsequent count.</label>
        <button style={button} disabled={busy||!reviewed}>Record additional measured waste</button>
      </form>}
    </section>
  </details>;
}
