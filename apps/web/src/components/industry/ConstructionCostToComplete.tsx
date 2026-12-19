'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {estimateDollarsToCents} from './field-service-reports';
import {matchesConstructionCostClose,matchesConstructionForecast} from './construction-cost-receipt';

type Fact={id:string;version:number;reference:string;date:string;amountCents:number};
type Commitment={id:string;title:string;version:number;reference:string;date:string;committedCents:number;minimumRemainingCents:number;
  actualCents:number;receipts:Fact[];release?:{id:string}};
type Facts={estimateVersion:number;estimateDecisionReference:string;asOf:string;sha256:string;findings:string[];
  budgetCents:number;commitments:Commitment[];approvals:Fact[]};
type Forecast={actualCents:number;remainingTradeCents:number;uncommittedCents:number;costToCompleteCents:number;projectedFinalCents:number;budgetCents:number;varianceCents:number};
type Receipt={id:string;reviewedAt:string;sourceSha256:string;asOf:string;estimateVersion:number;forecast:Forecast;note:string};
type Closed={id:string;closedAt:string;estimateVersion:number;budgetCents:number;actualCents:number;varianceCents:number;reason:string};
type Report={source:Facts;current:Receipt|null;history:Receipt[];status:string;currentClose?:Closed|null;closeHistory?:Closed[]};
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(cents:number)=>currency.format(cents/100);
const exact=(cents:number)=>String(Math.floor(cents/100))+'.'+String(cents%100).padStart(2,'0');
const formLayout={display:'grid',gap:space.sm,maxWidth:'38rem'};
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();

function ForecastFigures({f}:{f:Forecast}){
  return <dl>
    <dt>Internally recorded actual costs</dt><dd>{money(f.actualCents)}</dd>
    <dt>Remaining trade costs</dt><dd>{money(f.remainingTradeCents)}</dd>
    <dt>Uncommitted remaining work</dt><dd>{money(f.uncommittedCents)}</dd>
    <dt>Cost to complete</dt><dd>{money(f.costToCompleteCents)}</dd>
    <dt>Projected final cost</dt><dd>{money(f.projectedFinalCents)}</dd>
    <dt>Accepted budget including written changes</dt><dd>{money(f.budgetCents)}</dd>
    <dt>Projected budget variance</dt><dd>{f.varianceCents===0?'On budget':money(Math.abs(f.varianceCents))+' '+(f.varianceCents<0?'over budget':'under budget')}</dd>
  </dl>;
}

export function ConstructionCostToComplete({tenantId,projectId,estimateId,canWrite,ledgerRevision}:{
  tenantId:string;projectId:string;estimateId:string;canWrite:boolean;ledgerRevision:number;
}){
  const [report,setReport]=useState<Report>(),[opened,setOpened]=useState(false),[loading,setLoading]=useState(false);
  const [rev,setRev]=useState(0),[amend,setAmend]=useState(false),[working,setWorking]=useState(false),[problem,setProblem]=useState(''),[feedback,setFeedback]=useState('');
  const retry=useRef<{id:string;key:string}>(),closeRetry=useRef<{id:string;key:string}>(),busy=useRef(false);
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls/cost-to-complete';
  async function api<T>(options:RequestInit={},suffix=''):Promise<T>{
    const same=()=>{if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the accepted estimate.');};
    same();const response=await fetch(base+suffix,{...options,cache:'no-store',credentials:'include',
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();same();
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The worksheet could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const c=new AbortController();setLoading(true);setReport(undefined);setProblem('');
    void api<Report>({signal:c.signal}).then(r=>{if(!c.signal.aborted)setReport(r);})
      .catch(e=>{if(!c.signal.aborted)setProblem(e instanceof Error?e.message:'The worksheet could not load.');})
      .finally(()=>{if(!c.signal.aborted)setLoading(false);});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[base,tenantId,opened,rev,ledgerRevision]);
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!canWrite||busy.current||!report||(report.status!=='review_required'&&!amend))return;
    const f=new FormData(e.currentTarget);
    busy.current=true;setWorking(true);setProblem('');setFeedback('');
    try{
      const source=report.source,input={sourceSha256:source.sha256,previousReviewId:report.history[0]?.id??null,
        confirmCompleteness:f.has('complete'),note:text(f,'note'),uncommittedCents:Number(estimateDollarsToCents(text(f,'uncommitted'))),
        lines:source.commitments.map(c=>({commitmentId:c.id,expectedVersion:c.version,
          remainingCents:Number(estimateDollarsToCents(text(f,'balance:'+c.id))),receiptsReviewed:f.has('confirmed:'+c.id)}))};
      const key=JSON.stringify(input);if(retry.current?.key!==key)retry.current={id:crypto.randomUUID(),key};
      const saved=await api<{review:Receipt}>({method:'POST',body:JSON.stringify({...input,requestId:retry.current.id})});
      if(!matchesConstructionForecast(saved?.review,{...input,projectId,estimateId,asOf:source.asOf,estimateVersion:source.estimateVersion,
        budgetCents:source.budgetCents,actualCents:source.commitments.reduce((sum,line)=>sum+line.actualCents,0)}))
        throw new Error('Could not verify this exact forecast receipt. Keep the entered values and retry the same review.');
      retry.current=undefined;setAmend(false);setRev(n=>n+1);
      setFeedback('Exact internal forecast recorded at '+saved.review.reviewedAt+'.');
    }catch(err){setProblem(err instanceof Error?err.message:'The review could not be confirmed. Reload or retry the same request.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function closeReview(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!report?.current||report.currentClose||busy.current||!canWrite)return;
    const f=new FormData(e.currentTarget);
    const input={worksheetId:report.current.id,sourceSha256:report.source.sha256,previousCloseId:report.closeHistory?.[0]?.id??null,
      reason:text(f,'varianceReason'),confirmClosed:f.has('confirmClose')};
    const key='close:'+JSON.stringify(input);if(closeRetry.current?.key!==key)closeRetry.current={id:crypto.randomUUID(),key};
    busy.current=true;setWorking(true);setProblem('');setFeedback('');
    try{
      const saved=await api<{close:Closed}>({method:'POST',body:JSON.stringify({...input,requestId:closeRetry.current.id})},'/close');
      const {budgetCents,actualCents,varianceCents}=report.current.forecast;
      if(!matchesConstructionCostClose(saved?.close,{...input,projectId,estimateId,estimateVersion:report.source.estimateVersion,
        budgetCents,actualCents,varianceCents}))
        throw new Error('Could not verify this exact cost seal. Keep the entered reason and retry the same close.');
      closeRetry.current=undefined;setRev(n=>n+1);
      setFeedback('Final internal cost review sealed. No payment or invoice action was taken.');
    }catch(e){setProblem(e instanceof Error?e.message:'The final cost review could not be confirmed.');}
    finally{busy.current=false;setWorking(false);}
  }
  const variance=(v:number)=>v===0?'On budget':money(Math.abs(v))+' '+(v<0?'over budget':'under budget');
  return <details style={{...cardStyle,padding:space.sm,overflowWrap:'anywhere'}} onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>Cost-to-complete worksheet</summary>
    <p>Forecast the remaining spend on this accepted scope. References are recorded internally, not independently authenticated invoices or payments.</p>
    <button type="button" style={buttonStyles.secondary} disabled={loading||working} onClick={()=>setRev(n=>n+1)}>Reload worksheet facts</button>
    {loading&&<p>Checking exact cost facts…</p>}{problem&&<p role="alert">{problem}</p>}{feedback&&<p role="status">{feedback}</p>}
    {report&&<>
      <p>Estimate version {report.source.estimateVersion} · {report.source.estimateDecisionReference} · {report.source.asOf} UTC</p>
      {report.current?<section aria-label="Current forecast"><ForecastFigures f={report.current.forecast}/></section>
        :<p>Current forecast withheld until the manager reviews every commitment, actual receipt reference and uncommitted amount against the exact source.</p>}
      {!!report.source.findings.length&&<ul>{report.source.findings.map(s=><li key={s}>{s}</li>)}</ul>}
      {!!report.source.approvals.length&&<details><summary>Written changes included in budget</summary><ul>{report.source.approvals.map(a=><li key={a.id}>{a.date} · {a.reference} · {money(a.amountCents)}</li>)}</ul></details>}
      {canWrite&&report.current&&!amend&&<button type="button" style={buttonStyles.secondary} onClick={()=>setAmend(true)}>Revise current forecast</button>}
      {canWrite&&(report.status==='review_required'||(amend&&report.status==='reviewed'))&&<form style={formLayout} key={report.source.sha256} onSubmit={e=>void submit(e)}>
        {report.source.commitments.map(c=><fieldset key={c.id} style={{minWidth:0}}>
          <legend>{c.title} · Commitment v{c.version}</legend>
          <p>{c.date} · {c.reference} · {money(c.committedCents)} committed</p>
          <p>Recorded actuals: {money(c.actualCents)} · Open commitment floor: {money(c.minimumRemainingCents)}</p>
          {c.receipts.length?<ul>{c.receipts.map(r=><li key={r.id}>{r.date} · {r.reference} · {money(r.amountCents)}</li>)}</ul>:<p>No actual receipt references recorded for this trade.</p>}
          {c.release?<><p>The unused internal commitment was released. Keep actual receipts in this review.</p>
            <input type="hidden" name={'balance:'+c.id} value="0.00"/></>:
            <label>Remaining dollars for {c.title} <input name={'balance:'+c.id} required inputMode="decimal" placeholder={exact(c.minimumRemainingCents)}/></label>}
          <label><input name={'confirmed:'+c.id} type="checkbox" required/> I reconciled the {c.title} receipt references, including any absence of actuals.</label>
        </fieldset>)}
        <label>Additional uncommitted remaining dollars <input name="uncommitted" required inputMode="decimal" placeholder="Enter 0.00 only if none"/></label>
        <label>{amend?'Revision reason':'Manager forecast note'} <textarea name="note" required minLength={4} maxLength={750}/></label>
        <label><input name="complete" type="checkbox" required/> I confirmed the recorded facts and included remaining uncommitted work in this accepted scope. This is an internal forecast.</label>
        <button style={buttonStyles.primary} disabled={working}>{amend?'Seal revised forecast':'Seal reviewed forecast'}</button>
      </form>}
      <section aria-label="Final internal cost review">
        <h4>Final internal cost review</h4>
        <p>Seal the accepted budget and recorded actual costs only once the current reviewed worksheet has no remaining work and every commitment is reconciled. This does not verify invoices or move money.</p>
        {report.currentClose?<p><strong>Current seal:</strong> {money(report.currentClose.actualCents)} recorded against {money(report.currentClose.budgetCents)} · {variance(report.currentClose.varianceCents)}.</p>
          :report.closeHistory?.length?<p>Previous cost reviews are historical. Refresh and review the current commitment and receipt facts before closing again.</p>:null}
        {canWrite&&!report.currentClose&&report.current?.forecast.costToCompleteCents===0&&
          report.source.commitments.every(c=>c.minimumRemainingCents===0&&(c.receipts.length>0||!!c.release))&&
          <form style={formLayout} key={report.current.id} onSubmit={e=>void closeReview(e)}>
            <p>Recorded final variance: {variance(report.current.forecast.varianceCents)}.</p>
            <label>Variance explanation <textarea name="varianceReason" minLength={6} maxLength={550} required/></label>
            <label><input type="checkbox" name="confirmClose" required/> I reviewed the exact accepted budget, all incurred receipt references, and zero remaining costs.</label>
            <button type="submit" style={buttonStyles.primary} disabled={working}>Seal final cost review</button>
          </form>}
        {!!report.closeHistory?.length&&<details><summary>Sealed final cost history</summary>
          {report.closeHistory.map(c=><p key={c.id}>{c.closedAt} · Estimate v{c.estimateVersion} · {money(c.actualCents)} recorded · {variance(c.varianceCents)} · {c.reason}</p>)}
        </details>}
      </section>
      {!!report.history.length&&<details><summary>Sealed worksheet history</summary>
        {report.history.map(r=><details key={r.id}><summary>{r.reviewedAt} · {r.id===report.current?.id?'Current fact set':'Historical snapshot'}</summary>
          <p>{r.note}</p><ForecastFigures f={r.forecast}/></details>)}
      </details>}
    </>}
  </details>;
}
