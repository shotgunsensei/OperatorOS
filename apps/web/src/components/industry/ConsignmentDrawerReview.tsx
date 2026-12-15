'use client';
import {useEffect,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import ConsignmentDrawerRecount from './ConsignmentDrawerRecount';
import ConsignmentDrawerSourceReview from './ConsignmentDrawerSourceReview';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(v:number)=>usd.format(v/100);
const path='/api/modules/consignment/industry-operations/drawer-discrepancies';
const reasons={counting_evidence:'Counting evidence reviewed',documentation_gap:'Documentation gap',unexplained:'Still unexplained'};
type Closed={id:string;version:number;cashierId:string;shiftOn:string;closedOn:string;expectedCents:number;countedCents:number;
  varianceCents:number;receiptCount:number;receiptDigest:string;note:string|null};
type Review={id:string;outcome:keyof typeof reasons;reference:string;reason:string;reviewedOn:string;reviewerId:string};
type Record={id:string;closed:Closed|null;review:Review|null;canReview:boolean};
type Page={records:Record[];nextOffset:number|null};
async function request<T>(tenantId:string,tail:string,options:RequestInit={}){
  if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before reviewing a closed drawer.');
  const res=await fetch(path+tail,{...options,credentials:'same-origin',cache:'no-store',
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
  const result=await res.json();
  if(getActiveTenantId()!==tenantId)throw new Error('Shop changed. Reopen the discrepancy desk.');
  if(!res.ok)throw new Error(typeof result?.error==='string'?result.error:'Could not confirm the drawer review.');
  return result as T;
}
function ReviewCard({record,canEdit,tenantId,onSaved}:{record:Record;canEdit:boolean;tenantId:string;onSaved:(value:Review)=>void}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const {closed,review}=record;
  if(!closed)return <p>Close {record.id}: missing or inconsistent drawer evidence. No review can be sealed here.</p>;
  async function confirm(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!closed)return;
    const data=new FormData(event.currentTarget);
    setBusy(true);
    try{
      const review=await request<Review>(tenantId,'',{method:'POST',body:JSON.stringify({
        closeId:closed.id,expectedVersion:closed.version,expectedCents:closed.expectedCents,countedCents:closed.countedCents,
        varianceCents:closed.varianceCents,receiptDigest:closed.receiptDigest,outcome:String(data.get('outcome')??''),
        reference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      })});
      onSaved(review);
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm this review. Refresh the desk before retrying.');}
    finally{setBusy(false);}
  }
  return <details style={panel}>
    <summary>{review?'Manager evidence recorded':'Needs first manager review'} · {closed.shiftOn} UTC · Variance {money(closed.varianceCents)}</summary>
    <p>Expected {money(closed.expectedCents)} · Counted {money(closed.countedCents)} · {closed.receiptCount} linked receipt(s)</p>
    <p>Cashier account {closed.cashierId} · Archived close {closed.id} · Version {closed.version}</p>
    {closed.note&&<p>Cashier note: {closed.note}</p>}
    <details><summary>Sheet evidence digest</summary><p>{closed.receiptDigest}</p></details>
    <ConsignmentDrawerSourceReview key={tenantId+':'+closed.id+':'+closed.version+':'+closed.receiptDigest} tenantId={tenantId} exact={closed}/>
    {review?<section aria-label="Manager drawer evidence">
      <p>The original variance remains on the sealed close. This review records evidence, not a correction or payment.</p>
      <p>{reasons[review.outcome]} · {review.reference} · {review.reviewedOn} UTC</p>
      <p>{review.reason}</p><small>Reviewer account {review.reviewerId} · Review {review.id}</small>
      <ConsignmentDrawerRecount key={tenantId+':'+closed.id+':'+closed.version} tenantId={tenantId} closeId={closed.id} closeVersion={closed.version} canEdit={canEdit}/>
    </section>:!record.canReview?<p>A different manager must review this cashier count.</p>:
      <form aria-label="Review sealed drawer variance" onSubmit={confirm} style={panel}>
        <label>Review outcome <select name="outcome" defaultValue="" required><option value="">Choose reviewed outcome</option>
          {Object.entries(reasons).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Manager evidence reference <input name="reference" minLength={3} maxLength={80} required/></label>
        <label>What did you verify? <textarea name="reason" minLength={8} maxLength={240} required/></label>
        <label><input type="checkbox" name="reviewed" required/> I independently reviewed the sealed count and exact variance. This does not adjust the drawer or move money.</label>
        {error&&<p role="alert">{error}</p>}
        <button disabled={!canEdit||busy} style={buttonStyles.primary}>Seal manager review</button>
      </form>}
  </details>;
}
export default function ConsignmentDrawerReview({tenantId,canEdit}:{tenantId:string;canEdit:boolean}){
  const [page,setPage]=useState<Page>(),[offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0),[error,setError]=useState('');
  useEffect(()=>{
    const ctl=new AbortController();
    setError('');setPage(undefined);
    void request<Page>(tenantId,'?offset='+offset,{signal:ctl.signal}).then(result=>{
      if(!ctl.signal.aborted)setPage(result);
    }).catch(err=>{if(!ctl.signal.aborted)setError(err instanceof Error?err.message:'Could not load closed drawer discrepancies.');});
    return ()=>ctl.abort();
  },[tenantId,offset,refresh]);
  return <section aria-label="Drawer discrepancy reviews" style={panel}>
    <h2>Drawer discrepancy reviews</h2>
    <ConsignmentDrawerSourceReview key={tenantId} tenantId={tenantId}/>
    <p>Review nonzero variances on already sealed drawer counts. A review preserves the original count and only records what the manager could verify.</p>
    <button type="button" style={buttonStyles.secondary} onClick={()=>setRefresh(n=>n+1)}>Reload drawer discrepancies</button>
    {error&&<p role="alert">{error}</p>}
    {!page&&!error&&<p role="status">Reading sealed drawer counts.</p>}
    {page&&!page.records.length&&<p>No discrepancies on this page.</p>}
    {page?.records.map(record=><ReviewCard key={record.id} record={record} canEdit={canEdit} tenantId={tenantId}
      onSaved={review=>setPage(current=>current?{...current,records:current.records.map(row=>row.id===record.id?{...row,review,canReview:false}:row)}:current)}/>)}
    <div>
      {offset>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>setOffset(n=>Math.max(0,n-25))}>Previous counts</button>}{' '}
      {page?.nextOffset!=null&&<button type="button" style={buttonStyles.secondary} onClick={()=>setOffset(page.nextOffset??0)}>Next counts</button>}
    </div>
  </section>;
}
