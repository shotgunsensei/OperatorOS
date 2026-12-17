'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';

const pane={...cardStyle,display:'grid',padding:space.sm,gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const captions={not_latest_statement:'This is not the latest close for this consignor.',corrections_present:'Recorded corrections require finance reconciliation.',
  history_limit:'Too many original unpaid sources to verify within the bounded history review.',
  above_worksheet_limit:'More than 24 original sold records exceed the standard worksheet.',
  non_positive_close:'The closed statement has no positive eligible payable.',no_unpaid_originals:'No original unpaid item lines were found for this cutoff.',
  unpaid_history_mismatch:'Exact current unpaid line evidence is incomplete or does not match the closed statement.'};
type Packet={id:string;preparedOn:string;isCurrent:boolean;canConfirm:boolean;confirmation:{confirmedOn:string}|null};
type Review={witness:{month:string;fingerprint:string;reasons:Array<keyof typeof captions>;incomplete:boolean;retainedUnpaidCandidates:number;
  correctionSources:number;recordedBatchWitnesses:number};packet:Packet|null};
export default function ConsignmentPayoutException({tenantId,statements}:{tenantId:string;statements:IndustryRecord[]}){
  const [selected,setSelected]=useState(''),[result,setResult]=useState<Review|null>(null),[error,setError]=useState('');
  const [reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false);
  const guard=useRef<AbortController|null>(null);
  useEffect(()=>()=>guard.current?.abort(),[]);
  const statement=statements.find(row=>row.id===selected);
  async function perform(action?:'prepare'|'confirm'){
    if(!statement||action&&(!reviewed||!result)||busy)return;
    const ctl=new AbortController();guard.current?.abort();guard.current=ctl;setBusy(true);setError('');
    const path='/api/modules/consignment/industry-operations/payout-exceptions/'+encodeURIComponent(statement.id);
    const policy={credentials:'same-origin' as const,cache:'no-store' as const,signal:ctl.signal,
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}};
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before reviewing an exception.');
      if(action&&result){
        const updated=await fetch(path,{...policy,method:'POST',body:JSON.stringify({action,statementVersion:statement.version,
          fingerprint:result.witness.fingerprint,packetId:action==='confirm'?result.packet?.id:null,reviewed:true})});
        if(!updated.ok){const error=await updated.json();throw new Error(error.error??'Could not record evidence.');}
      }
      const current=await fetch(path+'?version='+statement.version,policy),data=await current.json();
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen the exception review.');
      if(!current.ok)throw new Error(data.error??'Could not inspect the original statement.');
      if(!ctl.signal.aborted){setResult(data);setReviewed(false);}
    }catch(err){
      if(!ctl.signal.aborted){setResult(null);setReviewed(false);setError(err instanceof Error?err.message:'Could not inspect the original statement.');}
    }finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();void perform();}
  const packet=result?.packet,action=packet?.isCurrent?(packet.canConfirm?'confirm':null):'prepare';
  const count=(n:number)=>n>500?'More than 500':String(n);
  return <details style={pane}>
    <summary>Review a blocked payout worksheet</summary>
    <p>Document why one exact closed statement cannot use the standard worksheet. This creates an internal finance follow-up only; it cannot mark items paid or verify a bank transaction.</p>
    <form style={pane} aria-label="Open payout worksheet exception" onSubmit={submit}>
      <label>Closed statement for exception <select required value={selected} disabled={busy} style={{maxWidth:'100%'}}
        onChange={e=>{setSelected(e.target.value);setResult(null);setReviewed(false);setError('');}}>
        <option value="">Choose a closed statement</option>
        {statements.map(item=><option key={item.id} value={item.id}>{String(item.data.month)} · {String(item.data.consignorTitle??'Consignor')}</option>)}
      </select></label>
      <button style={buttonStyles.primary} disabled={!selected||busy}>Check exact worksheet blockers</button>
    </form>
    {busy&&<p role="status">Checking retained sources.</p>}{error&&<p role="alert">{error}</p>}
    {result&&<section aria-label="Worksheet exception packet" style={pane}>
      {result.witness.reasons.length?<ul>{result.witness.reasons.map(reason=><li key={reason}>{captions[reason]}</li>)}</ul>:
        <p>No supported worksheet blocker found. Use the existing worksheet; no exception can be prepared.</p>}
      <p>Retained original unpaid candidates: {count(result.witness.retainedUnpaidCandidates)} · Correction sources: {count(result.witness.correctionSources)} · Recorded batch witnesses: {count(result.witness.recordedBatchWitnesses)}</p>
      {result.witness.incomplete&&<p>Bounded source history is incomplete. Do not infer amounts or a completed payout.</p>}
      {packet&&<p>Prepared {packet.preparedOn} UTC. {packet.confirmation?
        'Independently confirmed '+packet.confirmation.confirmedOn+' UTC; finance follow-up remains required.':
        packet.isCurrent?'Waiting for a different manager to confirm.':'The retained sources changed. Prepare a new packet.'}</p>}
      {!!result.witness.reasons.length&&action&&<>
        <label><input type="checkbox" disabled={busy} checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>
          I reviewed these exact blocker and source facts. This is not proof of an external payout.</label>
        <button type="button" style={buttonStyles.secondary} disabled={busy||!reviewed} onClick={()=>void perform(action)}>
          {action==='confirm'?'Independently confirm blockers':'Seal internal exception packet'}</button>
      </>}
    </section>}
  </details>;
}
