'use client';
import {useEffect,useImperativeHandle,useRef,useState,type FormEvent,type Ref} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';

const pane={...cardStyle,display:'grid',padding:space.sm,gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const captions={not_latest_statement:'This is not the latest close for this consignor.',corrections_present:'Recorded corrections require finance reconciliation.',
  history_limit:'Too many original unpaid sources to verify within the bounded history review.',
  above_worksheet_limit:'More than 24 original sold records exceed the standard worksheet.',
  non_positive_close:'The closed statement has no positive eligible payable.',no_unpaid_originals:'No original unpaid item lines were found for this cutoff.',
  unpaid_history_mismatch:'Exact current unpaid line evidence is incomplete or does not match the closed statement.'};
type Packet={id:string;preparedOn:string;fingerprint:string;isCurrent:boolean;canConfirm:boolean;
  confirmation:{id:string;confirmedOn:string}|null};
type Review={witness:{statementId:string;statementVersion:number;month:string;periodThrough:string;fingerprint:string;
  reasons:Array<keyof typeof captions>;incomplete:boolean;retainedUnpaidCandidates:number;
  correctionSources:number;recordedBatchWitnesses:number};packet:Packet|null};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const key=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=128;
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const date=(v:unknown):v is string=>{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const parsed=new Date(v+'T00:00:00Z');
  return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===v;
};
const bounded=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=501;
function validatePacket(value:unknown,fingerprint:string):Packet|null{
  if(!object(value)||!key(value.id)||!date(value.preparedOn)||!digest(value.fingerprint)||
    typeof value.isCurrent!=='boolean'||value.isCurrent!==(value.fingerprint===fingerprint)||
    typeof value.canConfirm!=='boolean')return null;
  let confirmation:Packet['confirmation']=null;
  if(value.confirmation!==null){
    if(!object(value.confirmation)||!key(value.confirmation.id)||value.confirmation.id===value.id||
      !date(value.confirmation.confirmedOn)||value.confirmation.confirmedOn<value.preparedOn)return null;
    confirmation={id:value.confirmation.id,confirmedOn:value.confirmation.confirmedOn};
  }
  if(value.canConfirm&&(!value.isCurrent||confirmation))return null;
  return {id:value.id,preparedOn:value.preparedOn,fingerprint:value.fingerprint,isCurrent:value.isCurrent,
    canConfirm:value.canConfirm,confirmation};
}
function sameStatement(w:Review['witness'],statement:IndustryRecord){
  return w.statementId===statement.id&&w.statementVersion===statement.version&&
    w.month===statement.data.month&&w.periodThrough===statement.data.periodThrough;
}
function validateReview(value:unknown,statement:IndustryRecord):Review|null{
  if(!object(value)||!object(value.witness))return null;
  const w=value.witness;
  if(!key(w.statementId)||typeof w.statementVersion!=='number'||!Number.isSafeInteger(w.statementVersion)||
    typeof w.month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(w.month)||!date(w.periodThrough)||
    w.periodThrough.slice(0,7)!==w.month||!digest(w.fingerprint)||!Array.isArray(w.reasons)||
    w.reasons.some(reason=>typeof reason!=='string'||!Object.hasOwn(captions,reason))||
    new Set(w.reasons).size!==w.reasons.length||!bounded(w.retainedUnpaidCandidates)||
    !bounded(w.correctionSources)||!bounded(w.recordedBatchWitnesses)||
    w.incomplete!==[w.retainedUnpaidCandidates,w.correctionSources,w.recordedBatchWitnesses].some(n=>n>500))return null;
  const witness:Review['witness']={statementId:w.statementId,statementVersion:w.statementVersion,month:w.month,
    periodThrough:w.periodThrough,fingerprint:w.fingerprint,reasons:w.reasons,incomplete:w.incomplete,
    retainedUnpaidCandidates:w.retainedUnpaidCandidates,correctionSources:w.correctionSources,
    recordedBatchWitnesses:w.recordedBatchWitnesses};
  if(!sameStatement(witness,statement))return null;
  const packet=validatePacket(value.packet,w.fingerprint);
  if(value.packet!==null&&!packet)return null;
  return {witness,packet};
}
export type PayoutExceptionSource={statementId:string;version:number;sourceDigest:string;periodThrough:string;consignorId:string};
export type PayoutExceptionHandoff={open:(source:PayoutExceptionSource)=>boolean};
export default function ConsignmentPayoutException({tenantId,statements,handoffRef}:{tenantId:string;statements:IndustryRecord[];handoffRef?:Ref<PayoutExceptionHandoff>}){
  const [selected,setSelected]=useState(''),[retained,setResult]=useState<Review|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false);
  const guard=useRef<AbortController|null>(null),details=useRef<HTMLDetailsElement>(null),select=useRef<HTMLSelectElement>(null);
  useEffect(()=>()=>guard.current?.abort(),[]);
  const statement=statements.find(row=>row.id===selected&&row.tenantId===tenantId&&row.kind==='period_statement'&&row.status==='closed');
  useImperativeHandle(handoffRef,()=>({open:(source)=>{
    if(getActiveTenantId()!==tenantId||busy||guard.current||reviewed||retained&&selected!==source.statementId)return false;
    const current=statements.filter(r=>r.tenantId===tenantId&&r.kind==='period_statement'&&r.status==='closed'&&r.id===source.statementId&&r.version===source.version&&r.data.sourceDigest===source.sourceDigest&&r.data.periodThrough===source.periodThrough&&r.data.consignorId===source.consignorId);
    if(current.length!==1)return false;setSelected(source.statementId);setResult(null);setReviewed(false);setError('');setNotice('');if(details.current){details.current.open=true;details.current.scrollIntoView({block:'nearest'});select.current?.focus();}return true;
  }}));
  const result=retained&&statement&&sameStatement(retained.witness,statement)?retained:null;
  async function perform(action?:'prepare'|'confirm'){
    if(!statement||guard.current||action&&(!reviewed||!result||!result.witness.reasons.length||
      (action==='confirm'?!result.packet?.canConfirm:result.packet?.isCurrent)))return;
    const ctl=new AbortController();guard.current=ctl;setBusy(true);setError('');setNotice('');
    const path='/api/modules/consignment/industry-operations/payout-exceptions/'+encodeURIComponent(statement.id);
    const policy={credentials:'same-origin' as const,cache:'no-store' as const,redirect:'error' as const,signal:ctl.signal,
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}};
    const checkTenant=()=>{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before reviewing an exception.');
    };
    let posted=false;
    try{
      checkTenant();
      let accepted:Packet|null=null;
      if(action&&result){
        const updated=await fetch(path,{...policy,method:'POST',body:JSON.stringify({action,statementVersion:statement.version,
          fingerprint:result.witness.fingerprint,packetId:action==='confirm'?result.packet?.id:null,reviewed:true})})
          .catch(()=>null);
        if(ctl.signal.aborted)return;
        if(updated&&[400,401,403,404,409,413,422,429].includes(updated.status)){
          throw new Error('The change was not accepted. Check the exact worksheet blockers again.');
        }
        posted=true;
        if(updated?.ok){
          accepted=validatePacket(await updated.json().catch(()=>null),result.witness.fingerprint);
          if(!accepted?.isCurrent||(action==='confirm'&&(accepted.id!==result.packet?.id||!accepted.confirmation))){
            accepted=null;
          }
        }
      }
      checkTenant();
      const current=await fetch(path+'?version='+statement.version,policy);
      const data=validateReview(await current.json().catch(()=>null),statement);
      checkTenant();
      if(!current.ok||!data)throw new Error('Could not verify this exact closed statement. Check it again.');
      if(action&&result){
        const packet=data.packet;
        const exact=packet?.isCurrent&&data.witness.fingerprint===result.witness.fingerprint&&
          (action==='prepare'?packet.id!==result.packet?.id:packet.id===result.packet?.id&&!!packet.confirmation)&&
          (!accepted||(packet.id===accepted.id&&(action==='prepare'||packet.confirmation?.id===accepted.confirmation?.id)));
        if(!exact)throw new Error('Could not verify the exact packet outcome. Reopen the current worksheet before deciding whether to act again.');
        if(!accepted)setNotice('The response was unclear. A fresh read verified the retained packet state, not who submitted it. No action was retried.');
      }
      if(!ctl.signal.aborted){setResult(data);setReviewed(false);}
    }catch(err){
      if(!ctl.signal.aborted){
        setResult(null);setReviewed(false);
        setError(posted?'Could not verify the exact packet outcome. Reopen the current worksheet before deciding whether to act again.':
          err instanceof Error?err.message:'Could not inspect the original statement.');
      }
    }finally{if(guard.current===ctl){guard.current=null;if(!ctl.signal.aborted)setBusy(false);}}
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();void perform();}
  const packet=result?.packet,action=packet?.isCurrent?(packet.canConfirm?'confirm':null):'prepare';
  const count=(n:number)=>n>500?'More than 500':String(n);
  return <details ref={details} style={pane}>
    <summary>Review a blocked payout worksheet</summary>
    <p>Document why one exact closed statement cannot use the standard worksheet. This creates an internal finance follow-up only; it cannot mark items paid or verify a bank transaction.</p>
    <form style={pane} aria-label="Open payout worksheet exception" onSubmit={submit}>
      <label>Closed statement for exception <select ref={select} required value={selected} disabled={busy} style={{maxWidth:'100%'}}
        onChange={e=>{setSelected(e.target.value);setResult(null);setReviewed(false);setError('');setNotice('');}}>
        <option value="">Choose a closed statement</option>
        {statements.map(item=><option key={item.id} value={item.id}>{String(item.data.month)} · {String(item.data.consignorTitle??'Consignor')}</option>)}
      </select></label>
      <button style={buttonStyles.primary} disabled={!selected||busy}>Check exact worksheet blockers</button>
    </form>
    {busy&&<p role="status">Checking retained sources.</p>}{error&&<p role="alert">{error}</p>}{notice&&result&&<p role="status">{notice}</p>}
    {result&&<section aria-label="Worksheet exception packet" style={pane}>
      {result.witness.reasons.length?<ul>{result.witness.reasons.map(reason=><li key={reason}>{captions[reason]}</li>)}</ul>:
        <p>No supported worksheet blocker found. Use the existing worksheet; no exception can be prepared.</p>}
      <p>Retained original unpaid candidates: {count(result.witness.retainedUnpaidCandidates)} · Correction sources: {count(result.witness.correctionSources)} · Recorded batch witnesses: {count(result.witness.recordedBatchWitnesses)}</p>
      {result.witness.incomplete&&<p>Bounded source history is incomplete. Do not infer amounts or a completed payout.</p>}
      {packet&&<p>Prepared {packet.preparedOn} UTC. {!packet.isCurrent?'The retained sources changed. Prepare a new packet.':packet.confirmation?
        'Independently confirmed '+packet.confirmation.confirmedOn+' UTC; finance follow-up remains required.':
        'Waiting for a different manager to confirm.'}</p>}
      {!!result.witness.reasons.length&&action&&<>
        <label><input type="checkbox" disabled={busy} checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>
          I reviewed these exact blocker and source facts. This is not proof of an external payout.</label>
        <button type="button" style={buttonStyles.secondary} disabled={busy||!reviewed} onClick={()=>void perform(action)}>
          {action==='confirm'?'Independently confirm blockers':'Seal internal exception packet'}</button>
      </>}
    </section>}
  </details>;
}
