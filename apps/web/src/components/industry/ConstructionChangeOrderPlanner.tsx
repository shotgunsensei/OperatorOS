'use client';

import { useState, type FormEvent } from 'react';
import { buttonStyles, cardStyle, space } from '@/lib/design-tokens';
import type { IndustryCreate, IndustryPatch } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';
import { estimateDollarsToCents, estimateTotalCents } from './field-service-reports';

const field=(input:FormData,key:string)=>String(input.get(key)??'').trim();
const cash=(value:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100);
function signedCents(value:string){
  const magnitude=estimateDollarsToCents(value.replace(/^-/,''));
  return value.startsWith('-')&&magnitude!=='0'?'-'+magnitude:magnitude;
}

const maxCents=999_999_999;
function previewChange(estimate:IndustryRecord|undefined,cost:string,days:string): null | {error:string} | {baseline:number;total:number;delta:string;days:string}{
  if(!estimate)return null;
  const amounts=['laborCents','materialCents','allowanceCents'].map(key=>estimate.data[key]);
  const baseline=estimateTotalCents(estimate.data);
  if(amounts.some(value=>typeof value!=='string'||!/^(0|[1-9][0-9]{0,8})$/.test(value))||baseline<1||baseline>maxCents)
    return {error:'This estimate does not have a usable saved price.'} as const;
  let delta:string;
  try{delta=signedCents(cost.trim());}catch{return {error:'Use dollars and up to two decimal places, for example 125.50.'} as const;}
  const total=baseline+Number(delta);
  if(total<1||total>maxCents)return {error:'The proposed total must be between $0.01 and $9,999,999.99.'} as const;
  if(!/^(0|-?[1-9][0-9]{0,3})$/.test(days)||Math.abs(Number(days))>730)
    return {error:'Use a whole number of days from -730 to 730.'} as const;
  return {baseline,total,delta,days} as const;
}

export function ConstructionChangeOrderPlanner({project,records,enabled,working,create,update}:{
  project:IndustryRecord; records:readonly IndustryRecord[]; enabled:boolean; working:boolean;
  create:(input:IndustryCreate,verify?:(saved:IndustryRecord)=>boolean)=>Promise<unknown>; update:(row:IndustryRecord,input:Omit<IndustryPatch,'expectedVersion'>)=>Promise<unknown>;
}) {
  const [error,setError]=useState('');
  const [estimateId,setEstimateId]=useState(''),[cost,setCost]=useState('0.00'),[days,setDays]=useState('0');
  const estimates=records.filter(row=>row.tenantId===project.tenantId&&row.kind==='job_estimate'&&
    row.status==='accepted'&&row.data.projectId===project.id);
  const byId=new Map(estimates.map(row=>[row.id,row]));
  const preview=previewChange(byId.get(estimateId),cost,days);
  const scheduleDays=preview&&'days' in preview ? Number(preview.days):0;
  const proposals=records.filter(row=>row.tenantId===project.tenantId&&row.kind==='change_order_plan'&&
    byId.has(String(row.data.estimateId)));
  async function run(work:()=>Promise<unknown>){
    setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not save the proposal.');}
  }
  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!enabled||working)return;
    const form=event.currentTarget,input=new FormData(form);
    void run(async()=>{
      const estimateId=field(input,'estimate');
      const command=previewChange(byId.get(estimateId),field(input,'cost'),field(input,'days'));
      if(!command||'error' in command)throw new Error(command?.error??'Select an accepted estimate from this project.');
      const title=field(input,'title');
      const data={estimateId,scope:field(input,'scope'),reason:field(input,'reason'),
        costDeltaCents:command.delta,scheduleDeltaDays:command.days};
      await create({kind:'change_order_plan',status:'draft',title,data},saved=>
        saved.tenantId===project.tenantId&&saved.kind==='change_order_plan'&&saved.status==='draft'&&
        saved.version===1&&saved.title===title&&
        Object.entries(data).every(([key,value])=>saved.data?.[key]===value));
      form.reset();setEstimateId('');setCost('0.00');setDays('0');
    });
  }
  return <section aria-label="Change-order planning" style={{...cardStyle,padding:space.lg,overflowWrap:'anywhere'}}>
    <h3>Change-order planning</h3>
    <p>Compare one proposal to an accepted estimate. A proposal does not move money, change the job schedule, or combine with another proposal.</p>
    {error && <p role="alert">{error}</p>}
    {!estimates.length && <p>Record an accepted estimate to start a proposal.</p>}
    {proposals.map(proposal=>{
      const source=byId.get(String(proposal.data.estimateId))!;
      const baseline=estimateTotalCents(source.data),delta=Number(proposal.data.costDeltaCents),days=Number(proposal.data.scheduleDeltaDays);
      return <article key={proposal.id}>
        <h4>{proposal.title} · {proposal.status.replaceAll('_',' ')}</h4>
        <p>{String(proposal.data.scope)} · {String(proposal.data.reason)}</p>
        <p>{source.title}: {cash(baseline)} · Proposed change {cash(delta)} · Proposed total {cash(baseline+delta)}</p>
        <p>Schedule: {days===0?'No change':Math.abs(days)+' day(s) '+(days<0?'earlier':'later')}</p>
        {enabled && proposal.status==='draft' && <button type="button" disabled={working} style={buttonStyles.secondary}
          onClick={()=>void run(()=>update(proposal,{status:'ready_for_review'}))}>Mark ready for internal review</button>}
        {enabled && ['draft','ready_for_review'].includes(proposal.status) &&
          <button type="button" disabled={working} style={buttonStyles.secondary}
            onClick={()=>void run(()=>update(proposal,{status:'withdrawn'}))}>Withdraw proposal</button>}
      </article>;
    })}
    {enabled && !!estimates.length && <form onSubmit={save} style={{display:'grid',gap:space.sm}}>
      <label>Accepted estimate <select name="estimate" value={estimateId} onChange={event=>setEstimateId(event.target.value)} required><option value="">Choose the baseline</option>{estimates.map(row=>
        <option key={row.id} value={row.id}>{row.title} · {cash(estimateTotalCents(row.data))}</option>)}</select></label>
      <label>Proposal title <input name="title" required minLength={2} maxLength={160}/></label>
      <label>Scope change <textarea name="scope" required maxLength={1400}/></label>
      <label>Reason for change <textarea name="reason" required maxLength={550}/></label>
      <label>Cost change in USD (negative for a reduction) <input name="cost" inputMode="decimal" required value={cost} onChange={event=>setCost(event.target.value)}/></label>
      <label>Schedule impact in whole days (negative if earlier) <input name="days" type="number" step={1} min={-730} max={730} required value={days} onChange={event=>setDays(event.target.value)}/></label>
      {preview&&'error' in preview&&<p role="status">{preview.error}</p>}
      {preview&&'total' in preview&&<section aria-label="Unsaved change-order preview" style={cardStyle}>
        <h4>Unsaved comparison</h4>
        <p>Accepted estimate: {cash(preview.baseline)}</p>
        <p>Proposed total: {cash(preview.total)}</p>
        <p>Schedule impact: {scheduleDays===0?'No change':Math.abs(scheduleDays)+' '+(Math.abs(scheduleDays)===1?'day':'days')+' '+(scheduleDays<0?'earlier':'later')}</p>
      </section>}
      <button type="submit" style={buttonStyles.secondary} disabled={working||!preview||'error' in preview}>Save internal proposal draft</button>
    </form>}
  </section>;
}
