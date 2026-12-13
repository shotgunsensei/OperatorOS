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
const outcomeOptions=['All sources','Current aging','Intake cohort','Unresolved'] as const;
export default function ConsignmentStockReport({tenantId,consignors}:{tenantId:string;consignors:IndustryRecord[]}){
  const [report,setReport]=useState<StockReport|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState<typeof outcomeOptions[number]>('All sources');
  const [lookup,setLookup]=useState('');
  const [page,setPage]=useState(0);
  const request=useRef<AbortController|null>(null);
  const today=new Date().toISOString().slice(0,10);
  const recent=new Date(Date.now()-29*86_400_000).toISOString().slice(0,10);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function load(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setReport(null);setError('');setBusy(true);setPage(0);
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
  const search=lookup.trim().toLowerCase();
  const sources=(report?.lines??[]).filter(row=>
    (filter==='All sources'||filter==='Current aging'&&Boolean(row.ageBucket)||filter==='Intake cohort'&&row.inCohort||
      filter==='Unresolved'&&row.outcome==='Unresolved')&&
    (!search||[row.id,row.title,row.sku,row.bin].some(value=>value?.toLowerCase().includes(search))));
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
        <label>Show source records <select value={filter} onChange={event=>{setFilter(event.target.value as typeof filter);setPage(0);}}>
          {outcomeOptions.map(option=><option key={option}>{option}</option>)}
        </select></label>
        <label>Find source by item, tag, bin or ID <input type="search" value={lookup} onChange={event=>{setLookup(event.target.value);setPage(0);}}/></label>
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
        </details>)}
        {sources.length>25&&<div>
          <button type="button" style={buttonStyles.secondary} disabled={page===0} onClick={()=>setPage(n=>n-1)}>Previous sources</button>{' '}
          <button type="button" style={buttonStyles.secondary} disabled={(page+1)*25>=sources.length} onClick={()=>setPage(n=>n+1)}>Next sources</button>
        </div>}
      </section>
    </>}
  </section>;
}
