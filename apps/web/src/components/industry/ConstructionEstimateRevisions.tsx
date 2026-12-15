'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {estimateDollarsToCents,estimateTotalCents} from './field-service-reports';

type Fields=Record<string,string|number|boolean|null>;
type Estimate={id:string;title:string;status:string;version:number;serial:number;relationship:string;
  parentEstimateId:string|null;canCreateSuccessor:boolean;data:Fields};
type Report={selected:Estimate;versions:Estimate[]};
const card={...cardStyle,padding:space.md,display:'grid',gap:space.sm,overflowWrap:'anywhere' as const};
const stack={display:'grid',gap:space.sm,maxWidth:'38rem'};
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const decimal=(value:unknown)=>(Number(value)/100).toFixed(2);
const field=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const label=(s:string)=>s.charAt(0).toUpperCase()+s.slice(1);
const comparisonKeys=['laborCents','materialCents','allowanceCents'] as const;
const comparisonLabels=['Labor','Materials','Allowance','Total'];
const deltaMoney=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',signDisplay:'exceptZero'});
function comparisonAmounts(row:Estimate|undefined,projectId:string){
  if(row?.data?.projectId!==projectId||typeof row.data.scope!=='string')return undefined;
  const cents=comparisonKeys.map(key=>{
    const value=row.data[key];
    return (typeof value==='number'||typeof value==='string')&&/^\d{1,9}$/.test(String(value))?Number(value):NaN;
  });
  if(cents.some(value=>!Number.isSafeInteger(value)))return undefined;
  return [...cents,cents.reduce((total,amount)=>total+amount,0)];
}
function sameComparisonRevision(before:Estimate,after:Estimate|undefined){
  return after?.id===before.id&&after.version===before.version&&after.serial===before.serial&&
    after.status===before.status&&after.title===before.title&&after.relationship===before.relationship&&
    after.parentEstimateId===before.parentEstimateId&&after.data?.projectId===before.data.projectId&&after.data?.scope===before.data.scope&&
    after.data?.validThrough===before.data.validThrough&&comparisonKeys.every(key=>after.data?.[key]===before.data[key]);
}


export function ConstructionEstimateRevisions({tenantId,projectId,estimateId,canWrite,open}:{
  tenantId:string;projectId:string;estimateId:string;canWrite:boolean;open:(estimateId:string)=>void;
}){
  const [report,setReport]=useState<Report>();
  const [comparison,setComparison]=useState<{base:string;tenantId:string;target:Estimate;source:Estimate;amounts:number[];sourceAmounts:number[]}>();
  const [saved,setSaved]=useState<Estimate>();
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [working,setWorking]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const [revision,setRevision]=useState(0);
  const request=useRef<AbortController>();
  const busy=useRef(false);
  const retry=useRef<{key:string;id:string}>();
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/revisions';
  function exact(){
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen estimate versions.');
  }
  async function api<T>(init:RequestInit={}){
    exact();
    const response=await fetch(base,{...init,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    exact();
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'Could not confirm the estimate revision.');
    return body as T;
  }
  useEffect(()=>{
    const c=new AbortController();request.current=c;busy.current=false;retry.current=undefined;
    setReport(undefined);setComparison(undefined);setSaved(undefined);setError('');setNotice('');setWorking(false);setConfirm(false);
    async function load(){
      try{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen estimate versions.');
        const response=await fetch(base,{signal:c.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
        const data=await response.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen estimate versions.');
        if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Could not load estimate versions.');
        if(!c.signal.aborted)setReport(data as Report);
      }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not load estimate versions.');}
    }
    void load();return()=>c.abort();
  },[base,tenantId,revision]);
  async function compare(target:Estimate){
    if(!report||!canWrite||busy.current||!request.current)return;
    const {signal}=request.current,source=report.selected;
    busy.current=true;setWorking(true);setError('');setComparison(undefined);
    try{
      const next=await api<Report>({signal});
      if(signal.aborted)return;
      const sourceRows=Array.isArray(next.versions)?next.versions.filter(row=>row?.id===source.id):[];
      const targetRows=Array.isArray(next.versions)?next.versions.filter(row=>row?.id===target.id):[];
      const sourceAmounts=comparisonAmounts(next.selected,projectId),amounts=comparisonAmounts(targetRows[0],projectId);
      if(source.id!==estimateId||source.id===target.id||sourceRows.length!==1||targetRows.length!==1||
        !sameComparisonRevision(source,next.selected)||!sameComparisonRevision(source,sourceRows[0])||
        !sameComparisonRevision(target,targetRows[0])||!sourceAmounts||!amounts){
        throw new Error('The estimate versions changed or could not be verified. Reload estimate versions to compare again.');
      }
      setComparison({base,tenantId,target:targetRows[0],source:next.selected,amounts,sourceAmounts});
    }catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'Could not verify the estimate comparison.');}
    finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!report?.selected.canCreateSuccessor||!confirm||!canWrite||busy.current||!request.current)return;
    const {signal}=request.current;
    const f=new FormData(event.currentTarget);
    const parent=report.selected;
    busy.current=true;setWorking(true);setError('');setNotice('');setComparison(undefined);
    void (async()=>{
      try{
        const data={expectedVersion:parent.version,relationship:field(f,'relationship'),title:field(f,'title'),scope:field(f,'scope'),
          laborCents:estimateDollarsToCents(field(f,'labor')),materialCents:estimateDollarsToCents(field(f,'material')),
          allowanceCents:estimateDollarsToCents(field(f,'allowance')),validThrough:field(f,'validThrough')};
        const key=JSON.stringify(data);
        if(retry.current?.key!==key)retry.current={key,id:crypto.randomUUID()};
        const result=await api<{estimate:Estimate}>({signal,method:'POST',body:JSON.stringify({...data,requestId:retry.current.id})});
        if(signal.aborted)return;
        retry.current=undefined;
        setSaved(result.estimate);setConfirm(false);
        setNotice('Version '+result.estimate.serial+' saved as a separate draft. The source estimate was not changed.');
        const next=await api<Report>({signal});
        if(!signal.aborted)setReport(next);
      }catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'Could not confirm the draft revision.');}
      finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
    })();
  }
  return <section aria-label="Estimate revision history" style={card}>
    <h4>Estimate revisions &amp; alternates</h4>
    <p>Each revision is a new draft. Prior pricing and recorded decisions stay unchanged. No estimate is sent, accepted or signed here.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setRevision(x=>x+1)}>Reload estimate versions</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {saved&&<button type="button" style={buttonStyles.secondary} onClick={()=>open(saved.id)}>Open version {saved.serial} draft</button>}
    {report&&<>
      <ol>{report.versions.map(item=>{
        const parent=report.versions.find(v=>v.id===item.parentEstimateId);
        return <li key={item.id} aria-current={item.id===estimateId?'true':undefined}>
          <strong>Version {item.serial} · {item.title}</strong>
          <p>{label(item.relationship)}{parent?' from v'+parent.serial:''} · {label(item.status)} · {money.format(estimateTotalCents(item.data)/100)}</p>
          {item.data.approvalRef&&<small>Recorded decision reference: {String(item.data.approvalRef)}</small>}
          {item.id!==estimateId&&<p><button type="button" style={buttonStyles.secondary} onClick={()=>open(item.id)}>Open estimate v{item.serial}</button></p>}
          {canWrite&&item.id!==estimateId&&<p><button type="button" style={buttonStyles.secondary} disabled={working}
            onClick={()=>void compare(item)}>Review price and scope differences for v{item.serial}</button></p>}
        </li>;
      })}</ol>
      {canWrite&&comparison?.base===base&&comparison.tenantId===tenantId&&<section aria-label="Estimate price and scope comparison" style={card}>
        <h5 style={{margin:0}}>Estimate price and scope comparison</h5>
        <p>Differences are the comparison estimate minus the current estimate. A draft is not an approval.</p>
        <div><strong>{comparison.source.title} · {label(comparison.source.status)}</strong>
          <p>{String(comparison.source.data.scope)}</p><small>Valid through {String(comparison.source.data.validThrough)}</small></div>
        <div><strong>{comparison.target.title} · {label(comparison.target.status)}</strong>
          <p>{String(comparison.target.data.scope)}</p><small>Valid through {String(comparison.target.data.validThrough)}</small></div>
        {comparisonLabels.map((bucket,i)=><div key={bucket} style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>
          <strong>{bucket}</strong><span>Current {money.format(comparison.sourceAmounts[i]/100)}</span>
          <span>Comparison {money.format(comparison.amounts[i]/100)}</span>
          <span aria-label={bucket+' difference'}>{deltaMoney.format((comparison.amounts[i]-comparison.sourceAmounts[i])/100)}</span>
        </div>)}
      </section>}
      {canWrite&&report.selected.canCreateSuccessor&&<details>
        <summary>Create a linked draft</summary>
        <form style={stack} onSubmit={create}>
          <label>Draft relationship <select name="relationship"><option value="revision">Revision to the scope</option>
            <option value="alternate">Alternate proposal</option></select></label>
          <label>New estimate title <input name="title" defaultValue={report.selected.title.slice(0,150)+' · revised'} required minLength={2} maxLength={160}/></label>
          <label>Revised scope <textarea name="scope" defaultValue={String(report.selected.data.scope)} required maxLength={1400}/></label>
          <label>Draft labor (USD) <input name="labor" inputMode="decimal" defaultValue={decimal(report.selected.data.laborCents)} required/></label>
          <label>Draft materials (USD) <input name="material" inputMode="decimal" defaultValue={decimal(report.selected.data.materialCents)} required/></label>
          <label>Draft allowance (USD) <input name="allowance" inputMode="decimal" defaultValue={decimal(report.selected.data.allowanceCents)} required/></label>
          <label>Draft valid through <input name="validThrough" type="date" defaultValue={String(report.selected.data.validThrough)} required/></label>
          <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Make a separate draft from this exact version. Do not copy acceptance.</label>
          <button type="submit" style={buttonStyles.secondary} disabled={!confirm||working}>Save linked estimate draft</button>
        </form>
      </details>}
      {canWrite&&!report.selected.canCreateSuccessor&&<p>Edit this draft in the estimate card. Create a successor once an estimate has been presented or decided.</p>}
    </>}
  </section>;
}
