'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
import ConsignmentSplitCohort from './ConsignmentSplitCohort';
import {matchesSplitExceptionReceipt} from './consignment-split-exception-receipt';
type Ops=ReturnType<typeof useIndustryRecords>;
function hundredths(value:string,min:number,max:number){
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(value.trim()))throw new Error('Use a number with at most two decimal places.');
  const [whole,decimal='']=value.trim().split('.');
  const actual=100*Number(whole)+Number(decimal.padEnd(2,'0'));
  if(actual<min||actual>max)throw new Error('Price or percentage is out of range.');
  return actual;
}
const asPercent=(value:unknown)=>(Number(value)/100).toFixed(2)+'%';
const panel={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignmentSplitException({ops,canEdit}:{ops:Ops;canEdit:boolean}){
  const [party,setParty]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const today=new Date().toISOString().slice(0,10);
  const parties=ops.records.filter(r=>r.kind==='consignor'&&r.status==='active');
  const predecessors=ops.records.filter(r=>r.kind==='consignor_agreement'&&r.status==='recorded'&&r.data.consignorId===party&&
    String(r.data.effectiveOn)<=today).sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)));
  const active=predecessors[0]?.data.effectiveOn!==predecessors[1]?.data.effectiveOn?predecessors[0]:undefined;
  const receipts=ops.records.filter(r=>r.kind==='intake_split_exception');
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!active||!canEdit||busy||ops.refreshRequired||ops.loading)return;
    setBusy(true);setError('');
    const form=e.currentTarget,values=new FormData(form),value=(key:string)=>String(values.get(key)??'').trim();
    try{
      const intent={
        consignorId:party,agreementId:active.id,agreementVersion:active.version,baseShareBps:Number(active.data.consignorShareBps),
        exceptionShareBps:hundredths(value('split'),0,10_000),askingCents:hundredths(value('price'),1,99_999_999),
        sku:value('sku'),itemTitle:value('title'),reference:value('reference'),reason:value('reason'),
      };
      await ops.create({kind:'intake_split_exception',title:'Reviewed one-item split exception',data:{...intent,verified:values.get('verified')==='on'}},
        receipt=>matchesSplitExceptionReceipt(receipt,intent,active.data.effectiveOn));
      form.reset();setParty('');ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not verify the intake. Refresh before trying again.');}
    finally{setBusy(false);}
  }
  return <><details style={panel}>
    <summary>One-item split exception</summary>
    <p>Receive one new tagged item under a reviewed exception. This freezes its split without changing the consignor agreement, earlier items, or recorded balances. Nothing here obtains external approval.</p>
    <form aria-label="Receive one split exception" style={panel} onSubmit={submit}>
      <label>Exception consignor <select required value={party} onChange={e=>setParty(e.target.value)} style={{maxWidth:'100%'}}>
        <option value="">Choose consignor</option>{parties.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}
      </select></label>
      {party&&<p>{active?<>Current predecessor: {asPercent(active.data.consignorShareBps)} · {String(active.data.effectiveOn)} UTC</>:'No single active predecessor agreement can be verified.'}</p>}
      <label>Exception item title <input name="title" minLength={2} maxLength={96} required/></label>
      <label>Exception item SKU <input name="sku" maxLength={48} required/></label>
      <label>Exception asking price (USD) <input name="price" inputMode="decimal" required/></label>
      <label>One-item consignor share (%) <input name="split" inputMode="decimal" required/></label>
      <label>Exception evidence reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>Reason for this one-item exception <textarea name="reason" minLength={10} maxLength={160} required/></label>
      <label><input name="verified" type="checkbox" required/> I reviewed the original terms, exact tag, reason and exception share.</label>
      {error&&<p role="alert">{error}</p>}
      {ops.refreshRequired&&<button type="button" style={buttonStyles.secondary} onClick={ops.reload}>Reload agreement and intake receipts</button>}
      <button style={buttonStyles.primary} disabled={!canEdit||busy||!active||ops.loading||ops.refreshRequired}>Seal exception and receive item</button>
    </form>
    <section aria-label="One-item exception receipts" style={panel}>
      {!receipts.length&&<p>No one-item split exceptions recorded.</p>}
      {receipts.map(r=><details key={r.id}>
        <summary>{String(r.data.reference)} · {String(r.data.sku)} · {asPercent(r.data.baseShareBps)} → {asPercent(r.data.exceptionShareBps)}</summary>
        <p>{String(r.data.reason)}</p><p>Reviewed predecessor dated {String(r.data.agreementEffectiveOn)} UTC. Received {String(r.data.receivedOn)} UTC.</p>
      </details>)}
    </section>
  </details><ConsignmentSplitCohort ops={ops} canEdit={canEdit}/></>;
}
