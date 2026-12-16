'use client';

import { useRef,useState } from 'react';
import { buttonStyles } from '@/lib/design-tokens';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';
import {churchReviewedOpenObligation} from './church-review-open-obligation';

const flags:Record<string,string>={
  open:'Open role',
  'awaiting-confirmation':'Awaiting confirmation',
  'proof-missing':'No current exact proof covers the start',
  'proof-expires-before-end':'Proof expires before the final occupied day',
  'proof-ends-final-day':'Proof is valid but ends on the final occupied day',
  'roster-inactive':'Current active roster entry could not be verified',
};
const qualificationFlags=new Set(['proof-missing','proof-expires-before-end','proof-ends-final-day','roster-inactive']);
type Row={id:string;version:number;title:string;volunteer:string|null;coverageStatus:string;requiredCode:string|null;verifiedThrough:string|null;flags:string[]};
type Result={serviceId:string;serviceVersion:number;campus:string;timeZone:string;from:string;through:string;checkedAt:string;attention:Row[]};

export default function ChurchCoverageReview({tenantId,service,disabled,openShortlist}:{tenantId:string;service:IndustryRecord;disabled:boolean;openShortlist:(id:string,version:number)=>boolean}){
  const [working,setWorking]=useState(false),[result,setResult]=useState<Result|null>(null),[error,setError]=useState('');
  const [filter,setFilter]=useState('all');
  const visible=result?.attention.filter(row=>filter==='open'?row.flags.includes('open'):
    filter==='confirmation'?row.flags.includes('awaiting-confirmation'):
    filter==='qualification'?row.flags.some(flag=>qualificationFlags.has(flag)):true)??[];
  const busy=useRef(false);
  async function readReview():Promise<Result>{
    if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization before reviewing.');
    const params=new URLSearchParams({serviceId:service.id,serviceVersion:String(service.version)});
    const response=await fetch('/api/modules/church-ops/industry-operations/coverage-review?'+params,{
      headers:{'X-Tenant-Id':tenantId},cache:'no-store',credentials:'same-origin',redirect:'error',
    });
    const body=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Check again.');
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'Could not verify service coverage.');
    if(body.serviceId!==service.id||body.serviceVersion!==service.version||!Array.isArray(body.attention))
      throw new Error('This service changed. Refresh before reviewing.');
    return body;
  }
  async function review(){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setResult(null);setError('');
    try{setResult(await readReview());}
    catch(e){setError(e instanceof Error?e.message:'Could not verify service coverage.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function openObligation(item:Row){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setResult(null);setError('');
    try{
      const fresh=await readReview();
      setResult(fresh);
      if(!churchReviewedOpenObligation(fresh.attention,item.id,item.version)||!openShortlist(item.id,item.version))
        throw new Error('This exact open role changed. Refresh before starting a shortlist.');
    }catch(e){setError(e instanceof Error?e.message:'Could not verify this exact open role.');}
    finally{busy.current=false;setWorking(false);}
  }
  return <details>
    <summary>Manager coverage and qualification review</summary>
    <p>Check open and unconfirmed roles, and exact recorded proof that might not cover the entire service. This review does not assign people, check every staffing rule, or change earlier receipts.</p>
    <button type="button" style={buttonStyles.secondary} disabled={disabled||working} onClick={()=>void review()}>
      {working?'Checking service coverage…':'Check coverage now'}</button>
    {error&&<p role="alert">{error}</p>}
    {result&&<section aria-label="Exact service coverage results" aria-live="polite">
      <p>{result.campus} · {result.timeZone} · Occupied local dates {result.from}{result.from!==result.through?' through '+result.through:''} · Service v{result.serviceVersion}</p>
      <p>Snapshot checked {result.checkedAt.replace('T',' ').replace('Z',' UTC')}. Recheck after a schedule, roster, or proof change.</p>
      {result.attention.length===0?<p>No open roles, unconfirmed roles, or recorded proof concerns were found for this window.</p>:
        <>
          <label>Show coverage concerns <select value={filter} onChange={event=>setFilter(event.target.value)}>
            <option value="all">All concerns</option>
            <option value="open">Open roles</option>
            <option value="confirmation">Awaiting confirmation</option>
            <option value="qualification">Qualification or roster concerns</option>
          </select></label>
          <p>Showing {visible.length} of {result.attention.length} concerns</p>
          {visible.length===0?<p>No concerns match this filter.</p>:<ul>{visible.map(item=><li key={item.id}>
          <strong>{item.title}</strong>{item.volunteer?' · '+item.volunteer:''} · Coverage v{item.version}
          {item.requiredCode&&<p>Requires {item.requiredCode}{item.verifiedThrough?' · Verified through '+item.verifiedThrough:''}</p>}
          <p>{item.flags.map(flag=>flags[flag]??'Requires review').join(' · ')}</p>
          {churchReviewedOpenObligation(result.attention,item.id,item.version)&&<button type="button" style={buttonStyles.secondary}
            disabled={disabled||working} onClick={()=>void openObligation(item)}>Start shortlist for {item.title}</button>}
          </li>)}</ul>}
        </>}
    </section>}
  </details>;
}
