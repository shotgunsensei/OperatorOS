'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Receipt={id:string;sha256:string;status:'submitted'|'returned'|'ready';appointmentVersion:number;milestoneVersion:number;recordedAt:string};
type Desk={appointmentId:string;appointmentVersion:number;milestoneVersion:number;current:boolean;canOffer:boolean;canReview:boolean;
  offer:(Receipt&{workOn:string;reference:string})|null;review:Receipt|null;history:Receipt[]};
type Draft={requestId:string;expectedVersion:number;expectedMilestoneVersion:number}&({action:'offer';previousReceiptId:string|null;workOn:string;reference:string}|
  {action:'review';offerId:string;offerSha256:string;decision:'ready_for_manager_completion'|'return_for_new_reference'});
type Scope={tenantId:string;path:string;appointmentId:string;appointmentVersion:number;milestoneVersion:number;disabled:boolean};
class HandoffRefused extends Error {}
const invalidReceipt=(row:Receipt|undefined)=>!row||!row.id||!/^[a-f0-9]{64}$/.test(row.sha256);
const formStyle={display:'grid',gap:space.sm,minWidth:0,maxWidth:'36rem'};
const inputStyle={maxWidth:'100%',minHeight:36};

export function ConstructionCrewCompletionHandoff({tenantId,path,appointmentId,appointmentVersion,milestoneVersion,disabled}:Scope){
  const [desk,setDesk]=useState<Desk>(),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [workOnDraft,setWorkOnDraft]=useState(''),[referenceDraft,setReferenceDraft]=useState('');
  const [pending,setPending]=useState(false),[uncertain,setUncertain]=useState<Draft>();
  const channel=useRef<AbortController|null>(null);
  const locked=useRef(false);
  useEffect(()=>{
    const scope=new AbortController();
    channel.current=scope;
    return()=>{scope.abort();channel.current=null;};
  },[]);
  async function request<T>(signal:AbortSignal,body?:Draft){
    if(getActiveTenantId()!==tenantId)throw new Error('Reopen this project in the current organization.');
    const response=await fetch(path,{credentials:'same-origin',cache:'no-store',signal,method:body?'POST':'GET',
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    if(getActiveTenantId()!==tenantId)throw new Error('The organization changed. Reopen the project.');
    const data=await response.json().catch(()=>null);
    if(!response.ok){
      const message=typeof data?.error==='string'?data.error:response.status===409?
        'The handoff must be refreshed.':'Could not confirm this exact handoff.';
      if([400,403,404,409,422].includes(response.status))throw new HandoffRefused(message);
      throw new Error(message);
    }
    if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('The original handoff receipt could not be verified.');
    return data as T;
  }
  async function load(scope:AbortController){
    const result=await request<Desk>(scope.signal);
    if(scope.signal.aborted)return;
    if(result.appointmentId!==appointmentId||result.appointmentVersion!==appointmentVersion||
      result.milestoneVersion!==milestoneVersion||!Array.isArray(result.history)||result.history.length>25||
      result.history.some(invalidReceipt)||(result.offer&&invalidReceipt(result.offer))||(result.review&&invalidReceipt(result.review)))
      throw new Error('This appointment or milestone changed. Refresh the project before reviewing it.');
    setDesk(result);
  }
  async function refresh(){
    if(disabled||locked.current||uncertain||!channel.current)return;
    const scope=channel.current;locked.current=true;
    setDesk(undefined);setPending(true);setNotice('');setError('');
    try{await load(scope);}catch(e){if(!scope.signal.aborted)setError(e instanceof Error?e.message:'The handoff could not be loaded.');}
    finally{locked.current=false;if(!scope.signal.aborted)setPending(false);}
  }
  async function save(original:Draft){
    if(disabled||locked.current||!channel.current)return;
    const scope=channel.current;locked.current=true;
    setPending(true);setError('');setNotice('');setDesk(undefined);
    try{
      const response=await request<{appointmentId:string;requestId:string;receipt?:Receipt}>(scope.signal,original);
      if(scope.signal.aborted)return;
      const receipt=response.receipt;
      const status=original.action==='offer'?'submitted':original.decision==='ready_for_manager_completion'?'ready':'returned';
      if(response.appointmentId!==appointmentId||response.requestId!==original.requestId||
        invalidReceipt(receipt)||receipt?.status!==status||receipt.appointmentVersion!==appointmentVersion||
        receipt.milestoneVersion!==milestoneVersion)throw new Error('The original handoff receipt could not be verified.');
      setUncertain(undefined);
      if(original.action==='offer'){setWorkOnDraft('');setReferenceDraft('');}
      setNotice(status==='ready'?'Internal review recorded. Complete the milestone separately.':
        status==='returned'?'Returned to the assigned worker for a new reference.':'Field work handed off for independent review. The milestone is still in progress.');
      try{await load(scope);}catch{if(!scope.signal.aborted)setError('The recorded receipt was confirmed. Refresh to load the current handoff.');}
    }catch(e){
      if(!scope.signal.aborted){
        setUncertain(e instanceof HandoffRefused?undefined:original);
        setError(e instanceof Error?e.message:'The write could not be confirmed.');
      }
    }finally{locked.current=false;if(!scope.signal.aborted)setPending(false);}
  }
  function submit(action:Draft['action'],e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!desk?.current||uncertain||!channel.current||disabled||pending)return;
    const basis={requestId:crypto.randomUUID(),expectedVersion:appointmentVersion,expectedMilestoneVersion:milestoneVersion};
    const input=new FormData(e.currentTarget);
    if(!input.get('confirmed'))return;
    if(action==='offer'&&desk.canOffer){
      const workOn=String(input.get('date')??''),reference=String(input.get('reference')??'').trim();
      if(!/^\d{4}-\d{2}-\d{2}$/.test(workOn)||!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/.test(reference))return;
      void save({...basis,action,workOn,reference,previousReceiptId:desk.review?.status==='returned'?desk.review.id:null});
    }
    if(action==='review'&&desk.canReview&&desk.offer){
      const decision=input.get('decision');
      if(decision!=='ready_for_manager_completion'&&decision!=='return_for_new_reference')return;
      void save({...basis,action,decision,offerId:desk.offer.id,offerSha256:desk.offer.sha256});
    }
  }
  return <details><summary>Field-work completion handoff</summary>
    <section aria-label="Field-work completion handoff" style={{...cardStyle,...formStyle,padding:space.sm,overflowWrap:'anywhere'}}>
      <p>Send an internal evidence reference for review. This does not complete the milestone, release dependent work, or file anything.</p>
      {!uncertain&&<button type="button" style={buttonStyles.secondary} disabled={disabled||pending} onClick={()=>void refresh()}>
        {desk?'Refresh this handoff':'Load this handoff'}</button>}
      {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
      {uncertain&&<div style={formStyle}><p>Retry only the original handoff to check whether it was recorded.</p>
        <button type="button" style={buttonStyles.secondary} disabled={disabled||pending} onClick={()=>void save(uncertain)}>Retry original handoff</button>
      </div>}
      {desk&&!desk.current&&<p>No current handoff is available for this appointment.</p>}
      {desk?.offer&&<p>Reviewed source: {desk.offer.reference} · work date {desk.offer.workOn} (UTC)</p>}
      {desk?.review?.status==='returned'&&<p>A different evidence reference is needed.</p>}
      {desk?.review?.status==='ready'&&<p>Ready for a manager to complete the milestone separately.</p>}
      {desk?.canOffer&&!uncertain&&<form aria-label="Hand off completed work" style={formStyle} onSubmit={e=>submit('offer',e)}>
        <label>Actual work date (UTC) <input style={inputStyle} name="date" type="date" value={workOnDraft} onChange={e=>setWorkOnDraft(e.target.value)} max={new Date().toISOString().slice(0,10)} required/></label>
        <label>Internal evidence reference <input style={inputStyle} name="reference" value={referenceDraft} onChange={e=>setReferenceDraft(e.target.value)} minLength={3} maxLength={80} required/></label>
        <label><input type="checkbox" name="confirmed" required/> I performed this work and checked its reference.</label>
        <button type="submit" style={buttonStyles.secondary} disabled={disabled||pending}>Send for internal review</button>
      </form>}
      {desk?.canReview&&desk.offer&&!uncertain&&<form aria-label="Review completed field work" style={formStyle} onSubmit={e=>submit('review',e)}>
        <label>Internal disposition <select style={inputStyle} name="decision" defaultValue="" required>
          <option value="" disabled>Select a decision</option><option value="ready_for_manager_completion">Ready for manager completion</option>
          <option value="return_for_new_reference">Return for a new reference</option>
        </select></label>
        <label><input type="checkbox" name="confirmed" required/> I independently reviewed this exact reference.</label>
        <button type="submit" style={buttonStyles.secondary} disabled={disabled||pending}>Record internal review</button>
      </form>}
    </section>
  </details>;
}
