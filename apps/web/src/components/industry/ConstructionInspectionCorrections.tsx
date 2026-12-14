'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {findConfirmedCorrectionSubmission} from './construction-correction-confirmation';
import {ConstructionCorrectionLocalFileCheck} from './ConstructionCorrectionLocalFileCheck';

type Fields=Record<string,string|number|boolean|null>;
type Source={id:string;title:string;data:Fields;version?:number};
type Correction={id:string;status:'assigned'|'submitted'|'verified';version:number;data:Fields;canSubmit?:boolean;returns?:{id:string;evidenceId:string;evidenceVersion:number;reason:string;returnedAt:string}[]};
type Member={id:string;name:string};
class ReplyError extends Error{constructor(readonly status:number,message:string){super(message);}}
const formStyle={display:'grid',gap:space.sm,maxWidth:'36rem'};
const gray=(e:unknown)=>e instanceof Error?e.message:'The correction request could not be confirmed.';
function endpoint(tenantId:string,projectId:string) {
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspection-corrections';
  return async <T,>(path='',init:RequestInit={}):Promise<T>=>{
    const check=()=>{if(getActiveTenantId()!==tenantId)throw new ReplyError(409,'Your organization changed. Reopen this job.');};
    check();
    const r=await fetch(base+path,{...init,credentials:'include',cache:'no-store',
      headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
    const data=await r.json().catch(()=>null);
    check();
    if(!r.ok)throw new ReplyError(r.status,typeof data?.error==='string'?data.error:'Correction records could not be loaded.');
    if(!data||typeof data!=='object')throw new Error('The correction response is unavailable.');
    return data as T;
  };
}
const statusLabels={assigned:'Assigned',submitted:'Proof submitted',verified:'Verified'};
const field=(f:FormData,key:string)=>String(f.get(key)??'');

export function ConstructionInspectionCorrections({tenantId,projectId,canManage,canWrite,attempts,evidence,focusId,openEvidence,openReadiness,openRecordedVisit}:{
  tenantId:string;projectId:string;canManage:boolean;canWrite:boolean;attempts:Source[];evidence:Source[];focusId?:string;openEvidence?:(inspectionId:string)=>void;
  openRecordedVisit?:(inspectionId:string,attemptId:string,version:number)=>void;
  openReadiness?:(inspectionId:string,correction:{id:string;version:number})=>void;
}){
  const [corrections,setCorrections]=useState<Correction[]>();
  const [team,setTeam]=useState<Member[]>();
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [working,setWorking]=useState(false);
  const request=useRef<AbortController>();
  const inFlight=useRef(false);
  const returnTicket=useRef<{key:string;id:string}>();
  const visitContext=useRef({canManage,attempts,openRecordedVisit});
  visitContext.current={canManage,attempts,openRecordedVisit};
  const api=endpoint(tenantId,projectId);

  useEffect(()=>{
    const ctrl=new AbortController();
    request.current=ctrl;setCorrections(undefined);setTeam(undefined);setError('');setNotice('');setWorking(false);inFlight.current=false;returnTicket.current=undefined;
    const get=endpoint(tenantId,projectId);
    void get<{records:Correction[]}>('',{signal:ctrl.signal}).then(v=>{
      if(!ctrl.signal.aborted)setCorrections(v.records);
    },e=>{if(!ctrl.signal.aborted)setError(gray(e));});
    if(canManage&&canWrite)void get<{team:Member[]}>('/team',{signal:ctrl.signal}).then(v=>{
      if(!ctrl.signal.aborted)setTeam(v.team);
    },e=>{if(!ctrl.signal.aborted)setError(gray(e));});
    return ()=>ctrl.abort();
  },[tenantId,projectId,canManage,canWrite]);

  useEffect(()=>{
    if(focusId&&corrections?.some(item=>item.id===focusId))document.getElementById('construction-record-'+focusId)?.focus();
  },[focusId,corrections]);

  async function change(event:FormEvent<HTMLFormElement>,url:string,method:'POST'|'PATCH',
    payload:(f:FormData)=>Record<string,string|number>,message:string,expectedAssignee?:Fields[string]){
    event.preventDefault();
    if(inFlight.current||!request.current)return;
    const form=event.currentTarget,fields=new FormData(form),{signal}=request.current;
    inFlight.current=true;setWorking(true);setError('');setNotice('');
    let command:Record<string,string|number>|undefined;
    try{
      command=payload(fields);
      await api(url,{signal,method,body:JSON.stringify(command)});
      returnTicket.current=undefined;
      const current=await api<{records:Correction[]}>('',{signal});
      if(!signal.aborted){setCorrections(current.records);setNotice(message);form.reset();}
    }catch(e){
      if(!signal.aborted){
        const denied=e instanceof ReplyError&&(e.status===403||e.status===404);
        const uncertain=command?.action==='submit'&&(!(e instanceof ReplyError)||e.status>=500);
        setError(uncertain?'Could not confirm your submission. Checking the current assignment…':gray(e));
        if(denied){setCorrections(undefined);setTeam(undefined);}
        try{
          const v=await api<{records:Correction[]}>('',{signal});
          if(signal.aborted)return;
          setCorrections(v.records);
          const confirmed=uncertain&&command&&findConfirmedCorrectionSubmission(v.records,
            {id:url.slice(1),version:command.expectedVersion,evidenceId:command.evidenceId,assigneeId:expectedAssignee},projectId);
          if(confirmed){
            setError('');setNotice('Proof recorded for manager review. Confirmed from the saved assignment.');
            form.reset();
            document.getElementById('construction-record-'+confirmed.id)?.focus();
          }else if(uncertain){
            setError('Could not confirm your submission. Review the current assignment before submitting again.');
          }
        }catch{
          if(!signal.aborted&&uncertain)setError('Could not confirm your submission. Reopen this job before submitting again.');
        }
      }
    }finally{
      if(!signal.aborted){inFlight.current=false;setWorking(false);}
    }
  }
  async function reviewRecordedVisit(item:Correction,inspectionId:string,attempt:Source) {
    if(inFlight.current||!request.current||attempt.version===undefined||!canManage)return;
    const {signal}=request.current;
    inFlight.current=true;setWorking(true);setError('');
    try{
      const current=await api<{records:Correction[];capabilities?:{manager:boolean}}>('',{signal});
      if(signal.aborted)return;
      setCorrections(current.records);
      if(current.capabilities?.manager!==true){
        setTeam(undefined);
        throw Error('Manager access could not be confirmed for the recorded visit. Refresh this job.');
      }
      const matches=current.records.filter(row=>row.id===item.id);
      const latest=matches[0],context=visitContext.current;
      const linked=context.attempts.filter(row=>row.id===attempt.id&&row.version===attempt.version&&
        row.data.inspectionId===inspectionId&&row.data.outcome==='passed'&&row.data.reference===attempt.data.reference&&!!row.data.reference);
      if(!context.canManage||matches.length!==1||latest.status!=='verified'||latest.version!==item.version||
        latest.data.projectId!==projectId||latest.data.failureId!==item.data.failureId||latest.data.reinspectionId!==attempt.id||
        latest.data.evidenceId!==item.data.evidenceId||linked.length!==1)
        throw Error('The exact verified correction or visit changed. Refresh this job before opening it.');
      context.openRecordedVisit?.(inspectionId,attempt.id,attempt.version);
    }catch(e){
      if(!signal.aborted)setError(gray(e));
    }finally{
      if(!signal.aborted){inFlight.current=false;setWorking(false);}
    }
  }
  function returnProof(f:FormData,c:Correction,id:string,version:number){
    const data={action:'return',expectedVersion:c.version,expectedEvidenceId:id,expectedEvidenceVersion:version,reason:field(f,'returnReason')};
    const key=JSON.stringify([c.id,data]);if(returnTicket.current?.key!==key)returnTicket.current={key,id:crypto.randomUUID()};
    return {...data,requestId:returnTicket.current.id};
  }
  if(!canManage&&corrections?.length===0&&!error)return null;
  const assigned=new Set(corrections?.map(item=>item.data.failureId));
  const unresolved=attempts.filter(a=>a.data.outcome==='corrections_required'&&!assigned.has(a.id));
  return <section aria-label="Assigned inspection corrections" style={formStyle}>
    <h4>Assigned inspection corrections</h4>
    <small>Internal work log only. Record the actual authority result in the inspection history; this does not book or submit an inspection.</small>
    {error&&<p role="alert">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {!corrections&&!error&&<p>Loading correction assignments…</p>}
    {corrections?.length===0&&<p>No active or verified assignments for this job yet.</p>}
    {canManage&&canWrite&&!!corrections&&!!team?.length&&!!unresolved.length&&
      <form style={formStyle} onSubmit={e=>void change(e,'','POST',f=>({action:'assign',failureId:field(f,'failure'),
        assigneeId:field(f,'assignee'),instructions:field(f,'instructions')}),'Correction assigned.')}>
        <label>Failed inspection visit <select name="failure" defaultValue="" required><option value="" disabled>Select a visit</option>
          {unresolved.map(a=><option key={a.id} value={a.id}>{String(a.data.occurred)} · {a.title}</option>)}</select></label>
        <label>Accountable team member <select name="assignee" defaultValue="" required><option value="" disabled>Select a person</option>
          {team.map(user=><option key={user.id} value={user.id}>{user.name}</option>)}</select></label>
        <label>Repair instructions <textarea name="instructions" required maxLength={750}/></label>
        <button type="submit" disabled={working} style={buttonStyles.secondary}>Assign correction</button>
      </form>}
    {corrections?.map(item=>{
      const fail=attempts.find(a=>a.id===item.data.failureId);
      const matches=(a:Source)=>!!fail&&a.data.inspectionId===fail.data.inspectionId;
      const proof=evidence.find(e=>e.id===item.data.evidenceId);
      const proofChoices=evidence.filter(e=>e.id!==item.data.returnedEvidenceId&&matches(e)&&e.data.reference&&e.data.category!=='field_note'&&
        String(e.data.observed)>=String(fail?.data.occurred));
      const passes=attempts.filter(a=>matches(a)&&a.data.outcome==='passed'&&a.data.reference&&
        !!proof&&String(a.data.occurred)>=String(proof.data.observed));
      const recorded=passes.find(a=>a.id===item.data.reinspectionId&&Number.isSafeInteger(a.version));
      const managerTeamMember=team?.find(m=>m.id===item.data.assigneeId);
      return <article key={item.id} id={'construction-record-'+item.id} tabIndex={-1} style={{...formStyle,paddingBlock:space.sm,borderTop:'1px solid currentColor'}}>
        <strong>{fail?.title??'Inspection correction'} · {statusLabels[item.status]}</strong>
        {canManage&&managerTeamMember&&<small>Assigned to {managerTeamMember.name}</small>}
        <small>Due {String(item.data.due)}</small>
        <p>{String(item.data.instructions)}</p>
        {proof&&<small>Submitted reference: {proof.title} · {String(proof.data.reference)}</small>}
        {!!item.returns?.length&&<details><summary>Returned proof history</summary><ol>{item.returns.map(r=><li key={r.id}>
          {evidence.find(e=>e.id===r.evidenceId)?.title??'Earlier repair proof'} · v{r.evidenceVersion} · {r.reason}
        </li>)}</ol></details>}
        {item.status==='assigned'&&item.data.lastReturnId&&<p>Record a new evidence reference for this assignment. The returned proof is preserved in history.</p>}
        {canManage&&item.status==='submitted'&&typeof fail?.data.inspectionId==='string'&&openReadiness&&
          <button type="button" disabled={working} style={buttonStyles.secondary}
            onClick={()=>openReadiness(String(fail.data.inspectionId),{id:item.id,version:item.version})}>Review this repair for reinspection</button>}
        {canWrite&&canManage&&item.status==='submitted'&&proof&&proof.version!==undefined&&<details><summary>Return submitted proof for correction</summary>
          <form style={formStyle} onSubmit={e=>void change(e,'/'+item.id,'PATCH',f=>returnProof(f,item,proof.id,proof.version!),
            'Proof returned to the assigned worker. No authority record or deadline changed.')}>
            <label>Reason for returning this proof <textarea name="returnReason" required minLength={6} maxLength={400}/></label>
            <button type="submit" disabled={working} style={buttonStyles.secondary}>Return exact proof</button>
          </form></details>}
        {item.status==='verified'&&<small>Verified {new Date(String(item.data.verifiedAt)).toLocaleDateString()} · {attempts.find(a=>a.id===item.data.reinspectionId)?.title??'Recorded reinspection'}</small>}
        {canManage&&item.status==='verified'&&recorded&&typeof fail?.data.inspectionId==='string'&&openRecordedVisit&&
          <button type="button" disabled={working} style={buttonStyles.secondary}
            onClick={()=>void reviewRecordedVisit(item,String(fail.data.inspectionId),recorded)}>Open recorded passing visit</button>}
        {canWrite&&item.canSubmit&&typeof fail?.data.inspectionId==='string'&&openEvidence&&
          <button type="button" disabled={working} style={buttonStyles.secondary}
            onClick={()=>openEvidence(String(fail.data.inspectionId))}>Open this inspection’s evidence register</button>}
        {canWrite&&item.canSubmit&&<ConstructionCorrectionLocalFileCheck key={tenantId+':'+projectId+':'+item.id+':'+item.version} tenantId={tenantId}/>}
        {canWrite&&item.canSubmit&&(proofChoices.length?<form style={formStyle}
          onSubmit={e=>void change(e,'/'+item.id,'PATCH',f=>({action:'submit',expectedVersion:item.version,evidenceId:field(f,'proof')}),'Proof recorded for manager review.',item.data.assigneeId)}>
          <label>Your recorded repair reference <select name="proof" defaultValue="" required><option value="" disabled>Select your evidence</option>
            {proofChoices.map(e=><option key={e.id} value={e.id}>{e.title} · {String(e.data.reference)}</option>)}</select></label>
          <button type="submit" disabled={working} style={buttonStyles.secondary}>Submit repair proof</button>
        </form>:<p>First add a dated correction, photo, or report reference to this inspection’s evidence register.</p>)}
        {canWrite&&canManage&&item.status==='submitted'&&(passes.length?<form style={formStyle}
          onSubmit={e=>void change(e,'/'+item.id,'PATCH',f=>({action:'verify',expectedVersion:item.version,reinspectionId:field(f,'pass')}),'Correction verified against the recorded reinspection.')}>
          <label>Passing reinspection <select name="pass" defaultValue="" required><option value="" disabled>Select a recorded pass</option>
            {passes.map(a=><option key={a.id} value={a.id}>{a.title} · {String(a.data.reference)}</option>)}</select></label>
          <button type="submit" disabled={working} style={buttonStyles.secondary}>Verify repair &amp; reinspection</button>
          <small>A manager other than the assigned worker must verify.</small>
        </form>:<p>Record a passing reinspection with an authority reference after the repair proof before verifying.</p>)}
      </article>;
    })}
  </section>;
}
