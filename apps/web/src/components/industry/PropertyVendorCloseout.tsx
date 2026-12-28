'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {renderVendorCostReview,type VendorCostReview} from './property-vendor-cost-review-print';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/vendor-closeout-reviews';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
const centsView=(c:number)=>(c<0?'-':'')+'$'+Math.floor(Math.abs(c)/100)+'.'+String(Math.abs(c)%100).padStart(2,'0');
const toCents=(value:string,min:number)=>{
  if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value))return null;
  const [d,f='']=value.split('.');
  const result=Number(d)*100+Number(f.padEnd(2,'0'));
  return Number.isInteger(result)&&result>=min&&result<=100000000?result:null;
};
type Job={id:string;state:'dispatched'|'proof_submitted'|'accepted';assignmentPin?:string};
type Review={id:string;jobId:string;quoteReference:string;quoteCents:number;quoteAt:string;invoiceReference:string|null;
  invoiceCents:number|null;invoiceAt:string|null;varianceReason:string|null;varianceCents:number|null;approvedAt:string|null;digest:string;
  state:'quoted'|'invoice_recorded'|'reviewed'};
type Snapshot={review:Review;workAccepted:boolean;canReview:boolean;internalCostReview?:VendorCostReview|null};
type ConfirmDraft={id:string;path:string;jobId:string;body:{digest:string;internalOnlyConfirmed:true};kind:'confirm'};
type InvoiceDraft={id:string;path:string;kind:'invoice';prior:Review;
  body:{invoiceReference:string;invoiceCents:number;varianceReason:string|null}};
type QuoteDraft={id:string;path:string;kind:'quote';body:{jobId:string;quoteReference:string;quoteCents:number;assignmentPin?:string}};
type Draft=ConfirmDraft|InvoiceDraft|QuoteDraft;
const validDigest=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const validClock=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const sameQuote=(record:Review|undefined,draft:InvoiceDraft):record is Review=>!!record&&record.id===draft.id&&
  record.jobId===draft.prior.jobId&&record.quoteReference===draft.prior.quoteReference&&
  record.quoteCents===draft.prior.quoteCents&&validClock(record.quoteAt)&&record.quoteAt===draft.prior.quoteAt;
function exactInvoice(record:Review|undefined,draft:InvoiceDraft){
  return sameQuote(record,draft)&&!!record&&record.state==='invoice_recorded'&&record.approvedAt===null&&
    record.invoiceReference===draft.body.invoiceReference&&record.invoiceCents===draft.body.invoiceCents&&
    record.varianceReason===draft.body.varianceReason&&record.varianceCents===draft.body.invoiceCents-draft.prior.quoteCents&&
    validClock(record.invoiceAt)&&Date.parse(record.invoiceAt)>=Date.parse(record.quoteAt)&&
    validDigest(record.digest)&&record.digest!==draft.prior.digest;
}
function exactQuote(record:Review|undefined,draft:QuoteDraft){
  return !!record&&record.id===draft.id&&record.jobId===draft.body.jobId&&record.quoteReference===draft.body.quoteReference&&
    record.quoteCents===draft.body.quoteCents&&validClock(record.quoteAt)&&validDigest(record.digest)&&record.state==='quoted'&&
    record.invoiceReference===null&&record.invoiceCents===null&&record.invoiceAt===null&&record.varianceCents===null&&
    record.varianceReason===null&&record.approvedAt===null;
}
const invoiceUnconfirmed='Could not verify the exact saved invoice. Check the retained invoice before trying again.';
const quoteUnconfirmed='Could not verify the exact saved quote. Check the retained quote before trying again.';

const confirms=(record:Review|undefined,draft:ConfirmDraft)=>record?.id===draft.id&&record.jobId===draft.jobId&&
  record.digest===draft.body.digest&&record.state==='reviewed'&&typeof record.approvedAt==='string'&&Number.isFinite(Date.parse(record.approvedAt));
const reviewRecorded='Independent internal review recorded. No funds were moved.';
const messages:Record<number,string>={400:'Check the references and exact dollar amounts.',401:'Sign in again.',
  403:'Current HOA manager access is required.',404:'This work or review is no longer available.',
  409:'This entry changed, is incomplete, or requires an independent manager. Reload the closeout before trying again.'};
const labels={dispatched:'Dispatched',proof_submitted:'Proof submitted',accepted:'Work accepted',
  quoted:'Quote recorded',invoice_recorded:'Actual recorded',reviewed:'Internally reviewed'};
class CloseoutError extends Error{constructor(readonly status:number){super(messages[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new CloseoutError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new CloseoutError(403);
  if(!response.ok)throw new CloseoutError(response.status);
  return await response.json() as T;
}

/** The host may mount this desk only for a server-confirmed, unfenced HOA manager. */
export default function PropertyVendorCloseout({tenantId}:{tenantId:string}){
  return <Desk key={tenantId} tenantId={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [batchIds,setBatchIds]=useState<string[]>([]);
  const [batch,setBatch]=useState<Review[]|null>(null);
  const [batchChecked,setBatchChecked]=useState<string[]>([]);
  const [batchSent,setBatchSent]=useState(false);
  const clearBatch=()=>{setBatchIds([]);setBatch(null);setBatchChecked([]);setBatchSent(false);};
  const [jobs,setJobs]=useState<Job[]>([]);
  const [reviews,setReviews]=useState<Review[]>([]);
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [actual,setActual]=useState('');
  const [filter,setFilter]=useState<'all'|Review['state']>('all');
  const [lookup,setLookup]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retry,setRetry]=useState<Draft|null>(null);
  const [mayResendReview,setMayResendReview]=useState(false);
  const [mayResendInvoice,setMayResendInvoice]=useState(false);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Draft|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof CloseoutError&&[401,403].includes(cause.status)){
          setSnapshot(null);setJobs([]);setReviews([]);setActual('');setRetry(null);pending.current=null;setBatch(null);setBatchIds([]);setBatchChecked([]);setBatchSent(false);
        }
        setError(cause instanceof CloseoutError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const loadOverview=useCallback(()=>void run(async signal=>{
    const [choices,existing]=await Promise.all([request<{jobs:Job[]}>(tenantId,'/work-options',signal),request<{reviews:Review[]}>(tenantId,'',signal)]);
    if(!signal.aborted){setJobs(choices.jobs);setReviews(existing.reviews);}
  }),[run,tenantId]);
  useEffect(()=>{loadOverview();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[loadOverview]);
  async function open(id:string,signal:AbortSignal,jobId:string){
    const read=await request<Snapshot>(tenantId,ref(id),signal);
    if(signal.aborted)return;
    if(read?.review?.id!==id||read.review.jobId!==jobId){
      setError('Could not verify this exact closeout record.');
      return;
    }
    setSnapshot(read);setActual('');
  }
  function choose(id:string){
    if(pending.current)return;
    const jobId=(snapshot?.review.id===id?snapshot.review:reviews.find(item=>item.id===id))?.jobId;
    if(id&&!jobId)return;
    setSnapshot(null);setActual('');
    if(id&&jobId)void run(signal=>open(id,signal,jobId));
  }
  const settleDraft=(draft:Draft,fresh:Snapshot)=>{
    const record=fresh.review;
    pending.current=null;setRetry(null);setSnapshot(fresh);setActual('');
    setReviews(list=>list.some(item=>item.id===record.id)?list.map(item=>item.id===record.id?record:item):[record,...list].slice(0,100));
    setJobs(list=>list.filter(job=>job.id!==record.jobId));
    setNotice(draft.kind==='quote'?'Verified the retained quote.':draft.kind==='invoice'?
      'Verified the retained invoice. No funds were moved.':reviewRecorded);
  };
  async function checkSavedAmount(draft:InvoiceDraft|QuoteDraft,signal:AbortSignal){
    const errorText=draft.kind==='invoice'?invoiceUnconfirmed:quoteUnconfirmed;
    let fresh:Snapshot;
    try{fresh=await request<Snapshot>(tenantId,ref(draft.id),signal);}
    catch(cause){
      if(signal.aborted)return;
      if(cause instanceof CloseoutError&&[401,403].includes(cause.status))throw cause;
      setRetry(draft);setError(errorText);return;
    }
    if(signal.aborted||pending.current!==draft)return;
    if(draft.kind==='quote'?exactQuote(fresh?.review,draft):fresh?.workAccepted===true&&exactInvoice(fresh?.review,draft)){
      settleDraft(draft,fresh);return;
    }
    setRetry(draft);setError(errorText);
    const record=fresh?.review;
    if(draft.kind==='invoice'&&fresh?.workAccepted===true&&sameQuote(record,draft)&&record.state==='quoted'&&
      record.digest===draft.prior.digest&&record.invoiceCents===null&&record.invoiceReference===null&&record.invoiceAt===null){
      setMayResendInvoice(true);
    }
  }
  function save(draft:Draft){
    pending.current=draft;setMayResendReview(false);setMayResendInvoice(false);
    if(draft.kind!=='confirm'){
      void run(async signal=>{
        try{await request<Review>(tenantId,draft.path,signal,draft.body);}
        catch(cause){
          if(signal.aborted)return;
          if(cause instanceof CloseoutError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status)&&draft.kind==='invoice')setSnapshot(null);
            throw cause;
          }
        }
        if(!signal.aborted)await checkSavedAmount(draft,signal);
      });
      return;
    }
    void run(async signal=>{
      let record:Review;
      try{
        record=await request<Review>(tenantId,draft.path,signal,draft.body);
        if(!confirms(record,draft))throw new Error('Closeout confirmation did not match');
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof CloseoutError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status))setSnapshot(null);
          }else{
            setRetry(draft);
            setError('The review response was not confirmed. Check the saved record before retrying.');
            return;
          }
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setSnapshot(null);
      setReviews(list=>list.some(item=>item.id===record.id)?list.map(item=>item.id===record.id?record:item):[record,...list].slice(0,100));
      setJobs(list=>list.filter(job=>job.id!==record.jobId));
      setNotice(reviewRecorded);
      await open(draft.id,signal,record.jobId);
    });
  }
  function quote(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current)return;
    const fields=new FormData(event.currentTarget),amount=toCents(String(fields.get('quoteAmount')??'').trim(),1);
    if(amount===null){setError('Enter a quote from $0.01 to $1,000,000.00 with no more than two decimal places.');return;}
    const id=crypto.randomUUID(),jobId=String(fields.get('job')??''),assignmentPin=jobs.find(job=>job.id===jobId)?.assignmentPin;
    save({id,path:ref(id),kind:'quote',body:{jobId,quoteReference:String(fields.get('quoteRef')??'').trim(),quoteCents:amount,...(assignmentPin?{assignmentPin}:{})}});
  }
  function invoice(event:FormEvent<HTMLFormElement>,review:Review){
    event.preventDefault();if(pending.current||!snapshot?.workAccepted)return;
    const amount=toCents(actual.trim(),0);
    if(amount===null){setError('Enter an invoice from $0.00 to $1,000,000.00 with no more than two decimal places.');return;}
    const fields=new FormData(event.currentTarget);
    save({id:review.id,path:ref(review.id)+'/invoice',kind:'invoice',prior:review,body:{invoiceReference:String(fields.get('invoiceRef')??'').trim(),
      invoiceCents:amount,varianceReason:amount===review.quoteCents?null:String(fields.get('reason')??'').trim()}});
  }
  function confirm(event:FormEvent<HTMLFormElement>,review:Review){
    event.preventDefault();
    if(pending.current||!snapshot?.canReview||new FormData(event.currentTarget).get('internal')!=='on')return;
    save({id:review.id,jobId:review.jobId,path:ref(review.id)+'/confirm',kind:'confirm',
      body:{digest:review.digest,internalOnlyConfirmed:true}});
  }
  function checkSavedReview(draft:ConfirmDraft){
    setMayResendReview(false);
    void run(async signal=>{
      const fresh=await request<Snapshot>(tenantId,ref(draft.id),signal);
      if(signal.aborted||pending.current!==draft)return;
      const record=fresh?.review;
      if(!record||record.id!==draft.id||record.jobId!==draft.jobId||record.digest!==draft.body.digest){
        setError('Could not verify this exact internal review. No review was resent.');
        return;
      }
      if(confirms(record,draft)){
        pending.current=null;setRetry(null);setSnapshot(fresh);setActual('');
        setReviews(list=>list.map(item=>item.id===record.id?record:item));
        setNotice(reviewRecorded);
      }else if(record.state==='invoice_recorded'&&record.approvedAt===null&&fresh.canReview&&fresh.workAccepted){
        setMayResendReview(true);
        setNotice('This exact review is still unrecorded. You can choose to retry the same review.');
      }else setError('Could not verify this exact internal review. No review was resent.');
    });
  }
  function prepareBatch(){
    if(batchIds.length<2||batchIds.length>20||pending.current)return;
    const selected=batchIds.map(id=>reviews.find(r=>r.id===id));
    if(selected.some(r=>!r))return;
    void run(async signal=>{
      const loaded:Review[]=[];
      for(const prior of selected){
        if(!prior)throw Error();
        const fresh=await request<Snapshot>(tenantId,ref(prior.id),signal),r=fresh.review;
        if(!fresh.canReview||!fresh.workAccepted||r.id!==prior.id||r.jobId!==prior.jobId||r.digest!==prior.digest||!validDigest(r.digest)||r.state!=='invoice_recorded'||r.approvedAt!==null)throw new CloseoutError(409);
        loaded.push(r);
      }
      if(!signal.aborted){setBatch(loaded);setBatchChecked([]);setBatchSent(false);setSnapshot(null);}
    });
  }
  function finishBatch(records:Review[]){
    setReviews(list=>list.map(r=>records.find(x=>x.id===r.id)??r));clearBatch();
  }
  function confirmBatch(){
    if(!batch||batchSent||batchChecked.length!==batch.length||pending.current)return;
    const expected=batch;
    void run(async signal=>{
      setBatchSent(true);
      try{
        const result=await request<{reviews:Review[]}>(tenantId,'/confirm-batch',signal,{entries:expected.map(r=>({id:r.id,digest:r.digest})),internalOnlyConfirmed:true});
        if(signal.aborted)return;
        const actual=result.reviews;
        if(!Array.isArray(actual)||actual.length!==expected.length||!expected.every(prior=>actual.some(r=>r.id===prior.id&&r.jobId===prior.jobId&&r.digest===prior.digest&&r.state==='reviewed'&&validClock(r.approvedAt))))throw Error();
        finishBatch(actual);setNotice('All selected independent internal reviews recorded atomically. No funds were moved.');
      }catch(cause){
        if(signal.aborted)return;
        if(cause instanceof CloseoutError&&[401,403].includes(cause.status))throw cause;
        setError('Batch review was not confirmed. Check the exact current records without resending this action.');
      }
    });
  }
  function checkBatch(){
    if(!batch||!batchSent)return;
    const expected=batch;
    void run(async signal=>{
      const actual:Review[]=[];
      for(const prior of expected){
        const fresh=await request<Snapshot>(tenantId,ref(prior.id),signal),r=fresh.review;
        if(r.id!==prior.id||r.jobId!==prior.jobId||r.digest!==prior.digest)throw new CloseoutError(409);
        actual.push(r);
      }
      if(signal.aborted)return;
      if(actual.every(r=>r.state==='reviewed'&&validClock(r.approvedAt))){finishBatch(actual);setNotice('All exact records currently show internal review. This check did not resend a write or establish who submitted a batch.');}
      else setNotice('Not all exact records currently show review. Close this selection and reload before making another independent decision. Nothing was resent.');
    });
  }
  const review=snapshot?.review;
  const locked=busy||Boolean(retry)||Boolean(batch);
  const term=lookup.trim().toLowerCase();
  const matches=reviews.filter(item=>(filter==='all'||item.state===filter)&&
    (!term||[item.quoteReference,item.invoiceReference,item.jobId,item.id].some(value=>value?.trim().toLowerCase()===term)));
  const optionBase=(item:Review)=>`${item.quoteReference} · ${labels[item.state]}`;
  const quoteCounts=new Map<string,number>(),suffixCounts=new Map<string,number>();
  const unshared=[...reviews,...(review&&!reviews.some(item=>item.id===review.id)?[review]:[])];
  for(const item of unshared){
    const quote=item.quoteReference.trim().toLowerCase(),suffix=item.jobId.slice(-6).toLowerCase();
    quoteCounts.set(quote,(quoteCounts.get(quote)??0)+1);
    suffixCounts.set(suffix,(suffixCounts.get(suffix)??0)+1);
  }
  const optionLabel=(item:Review)=>{
    if((quoteCounts.get(item.quoteReference.trim().toLowerCase())??0)<2)return optionBase(item);
    const suffix=item.jobId.slice(-6);
    return optionBase(item)+' · Work '+(suffixCounts.get(suffix.toLowerCase())===1?suffix:item.jobId);
  };
  const pinned=review&&!matches.some(item=>item.id===review.id);
  const visible=pinned?[review,...matches]:matches;
  function downloadCostReview(){
    const pinned=snapshot?.internalCostReview;
    if(!review||!pinned||locked)return;
    void run(async signal=>{
      const fresh=await request<Snapshot>(tenantId,ref(review.id),signal);
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      const packet=fresh.internalCostReview;
      if(!packet||packet.reviewId!==review.id||packet.jobId!==review.jobId||packet.sourceDigest!==review.digest||packet.sourceSeal!==pinned.sourceSeal){
        setSnapshot(fresh?.review?.id===review.id&&fresh.review.jobId===review.jobId?fresh:null);
        setError('The exact reviewed work evidence is no longer available. Nothing was downloaded.');
        return;
      }
      const data=new Blob([renderVendorCostReview(packet)],{type:'text/html;charset=utf-8'});
      const url=URL.createObjectURL(data);
      try{
        const link=document.createElement('a');link.href=url;link.download='hoa-internal-work-cost-'+review.id+'.html';
        document.body.append(link);link.click();link.remove();
        setNotice('Internal work-cost review downloaded. Open the file and use Print. Keep it within authorized staff.');
      }finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    });
  }
  const actualCents=toCents(actual.trim(),0);
  const variance=review&&actualCents!==null?actualCents-review.quoteCents:null;
  return <section aria-label="Private vendor quote and actual closeout" style={card}>
    <h2 style={{margin:0}}>Vendor quote and actual closeout</h2>
    <p>Compare internal evidence only. No payment, accounting entry, or vendor notice results from this review.</p>
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={loadOverview}>Refresh closeout list</button>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry?.kind==='confirm'&&<button type="button" style={buttonStyles.primary} disabled={busy}
      onClick={()=>checkSavedReview(retry)}>Check saved internal review</button>}
    {retry&&retry.kind!=='confirm'&&<button type="button" style={buttonStyles.primary} disabled={busy}
      onClick={()=>{setMayResendInvoice(false);void run(signal=>checkSavedAmount(retry,signal));}}>
      {retry.kind==='invoice'?'Check saved invoice':'Check saved quote'}
    </button>}
    {(retry?.kind==='confirm'&&mayResendReview||retry?.kind==='invoice'&&mayResendInvoice)&&
      <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>
        Retry the same {retry.kind==='confirm'?'review':'invoice'}
      </button>}
    {retry&&retry.kind!=='confirm'&&<button type="button" style={buttonStyles.secondary} disabled={busy}
      onClick={()=>{pending.current=null;setRetry(null);setSnapshot(null);setActual('');loadOverview();}}>
      Stop checking and reload closeouts
    </button>}
    <form style={card} onSubmit={quote}>
      <h3 style={{margin:0}}>Record a quote</h3>
      <label style={field}>Existing work assignment<select style={{width:"100%",minWidth:0}} name="job" defaultValue="" required disabled={locked}>
        <option value="">Select a work reference</option>{jobs.map(job=><option key={job.id} value={job.id}>{labels[job.state]} · {job.id}</option>)}
      </select></label>
      <label style={field}>Quote reference<input name="quoteRef" required minLength={2} maxLength={100} disabled={locked}/></label>
      <label style={field}>Quote amount (USD)<input name="quoteAmount" inputMode="decimal" placeholder="100.01" required disabled={locked}/></label>
      <small>Use the vendor quote reference, not a bank or card number. This quote is kept as permanent evidence.</small>
      <button style={buttonStyles.primary} disabled={locked||jobs.length===0}>Save verified quote</button>
    </form>
    {!!reviews.length&&<div style={field}>
      <label style={field}>Find closeout reference<input type="search" value={lookup} maxLength={100}
        disabled={locked} onChange={event=>setLookup(event.target.value)} style={{minHeight:44,minWidth:0,width:'100%'}}
        placeholder="Exact quote, invoice, work, or closeout reference"/></label>
      <label style={field}>Filter loaded closeouts<select style={{maxWidth:'100%',minWidth:0,minHeight:44}}
        value={filter} disabled={locked} onChange={event=>setFilter(event.target.value as typeof filter)}>
        <option value="all">All loaded closeouts</option>
        <option value="quoted">Quote recorded</option>
        <option value="invoice_recorded">Actual recorded, awaiting review</option>
        <option value="reviewed">Internally reviewed</option>
      </select></label>
      <small aria-live="polite">{matches.length===0?'No loaded closeouts match your filters.':`${matches.length} of ${reviews.length} loaded closeouts match.`}</small>
      {pinned&&<small>The open closeout stays visible.</small>}
    </div>}
    {reviews.filter(r=>r.state==='invoice_recorded').length>=2&&!retry&&<section style={card} aria-label="Independent closeout batch">
      <h3 style={{margin:0}}>Review several vendor closeouts together</h3>
      <p>Review each exact quote, invoice and variance before recording the selected internal approvals in one transaction. Not payment or posting.</p>
      {!batch?<><div style={field}>{reviews.filter(r=>r.state==='invoice_recorded').map(r=><label key={r.id} style={wrap}><input type="checkbox" checked={batchIds.includes(r.id)} disabled={busy||(!batchIds.includes(r.id)&&batchIds.length>=20)} onChange={e=>setBatchIds(ids=>e.target.checked?[...ids,r.id]:ids.filter(id=>id!==r.id))}/> Include {r.quoteReference} / {r.invoiceReference} ({r.jobId})</label>)}</div>
      <button type="button" style={buttonStyles.secondary} disabled={busy||batchIds.length<2} onClick={prepareBatch}>Load exact closeout comparisons</button></>:<>
      {batch.map(r=><div key={r.id} style={card}><p style={wrap}>{r.quoteReference} / {r.invoiceReference} — Work {r.jobId}</p><p>Quote {centsView(r.quoteCents)}; invoice {centsView(r.invoiceCents??0)}; variance {centsView(r.varianceCents??0)}</p>{r.varianceReason&&<p style={wrap}>{r.varianceReason}</p>}
        <label><input type="checkbox" checked={batchChecked.includes(r.id)} disabled={busy||batchSent} onChange={e=>setBatchChecked(ids=>e.target.checked?[...ids,r.id]:ids.filter(id=>id!==r.id))}/> Independently verified {r.invoiceReference}</label></div>)}
      {!batchSent?<button type="button" style={buttonStyles.primary} disabled={busy||batchChecked.length!==batch.length} onClick={confirmBatch}>Record all selected internal reviews</button>:<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={checkBatch}>Check current exact closeout reviews without writing</button>}
      <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{clearBatch();loadOverview();}}>Close batch review and reload</button></>}
    </section>}
    <label style={field}>Open closeout record<select style={{width:"100%",minWidth:0}} value={review?.id??''} disabled={locked}
      onChange={event=>choose(event.target.value)}>
      <option value="">Select a closeout</option>{visible.map(item=><option value={item.id} key={item.id}>{optionLabel(item)}</option>)}
    </select></label>
    {review&&snapshot&&<section style={card} aria-label="Selected closeout review">
      <h3 style={{margin:0}}>{labels[review.state]}</h3>
      <p style={wrap}>Work reference: {review.jobId}</p>
      <p style={wrap}>Quote {review.quoteReference}: <strong>{centsView(review.quoteCents)}</strong></p>
      {review.invoiceCents!==null&&<>
        <p style={wrap}>Invoice {review.invoiceReference}: <strong>{centsView(review.invoiceCents)}</strong></p>
        <p>Variance: <strong>{centsView(review.varianceCents??0)}</strong></p>
        {review.varianceReason&&<p style={wrap}>{review.varianceReason}</p>}
        <p style={wrap}>Comparison digest: {review.digest}</p>
      </>}
      {review.state==='quoted'&&!snapshot.workAccepted&&<p>Accept the work and its completion proof before recording the invoice.</p>}
      {review.state==='quoted'&&snapshot.workAccepted&&<form key={review.id} style={field} onSubmit={event=>invoice(event,review)}>
        <label style={field}>Invoice reference<input name="invoiceRef" required minLength={2} maxLength={100} disabled={locked}/></label>
        <label style={field}>Invoice amount (USD)<input name="invoiceAmount" inputMode="decimal" required value={actual}
          disabled={locked} onChange={event=>setActual(event.target.value)}/></label>
        {variance!==null&&variance!==0&&<label style={field}>Variance reason<textarea name="reason" rows={3} required minLength={5}
          maxLength={300} disabled={locked}/></label>}
        <button style={buttonStyles.primary} disabled={locked}>Record verified actual</button>
      </form>}
      {review.state==='invoice_recorded'&&snapshot.canReview&&<form style={field} onSubmit={event=>confirm(event,review)}>
        <label><input name="internal" type="checkbox" required disabled={locked}/> I independently verified this quote, actual amount, and variance. This records review only.</label>
        <button style={buttonStyles.primary} disabled={locked}>Confirm internal review</button>
      </form>}
      {review.state==='invoice_recorded'&&!snapshot.canReview&&<p>Another eligible manager must independently review the exact comparison.</p>}
      {review.approvedAt&&<p>Review receipt: <time dateTime={review.approvedAt}>{review.approvedAt}</time></p>}
      {snapshot.internalCostReview&&<div>
        <p>Internal staff record only. Not proof of payment or an accounting entry.</p>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={downloadCostReview}>Download printable work-cost review</button>
      </div>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(review.id)}>Reload this closeout</button>
    </section>}
  </section>;
}
