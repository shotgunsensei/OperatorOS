'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import ConsignmentInventoryCsv from './ConsignmentInventoryCsv';

const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
type Line={
  id:string;title:string;sku:string|null;version:number;stage:string;bin:string|null;
  intake:string|null;ageDays:number|null;ageBucket:string|null;inCohort:boolean;outcome:string;evidence:string|null;
  saleOn:string|null;saleCents:number|null;checkoutReceiptId:string|null;tenderReference:string|null;refundReference:string|null;
};
type StockReport={
  asOf:string;range:{start:string;end:string};agingCounts:Record<string,number>;
  counts:{cohortIntake:number;verifiedSold:number;reversed:number;unsoldActive:number;unsoldExited:number;unresolved:number;unknownCohort:number};
  lines:Line[];sellThrough:{sold:number;intake:number}|null;
};
const outcomeOptions=['All sources','Current aging','Floor items 60+ days','Intake cohort','Unresolved'] as const;
export type AgedMarkdownPin={id:string;version:number;sku:string;title:string};
const isAgedFloor=(row:Line)=>row.stage==='on_floor'&&Number.isSafeInteger(row.ageDays)&&Number(row.ageDays)>=60;
export default function ConsignmentStockReport({tenantId,consignors,onReviewMarkdown}:{tenantId:string;consignors:IndustryRecord[];
  onReviewMarkdown?:(pin:AgedMarkdownPin)=>boolean}){
  const [report,setReport]=useState<StockReport|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState<typeof outcomeOptions[number]>('All sources');
  const [lookup,setLookup]=useState('');
  const [bin,setBin]=useState('all');
  const [page,setPage]=useState(0);
  const request=useRef<AbortController|null>(null);
  const today=new Date().toISOString().slice(0,10);
  const recent=new Date(Date.now()-29*86_400_000).toISOString().slice(0,10);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function load(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setReport(null);setError('');setBusy(true);setPage(0);setBin('all');
    request.current?.abort();
    const ctl=new AbortController();
    request.current=ctl;
    try{
      const form=new FormData(event.currentTarget);
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before requesting its stock report.');
      const query=new URLSearchParams({from:String(form.get('from')??''),through:String(form.get('through')??'')});
      const res=await fetch('/api/modules/consignment/industry-operations/stock-report?'+query.toString(),{
        credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},signal:ctl.signal,cache:'no-store',
      });
      const result=await res.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen the stock report.');
      if(!res.ok)throw new Error(typeof result.error==='string'?result.error:'Could not read the stock report.');
      setReport(result);
    }catch(err){
      if(!ctl.signal.aborted)setError(err instanceof Error?err.message:'Could not read the stock report.');
    }finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  async function reviewMarkdown(target:Line){
    if(!report||!onReviewMarkdown||busy||!isAgedFloor(target)||!target.sku||getActiveTenantId()!==tenantId)return;
    request.current?.abort();
    const ctl=new AbortController();request.current=ctl;
    setBusy(true);setError('');
    try{
      const {start,end}=report.range;
      const query=new URLSearchParams({from:start,through:end});
      const response=await fetch('/api/modules/consignment/industry-operations/stock-report?'+query,{
        credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId},signal:ctl.signal,
      });
      if(!response.ok)throw Error();
      const fresh=await response.json() as StockReport;
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId||fresh.range?.start!==start||fresh.range?.end!==end||!Array.isArray(fresh.lines))throw Error();
      const candidates=fresh.lines.filter(row=>row.id===target.id);
      const tag=target.sku.trim().toUpperCase();
      const tagMatches=fresh.lines.filter(row=>row.sku?.trim().toUpperCase()===tag);
      const [exact]=candidates;
      if(candidates.length!==1||tagMatches.length!==1||!isAgedFloor(exact)||exact.version!==target.version||
        exact.sku!==target.sku||exact.title!==target.title||!onReviewMarkdown({id:target.id,version:target.version,sku:target.sku,title:target.title}))throw Error();
    }catch{if(!ctl.signal.aborted)setError('This floor item changed or could not be verified. Rerun the report and refresh inventory before opening it.');}
    finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  const search=lookup.trim().toLowerCase();
  const rows=report?.lines??[];
  const bins=Array.from(new Set(rows.flatMap(row=>row.bin?[row.bin]:[]))).sort((a,b)=>a.localeCompare(b,'en-US'));
  const sources=rows.filter(row=>
    (bin==='all'||(bin==='none'?!row.bin:bin==='bin:'+row.bin))&&
    (filter==='All sources'||filter==='Current aging'&&Boolean(row.ageBucket)||filter==='Floor items 60+ days'&&isAgedFloor(row)||filter==='Intake cohort'&&row.inCohort||
      filter==='Unresolved'&&row.outcome==='Unresolved')&&
    (!search||[row.id,row.title,row.sku,row.bin].some(value=>value?.toLowerCase().includes(search))));
  if(filter==='Floor items 60+ days')sources.sort((a,b)=>Number(b.ageDays)-Number(a.ageDays)||a.id.localeCompare(b.id));
  return <section aria-label="Stock aging and sell-through" style={panel}>
    <h2>Stock aging and sell-through</h2>
    <p>Age starts when a native stock record was entered. This is current recorded stock, not days on the floor, and not a historical as-of report. POS previews and legacy notes are not sale evidence.</p>
    <form aria-label="Run stock report" onSubmit={load} style={panel}>
      <label>Intake cohort starts (UTC) <input type="date" name="from" defaultValue={recent} max={today} required/></label>
      <label>Intake cohort through (UTC) <input type="date" name="through" defaultValue={today} max={today} required/></label>
      <button style={buttonStyles.primary} disabled={busy}>Run stock report</button>
    </form>
    <ConsignmentInventoryCsv key={tenantId} tenantId={tenantId} consignors={consignors}/>
    {busy&&<p role="status">Reading current stock records.</p>}
    {error&&<p role="alert">{error}</p>}
    {report&&<>
      <p>Snapshot {report.asOf.replace('T',' ').slice(0,19)} UTC · Intake cohort {report.range.start} through {report.range.end}</p>
      <section aria-label="Aging totals" style={panel}>
        <h3>Current aging</h3>
        <p>Received, on-floor and held items across all intake dates.</p>
        <ul>{Object.entries(report.agingCounts).map(([bucket,total])=><li key={bucket}>{bucket}: {total}</li>)}</ul>
      </section>
      <section aria-label="Sell-through totals" style={panel}>
        <h3>Intake cohort outcomes</h3>
        <p>{report.sellThrough?'Verified sold: '+report.sellThrough.sold+' of '+report.sellThrough.intake+' cohort items.':
          report.counts.unresolved||report.counts.unknownCohort?'Sell-through unavailable until unresolved evidence is reviewed.':'No intake records in this cohort.'}</p>
        <ul>
          <li>Cohort intake: {report.counts.cohortIntake}</li>
          <li>Verified sold: {report.counts.verifiedSold}</li>
          <li>Fully reversed: {report.counts.reversed}</li>
          <li>Unsold and active: {report.counts.unsoldActive}</li>
          <li>Unsold exits: {report.counts.unsoldExited}</li>
          <li>Unresolved cohort records: {report.counts.unresolved}</li>
          <li>Unknown cohort membership: {report.counts.unknownCohort}</li>
        </ul>
      </section>
      <section aria-label="Report stock sources" style={panel}>
        <h3>Stock source records</h3>
        <label>Show source records <select value={filter} disabled={busy} onChange={event=>{setFilter(event.target.value as typeof filter);setPage(0);}}>
          {outcomeOptions.map(option=><option key={option}>{option}</option>)}
        </select></label>
        <label>Recorded stock bin <select value={bin} disabled={busy}
          onChange={event=>{setBin(event.target.value);setPage(0);}} style={{minHeight:44,maxWidth:'100%'}}>
          <option value="all">All recorded bins</option><option value="none">No bin recorded</option>
          {bins.map(label=><option key={label} value={'bin:'+label}>{label}</option>)}
        </select></label>
        {bin!=='all'&&<small>Matches the current or last recorded bin in this snapshot. Report totals are unchanged.</small>}
        <label>Find source by item, tag, bin or ID <input type="search" value={lookup} disabled={busy} onChange={event=>{setLookup(event.target.value);setPage(0);}}/></label>
        {filter==='Floor items 60+ days'&&<p>Oldest recorded intake first. Held and sold stock is excluded. Reviewing never changes prices.</p>}
        {!sources.length&&<p>No source records match this view.</p>}
        {sources.slice(page*25,(page+1)*25).map(row=><details key={row.id} style={{overflowWrap:'anywhere'}}>
          <summary>{row.sku??'No tag'} · {row.title} · {row.outcome}</summary>
          <p>Stock record {row.id} · Version {row.version} · {row.stage}</p>
          <p>App intake: {row.intake??'Unresolved'} · {row.ageDays===null?'No active age':row.ageDays+' days since recorded intake'}</p>
          {row.bin&&<p>{['received','on_floor','held'].includes(row.stage)?'Current bin: ':'Last stock bin: '}{row.bin}</p>}
          {row.saleCents!==null&&<p>Recorded proceeds: {usd.format(row.saleCents/100)} · {row.saleOn} UTC</p>}
          {row.checkoutReceiptId&&<p>Linked checkout {row.checkoutReceiptId} · Recorded external reference {row.tenderReference}</p>}
          {row.refundReference&&<p>Recorded refund reference: {row.refundReference}</p>}
          {row.evidence&&<p>{row.evidence}</p>}
          {filter==='Floor items 60+ days'&&row.sku&&onReviewMarkdown&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void reviewMarkdown(row)}>Review this exact floor item for markdown</button>}
        </details>)}
        {sources.length>25&&<div>
          <button type="button" style={buttonStyles.secondary} disabled={page===0} onClick={()=>setPage(n=>n-1)}>Previous sources</button>{' '}
          <button type="button" style={buttonStyles.secondary} disabled={(page+1)*25>=sources.length} onClick={()=>setPage(n=>n+1)}>Next sources</button>
        </div>}
      </section>
    </>}
  </section>;
}
