'use client';
import {useState,useRef} from 'react';
import {foodRegisterApi as api,type FoodVoidReview,type FoodVoidReviewInput} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const definitiveFailures=new Map<string,string>([
  ['VOID_REVIEW_NOT_FOUND','This unpaid void is no longer available. Reload the drawer history.'],
  ['VOID_REVIEW_CHANGED','The source evidence changed. Reload and review the original void.'],
  ['VOID_REVIEW_INDEPENDENT','A different manager must review the original void.'],
  ['VOID_REVIEW_CONFLICT','An immutable review already exists. Reload to see the recorded evidence.'],
]);
type Pending={order:string;id:string;input:FoodVoidReviewInput};
export default function FoodTruckVoidReviews({tenant,station,drawer}:{tenant:string;station:string;drawer:string}){
  const [page,setPage]=useState<{entries:FoodVoidReview[];nextCursor:string|null}|null>(null);
  const [pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  const run=async(work:()=>Promise<void>)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'The private void review could not be verified.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=async(after?:string)=>{
    const report=await api.voidReviews(tenant,station,drawer,after);
    setPage(prev=>({...report,entries:after?[...(prev?.entries??[]),...report.entries]:report.entries}));
  };
  const save=(entry:Pending)=>run(async()=>{
    setPending(entry);
    try{
      const review=await api.sealVoidReview(tenant,station,drawer,entry.order,entry.id,entry.input);
      if(!review||review.basis!==entry.input.basis||review.outcome!==entry.input.outcome||
        review.sourceRef!==entry.input.sourceRef||typeof review.reviewedAt!=='string'||!Number.isFinite(Date.parse(review.reviewedAt))){
        setError('No matching receipt was returned. Retry the original void review to verify it; do not submit a new one.');
        return;
      }
      setPage(prev=>prev?{...prev,entries:prev.entries.map(row=>row.id===entry.order?{...row,status:'reviewed',review,canReview:false}:row)}:null);
      setPending(null);
    }catch(e){
      const reason=e&&typeof e==='object'&&'code' in e?definitiveFailures.get(String(e.code)):undefined;
      if(reason){
        setPage(null);
        setPending(null);
        setError(reason);
        return;
      }
      setError('The review may have been saved. Retry the original void review to verify it; do not submit a new one.');
    }
  });
  return <details><summary>Unpaid void review</summary>
    <section aria-label="Unpaid void review" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
      <p>Internal evidence only. A void is not a paid sale, refund, or comp and this does not change the closed drawer.</p>
      <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(()=>load())}>Load unpaid voids</button>
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void save(pending)}>Retry original void review</button>}
      {error&&<p role="alert">{error}</p>}
      {page?.entries.length===0&&<p>No unpaid voids on this sealed drawer.</p>}
      {page?.entries.map(row=><article key={row.id}>
        <p>Ticket {row.id} · <time dateTime={row.voidedAt}>{new Date(row.voidedAt).toLocaleString()}</time></p>
        <p>{row.reason===null?'Original reason is restricted.':'Original reason: '+row.reason}</p>
        {row.review?<p>Sealed audit: {row.review.outcome==='confirmed_unpaid'?'Confirmed unpaid':'Follow-up required'}{row.review.sourceRef?' · '+row.review.sourceRef:''}</p>
          :<p>{row.status==='mismatched'?'Prior evidence no longer matches.':'Awaiting independent manager review.'}</p>}
        {row.canReview&&<form aria-label="Seal unpaid void evidence" onSubmit={event=>{
          event.preventDefault();const data=new FormData(event.currentTarget);
          const sourceRef=String(data.get('reference')??'').trim().toUpperCase();
          if(!row.basis||!/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(sourceRef)||data.get('confirm')!=='yes')return;
          const outcome=data.get('outcome')==='confirmed_unpaid'?'confirmed_unpaid':'followup_required';
          void save({order:row.id,id:crypto.randomUUID(),input:{basis:row.basis,outcome,sourceRef,internalOnly:true}});
        }} style={{display:'grid',gap:6}}>
          <label>Outcome <select name="outcome"><option value="confirmed_unpaid">Confirmed unpaid</option><option value="followup_required">Follow-up required</option></select></label>
          <label>Internal review reference <input name="reference" required minLength={6} maxLength={40} autoComplete="off"/></label>
          <label><input name="confirm" value="yes" type="checkbox" required/> I reviewed the original unpaid void.</label>
          <button style={button} type="submit" disabled={busy||!!pending}>Seal void review</button>
        </form>}
      </article>)}
      {page?.nextCursor&&<button style={button} type="button" disabled={busy||!!pending} onClick={()=>void run(()=>load(page.nextCursor??undefined))}>More unpaid voids</button>}
    </section>
  </details>;
}
