'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import ConsignmentInventoryCsv from './ConsignmentInventoryCsv';
import {cohortOutcomeLabels,matchesCohortOutcome,type ConsignmentCohortOutcome} from './consignment-stock-cohort';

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
const dayMs=86_400_000;
const bucketNames=['0 to 29 days','30 to 59 days','60 to 89 days','90+ days','Unknown intake date'] as const;
const activeStages=new Set(['received','on_floor','held']);
const outcomeKeys={'Verified sold':'verifiedSold',Reversed:'reversed','Unsold active':'unsoldActive','Unsold exit':'unsoldExited',Unresolved:'unresolved'} as const;
const textOrNull=(value:unknown)=>value===null||typeof value==='string';
const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=2000;
const dateOnly=(day:unknown):day is string=>typeof day==='string'&&/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(day)&&
  Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day;

function verifiedReport(value:unknown,start:string,end:string):value is StockReport{
  if(!value||typeof value!=='object')return false;
  const {asOf,range,agingCounts,counts,lines,sellThrough}=value as StockReport;
  if(!dateOnly(start)||!dateOnly(end)||start>end||range?.start!==start||range.end!==end||
    typeof asOf!=='string'||!Number.isFinite(Date.parse(asOf))||new Date(asOf).toISOString()!==asOf||
    !agingCounts||typeof agingCounts!=='object'||!counts||!Array.isArray(lines)||lines.length>2000)return false;
  const today=asOf.slice(0,10);
  if(end>today)return false;
  const totals={cohortIntake:0,verifiedSold:0,reversed:0,unsoldActive:0,unsoldExited:0,unresolved:0,unknownCohort:0};
  const aging=new Map<string,number>();
  const ids=new Set<string>();
  for(const row of lines){
    if(!row||typeof row.id!=='string'||!row.id||ids.has(row.id)||typeof row.title!=='string'||typeof row.stage!=='string'||
      !Number.isSafeInteger(row.version)||row.version<1||![row.sku,row.bin,row.evidence,row.checkoutReceiptId,row.tenderReference,row.refundReference].every(textOrNull)||
      (row.intake!==null&&(!dateOnly(row.intake)||row.intake>today))||
      (row.saleOn!==null&&!dateOnly(row.saleOn))||
      (row.saleCents!==null&&(!Number.isSafeInteger(row.saleCents)||row.saleCents<=0||row.saleCents>99_999_999))||
      (row.saleCents===null)!==(row.saleOn===null))return false;
    ids.add(row.id);
    const inCohort=row.intake!==null&&row.intake>=start&&row.intake<=end;
    if(inCohort!==row.inCohort)return false;
    if(row.intake===null)totals.unknownCohort++;
    if(inCohort){
      if(!Object.hasOwn(outcomeKeys,row.outcome))return false;
      totals.cohortIntake++;
      totals[outcomeKeys[row.outcome as keyof typeof outcomeKeys]]++;
      if((row.outcome==='Verified sold'||row.outcome==='Reversed')&&row.saleCents===null)return false;
    }else if(row.outcome!==(row.intake===null?'Unresolved':'Outside cohort'))return false;
    const active=activeStages.has(row.stage);
    const age=active&&row.intake!==null?Math.round((Date.parse(today)-Date.parse(row.intake))/dayMs):null;
    const bucket=active?bucketNames[age===null?4:age<30?0:age<60?1:age<90?2:3]:null;
    if(row.ageDays!==age||row.ageBucket!==bucket)return false;
    if(bucket)aging.set(bucket,(aging.get(bucket)??0)+1);
  }
  if(Object.entries(totals).some(([key,total])=>counts[key as keyof typeof totals]!==total)||
    Object.entries(agingCounts).some(([key,total])=>!(bucketNames as readonly string[]).includes(key)||!count(total)||total!==(aging.get(key)??0))||
    [...aging].some(([key,total])=>agingCounts[key]!==total))return false;
  if(!totals.cohortIntake||totals.unknownCohort||totals.unresolved)return sellThrough===null;
  return sellThrough?.sold===totals.verifiedSold&&sellThrough.intake===totals.cohortIntake;
}

export default function ConsignmentStockReport({tenantId,consignors,onReviewMarkdown}:{tenantId:string;consignors:IndustryRecord[];
  onReviewMarkdown?:(pin:AgedMarkdownPin)=>boolean}){
  const [report,setReport]=useState<StockReport|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState<typeof outcomeOptions[number]>('All sources');
  const [lookup,setLookup]=useState('');
  const [bin,setBin]=useState('all');
  const [ageBucket,setAgeBucket]=useState('');
  const [cohortOutcome,setCohortOutcome]=useState<ConsignmentCohortOutcome|null>(null);
  const sourcesHeading=useRef<HTMLHeadingElement>(null);
  const [page,setPage]=useState(0);
  const request=useRef<AbortController|null>(null);
  const today=new Date().toISOString().slice(0,10);
  const recent=new Date(Date.now()-29*86_400_000).toISOString().slice(0,10);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function load(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setReport(null);setError('');setBusy(true);setPage(0);setBin('all');setAgeBucket('');setCohortOutcome(null);
    request.current?.abort();
    const ctl=new AbortController();
    request.current=ctl;
    try{
      const form=new FormData(event.currentTarget);
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before requesting its stock report.');
      const query=new URLSearchParams({from:String(form.get('from')??''),through:String(form.get('through')??'')});
      const res=await fetch('/api/modules/consignment/industry-operations/stock-report?'+query.toString(),{
        credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId},signal:ctl.signal,cache:'no-store',
      });
      const result=await res.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen the stock report.');
      if(!res.ok)throw new Error(typeof result.error==='string'?result.error:'Could not read the stock report.');
      if(!verifiedReport(result,query.get('from')!,query.get('through')!))
        throw new Error('The stock report could not be verified for the selected dates. Run it again.');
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
        credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-Tenant-Id':tenantId},signal:ctl.signal,
      });
      if(!response.ok)throw Error();
      const fresh:unknown=await response.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId||!verifiedReport(fresh,start,end))throw Error();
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
    (!ageBucket||row.ageBucket===ageBucket)&&
    (!cohortOutcome||matchesCohortOutcome(row,cohortOutcome))&&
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
        <ul style={{display:'grid',gap:space.xs}}>
          {Object.entries(report.agingCounts).map(([bucket,total])=><li key={bucket}>
            {total>0?<button type="button" style={{...buttonStyles.secondary,minHeight:44,maxWidth:'100%'}} disabled={busy}
              aria-label={bucket==='Unknown intake date'?'Show stock with unknown intake date':'Show stock aged '+bucket}
              aria-pressed={ageBucket===bucket} onClick={()=>{
                setFilter('Current aging');setAgeBucket(bucket);setCohortOutcome(null);setPage(0);sourcesHeading.current?.focus();
              }}>{bucket}: {total}</button>:<span>{bucket}: {total}</span>}
          </li>)}
        </ul>
      </section>
      <section aria-label="Sell-through totals" style={panel}>
        <h3>Intake cohort outcomes</h3>
        <p>{report.sellThrough?'Verified sold: '+report.sellThrough.sold+' of '+report.sellThrough.intake+' cohort items.':
          report.counts.unresolved||report.counts.unknownCohort?'Sell-through unavailable until unresolved evidence is reviewed.':'No intake records in this cohort.'}</p>
        <ul>
          <li>Cohort intake: {report.counts.cohortIntake}</li>
          {(Object.entries(cohortOutcomeLabels) as Array<[ConsignmentCohortOutcome,string]>).map(([key,label])=><li key={key}>
            {report.counts[key]>0?<button type="button" style={{...buttonStyles.secondary,minHeight:44,maxWidth:'100%',whiteSpace:'normal'}}
              aria-label={'Review '+label.toLowerCase()+': '+report.counts[key]} aria-pressed={cohortOutcome===key} disabled={busy}
              onClick={()=>{
                setFilter('All sources');setAgeBucket('');setCohortOutcome(key);setPage(0);sourcesHeading.current?.focus();
              }}>{label}: {report.counts[key]}</button>:<span>{label}: {report.counts[key]}</span>}
          </li>)}
        </ul>
      </section>
      <section aria-label="Report stock sources" style={panel}>
        <h3 ref={sourcesHeading} tabIndex={-1}>Stock source records</h3>
        {ageBucket&&<div>
          <p role="status">Age filter: {ageBucket}. Bin and search filters still apply. Report totals are unchanged.</p>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>{
            setAgeBucket('');setPage(0);sourcesHeading.current?.focus();
          }}>Clear age range filter</button>
        </div>}
        {cohortOutcome&&<div>
          <p role="status">Cohort outcome: {cohortOutcomeLabels[cohortOutcome]}. Bin and search filters still apply. Report totals are unchanged.</p>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>{
            setCohortOutcome(null);setPage(0);sourcesHeading.current?.focus();
          }}>Clear cohort outcome filter</button>
        </div>}
        <label>Show source records <select value={filter} disabled={busy} onChange={event=>{setFilter(event.target.value as typeof filter);setAgeBucket('');setCohortOutcome(null);setPage(0);}}>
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
