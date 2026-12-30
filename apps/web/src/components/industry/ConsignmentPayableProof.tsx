'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import ConsignmentCloseCoverage from './ConsignmentCloseCoverage';
import ConsignmentPayoutException,{type PayoutExceptionHandoff} from './ConsignmentPayoutException';
import ConsignmentPayoutSubset from './ConsignmentPayoutSubset';
import ConsignmentBatchPayoutReview from './ConsignmentBatchPayoutReview';
import ConsignmentDocumentPreview from './ConsignmentDocumentPreview';
import {matchesPayableProof,payableSourceKinds as kinds,type PayableProof as Proof} from './consignment-payable-proof-receipt';
import ConsignmentSettlementWitnesses,{type GoToWorksheet} from './ConsignmentSettlementWitnesses';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}), style={...cardStyle,padding:space.md,minWidth:0,display:'grid',gap:space.sm};
const money=(n:number|null)=>n===null?'Not recorded':usd.format(n/100);
export default function ConsignmentPayableProof({tenantId,statements,onOpenWorksheet}:{tenantId:string;statements:IndustryRecord[];onOpenWorksheet:GoToWorksheet}){
  const [selected,setSelected]=useState('');
  const [result,setResult]=useState<Proof>();
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const [offset,setOffset]=useState(0);
  const active=useRef<AbortController|null>(null),exception=useRef<PayoutExceptionHandoff>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const archives=statements.filter(row=>row.tenantId===tenantId&&row.kind==='period_statement'&&row.status==='closed');
  async function check(id:string,page:number,previous?:Proof){
    active.current?.abort();
    const ctl=new AbortController();active.current=ctl;
    setError('');setResult(undefined);setWorking(true);
    try{
      const pins=archives.filter(row=>row.id===id);
      if(pins.length!==1)throw new Error('Select one exact archive in this shop before opening proof.');
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before opening its payable proof.');
      const res=await fetch('/api/modules/consignment/industry-operations/payable-proof/'+encodeURIComponent(id)+'?offset='+page,{
        headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal,
      });
      const json=await res.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen the proof.');
      if(!res.ok)throw new Error(typeof json.error==='string'?json.error:'Could not open the archived payable proof.');
      if(!matchesPayableProof(json,pins[0],page,previous))
        throw new Error('The proof did not match this archived statement or source page. No totals or lines were shown.');
      setOffset(page);setResult(json);
    }catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Could not open the archived payable proof.');}
    finally{if(!ctl.signal.aborted)setWorking(false);}
  }
  function run(e:FormEvent<HTMLFormElement>){e.preventDefault();if(selected)void check(selected,0);}
  return <section aria-label="Payable roll-forward proof" style={style}>
    <h2>Payable roll-forward proof</h2>
    <p>Check an immutable closed month against the retained sales, full reversals, external payouts, and signed corrections. This is proof of archived records, not a bank reconciliation or payout.</p>
    <form aria-label="Review archived proof" onSubmit={run} style={{display:'grid',gap:space.sm}}>
      <label>Archived statement <select value={selected} onChange={e=>{setSelected(e.target.value);setResult(undefined);setError('');}}
        disabled={working} required>
        <option value="">Choose a closed month</option>
        {archives.map(row=><option key={row.id} value={row.id}>{String(row.data.month)} · {String(row.data.consignorTitle??'Consignor')}</option>)}
      </select></label>
      <button disabled={!selected||working} style={buttonStyles.primary}>Verify archived sources</button>
    </form>
    {!statements.length&&<p>No archived statements yet.</p>}
    {!!statements.length&&<ConsignmentCloseCoverage key={'coverage:'+tenantId} tenantId={tenantId} statements={statements}
      onInspect={id=>{setSelected(id);void check(id,0);}}/>}
    {!!statements.length&&<ConsignmentBatchPayoutReview key={'batch-review:'+tenantId} tenantId={tenantId} statements={statements}/>}
    {!!statements.length&&<ConsignmentPayoutSubset key={'subset:'+tenantId} tenantId={tenantId} statements={statements}/>}
    {!!statements.length&&<ConsignmentPayoutException key={'exception:'+tenantId} tenantId={tenantId} statements={statements} handoffRef={exception}/>}
    {!!statements.length&&<ConsignmentDocumentPreview key={'document:'+tenantId} tenantId={tenantId} statements={statements}/>}
    {!!statements.length&&<ConsignmentSettlementWitnesses key={'receipts:'+tenantId} tenantId={tenantId} statements={statements} onOpenWorksheet={onOpenWorksheet} onReviewException={source=>exception.current?.open(source)??false}/>}
    {working&&<p role="status">Rechecking archived source evidence.</p>}
    {error&&<p role="alert">{error}</p>}
    {result&&<>
      <section aria-label="Archived payable totals" style={style}>
        <h3>{result.archive.month} · {result.archive.consignorTitle}</h3>
        <ul>
          <li>Opening payable: {money(result.archive.openingCents)}</li>
          <li>Sales added: {money(result.archive.salePayableCents)}</li>
          <li>Recorded external payouts deducted: {money(result.archive.recordedPaidCents)}</li>
          <li>Recorded reversals deducted: {money(result.archive.recordedReturnCents)}</li>
          <li>Signed corrections: {money(result.archive.adjustmentCents)}</li>
          <li>Closing payable: {money(result.archive.closingCents)}</li>
        </ul>
        <details style={{overflowWrap:'anywhere'}}><summary>Archive identifiers</summary>
          <p>Statement {result.archive.id}</p><p>Source digest {result.archive.sourceDigest??'Not recorded'}</p>
        </details>
      </section>
      {!result.proof.verified?<p role="alert">{result.proof.reason}</p>:<section aria-label="Verified payable source lines" style={style}>
        <h3>Verified payable source lines</h3>
        <p>{result.proof.totalSources} retained lines match the archived source digest and exact cents.</p>
        <p>{result.proof.basis?.kind==='prior_statement'?'Opening matches preceding archive '+result.proof.basis.id:
          'No immediately preceding archive. Opening is verified from retained pre-period facts.'}</p>
        {result.proof.lines.map(line=><details key={line.kind+':'+line.id} style={{overflowWrap:'anywhere'}}>
          <summary>{line.on} · {kinds[line.kind]} · {money(line.signedCents)}</summary>
          <p>{line.scope==='opening'?'Opening carry evidence':'Movement in this archived month'}</p>
          <p>{line.sourceType==='stock_item'?'Stock record':'Correction record'} {line.id}</p>
        </details>)}
        <div>
          {offset>0&&<button style={buttonStyles.secondary} onClick={()=>void check(selected,Math.max(0,offset-50),result)}>Previous sources</button>}{' '}
          {result.proof.nextOffset!==null&&<button style={buttonStyles.secondary}
            onClick={()=>void check(selected,result.proof.nextOffset??0,result)}>Next sources</button>}
        </div>
      </section>}
    </>}
  </section>;
}
