'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Ref={id:string;version:number;reference:string;date:string;detail:string};
type Withdrawal={id:string;originalReceiptId:string;withdrawnAt:string;reasonCode:string};
type Receipt={id:string;reviewedAt:string;note:string;proofReference:string;withdrawal?:Withdrawal;
  projectId:string;inspectionId:string;sourceSha256:string;failureId:string;assignmentId:string;assignmentVersion:number;
  proofId:string;proofVersion:number;failureScope:boolean;proofMatches:boolean;correctionAddressed:boolean};
type CorrectionTarget={id:string;version:number};
type Preview={state:string;sha256:string|null;failure:Ref|null;proof:Ref|null;assignment:({instructions:string}&CorrectionTarget)|null;
  current:Receipt|null;withdrawal?:Withdrawal;history:Receipt[]};
const messages:Record<string,string>={
  no_failure:'No failed authority visit is recorded for this inspection.',
  authority_outcome_recorded:'A later authority pass is recorded. This separate readiness review is no longer current.',
  assignment_required:'A manager must assign this exact failed attempt to a named worker.',
  assignment_inactive:'The named correction worker is no longer an active eligible team member.',
  proof_required:'The assigned worker must submit a dated repair reference for this failed attempt.',
  independent_reviewer_required:'A different Permit manager must review this proof.',
  reviewable:'The named worker submitted proof. Review all three checks before signing.',
};
export function ConstructionInspectionReadiness({tenantId,projectId,inspectionId,canWrite,target,clearTarget}:{
  tenantId:string;projectId:string;inspectionId:string;canWrite:boolean;target?:CorrectionTarget;clearTarget?:()=>void;
}){
  const [opened,setOpened]=useState(false),[loading,setLoading]=useState(false),[working,setWorking]=useState(false);
  const [loaded,setLoaded]=useState<{value:Preview;target?:CorrectionTarget}>(),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [seq,setSeq]=useState(0);
  const pending=useRef<{id:string;key:string}>();
  const withdrawPending=useRef<{id:string;key:string}>();
  const withdrawFlight=useRef<AbortController>();
  const signFlight=useRef<AbortController>();
  const [withdrawError,setWithdrawError]=useState('');
  const busy=useRef(false);
  const panel=useRef<HTMLDetailsElement>(null);
  const heading=useRef<HTMLElement>(null);
  const review=loaded&&loaded.target===target?loaded.value:undefined;
  const stale=!!review&&!!target&&(review.assignment?.id!==target.id||review.assignment?.version!==target.version);
  useEffect(()=>{
    if(target&&panel.current){
      panel.current.open=true;
      setOpened(true);
      heading.current?.focus();
    }
  },[target]);
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspections/'+encodeURIComponent(inspectionId)+'/internal-readiness';
  useEffect(()=>{
    setWithdrawError('');
    setMessage('');
    return ()=>{withdrawFlight.current?.abort();signFlight.current?.abort();};
  },[url,tenantId,target,opened]);
  async function api<T>(options:RequestInit={},suffix=''):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the inspection.');
    const response=await fetch(url+suffix,{...options,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the inspection.');
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The readiness review could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const ctrl=new AbortController();setLoading(true);setError('');setLoaded(undefined);
    void api<Preview>({signal:ctrl.signal}).then(value=>{if(!ctrl.signal.aborted)setLoaded({value,target});})
      .catch(err=>{if(!ctrl.signal.aborted)setError(err instanceof Error?err.message:'Readiness did not load.');})
      .finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
    return ()=>ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[opened,seq,url,tenantId,target]);
  async function sign(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!canWrite||busy.current||stale||!review?.sha256||review.state!=='reviewable'||review.current||review.withdrawal)return;
    const form=new FormData(e.currentTarget),note=String(form.get('note')??'').trim();
    const checks={failureScope:form.has('failureScope'),proofMatches:form.has('proofMatches'),correctionAddressed:form.has('correctionAddressed')};
    if(Object.values(checks).some(value=>!value))return;
    const input={expectedSha256:review.sha256,checks,note};
    const key=JSON.stringify([tenantId,projectId,inspectionId,input]);
    if(pending.current?.key!==key)pending.current={id:crypto.randomUUID(),key};
    const requestId=pending.current.id,ctrl=new AbortController();signFlight.current=ctrl;
    const matches=(r:Receipt|undefined|null)=>!!r&&typeof r.id==='string'&&r.id.length>0&&
      typeof r.reviewedAt==='string'&&Number.isFinite(Date.parse(r.reviewedAt))&&!r.withdrawal&&
      r.projectId===projectId&&r.inspectionId===inspectionId&&r.sourceSha256===input.expectedSha256&&
      !!review.failure&&r.failureId===review.failure.id&&!!review.assignment&&r.assignmentId===review.assignment.id&&
      r.assignmentVersion===review.assignment.version&&!!review.proof&&r.proofId===review.proof.id&&
      r.proofVersion===review.proof.version&&r.proofReference===review.proof.reference&&
      r.note===input.note&&r.failureScope===true&&r.proofMatches===true&&r.correctionAddressed===true;
    busy.current=true;setWorking(true);setError('');setWithdrawError('');setMessage('');setLoaded(undefined);
    let returned:Receipt|undefined;
    try{
      try{
        const response=await api<{receipt:Receipt}>({method:'POST',body:JSON.stringify({...input,requestId}),signal:ctrl.signal});
        returned=response?.receipt;
      }catch{/* A lost response may mean the review was saved. Never replay a write from here. */}
      if(ctrl.signal.aborted)return;
      const fresh=await api<Preview>({signal:ctrl.signal});
      if(ctrl.signal.aborted)return;
      // Without the original exact receipt we cannot attribute a same-source signature to this request.
      setLoaded({value:fresh,target});
      if(!returned||!matches(returned)||fresh.state!=='reviewable'||fresh.sha256!==input.expectedSha256||fresh.withdrawal||
        fresh.failure?.id!==returned.failureId||fresh.assignment?.id!==returned.assignmentId||
        fresh.assignment?.version!==returned.assignmentVersion||fresh.proof?.id!==returned.proofId||
        fresh.proof?.version!==returned.proofVersion||fresh.proof?.reference!==returned.proofReference||
        !matches(fresh.current)||fresh.current?.id!==returned.id||fresh.current.reviewedAt!==returned.reviewedAt)
        throw new Error('Signature was not confirmed as current.');
      pending.current=undefined;
      setMessage('Internal review recorded at '+returned.reviewedAt+'. No authority action was taken.');
    }catch{
      if(!ctrl.signal.aborted)setError('Your readiness signature was not confirmed as current. Review the latest evidence before relying on it.');
    }finally{
      if(signFlight.current===ctrl){signFlight.current=undefined;busy.current=false;setWorking(false);}
    }
  }
  async function withdraw(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!canWrite||busy.current||stale||!review?.current||!review.sha256||review.state!=='reviewable')return;
    const reasonCode=String(new FormData(e.currentTarget).get('reasonCode')??'');
    if(!['site_conditions_changed','wrong_repair_reference','evidence_requires_recheck'].includes(reasonCode))return;
    const id=review.current.id,input={reasonCode,expectedSha256:review.sha256};
    const key=JSON.stringify([tenantId,projectId,inspectionId,id,input]);
    if(withdrawPending.current?.key!==key)withdrawPending.current={id:crypto.randomUUID(),key};
    const ctrl=new AbortController();withdrawFlight.current=ctrl;
    busy.current=true;setWorking(true);setError('');setWithdrawError('');setMessage('');
    try{
      const stored=await api<{withdrawal:Withdrawal}>({method:'POST',body:JSON.stringify({...input,requestId:withdrawPending.current.id}),
        signal:ctrl.signal},'/'+encodeURIComponent(id)+'/withdraw');
      const value=await api<Preview>({signal:ctrl.signal});
      if(ctrl.signal.aborted)return;
      const recorded=value.history.find(row=>row.id===id)?.withdrawal;
      if(value.current?.id===id||!recorded||recorded.id!==stored.withdrawal.id)
        throw new Error('The withdrawal could not be confirmed. Reload readiness before relying on it.');
      setLoaded({value,target});
      withdrawPending.current=undefined;
      setMessage('The exact prior readiness review was withdrawn. No authority action was taken.');
    }catch(err){
      if(!ctrl.signal.aborted){
        setLoaded(undefined);
        setWithdrawError(err instanceof Error?err.message:'Withdrawal could not be confirmed. Reload readiness.');
        setSeq(n=>n+1);
      }
    }finally{
      if(withdrawFlight.current===ctrl){withdrawFlight.current=undefined;busy.current=false;setWorking(false);}
    }
  }
  return <details ref={panel} style={{...cardStyle,padding:space.sm,overflowWrap:'anywhere'}} onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary ref={heading}>Internal reinspection readiness</summary>
    <p>This review does not book a visit, close the correction or record that an authority passed it.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working||loading} onClick={()=>setSeq(n=>n+1)}>Reload readiness</button>
    {loading&&<p>Checking the named correction and submitted proof…</p>}
    {(withdrawError||error)&&<p role="alert">{withdrawError||error}</p>}{message&&<p role="status">{message}</p>}
    {stale&&<>
      <p role="status">This exact correction changed or is no longer current. Nothing was signed.</p>
      {clearTarget&&<button type="button" style={buttonStyles.secondary} disabled={working}
        onClick={clearTarget}>Open the current inspection review instead</button>}
    </>}
    {review&&!stale&&<>
      <p>{review.withdrawal?'Internal readiness withdrawn. Return the submitted reference and review new evidence before relying on readiness.':
        review.current?'An independent manager signed the current internal source.':messages[review.state]}</p>
      {review.failure&&<p><strong>Latest failed visit:</strong> {review.failure.date} · {review.failure.reference} · {review.failure.detail}</p>}
      {review.assignment&&<p><strong>Assigned correction:</strong> {review.assignment.instructions}</p>}
      {review.proof&&<p><strong>Submitted repair reference:</strong> {review.proof.reference} · {review.proof.date} · {review.proof.detail}</p>}
      {canWrite&&!review.current&&!review.withdrawal&&review.state==='reviewable'&&<form key={review.sha256} style={{display:'grid',gap:space.sm}} onSubmit={e=>void sign(e)}>
        <label><input name="failureScope" type="checkbox" required/> I checked the latest failure and the named assignment.</label>
        <label><input name="proofMatches" type="checkbox" required/> The submitted reference matches this inspection and repair.</label>
        <label><input name="correctionAddressed" type="checkbox" required/> The referenced proof addresses the documented correction.</label>
        <label>Supervisor review note <textarea name="note" required minLength={4} maxLength={750}/></label>
        <button style={buttonStyles.primary} disabled={working}>Sign exact internal review</button>
      </form>}
      {canWrite&&review.current&&review.state==='reviewable'&&!review.withdrawal&&<details>
        <summary>Review withdrawal of this signed readiness</summary>
        <form aria-label="Withdraw exact internal readiness" onSubmit={e=>void withdraw(e)} style={{display:'grid',gap:space.sm}}>
          <p>This withdraws the current internal review only. The original receipt and authority outcome remain on record.</p>
          <label>Withdrawal reason <select name="reasonCode" required defaultValue="">
            <option value="" disabled>Choose why the evidence should not be used</option>
            <option value="site_conditions_changed">Site conditions changed</option>
            <option value="wrong_repair_reference">Wrong repair reference</option>
            <option value="evidence_requires_recheck">Evidence requires recheck</option>
          </select></label>
          <button style={buttonStyles.secondary} disabled={working}>Withdraw internal readiness</button>
        </form>
      </details>}
      {review.history.length>0&&<details><summary>Previous readiness reviews ({review.history.length})</summary>
        <ol>{review.history.map(r=><li key={r.id}>{r.reviewedAt} · {r.withdrawal?'Withdrawn · original review retained':r.id===review.current?.id?'Current internal review':'Historical · no longer current'} · {r.proofReference} · {r.note}</li>)}</ol>
      </details>}
    </>}
  </details>;
}
