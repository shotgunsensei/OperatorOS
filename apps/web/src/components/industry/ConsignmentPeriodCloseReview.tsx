'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const primary={...buttonStyles.primary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const input={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6,padding:8} satisfies CSSProperties;
const cents=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const digest=/^[a-f0-9]{64}$/;
const fields=['openingCents','salePayableCents','recordedPaidCents','recordedReturnCents','adjustmentCents','closingCents','saleCount','paidCount','refundCount','adjustmentCount'] as const;
type Totals=Record<typeof fields[number],number>&{periodStart:string;periodThrough:string};
type Ready={state:'ready';tenantId:string;consignorId:string;month:string;prior:{id:string;month:string;closingCents:number;sourceDigest:string}|null;
  totals:Totals;sourceDigest:string;reviewDigest:string;consignorTitle:string;consignorReference:string};
function validReview(r:Ready,tenant:string,consignor:string,month:string){
  if(!r||r.state!=='ready'||r.tenantId!==tenant||r.consignorId!==consignor||r.month!==month||!digest.test(r.sourceDigest)||!digest.test(r.reviewDigest)||
     typeof r.consignorTitle!=='string'||typeof r.consignorReference!=='string'||!r.totals||!fields.every(key=>Number.isSafeInteger(r.totals[key])))return false;
  const t=r.totals,start=month+'-01',end=new Date(start+'T00:00:00.000Z');end.setUTCMonth(end.getUTCMonth()+1);end.setUTCDate(0);
  if(t.periodStart!==start||t.periodThrough!==end.toISOString().slice(0,10)||
    [t.salePayableCents,t.recordedPaidCents,t.recordedReturnCents,t.saleCount,t.paidCount,t.refundCount,t.adjustmentCount].some(x=>x<0)||
    t.closingCents!==t.openingCents+t.salePayableCents-t.recordedPaidCents-t.recordedReturnCents+t.adjustmentCents)return false;
  if(r.prior){const previous=new Date(start+'T00:00:00.000Z');previous.setUTCDate(0);
    if(typeof r.prior.id!=='string'||r.prior.month!==previous.toISOString().slice(0,7)||r.prior.closingCents!==t.openingCents||!digest.test(r.prior.sourceDigest))return false;}
  return true;
}
function exactArchive(row:IndustryRecord,basis:Ready){
  return row.tenantId===basis.tenantId&&row.kind==='period_statement'&&row.status==='closed'&&row.data.consignorId===basis.consignorId&&row.data.month===basis.month&&
    row.data.sourceDigest===basis.sourceDigest&&row.data.consignorTitle===basis.consignorTitle&&row.data.consignorReference===basis.consignorReference&&
    Object.entries(basis.totals).every(([key,value])=>row.data[key]===value);
}
export default function ConsignmentPeriodCloseReview({tenant,consignor,maxMonth,disabled,onClosed}:{tenant:string;consignor:string;maxMonth:string;disabled:boolean;onClosed:()=>void}){
  const [month,setMonth]=useState(''),[review,setReview]=useState<Ready|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState(false),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
  const request=useRef<AbortController|null>(null),locked=useRef(false),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;request.current?.abort();};},[]);
  async function preview(){
    if(disabled||locked.current||pending||!/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month)||month>maxMonth||getActiveTenantId()!==tenant)return;
    locked.current=true;setBusy(true);setChecked(false);setReview(null);setProblem('');setNotice('');request.current?.abort();const ctl=new AbortController();request.current=ctl;
    try{const res=await fetch('/api/modules/consignment/industry-operations/period-close-preview/'+encodeURIComponent(consignor)+'?month='+encodeURIComponent(month),{
      credentials:'same-origin',headers:{'X-Tenant-Id':tenant},cache:'no-store',signal:ctl.signal});
      const result=await res.json();if(ctl.signal.aborted||getActiveTenantId()!==tenant)return;
      if(!res.ok)throw new Error(typeof result.error==='string'?result.error:'Could not review selected month.');
      if(result.state==='already_closed'&&result.tenantId===tenant&&result.consignorId===consignor&&result.month===month&&typeof result.archiveId==='string'){
        setNotice('This month is already archived. Open the existing closed statement.');onClosed();return;
      }
      if(!validReview(result,tenant,consignor,month))throw new Error('Could not verify the exact period review.');
      setReview(result);
    }catch(e){if(!ctl.signal.aborted&&mounted.current)setProblem(e instanceof Error?e.message:'Could not verify the period review.');}
    finally{locked.current=false;if(mounted.current)setBusy(false);}
  }
  async function close(){
    if(!review||!checked||disabled||locked.current||getActiveTenantId()!==tenant)return;
    const basis=review;locked.current=true;setBusy(true);setProblem('');setNotice('');setPending(true);
    try{const saved=await industryOperationsApi.create('consignment',tenant,{kind:'period_statement',status:'closed',title:'Consignment statement '+basis.month,
      data:{consignorId:consignor,month:basis.month,reviewDigest:basis.reviewDigest}});
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      if(!exactArchive(saved,basis))throw new Error('The returned archive did not match the reviewed month.');
      setPending(false);setReview(null);setChecked(false);setNotice('The exact reviewed month is archived. No payout was made.');onClosed();
    }catch(e){if(!mounted.current||getActiveTenantId()!==tenant)return;
      if(e&&typeof e==='object'&&'status' in e&&[400,401,403,404,409].includes(Number(e.status))){
        setPending(false);setReview(null);setChecked(false);setProblem('The selected basis could not be closed. Review this month again or open its existing archive.');
      }else setProblem('The original close is unconfirmed. Retry only this exact reviewed month to recover its archive.');
    }finally{locked.current=false;if(mounted.current)setBusy(false);}
  }
  return <section aria-label="Reviewed monthly close" style={panel}>
    <label>Statement month (UTC)<input type="month" aria-label="Statement month (UTC)" style={input} max={maxMonth} value={month} disabled={disabled||busy||pending}
      onChange={e=>{setMonth(e.currentTarget.value);setReview(null);setChecked(false);setNotice('');setProblem('');}}/></label>
    <button type="button" style={button} disabled={disabled||busy||pending||!month||month>maxMonth} onClick={()=>void preview()}>Review month before closing</button>
    {problem&&<p role="alert">{problem}</p>}{notice&&<p role="status">{notice}</p>}
    {review&&<div style={{display:'grid',gap:8}}>
      <h3 style={{margin:0}}>Review {review.month} · {review.consignorTitle}</h3>
      <p style={{margin:0}}>UTC {review.totals.periodStart} to {review.totals.periodThrough}. {review.prior?'Preceding archive '+review.prior.month+' · '+review.prior.id.slice(-8):'No preceding archive; opening derives from retained source records.'}</p>
      <div>Opening payable: {cents(review.totals.openingCents)}</div>
      <div>Sales share: {cents(review.totals.salePayableCents)} ({review.totals.saleCount})</div>
      <div>Recorded paid: {cents(review.totals.recordedPaidCents)} ({review.totals.paidCount})</div>
      <div>Recorded return share: {cents(review.totals.recordedReturnCents)} ({review.totals.refundCount})</div>
      <div>Next-period corrections: {cents(review.totals.adjustmentCents)} ({review.totals.adjustmentCount})</div>
      <strong>Reviewed closing payable: {cents(review.totals.closingCents)}</strong>
      <small>Only the exact reviewed recorded sources are eligible for closure. This is not a payout, money movement or independent finance approval.</small>
      <label><input type="checkbox" checked={checked} disabled={busy||pending||disabled} onChange={e=>setChecked(e.currentTarget.checked)}/> I've reviewed the recorded sales, payouts and returns for this month.</label>
      <button type="button" style={primary} disabled={!checked||busy||disabled} onClick={()=>void close()}>{pending?'Retry exact reviewed close':'Close month and save statement'}</button>
    </div>}
  </section>;
}
