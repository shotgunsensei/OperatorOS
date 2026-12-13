'use client';

import {ConstructionCostToComplete} from './ConstructionCostToComplete';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {estimateDollarsToCents} from './field-service-reports';

type Fields=Record<string,string|number|boolean|null>;
type Entry={id:string;title:string;data:Fields;actualCents?:number};
type Plan={id:string;title:string;version:number;scope:string;costDeltaCents:number;scheduleDeltaDays:number};
type Ledger={estimateTitle:string;estimateVersion:number;baselineCents:number;changeCents:number;budgetCents:number;committedCents:number;
  actualCents:number;exposureCents:number;budgetLeftCents:number;approvals:Entry[];commitments:Entry[];actual:Entry[];unapprovedPlans:Plan[]};
const form={display:'grid',gap:space.sm,maxWidth:'38rem'};
const layout={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(c:number)=>currency.format(c/100);
const field=(f:FormData,k:string)=>String(f.get(k)??'').trim();
const today=()=>new Date().toISOString().slice(0,10);
const cents=(f:FormData)=>{
  const value=Number(estimateDollarsToCents(field(f,'amount')));
  if(value<1)throw new Error('Enter an amount of at least one cent.');
  return value;
};

export function ConstructionCostControls({tenantId,projectId,estimateId,canWrite}:{
  tenantId:string;projectId:string;estimateId:string;canWrite:boolean;
}){
  const [ledgerRevision,setLedgerRevision]=useState(0);
  const [ledger,setLedger]=useState<Ledger>();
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
  async function api<T>(options:RequestInit={}){
    assertTenant();const response=await fetch(base,{...options,cache:'no-store',credentials:'include',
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
        <dt>Recorded trade commitments</dt><dd>{money(ledger.committedCents)}</dd>
        <dt>Recorded incurred costs</dt><dd>{money(ledger.actualCents)}</dd>
        <dt>Cost exposure (higher of committed or incurred, per trade)</dt><dd>{money(ledger.exposureCents)}</dd>
        <dt>Budget left after cost exposure</dt><dd>{money(ledger.budgetLeftCents)}</dd>
      </dl>
      <h5>Written change approvals</h5>
      {!ledger.approvals.length&&<p>No written change approvals recorded. Internally ready proposals do not change the budget.</p>}
      <ul>{ledger.approvals.map(row=><li key={row.id}><strong>{row.title}</strong> · {money(Number(row.data.costDeltaCents))}
        {' · '}{String(row.data.scheduleDeltaDays)} planned days · {String(row.data.approvalReference)} · {String(row.data.occurredOn)}</li>)}</ul>
      {canWrite&&ledger.unapprovedPlans.length>0&&<details><summary>Record externally approved change</summary>
        <form style={form} onSubmit={event=>{
          if(!confirmed||!plan){event.preventDefault();return;}
          save(event,f=>({action:'approve_change',planId:plan.id,expectedPlanVersion:plan.version,approvedBy:field(f,'approvedBy'),
            approvalReference:field(f,'approvalReference'),occurredOn:field(f,'occurredOn')}),'Written approval recorded. Budget updated without changing the accepted estimate.');
        }}>
          <label>Exact change-order proposal <select value={planId} onChange={e=>{setPlanId(e.target.value);setConfirmed(false);}} required>
            <option value="" disabled>Choose a ready proposal</option>{ledger.unapprovedPlans.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
          {plan&&<p>{plan.scope} · {money(plan.costDeltaCents)} · {plan.scheduleDeltaDays} planned days. No schedule automatically changes.</p>}
          <label>External approver name <input name="approvedBy" minLength={2} maxLength={120} required/></label>
          <label>Written approval reference <input name="approvalReference" minLength={2} maxLength={240} required/></label>
          <label>Approval date <input type="date" name="occurredOn" defaultValue={today()} max={today()} required/></label>
          <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact proposal and verified the external written approval.</label>
          <button style={buttonStyles.secondary} disabled={!confirmed||!plan||working} type="submit">Record written approval</button>
        </form>
      </details>}
      <h5>Trade commitments and actual costs</h5>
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
        <p>Committed {money(Number(r.data.amountCents))} · Incurred {money(r.actualCents??0)}</p>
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
