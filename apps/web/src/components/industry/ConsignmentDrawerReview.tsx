'use client';
import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import ConsignmentDrawerRecount from './ConsignmentDrawerRecount';
import ConsignmentDrawerSourceReview from './ConsignmentDrawerSourceReview';
import ConsignmentDailyDrawerReview,{type DailyDrawerClose} from './ConsignmentDailyDrawerReview';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(v:number)=>usd.format(v/100);
const path='/api/modules/consignment/industry-operations/drawer-discrepancies';
const reasons={counting_evidence:'Counting evidence reviewed',documentation_gap:'Documentation gap',unexplained:'Still unexplained'};
type Closed={id:string;version:number;cashierId:string;shiftId?:string;shiftOn:string;closedOn:string;expectedCents:number;countedCents:number;
  varianceCents:number;receiptCount:number;receiptDigest:string;note:string|null};
type Review={id:string;outcome:keyof typeof reasons;reference:string;reason:string;reviewedOn:string;reviewerId:string;
  closeId:string;expectedVersion:number;expectedCents:number;countedCents:number;varianceCents:number;receiptDigest:string;cashierId:string};
type Record={id:string;closed:Closed|null;review:Review|null;canReview:boolean};
type Page={records:Record[];nextOffset:number|null};
function basis(close:Closed){
  return {closeId:close.id,expectedVersion:close.version,expectedCents:close.expectedCents,countedCents:close.countedCents,
    varianceCents:close.varianceCents,receiptDigest:close.receiptDigest};
}
function isExactReview(review:Review|null,close:Closed){
  return !!review&&typeof review.id==='string'&&review.id.length>0&&
    Object.entries(basis(close)).every(([key,value])=>review[key as keyof Review]===value)&&review.cashierId===close.cashierId&&
    typeof review.reviewerId==='string'&&review.reviewerId.length>0&&review.reviewerId!==close.cashierId&&
    Object.hasOwn(reasons,review.outcome)&&typeof review.reason==='string'&&review.reason.length>=8&&
    typeof review.reference==='string'&&/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(review.reference)&&
    typeof review.reviewedOn==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(review.reviewedOn);
}
function drawerReviewStatus(record:Record){
  if(!record.closed)return 'unverified';
  if(!record.review)return 'pending';
  return isExactReview(record.review,record.closed)?'reviewed':'unverified';
}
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
  const [unverified,setUnverified]=useState(false);
  const {closed,review}=record;
  if(!closed)return <p>Close {record.id}: missing or inconsistent drawer evidence. No review can be sealed here.</p>;
  if(review&&!isExactReview(review,closed))return <p role="alert">A saved review could not be matched to this exact drawer. Reload drawer discrepancies.</p>;
  async function confirm(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!closed||!canEdit||!record.canReview||busy||unverified)return;
    const data=new FormData(event.currentTarget);
    const command={...basis(closed),outcome:String(data.get('outcome')??''),
      reference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on'};
    setBusy(true);
    try{
      const review=await request<Review>(tenantId,'',{method:'POST',body:JSON.stringify(command)});
      if(!isExactReview(review,closed)||review.outcome!==command.outcome||
        review.reference!==command.reference.trim().toUpperCase()||review.reason!==command.reason.trim()){
        setUnverified(true);setError('The saved review did not match this drawer. Reload drawer discrepancies before trying again.');return;
      }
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
        <button disabled={!canEdit||busy||unverified} style={buttonStyles.primary}>Seal manager review</button>
      </form>}
  </details>;
}
function ExactDayDrawerReview({tenantId,close,shiftId,canEdit}:{tenantId:string;close:DailyDrawerClose;shiftId:string;canEdit:boolean}){
  const [row,setRow]=useState<Record|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const ctl=useRef<AbortController|null>(null);useEffect(()=>()=>ctl.current?.abort(),[]);
  async function load(){
    if(ctl.current||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();ctl.current=controller;setBusy(true);setError('');setRow(null);
    try{
      const value=await request<Record>(tenantId,'?'+new URLSearchParams({closeId:close.closeId,version:String(close.closeVersion),digest:close.receiptDigest}),{signal:controller.signal});
      if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
      const c=value?.closed,t=close.totals;
      if(!c||value.id!==close.closeId||c.id!==close.closeId||c.shiftId!==shiftId||c.version!==close.closeVersion||c.shiftOn!==close.shiftOn||c.closedOn!==close.closedOn||c.expectedCents!==t.expectedCents||c.countedCents!==t.countedCents||c.varianceCents!==t.varianceCents||c.receiptCount!==t.receiptCount||c.receiptDigest!==close.receiptDigest||typeof value.canReview!=='boolean'||(value.review!==null&&(!isExactReview(value.review,c)||value.canReview)))throw Error('The exact daily discrepancy or retained reviewer evidence changed. Recheck the original shift day.');
      setRow(value);
    }catch(e){if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Original drawer review not confirmed.');}
    finally{if(ctl.current===controller)ctl.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  return <section style={panel} aria-label="Original day drawer variance work"><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!!row} onClick={()=>void load()}>Open exact variance work for shift {shiftId.slice(-8)}</button>{error&&<p role="alert">{error}</p>}{row&&<ReviewCard record={row} tenantId={tenantId} canEdit={canEdit} onSaved={review=>setRow(current=>current?{...current,review,canReview:false}:current)}/>}</section>;
}
export default function ConsignmentDrawerReview({tenantId,canEdit}:{tenantId:string;canEdit:boolean}){
  return <DrawerReviewDesk key={tenantId} tenantId={tenantId} canEdit={canEdit}/>;
}
function DrawerReviewDesk({tenantId,canEdit}:{tenantId:string;canEdit:boolean}){
  const [page,setPage]=useState<Page>(),[offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0),[error,setError]=useState('');
  const [shiftDate,setShiftDate]=useState(''),[status,setStatus]=useState('all');
  const shiftDateInput=useRef<HTMLInputElement>(null);
  const statusId=useId();
  const filtered=!!shiftDate||status!=='all';
  function matches(record:Record){
    return (!shiftDate||record.closed?.shiftOn===shiftDate)&&(status==='all'||drawerReviewStatus(record)===status);
  }
  const matchCount=page?.records.filter(matches).length??0;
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
    <ConsignmentDailyDrawerReview key={'daily:'+tenantId} tenantId={tenantId} renderVarianceReview={(close,shiftId)=><ExactDayDrawerReview key={tenantId+':'+close.closeId+':'+close.closeVersion+':'+close.receiptDigest} tenantId={tenantId} close={close} shiftId={shiftId} canEdit={canEdit}/>}/>
    <ConsignmentDrawerSourceReview key={tenantId} tenantId={tenantId}/>
    <p>Review nonzero variances on already sealed drawer counts. A review preserves the original count and only records what the manager could verify.</p>
    <button type="button" style={buttonStyles.secondary} onClick={()=>setRefresh(n=>n+1)}>Reload drawer discrepancies</button>
    {error&&<p role="alert">{error}</p>}
    {!page&&!error&&<p role="status">Reading sealed drawer counts.</p>}
    {page&&page.records.length>0&&<fieldset style={{...panel,margin:0}}>
      <legend>Find a sealed drawer</legend>
      <label style={{display:'grid',gap:space.xs}}>Shift date (UTC)
        <input ref={shiftDateInput} type="date" value={shiftDate} onChange={event=>setShiftDate(event.target.value)} style={{minWidth:0,maxWidth:'100%'}}/>
      </label>
      <div style={{display:'grid',gap:space.xs}}>
        <label htmlFor={statusId}>Drawer review status</label>
        <select id={statusId} value={status} onChange={event=>setStatus(event.target.value)} style={{minWidth:0,maxWidth:'100%'}}>
          <option value="all">All statuses</option><option value="pending">Awaiting manager review</option>
          <option value="reviewed">Verified manager review</option><option value="unverified">Unverified evidence</option>
        </select>
      </div>
      <small>Filters narrow this loaded page only.</small>
      {filtered&&<button type="button" style={buttonStyles.secondary} onClick={()=>{
        setShiftDate('');setStatus('all');shiftDateInput.current?.focus();
      }}>Clear drawer filters</button>}
      {filtered&&<p role="status">{matchCount
        ?`${matchCount} of ${page.records.length} loaded drawer discrepancies match.`
        :'No loaded drawer discrepancies match these filters.'}</p>}
    </fieldset>}
    {page&&!page.records.length&&<p>No discrepancies on this page.</p>}
    {page?.records.map(record=><div hidden={!matches(record)} key={record.id+':'+record.closed?.version+':'+record.closed?.receiptDigest}>
      <ReviewCard record={record} canEdit={canEdit} tenantId={tenantId}
        onSaved={review=>{
          setPage(current=>current?{...current,records:current.records.map(row=>row.id===record.id?{...row,review,canReview:false}:row)}:current);
          // Keep the newly verified evidence visible if the current filter was pending.
          setStatus(current=>current==='pending'?'all':current);
        }}/>
    </div>)}
    <div>
      {offset>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>setOffset(n=>Math.max(0,n-25))}>Previous counts</button>}{' '}
      {page?.nextOffset!=null&&<button type="button" style={buttonStyles.secondary} onClick={()=>setOffset(page.nextOffset??0)}>Next counts</button>}
    </div>
  </section>;
}
