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

export function ConstructionChangeOrderPlanner({project,records,enabled,working,create,update}:{
  project:IndustryRecord; records:readonly IndustryRecord[]; enabled:boolean; working:boolean;
  create:(input:IndustryCreate)=>Promise<unknown>; update:(row:IndustryRecord,input:Omit<IndustryPatch,'expectedVersion'>)=>Promise<unknown>;
}) {
  const [error,setError]=useState('');
  const estimates=records.filter(row=>row.tenantId===project.tenantId&&row.kind==='job_estimate'&&
    row.status==='accepted'&&row.data.projectId===project.id);
  const byId=new Map(estimates.map(row=>[row.id,row]));
  const proposals=records.filter(row=>row.tenantId===project.tenantId&&row.kind==='change_order_plan'&&
    byId.has(String(row.data.estimateId)));
  async function run(work:()=>Promise<unknown>){
    setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not save the proposal.');}
  }
  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget,input=new FormData(form);
    void run(async()=>{
      const estimateId=field(input,'estimate');
      if(!byId.has(estimateId))throw new Error('Select an accepted estimate from this project.');
      await create({kind:'change_order_plan',status:'draft',title:field(input,'title'),data:{
        estimateId,scope:field(input,'scope'),reason:field(input,'reason'),
        costDeltaCents:signedCents(field(input,'cost')),scheduleDeltaDays:field(input,'days'),
      }});
      form.reset();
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
      <label>Accepted estimate <select name="estimate" required><option value="">Choose the baseline</option>{estimates.map(row=>
        <option key={row.id} value={row.id}>{row.title} · {cash(estimateTotalCents(row.data))}</option>)}</select></label>
      <label>Proposal title <input name="title" required minLength={2} maxLength={160}/></label>
      <label>Scope change <textarea name="scope" required maxLength={1400}/></label>
      <label>Reason for change <textarea name="reason" required maxLength={550}/></label>
      <label>Cost change in USD (negative for a reduction) <input name="cost" inputMode="decimal" required defaultValue="0.00"/></label>
      <label>Schedule impact in whole days (negative if earlier) <input name="days" type="number" step={1} min={-730} max={730} required defaultValue={0}/></label>
      <button type="submit" style={buttonStyles.secondary} disabled={working}>Save internal proposal draft</button>
    </form>}
  </section>;
}
