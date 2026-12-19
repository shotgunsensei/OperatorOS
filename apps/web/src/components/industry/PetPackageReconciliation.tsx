'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

type Counts={issued:number;reserved:number;consumed:number;released:number;restored:number;reversed:number};
type WindowResult={packageId:string;version:number;from:string;through:string;checkedOn:string};
type Report=WindowResult&({state:'prospective'|'unverified'}|{state:'checked';complete:boolean;
  issuedCredits:number|null;openingCredits:number|null;closingCredits:number|null;currentUnallocated:number|null;
  excludes:{issue:number;visit:number;adjustment:number};invalidTotals:boolean;period:Counts;current:Pick<Counts,'reserved'|'consumed'|'released'>});
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 16px)',display:'grid',gap:10,color:semantic.text,minWidth:0,overflowWrap:'anywhere'},
  controls:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))',gap:8},
  field:{display:'grid',gap:4,minWidth:0},
  input:{color:semantic.text,background:semantic.bg,width:'100%',minWidth:0,minHeight:40,border:'1px solid '+semantic.border,borderRadius:7,
    boxSizing:'border-box',padding:'4px 7px'},
  quiet:{margin:0,color:semantic.textMuted},
} satisfies Record<string,CSSProperties>;
const today=()=>new Date().toISOString().slice(0,10);
const display=(n:number|null)=>n===null?'Unverified':String(n);
export function PetPackageReconciliation({tenantId,packages,ready}:{tenantId:string;packages:IndustryRecord[];ready:boolean}){
  const [selected,setSelected]=useState(''),[from,setFrom]=useState(today),[through,setThrough]=useState(today);
  const [report,setReport]=useState<Report|null>(null),[error,setError]=useState(''),[working,setWorking]=useState(false);
  const controller=useRef<AbortController|null>(null);
  const pack=packages.find(item=>item.id===selected)??packages[0];
  useEffect(()=>()=>controller.current?.abort(),[]);
  function clear(){controller.current?.abort();controller.current=null;setReport(null);setError('');setWorking(false);}
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!pack||controller.current||getActiveTenantId()!==tenantId)return;
    const current=new AbortController();controller.current=current;
    setWorking(true);setError('');setReport(null);
    try{
      const query=new URLSearchParams({packageId:pack.id,expectedVersion:String(pack.version),from,through});
      const res=await fetch('/api/modules/pet-service-manager/industry-operations/package-reconciliation?'+query,
        {credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId},cache:'no-store',signal:current.signal});
      if(res.status===409)throw new Error('The package changed. Reload the wallet.');
      if(res.status===400)throw new Error('Choose a period of up to 366 UTC dates.');
      if(!res.ok)throw new Error('Cannot verify package credit history.');
      const data=await res.json() as Report;
      if(!data||data.packageId!==pack.id||data.version!==pack.version||data.from!==from||data.through!==through||!['checked','prospective','unverified'].includes(data.state))
        throw new Error('The report no longer matches the selected package and period.');
      if(!current.signal.aborted&&getActiveTenantId()===tenantId)setReport(data);
    }catch(err){if(!current.signal.aborted)setError(err instanceof Error?err.message:'Cannot verify package credit history.');}
    finally{if(!current.signal.aborted){controller.current=null;setWorking(false);}}
  }
  if(!pack)return null;
  return <section style={css.panel} aria-label="Package credit reconciliation">
    <h4 style={{margin:0}}>Package credit reconciliation</h4>
    <p style={css.quiet}>Read-only visit credits, not money. Dates are when records were written in UTC, not appointment dates. Today shows evidence recorded so far.</p>
    <form onSubmit={event=>void submit(event)} style={css.controls}>
      <label style={css.field}>Package to audit<select style={css.input} value={pack.id} onChange={e=>{clear();setSelected(e.target.value);}}>
        {packages.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <label style={css.field}>Recorded from (UTC)<input style={css.input} type="date" value={from} required onChange={e=>{clear();setFrom(e.target.value);}}/></label>
      <label style={css.field}>Recorded through (UTC)<input style={css.input} type="date" value={through} required onChange={e=>{clear();setThrough(e.target.value);}}/></label>
      <div style={{alignSelf:'end'}}><button type="submit" disabled={!ready||working} style={buttonStyles.secondary}>Review credit history</button></div>
    </form>
    {error&&<p role="alert">{error}</p>}
    {report?.state==='prospective'&&<p role="status">Future records are unknown. Choose a period that ends today or earlier.</p>}
    {report?.state==='unverified'&&<p role="status">History exceeds the supported audit limit. No partial reconciliation is shown.</p>}
    {report?.state==='checked'&&<div style={css.panel} aria-label="Verified package credit facts">
      <p style={css.quiet}>{report.from} through {report.through} UTC · package version {report.version}</p>
      {!report.complete&&<p role="alert">Complete totals withheld. Excluded {report.excludes.issue} issue, {report.excludes.visit} visit, and {report.excludes.adjustment} adjustment record(s).
        {report.invalidTotals?' Verified records do not balance.':''} The activity and status counts below include verified records only.</p>}
      <p>Originally issued: {display(report.issuedCredits)} · Opening unallocated: {display(report.openingCredits)} ·
        {report.through===report.checkedOn?' Unallocated as recorded today: ':' Closing unallocated: '}{display(report.closingCredits)}</p>
      <p>In this period: {report.period.issued} issued · {report.period.reserved} new reservations · {report.period.consumed} consumed · {report.period.released} released · {report.period.restored} restored · {report.period.reversed} reversed</p>
      <p>Current: {report.current.reserved} reserved · {report.current.consumed} consumed · {report.current.released} released · {display(report.currentUnallocated)} unallocated</p>
    </div>}
  </section>;
}
