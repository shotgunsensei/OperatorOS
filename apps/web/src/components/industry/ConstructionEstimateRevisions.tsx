'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {estimateDollarsToCents,estimateTotalCents} from './field-service-reports';

type Fields=Record<string,string|number|boolean|null>;
type Estimate={id:string;title:string;status:string;version:number;serial:number;relationship:string;
  parentEstimateId:string|null;canCreateSuccessor:boolean;data:Fields};
type Report={selected:Estimate;versions:Estimate[]};
type DraftCommand={requestId:string;expectedVersion:number;relationship:string;title:string;scope:string;
  laborCents:string;materialCents:string;allowanceCents:string;validThrough:string};
type DraftReceipt={estimate?:Estimate;replayed?:boolean};
class RevisionResponseError extends Error{
  constructor(readonly status:number,message:string){super(message);}
}
function confirmedDraft(result:DraftReceipt|null,projectId:string,parent:Estimate,command:DraftCommand){
  const row=result?.estimate;
  if(typeof result?.replayed!=='boolean'||!row||typeof row.id!=='string'||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id)||row.id===parent.id||
    !Number.isSafeInteger(row.serial)||row.serial<=parent.serial||row.version!==1||row.status!=='draft'||
    row.parentEstimateId!==parent.id||row.canCreateSuccessor!==false||row.relationship!==command.relationship||
    row.title!==command.title||row.data?.projectId!==projectId||row.data?.scope!==command.scope||
    row.data?.validThrough!==command.validThrough||comparisonKeys.some(key=>row.data?.[key]!==command[key])||
    ['approvalRef','presentedOn','decidedOn','decisionBy'].some(key=>row.data?.[key]))return undefined;
  return row;
}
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
  const [pending,setPending]=useState<{base:string;tenantId:string;parent:Estimate;command:DraftCommand}>();
  const [revision,setRevision]=useState(0);
  const request=useRef<AbortController>();
  const busy=useRef(false);
  const comparisonHeading=useRef<HTMLHeadingElement>(null);
  const comparisonTrigger=useRef<HTMLButtonElement|null>(null);
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/revisions';
  function exact(){
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen estimate versions.');
  }
  async function api<T>(init:RequestInit={}){
    exact();
    const response=await fetch(base,{...init,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    exact();
    if(!response.ok)throw new RevisionResponseError(response.status,typeof body?.error==='string'?body.error:'Could not confirm the estimate revision.');
    return body as T;
  }
  useEffect(()=>{
    const c=new AbortController();request.current=c;busy.current=false;comparisonTrigger.current=null;
    setReport(undefined);setComparison(undefined);setSaved(undefined);setError('');setNotice('');setWorking(false);setConfirm(false);setPending(undefined);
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
  useEffect(()=>{
    if(canWrite&&comparison?.base===base&&comparison.tenantId===tenantId)comparisonHeading.current?.focus();
  },[base,canWrite,comparison,tenantId]);
  function closeComparison(){
    setComparison(undefined);
    const trigger=comparisonTrigger.current;
    comparisonTrigger.current=null;
    if(trigger?.isConnected)trigger.focus();
  }
  async function compare(target:Estimate,trigger:HTMLButtonElement){
    if(!report||!canWrite||busy.current||!request.current)return;
    const {signal}=request.current,source=report.selected;
    comparisonTrigger.current=trigger;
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
  async function submit(parent:Estimate,command:DraftCommand,recheck:boolean){
    if(!canWrite||busy.current||!request.current)return;
    const {signal}=request.current;
    busy.current=true;setWorking(true);setError('');setNotice('');setComparison(undefined);setSaved(undefined);
    try{
      const result=await api<DraftReceipt|null>({signal,method:'POST',body:JSON.stringify(command)});
      if(signal.aborted)return;
      const exactDraft=confirmedDraft(result,projectId,parent,command);
      if(!exactDraft)throw new Error('Unconfirmed draft receipt');
      setPending(undefined);setSaved(exactDraft);setConfirm(false);
      setNotice('Version '+exactDraft.serial+' saved as a separate draft. The source estimate was not changed.');
      try{
        const next=await api<Report>({signal});
        if(!signal.aborted)setReport(next);
      }catch{if(!signal.aborted)setError('The draft was saved, but the estimate history could not reload.');}
    }catch(e){
      if(signal.aborted)return;
      if(!recheck&&e instanceof RevisionResponseError&&e.status>=400&&e.status<500&&![408,425,429].includes(e.status)){
        setPending(undefined);setError(e.message);
      }else{
        setPending({base,tenantId,parent,command});
        setError('The saved draft could not be verified. Check the original submission before trying a new draft.');
      }
    }finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  const currentPending=pending?.base===base&&pending.tenantId===tenantId?pending:undefined;
  function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!report?.selected.canCreateSuccessor||!confirm||!canWrite||busy.current||!request.current||currentPending)return;
    const f=new FormData(event.currentTarget),parent=report.selected;
    try{
      const command={requestId:crypto.randomUUID(),expectedVersion:parent.version,relationship:field(f,'relationship'),title:field(f,'title'),scope:field(f,'scope'),
        laborCents:estimateDollarsToCents(field(f,'labor')),materialCents:estimateDollarsToCents(field(f,'material')),
        allowanceCents:estimateDollarsToCents(field(f,'allowance')),validThrough:field(f,'validThrough')};
      void submit(parent,command,false);
    }catch(e){setError(e instanceof Error?e.message:'Check the draft pricing.');}
  }
  return <section aria-label="Estimate revision history" style={card}>
    <h4>Estimate revisions &amp; alternates</h4>
    <p>Each revision is a new draft. Prior pricing and recorded decisions stay unchanged. No estimate is sent, accepted or signed here.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working||!!currentPending} onClick={()=>setRevision(x=>x+1)}>Reload estimate versions</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {canWrite&&currentPending&&<button type="button" style={buttonStyles.secondary} disabled={working}
      onClick={()=>void submit(currentPending.parent,currentPending.command,true)}>Check original draft submission</button>}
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
            onClick={event=>void compare(item,event.currentTarget)}>Review price and scope differences for v{item.serial}</button></p>}
        </li>;
      })}</ol>
      {canWrite&&comparison?.base===base&&comparison.tenantId===tenantId&&<section aria-label="Estimate price and scope comparison" style={card}>
        <h5 ref={comparisonHeading} tabIndex={-1} style={{margin:0}}>Estimate price and scope comparison</h5>
        <button type="button" style={{...buttonStyles.secondary,justifySelf:'start'}} onClick={closeComparison}>Close comparison</button>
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
        <form onSubmit={create}>
          <fieldset disabled={working||!!currentPending} style={{...stack,border:0,margin:0,padding:0,minWidth:0}}>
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
          </fieldset>
        </form>
      </details>}
      {canWrite&&!report.selected.canCreateSuccessor&&<p>Edit this draft in the estimate card. Create a successor once an estimate has been presented or decided.</p>}
    </>}
  </section>;
}
