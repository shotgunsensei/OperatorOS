'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {estimateDollarsToCents} from './field-service-reports';

type Bid={reference:string;amountCents:number;scope:string;exclusions:string;spreadCents:number};
type Review={id:string;recordedAt:string;projectId:string;estimateId:string;estimateVersion:number;trade:string;note:string;bids:Bid[]};
type List={estimateVersion:number;reviews:Review[];hasEarlier:boolean};
type Submitted={estimateVersion:number;trade:string;note:string;confirmedReceived:boolean;bids:Omit<Bid,'spreadCents'>[];requestId:string};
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

export function ConstructionTradeBidReviews({tenantId,projectId,estimateId,canWrite}:{
  tenantId:string;projectId:string;estimateId:string;canWrite:boolean;
}){
  const [entryCount,setEntryCount]=useState(2),[ledger,setLedger]=useState<List|null>(null);
  const [message,setMessage]=useState(''),[error,setError]=useState(''),[working,setWorking]=useState(false);
  const [awaitingReceipt,setAwaitingReceipt]=useState(false);
  const pending=useRef(false),retry=useRef<Submitted>();
  const api='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls/bid-reviews';
  async function request<T>(body?:object):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Choose the original organization again.');
    const res=await fetch(api,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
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
  const reload=async ()=>{setLedger(null);setLedger(await request<List>());};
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
  return <details style={layout}>
    <summary>Compare received trade bids</summary>
    <p>Compare two to four received quotes for one trade on this exact estimate. Review scope and exclusions before sealing. No bid is selected, nothing is sent, and no purchase order or commitment is created.</p>
    <button type="button" disabled={working||awaitingReceipt} onClick={()=>void run(reload)}>Load bid comparison history</button>
    {awaitingReceipt&&canWrite&&<button type="button" disabled={working} onClick={()=>void run(sendSavedInput)}>Retry the same comparison</button>}
    {working&&<p role="status">Checking bid evidence…</p>}
    {error&&<p role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {ledger?.reviews.map(review=><details key={review.id} style={layout}>
      <summary>{review.trade} · {review.recordedAt.slice(0,10)} UTC · {review.bids.length} quotes</summary>
      <p>{review.note}</p>
      <ul>{review.bids.map(bid=><li key={bid.reference}>
        <strong>{bid.reference}: {money(bid.amountCents)}</strong> · {money(bid.spreadCents)} above lowest recorded price
        <div>Scope: {bid.scope}</div><div>Exclusions: {bid.exclusions}</div>
      </li>)}</ul>
    </details>)}
    {ledger?.hasEarlier&&<p>Showing the latest 20 comparisons.</p>}
    {ledger&&canWrite&&!awaitingReceipt&&<form onSubmit={seal} style={layout}>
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
