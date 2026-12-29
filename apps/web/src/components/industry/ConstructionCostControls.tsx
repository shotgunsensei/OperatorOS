'use client';

import {ConstructionApprovedMilestoneGroup} from './ConstructionApprovedMilestoneGroup';
import {ConstructionTradeReceiving} from './ConstructionTradeReceiving';
import {ConstructionApprovedCombinedSchedule} from './ConstructionApprovedCombinedSchedule';
import {ConstructionApprovedCrewImpact} from './ConstructionApprovedCrewImpact';
import {ConstructionApprovedTurnover} from './ConstructionApprovedTurnover';

import {ConstructionActualCostGroup} from './ConstructionActualCostGroup';
import {ConstructionCostToComplete} from './ConstructionCostToComplete';
import {ConstructionTradeBidReviews} from './ConstructionTradeBidReviews';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {estimateDollarsToCents} from './field-service-reports';

type Fields=Record<string,string|number|boolean|null>;
type Entry={id:string;version?:number;title:string;data:Fields;actualCents?:number;release?:{id:string;data:Fields}|null;releaseSourceSha256?:string|null};
type Plan={id:string;title:string;version:number;scope:string;costDeltaCents:number;scheduleDeltaDays:number};
type Comparison={sha256:string;estimate:{id:string;version:number;recordedAcceptanceDate:string;recordedAcceptanceReference:string};
  proposal:{id:string;version:number;title:string;scope:string;costDeltaCents:number;scheduleDeltaDays:number};
  beforeAuthorizedCents:number;projectedAuthorizedCents:number;beforeRecordedDays:number|null;projectedRecordedDays:number;
  approvals:{id:string;reference:string;occurredOn:string;costDeltaCents:number;scheduleDeltaDays:number}[]};
type Ledger={estimateTitle:string;estimateVersion:number;baselineCents:number;changeCents:number;budgetCents:number;committedCents:number;
  actualCents:number;exposureCents:number;budgetLeftCents:number;approvals:Entry[];commitments:Entry[];actual:Entry[];unapprovedPlans:Plan[]};
const form={display:'grid',gap:space.sm,maxWidth:'38rem'};
const layout={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(c:number)=>currency.format(c/100);
const field=(f:FormData,k:string)=>String(f.get(k)??'').trim();
const today=()=>new Date().toISOString().slice(0,10);
function historicalBid(entry:Entry){
  if(typeof entry.data.bidComparison!=='string'||typeof entry.data.bidReviewId!=='string')return null;
  try{
    const f=JSON.parse(entry.data.bidComparison);
    if(f.reviewId!==entry.data.bidReviewId||f.quoteReference!==entry.data.bidQuoteReference||f.amountCents!==entry.data.amountCents||
      ![f.budgetCents,f.exposureBeforeCents,f.exposureAfterCents,f.budgetLeftAfterCents,f.spreadCents].every(Number.isSafeInteger)||
      f.exposureAfterCents-f.exposureBeforeCents!==f.amountCents||f.budgetCents-f.exposureAfterCents!==f.budgetLeftAfterCents)return null;
    return <details><summary>Historical written bid and budget review</summary><p>Quote {String(f.quoteReference)} · comparison {String(f.reviewId)}</p>
      <p>Budget at review {money(f.budgetCents)} · exposure before {money(f.exposureBeforeCents)} · after {money(f.exposureAfterCents)} · remaining {money(f.budgetLeftAfterCents)}</p>
      <p>Price above lowest comparison {money(f.spreadCents)}. Included: {String(f.scope)}. Excluded: {String(f.exclusions)}.</p>
      <p>Manager reason: {String(entry.data.bidReason)}. These are historical figures, not current totals.</p></details>;
  }catch{return null;}
}
const cents=(f:FormData)=>{
  const value=Number(estimateDollarsToCents(field(f,'amount')));
  if(value<1)throw new Error('Enter an amount of at least one cent.');
  return value;
};

export function ConstructionCostControls({tenantId,projectId,estimateId,canWrite,onTargetRefresh}:{
  tenantId:string;projectId:string;estimateId:string;canWrite:boolean;onTargetRefresh?:()=>void;
}){
  const [ledgerRevision,setLedgerRevision]=useState(0);
  const [ledger,setLedger]=useState<Ledger>();
  const [comparison,setComparison]=useState<Comparison>();
  const [comparisonError,setComparisonError]=useState('');
  const [planId,setPlanId]=useState('');
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const [working,setWorking]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const request=useRef<AbortController>();
  const inFlight=useRef(false);
  const retry=useRef<{key:string;id:string}>();
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls';
  function assertTenant(){if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the estimate.');}
  async function api<T>(options:RequestInit={},suffix=''){
    assertTenant();const response=await fetch(base+suffix,{...options,cache:'no-store',credentials:'include',
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();assertTenant();
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'Could not confirm the cost request.');
    return body as T;
  }
  useEffect(()=>{
    const c=new AbortController();request.current=c;inFlight.current=false;retry.current=undefined;
    setLedger(undefined);setPlanId('');setError('');setStatus('');setWorking(false);setConfirmed(false);
    async function start(){
      try{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the estimate.');
        const response=await fetch(base,{signal:c.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
        const data=await response.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the estimate.');
        if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Could not load the cost ledger.');
        if(!c.signal.aborted)setLedger(data as Ledger);
      }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not load the cost ledger.');}
    }
    void start();return()=>c.abort();
  },[base,tenantId]);
  useEffect(()=>{
    setComparison(undefined);setComparisonError('');setConfirmed(false);
    if(!planId)return;
    const abort=new AbortController();
    void api<{comparison:Comparison}>({signal:abort.signal},'/changes/'+encodeURIComponent(planId)+'/comparison').then(v=>{
      if(!abort.signal.aborted)setComparison(v.comparison);
    }).catch(e=>{if(!abort.signal.aborted)setComparisonError(e instanceof Error?e.message:'The comparison could not load.');});
    return ()=>abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tenantId,base,planId,ledgerRevision]);
  async function refresh(signal:AbortSignal){
    const next=await api<Ledger>({signal});
    if(!signal.aborted){setLedger(next);setLedgerRevision(n=>n+1);}
  }
  async function run(fn:(signal:AbortSignal)=>Promise<void>){
    if(inFlight.current||!request.current)return;
    const {signal}=request.current;
    inFlight.current=true;setWorking(true);setError('');setStatus('');
    try{await fn(signal);}
    catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'The cost change could not be confirmed.');}
    finally{if(!signal.aborted){inFlight.current=false;setWorking(false);}}
  }
  function save(event:FormEvent<HTMLFormElement>,build:(f:FormData)=>Record<string,string|number>,notice:string){
    event.preventDefault();
    const target=event.currentTarget, f=new FormData(target);
    void run(async signal=>{
      const data=build(f),key=JSON.stringify(data);
      if(retry.current?.key!==key)retry.current={key,id:crypto.randomUUID()};
      await api({signal,method:'POST',body:JSON.stringify({...data,requestId:retry.current.id})});
      if(signal.aborted)return;
      retry.current=undefined;target.reset();setConfirmed(false);setPlanId('');setStatus(notice);
      await refresh(signal);
    });
  }
  const plan=ledger?.unapprovedPlans.find(p=>p.id===planId);
  return <section aria-label="Accepted estimate cost controls" style={layout}>
    <h4>Estimate vs trade costs</h4>
    <ConstructionTradeBidReviews key={tenantId+projectId+estimateId} tenantId={tenantId} projectId={projectId} estimateId={estimateId} canWrite={canWrite} onCommitted={()=>void run(refresh)}/>
    <ConstructionCostToComplete tenantId={tenantId} projectId={projectId} estimateId={estimateId} canWrite={canWrite} ledgerRevision={ledgerRevision}/>
    <p>This private ledger records written approvals, committed trade costs and actual incurred costs. It does not create invoices, move money or send anything.</p>
    {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void run(async signal=>{
      setPlanId('');setConfirmed(false);await refresh(signal);
    })}>Reload cost ledger</button>
    {ledger&&<>
      <p><strong>{ledger.estimateTitle}</strong> · Accepted estimate version {ledger.estimateVersion}</p>
      <dl><dt>Locked accepted estimate</dt><dd>{money(ledger.baselineCents)}</dd>
        <dt>Written change-order impact</dt><dd>{money(ledger.changeCents)}</dd>
        <dt>Approved job budget</dt><dd>{money(ledger.budgetCents)}</dd>
        <dt>Open recorded trade commitments</dt><dd>{money(ledger.committedCents)}</dd>
        <dt>Recorded incurred costs</dt><dd>{money(ledger.actualCents)}</dd>
        <dt>Cost exposure (higher of committed or incurred, per trade)</dt><dd>{money(ledger.exposureCents)}</dd>
        <dt>Budget left after cost exposure</dt><dd>{money(ledger.budgetLeftCents)}</dd>
      </dl>
      <h5>Written change approvals</h5>
      {!ledger.approvals.length&&<p>No written change approvals recorded. Internally ready proposals do not change the budget.</p>}
      <ul>{ledger.approvals.map(row=><li key={row.id}><strong>{row.title}</strong> · {money(Number(row.data.costDeltaCents))}
        {' · '}{String(row.data.scheduleDeltaDays)} planned days · {String(row.data.approvalReference)} · {String(row.data.occurredOn)}
        {typeof row.data.beforeAuthorizedCents==='number'&&typeof row.data.afterAuthorizedCents==='number'&&
          <p>Recorded authorized total: {money(row.data.beforeAuthorizedCents)} → {money(row.data.afterAuthorizedCents)} · Reviewed fingerprint <code>{String(row.data.comparisonSha256)}</code></p>}
        {typeof row.version==='number'&&<ConstructionApprovedMilestoneGroup key={'approved-dependency:'+row.id+':'+row.version} tenantId={tenantId} projectId={projectId} estimateId={estimateId} approvalId={row.id} approvalVersion={row.version} canWrite={canWrite} onSaved={onTargetRefresh}/>}
        {typeof row.version==='number'&&<ConstructionApprovedCombinedSchedule key={'combined:'+row.id+':'+row.version} tenantId={tenantId} projectId={projectId} estimateId={estimateId} approvalId={row.id} approvalVersion={row.version} canWrite={canWrite} onSaved={onTargetRefresh}/>}
        {typeof row.version==='number'&&<ConstructionApprovedTurnover key={'turnover:'+row.id+':'+row.version} tenantId={tenantId} projectId={projectId} estimateId={estimateId} approvalId={row.id} approvalVersion={row.version} canWrite={canWrite} onRefresh={onTargetRefresh}/>}
        {typeof row.version==='number'&&<ConstructionApprovedCrewImpact key={JSON.stringify([tenantId,projectId,estimateId,row.id,row.version])}
          tenantId={tenantId} projectId={projectId} estimateId={estimateId} approvalId={row.id} approvalVersion={row.version} canWrite={canWrite} onRefresh={onTargetRefresh}/>}
      </li>)}</ul>
      {ledger.unapprovedPlans.length>0&&<details><summary>Compare and record written change approval</summary>
        <label>Exact change-order proposal <select value={planId} onChange={e=>{setPlanId(e.target.value);setConfirmed(false);setComparison(undefined);}} required>
          <option value="" disabled>Choose a ready proposal</option>{ledger.unapprovedPlans.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
        {planId&&!comparison&&!comparisonError&&<p>Checking exact accepted estimate and prior written approvals…</p>}
        {comparisonError&&<p role="alert">{comparisonError}</p>}
        {comparison&&plan&&comparison.proposal.id===plan.id&&<section aria-label="Exact change comparison" style={{overflowWrap:'anywhere'}}>
          <p>Estimate version {comparison.estimate.version} was recorded accepted on {comparison.estimate.recordedAcceptanceDate}
            {' · '}{comparison.estimate.recordedAcceptanceReference}. Proposal version {comparison.proposal.version}: {comparison.proposal.scope}</p>
          <dl>
            <dt>Previously authorized total</dt><dd>{money(comparison.beforeAuthorizedCents)}</dd>
            <dt>Projected authorized total if written approval is recorded</dt><dd>{money(comparison.projectedAuthorizedCents)}</dd>
            <dt>Previously recorded approved planned day changes</dt><dd>{comparison.beforeRecordedDays===null?'None on file':comparison.beforeRecordedDays}</dd>
            <dt>Proposal’s recorded planned day change</dt><dd>{comparison.proposal.scheduleDeltaDays}</dd>
            <dt>Projected cumulative recorded planned day changes</dt><dd>{comparison.projectedRecordedDays}</dd>
          </dl>
          <p>These are recorded day offsets, not calendar dates or a confirmed schedule. The comparison alone changes nothing.</p>
          {!!comparison.approvals.length&&<details><summary>Prior written approval references</summary>
            <ul>{comparison.approvals.map(a=><li key={a.id}>{a.occurredOn} · {a.reference} · {money(a.costDeltaCents)} · {a.scheduleDeltaDays} planned days</li>)}</ul>
          </details>}
          {canWrite&&<form key={comparison.sha256} style={form} onSubmit={event=>{
            if(!confirmed){event.preventDefault();return;}
            save(event,f=>({action:'approve_change',planId:plan.id,expectedPlanVersion:comparison.proposal.version,expectedComparisonSha256:comparison.sha256,
              approvedBy:field(f,'approvedBy'),approvalReference:field(f,'approvalReference'),occurredOn:field(f,'occurredOn')}),
            'Written approval recorded against the exact compared figures.');
          }}>
            <label>External approver name <input name="approvedBy" minLength={2} maxLength={120} required/></label>
            <label>Written approval reference <input name="approvalReference" minLength={2} maxLength={240} required/></label>
            <label>Approval date <input type="date" name="occurredOn" defaultValue={today()} max={today()} required/></label>
            <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact comparison and verified the external written approval.</label>
            <button style={buttonStyles.secondary} disabled={!confirmed||working} type="submit">Record written approval</button>
          </form>}
        </section>}
      </details>}
      <h5>Trade commitments and actual costs</h5>
      {canWrite&&<ConstructionActualCostGroup key={tenantId+projectId+estimateId} tenantId={tenantId} projectId={projectId} estimateId={estimateId} canWrite={canWrite} onSaved={()=>void run(refresh)}/>}
      {canWrite&&<details><summary>Record a trade commitment</summary>
        <form style={form} onSubmit={e=>save(e,f=>({action:'commit_cost',trade:field(f,'trade'),description:field(f,'description'),
          amountCents:cents(f),sourceReference:field(f,'sourceReference'),occurredOn:field(f,'occurredOn')}),'Trade commitment recorded.')}>
          <label>Trade or subcontractor <input name="trade" required maxLength={120}/></label>
          <label>Committed work <textarea name="description" required maxLength={750}/></label>
          <label>Committed amount (USD) <input name="amount" type="text" inputMode="decimal" required/></label>
          <label>Agreement or PO line reference <input name="sourceReference" minLength={2} maxLength={240} required/></label>
          <label>Commitment date <input name="occurredOn" type="date" defaultValue={today()} max={today()} required/></label>
          <button style={buttonStyles.secondary} type="submit" disabled={working}>Record commitment</button>
        </form>
      </details>}
      {ledger.commitments.map(r=><article key={r.id} style={{...form,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
        <h6>{r.title}</h6>
        <p>{String(r.data.description)} · {String(r.data.sourceReference)}</p>
        <p>Originally committed {money(Number(r.data.amountCents))} · Incurred {money(r.actualCents??0)}</p>
        {historicalBid(r)}
        <ConstructionTradeReceiving key={tenantId+projectId+estimateId+r.id} tenantId={tenantId} projectId={projectId} estimateId={estimateId} commitmentId={r.id} canWrite={canWrite}/>
        {r.release&&<p>Internal release: {money(Number(r.release.data.releasedCents))} released after {money(Number(r.release.data.actualCentsAtReview))}
          {' '}recorded incurred at review · {String(r.release.data.sourceReference)}. Actual costs, including late receipts, remain in exposure.</p>}
        {canWrite&&r.version!==undefined&&r.releaseSourceSha256&&!r.release&&Number(r.data.amountCents)>(r.actualCents??0)&&<details>
          <summary>Release unused internal commitment</summary>
          <form style={form} onSubmit={e=>save(e,f=>({action:'release_commitment',commitmentId:r.id,expectedCommitmentVersion:Number(r.version),
            sourceSha256:String(r.releaseSourceSha256),sourceReference:field(f,'releaseRef'),occurredOn:field(f,'releaseOn'),reason:field(f,'releaseReason')}),
            'Unused planned exposure was released. Original commitment and actual costs were kept.')}>
            <p>Release {money(Number(r.data.amountCents)-(r.actualCents??0))} from this internal forecast only. This does not cancel a contract or PO or record a payment.</p>
            <label>Documented release reference <input name="releaseRef" required minLength={2} maxLength={240}/></label>
            <label>Internal release date <input name="releaseOn" type="date" defaultValue={today()} max={today()} required/></label>
            <label>Reason for releasing unused exposure <textarea name="releaseReason" required minLength={6} maxLength={550}/></label>
            <label><input type="checkbox" required/> I checked the source and exact recorded actuals for this internal release.</label>
            <button style={buttonStyles.secondary} type="submit" disabled={working}>Record internal commitment release</button>
          </form>
        </details>}
        {!!r.actualCents&&r.actualCents>Number(r.data.amountCents)&&<p>Over commitment by {money(r.actualCents-Number(r.data.amountCents))}</p>}
        <ul>{ledger.actual.filter(a=>a.data.commitmentId===r.id).map(a=><li key={a.id}>{String(a.data.occurredOn)} · {String(a.data.sourceReference)}
          {' · '}{money(Number(a.data.amountCents))}</li>)}</ul>
        {canWrite&&<details><summary>Record incurred cost</summary>
          <form style={form} onSubmit={e=>save(e,f=>({action:'record_actual',commitmentId:r.id,amountCents:cents(f),
            sourceReference:field(f,'sourceReference'),occurredOn:field(f,'occurredOn')}),'Incurred cost recorded. No payment sent.')}>
            <label>Incurred amount (USD) <input name="amount" type="text" inputMode="decimal" required/></label>
            <label>Invoice or cost line reference <input name="sourceReference" minLength={2} maxLength={240} required/></label>
            <label>Incurred date <input name="occurredOn" type="date" defaultValue={today()} max={today()} required/></label>
            <button style={buttonStyles.secondary} type="submit" disabled={working}>Record incurred amount</button>
          </form>
        </details>}
      </article>)}
    </>}
  </section>;
}
