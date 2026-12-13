'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Worksheet={asOf:string;policy:{revision:number;cutoffDays:number};position:'unresolved';
 assessmentEvidence:{effectiveOn:string;sourceCents:number;ageDays:number;cutoffBand:string}|null;
 evidenceCoverage:{unresolved:string;partial:string;returned:string;waived:string}};
type Props={tenantId:string;reviewId:string;unitId:string};

export default function PropertyAgingReview(props:Props){
 return <WorksheetDesk key={props.tenantId+'/'+props.reviewId+'/'+props.unitId} {...props}/>;
}
function WorksheetDesk({tenantId,reviewId,unitId}:Props){
 const [result,setResult]=useState<Worksheet|null>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 function clear(){active.current?.abort();setBusy(false);setResult(null);setError('');}
 async function inspect(event:FormEvent<HTMLFormElement>){
  event.preventDefault();clear();
  const fields=new FormData(event.currentTarget);
  const c=new AbortController();active.current=c;setBusy(true);
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   const query=new URLSearchParams({asOf:String(fields.get('asOf')??''),policyDocumentId:String(fields.get('policyDocumentId')??'').trim(),
     policyDigest:String(fields.get('policyDigest')??'').trim()});
   const reply=await fetch('/api/modules/hoa-property-management/assessment-aging-review/'+encodeURIComponent(reviewId)+'/units/'+
     encodeURIComponent(unitId)+'?'+query,{signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
   if(!reply.ok)throw reply.status;
   const data=await reply.json() as Worksheet;
   if(!c.signal.aborted&&getActiveTenantId()===tenantId)setResult(data);
  }catch(status){
   if(!c.signal.aborted)setError(status===409?'The current policy cutoff or worksheet date could not be verified. No review displayed.':'This exact worksheet is unavailable.');
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Internal assessment evidence aging review" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Internal assessment evidence aging review</h2>
  <p>This worksheet does not calculate a balance, establish a recipient, or send a notice.</p>
  <form onSubmit={event=>void inspect(event)} onChange={clear} style={{display:'grid',gap:8}}>
   <label>Worksheet as-of date (UTC) <input type="date" name="asOf" required style={{display:'block'}}/></label>
   <label>Indexed association policy reference <input name="policyDocumentId" maxLength={36} required style={{display:'block',maxWidth:'100%'}}/></label>
   <label>Current policy version digest <input name="policyDigest" maxLength={64} required style={{display:'block',maxWidth:'100%'}}/></label>
   <div><button type="submit" disabled={busy}>Review one assessment source</button></div>
  </form>
  {error&&<p role="alert">{error}</p>}
  {result&&<>
   <p>Indexed policy revision {result.policy.revision}; review cutoff {result.policy.cutoffDays} days.</p>
   <p>Position unresolved. No balance or recipient determined.</p>
   {result.assessmentEvidence?<p>Reviewed assessment evidence: {result.assessmentEvidence.sourceCents} cents. Reference age:
    {' '}{result.assessmentEvidence.ageDays} days from {result.assessmentEvidence.effectiveOn}. This is not days past due.</p>:
    <p>No exact independently reviewed assessment evidence was available for this date.</p>}
   <dl><dt>Unresolved</dt><dd>{result.evidenceCoverage.unresolved}</dd><dt>Partial</dt><dd>{result.evidenceCoverage.partial}</dd>
   <dt>Returned</dt><dd>{result.evidenceCoverage.returned}</dd><dt>Waived</dt><dd>{result.evidenceCoverage.waived}</dd></dl>
  </>}
 </section>;
}
