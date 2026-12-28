'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {estimateDollarsToCents} from './field-service-reports';

type Bid={reference:string;amountCents:number;scope:string;exclusions:string;spreadCents:number};
type Review={id:string;recordedAt:string;projectId:string;estimateId:string;estimateVersion:number;trade:string;note:string;bids:Bid[];canCommit?:boolean;commitmentId?:string|null};
type Source={sha256:string;budgetCents:number;exposureCents:number;budgetLeftCents:number};
type List={estimateVersion:number;reviews:Review[];hasEarlier:boolean;commitmentSource?:Source};
type CommitAttempt={action:"commit_reviewed_bid";requestId:string;reviewId:string;quoteReference:string;sourceSha256:string;sourceReference:string;occurredOn:string;reason:string;confirmWritten:true};
type Submitted={estimateVersion:number;trade:string;note:string;confirmedReceived:boolean;bids:Omit<Bid,'spreadCents'>[];requestId:string};
const referenceKey=(value:string)=>value.normalize('NFKC').trim().toUpperCase();
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
class BidRequestFailure extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
const layout={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
function exactReview(row:Review|undefined,submitted:Submitted,projectId:string,estimateId:string):row is Review{
  if(!row||typeof row.id!=='string'||!row.id.trim()||typeof row.recordedAt!=='string'||!Number.isFinite(Date.parse(row.recordedAt))||
    row.projectId!==projectId||row.estimateId!==estimateId||row.estimateVersion!==submitted.estimateVersion||
    row.trade!==submitted.trade||row.note!==submitted.note||!Array.isArray(row.bids)||row.bids.length!==submitted.bids.length)return false;
  const lowest=Math.min(...submitted.bids.map(bid=>bid.amountCents));
  return row.bids.every((bid,i)=>{
    const expected=submitted.bids[i];
    return bid&&bid.reference===expected.reference.normalize('NFKC').trim()&&bid.amountCents===expected.amountCents&&
      bid.scope===expected.scope&&bid.exclusions===expected.exclusions&&bid.spreadCents===expected.amountCents-lowest;
  });
}

export function ConstructionTradeBidReviews({tenantId,projectId,estimateId,canWrite,onCommitted}:{
  tenantId:string;projectId:string;estimateId:string;canWrite:boolean;onCommitted?:()=>void;
}){
  const [entryCount,setEntryCount]=useState(2),[ledger,setLedger]=useState<List|null>(null);
  const [message,setMessage]=useState(''),[error,setError]=useState(''),[working,setWorking]=useState(false);
  const [awaitingReceipt,setAwaitingReceipt]=useState(false),[reference,setReference]=useState('');
  const pending=useRef(false),retry=useRef<Submitted>();
  const commitRetry=useRef<{attempt:CommitAttempt;review:Review;bid:Bid}>();
  const [commitPending,setCommitPending]=useState(false),[chosen,setChosen]=useState<Record<string,string>>({});
  const api='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls/bid-reviews';
  async function request<T>(body?:object,cost=false):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Choose the original organization again.');
    const res=await fetch(cost?api.slice(0,-'/bid-reviews'.length):api,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    const data=await res.json().catch(()=>null);
    if(getActiveTenantId()!==tenantId)throw new Error('The organization changed. Reopen this estimate.');
    if(!res.ok)throw new BidRequestFailure(res.status,typeof data?.error==='string'?data.error:'Could not verify the private bid comparison.');
    return data;
  }
  async function run(action:()=>Promise<void>){
    if(pending.current)return;
    pending.current=true;setWorking(true);setError('');setMessage('');
    try{await action();}catch(e){setLedger(null);setError(e instanceof Error?e.message:'The comparison is unavailable.');}
    finally{pending.current=false;setWorking(false);}
  }
  const reload=async ()=>{
    setLedger(null);
    const history=await request<List>();
    if(!history||!Number.isSafeInteger(history.estimateVersion)||typeof history.hasEarlier!=='boolean'||!Array.isArray(history.reviews)||
      history.reviews.some(row=>!row||row.projectId!==projectId||row.estimateId!==estimateId||
        typeof row.id!=='string'||!row.id.trim()||typeof row.recordedAt!=='string'||!Number.isFinite(Date.parse(row.recordedAt))||
        !Number.isSafeInteger(row.estimateVersion)||!Array.isArray(row.bids)||row.bids.some(bid=>!bid||typeof bid.reference!=='string'))){
      throw new Error('History could not be verified for this job and estimate. Reload the comparison history.');
    }
    setLedger(history);
  };
  async function sendSavedInput(){
    if(!canWrite||!retry.current)return;
    if(getActiveTenantId()!==tenantId)throw new Error('The organization changed. Return to the original organization before retrying.');
    let id:string;
    try{
      const submitted=retry.current;
      const saved=await request<{review:Review}>(submitted);
      if(!exactReview(saved?.review,submitted,projectId,estimateId))throw new Error('No exact confirmed receipt was returned.');
      id=saved.review.id;
    }catch(e){
      if(e instanceof BidRequestFailure&&[400,401,403,404,409].includes(e.status)){
        retry.current=undefined;setAwaitingReceipt(false);throw e;
      }
      setLedger(null);
      setError('The comparison may already be saved. Retry the same comparison to verify its receipt; do not enter it again.');
      return;
    }
    retry.current=undefined;setAwaitingReceipt(false);setEntryCount(2);
    setMessage('Internal comparison recorded: '+id);
    try{await reload();}catch{
      setError('The comparison was saved. Reload history to see it; do not submit it again.');
    }
  }
  function seal(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!canWrite||!ledger||retry.current||pending.current||getActiveTenantId()!==tenantId)return;
    const form=e.currentTarget,f=new FormData(form),field=(key:string)=>String(f.get(key)??'').trim();
    void run(async()=>{
      const data={estimateVersion:ledger.estimateVersion,trade:field('trade'),note:field('note'),
        confirmedReceived:f.get('attest')==='on',bids:Array.from({length:entryCount},(_,i)=>({
          reference:field('reference'+i),amountCents:Number(estimateDollarsToCents(field('amount'+i))),
          scope:field('scope'+i),exclusions:field('exclusions'+i),
        }))};
      retry.current={...data,requestId:crypto.randomUUID()};
      setAwaitingReceipt(true);
      await sendSavedInput();
    });
  }
  async function sendCommitment(){
    const pendingCommit=commitRetry.current;if(!canWrite||!pendingCommit)return;
    const {attempt,review,bid}=pendingCommit;
    try{
      const receipt=await request<{record:{id:string;kind:string;data:Record<string,unknown>}}>(attempt,true);
      const r=receipt?.record,d=r?.data;
      if(!r?.id||r.kind!=='trade_commitment'||d?.projectId!==projectId||d?.estimateId!==estimateId||d?.bidReviewId!==review.id||
        d?.bidQuoteReference!==bid.reference||d.amountCents!==bid.amountCents||d.description!==bid.scope||d.trade!==review.trade||
        d.sourceReference!==attempt.sourceReference||d.occurredOn!==attempt.occurredOn||d.bidReason!==attempt.reason)
        throw new Error('No exact commitment receipt returned.');
      commitRetry.current=undefined;setCommitPending(false);setMessage('Documented trade commitment recorded: '+r.id+'. Nothing was ordered or paid.');
      onCommitted?.();try{await reload();}catch{setError('The exact commitment was recorded. Reload history to see it.');}
    }catch(e){
      if(e instanceof BidRequestFailure&&[400,401,403,404,409].includes(e.status)){
        commitRetry.current=undefined;setCommitPending(false);throw e;
      }
      setLedger(null);setError('The written commitment may be recorded. Retry the same exact request to verify its receipt; do not enter another commitment.');
    }
  }
  function recordCommitment(e:FormEvent<HTMLFormElement>,review:Review,bid:Bid){
    e.preventDefault();const source=ledger?.commitmentSource;
    if(!canWrite||!review.canCommit||!source||commitRetry.current||pending.current||getActiveTenantId()!==tenantId)return;
    const f=new FormData(e.currentTarget);if(!f.get('confirmWritten'))return;
    const field=(key:string)=>String(f.get(key)??'').trim();
    commitRetry.current={review,bid,attempt:{action:'commit_reviewed_bid',requestId:crypto.randomUUID(),reviewId:review.id,quoteReference:bid.reference,
      sourceSha256:source.sha256,sourceReference:field('writtenReference'),occurredOn:field('writtenDate'),reason:field('selectionReason'),confirmWritten:true}};
    setCommitPending(true);void run(sendCommitment);
  }
  const key=referenceKey(reference);
  const matches=ledger?.reviews.filter(review=>!key||referenceKey(review.id)===key||
    review.bids.some(bid=>referenceKey(bid.reference)===key));
  return <details style={layout}>
    <summary>Compare received trade bids</summary>
    <p>Compare two to four received quotes for one trade on this exact estimate. Review scope and exclusions before sealing. No bid is selected, nothing is sent, and no purchase order or commitment is created.</p>
    <button type="button" disabled={working||awaitingReceipt||commitPending} onClick={()=>void run(reload)}>Load bid comparison history</button>
    {awaitingReceipt&&canWrite&&<button type="button" disabled={working} onClick={()=>void run(sendSavedInput)}>Retry the same comparison</button>}
    {commitPending&&canWrite&&<button type="button" disabled={working} onClick={()=>void run(sendCommitment)}>Retry the exact written commitment</button>}
    {working&&<p role="status">Checking bid evidenceâ€¦</p>}
    {error&&<p role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {!!ledger?.reviews.length&&<label>Find a quote or comparison reference
      <input type="search" value={reference} onChange={event=>setReference(event.target.value)} autoComplete="off"/>
    </label>}
    {key&&matches&&<p role="status">{matches.length
      ? matches.length+' exact '+(matches.length===1?'match':'matches')+' in loaded history'
      : 'No exact reference in the loaded comparisons.'+(ledger?.hasEarlier?' Older comparisons are not searched.':'')}</p>}
    {matches?.map(review=><details key={review.id} style={layout}>
      <summary>{review.trade} Â· {review.recordedAt.slice(0,10)} UTC Â· {review.bids.length} quotes{key?' Â· '+review.id+' Â· estimate v'+review.estimateVersion:''}</summary>
      <p>{review.note}</p>
      <ul>{review.bids.map(bid=><li key={bid.reference}>
        <strong>{bid.reference}: {money(bid.amountCents)}</strong> Â· {money(bid.spreadCents)} above lowest recorded price
        <div>Scope: {bid.scope}</div><div>Exclusions: {bid.exclusions}</div>
      </li>)}</ul>
      {review.commitmentId&&<p>Linked internal trade commitment: {review.commitmentId}</p>}
      {review.canCommit&&canWrite&&ledger?.commitmentSource&&!commitPending&&!awaitingReceipt&&<form style={layout} onSubmit={e=>{
        const bid=review.bids.find(b=>b.reference===chosen[review.id]);if(bid)recordCommitment(e,review,bid);
      }}>
        <h4>Record already documented written trade commitment</h4><p>Use a written commitment that already exists outside this app. No award, purchase order, message, payment or invoice is created.</p>
        <p>Current job budget {money(ledger.commitmentSource.budgetCents)} · recorded exposure {money(ledger.commitmentSource.exposureCents)} · remaining budget {money(ledger.commitmentSource.budgetLeftCents)}</p>
        <label>Exact received quote <select style={{display:'block',width:'100%',minWidth:0,maxWidth:'100%'}} required value={chosen[review.id]??''} onChange={e=>setChosen(v=>({...v,[review.id]:e.target.value}))}><option value="">Choose recorded quote</option>{review.bids.map(b=><option key={b.reference} value={b.reference}>{b.reference} · {money(b.amountCents)}</option>)}</select></label>
        {review.bids.filter(b=>b.reference===chosen[review.id]).map(b=><p key={b.reference}>Projected exposure {money(ledger.commitmentSource!.exposureCents+b.amountCents)} · remaining budget {money(ledger.commitmentSource!.budgetLeftCents-b.amountCents)}. Scope: {b.scope}. Exclusions: {b.exclusions}.</p>)}
        <label>Written commitment reference <input name="writtenReference" required minLength={2} maxLength={240}/></label>
        <label>Actual written commitment date <input name="writtenDate" type="date" max={new Date().toISOString().slice(0,10)} required/></label>
        <label>Selection rationale <textarea name="selectionReason" required minLength={6} maxLength={550}/></label>
        <label><input type="checkbox" name="confirmWritten" required/> I checked the actual written commitment matches this quote and scope, and has not already been entered.</label>
        <button disabled={working}>Record written commitment in cost ledger</button>
      </form>}
    </details>)}
    {ledger?.hasEarlier&&<p>Showing the latest 20 comparisons.</p>}
    {ledger&&canWrite&&!awaitingReceipt&&!commitPending&&<form onSubmit={seal} style={layout}>
      <label>Trade <input name="trade" required minLength={2} maxLength={100}/></label>
      {Array.from({length:entryCount},(_,i)=><fieldset key={i} style={layout}>
        <legend>Received quote {i+1}</legend>
        <label>Quote reference <input name={'reference'+i} required minLength={2} maxLength={80}/></label>
        <label>Quoted USD total <input name={'amount'+i} required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?"/></label>
        <label>Included scope <textarea name={'scope'+i} required minLength={2} maxLength={300}/></label>
        <label>Exclusions (or documented none) <textarea name={'exclusions'+i} required minLength={2} maxLength={300}/></label>
      </fieldset>)}
      <div style={layout}>
      {entryCount<4&&<button type="button" disabled={working} onClick={()=>setEntryCount(x=>x+1)}>Add another received quote</button>}
      {entryCount>2&&<button type="button" disabled={working} onClick={()=>setEntryCount(x=>x-1)}>Remove last quote</button>}
      </div>
      <label>Scope and exclusions review <textarea name="note" required minLength={6} maxLength={500}/></label>
      <label><input type="checkbox" name="attest" required/> I compared received quotes for this same job and trade and checked each quoted amount, scope and exclusions.</label>
      <button disabled={working}>Seal internal bid comparison</button>
    </form>}
  </details>;
}
