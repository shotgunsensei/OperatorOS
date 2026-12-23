'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {classifyCorrectionReadback,findConfirmedCorrectionSubmission,type PendingCorrectionSubmission} from './construction-correction-confirmation';
import {ConstructionCorrectionLocalFileCheck} from './ConstructionCorrectionLocalFileCheck';
import {ConstructionPrivateCorrectionDownload,ConstructionPrivateCorrectionUpload,type PrivateFileChoice} from './ConstructionPrivateCorrectionProof';
import {readPrivateFilePin,type PrivateFileSelection} from './construction-correction-private-file';

type Fields=Record<string,string|number|boolean|null>;
type Source={id:string;title:string;data:Fields;version?:number};
type Correction={id:string;status:'assigned'|'submitted'|'verified';version:number;data:Fields;canSubmit?:boolean;returns?:{id:string;evidenceId:string;evidenceVersion:number;reason:string;returnedAt:string}[]};
type Member={id:string;name:string};
class ReplyError extends Error{constructor(readonly status:number,message:string){super(message);}}
const formStyle={display:'grid',gap:space.sm,maxWidth:'36rem'};
const gray=(e:unknown)=>e instanceof Error?e.message:'The correction request could not be confirmed.';
const accessLost=(e:unknown)=>e instanceof ReplyError&&[401,403,404].includes(e.status);
const savedNotice='Proof recorded for manager review. Confirmed from the saved assignment.';
const knownSavedNotice='Saved. Refresh unavailable; check the saved assignment before further changes.';
const uncertainNotice='Could not confirm your submission. Check the current assignment before submitting again.';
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

function proofBasis(record:Source) {
  return JSON.stringify([record.id,record.version,record.title,record.data.inspectionId,
    record.data.category,record.data.observed,record.data.reference]);
}
const searchText=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
function RepairReferencePicker({choices,busy,onSubmit}:{
  choices:Source[];busy:boolean;onSubmit:(event:FormEvent<HTMLFormElement>)=>void;
}){
  const [query,setQuery]=useState('');
  const [picked,setPicked]=useState<{id:string;basis:string}>();
  const search=useRef<HTMLInputElement>(null);
  const counts=new Map<string,number>();
  for(const proof of choices)counts.set(proof.id,(counts.get(proof.id)??0)+1);
  const unique=choices.filter(proof=>counts.get(proof.id)===1);
  const selected=unique.find(proof=>proof.id===picked?.id&&proofBasis(proof)===picked.basis);
  const words=searchText(query).trim().split(/\s+/).filter(Boolean);
  const matched=unique.filter(proof=>{
    const haystack=searchText([proof.title,proof.data.reference,proof.data.observed].join(' '));
    return words.every(word=>haystack.includes(word));
  });
  const options=selected&&!matched.some(proof=>proof.id===selected.id)?[selected,...matched]:matched;
  return <form style={{...formStyle,minWidth:0}} onSubmit={event=>{
    if(!selected||busy||field(new FormData(event.currentTarget),'proof')!==selected.id){event.preventDefault();return;}
    onSubmit(event);
  }}>
    {unique.length>1&&<div style={{display:'flex',alignItems:'end',flexWrap:'wrap',gap:space.sm}}>
      <label style={{display:'grid',gap:4,flex:'1 1 12rem',minWidth:0}}>Filter repair references
        <input type="search" ref={search} value={query} onChange={event=>setQuery(event.target.value)} disabled={busy}
          placeholder="Title, reference, or date" autoComplete="off" maxLength={100} style={{minHeight:44,minWidth:0}}/>
      </label>
      {query&&<button type="button" onClick={()=>{setQuery('');search.current?.focus();}} disabled={busy}
        style={{...buttonStyles.secondary,minHeight:44}}>Clear repair filter</button>}
    </div>}
    {words.length>0&&matched.length===0&&<small>No other eligible references match.</small>}
    {picked&&!selected&&<small>The selected reference changed. Choose the current reference before submitting.</small>}
    {counts.size<choices.length&&<small>Duplicate repair references are unavailable for selection.</small>}
    <label style={{display:'grid',gap:4,minWidth:0}}>Your recorded repair reference
      <select name="proof" value={selected?.id??''} required disabled={busy||!unique.length}
        style={{minHeight:44,minWidth:0,maxWidth:'100%'}} onChange={event=>{
          const chosen=unique.find(proof=>proof.id===event.target.value);
          setPicked(chosen?{id:chosen.id,basis:proofBasis(chosen)}:undefined);
        }}>
        <option value="" disabled>Select your evidence</option>
        {options.map(proof=><option key={proof.id} value={proof.id}>{proof.title} · {String(proof.data.reference)}</option>)}
      </select>
    </label>
    {selected&&<section aria-label="Selected repair reference" style={{display:'grid',gap:4,padding:space.sm,
      border:'1px solid currentColor',borderRadius:8,overflowWrap:'anywhere'}}>
      <small>Ready for your review</small>
      <strong>{selected.title}</strong>
      <span>{String(selected.data.reference)} · Observed {String(selected.data.observed)}</span>
    </section>}
    <button type="submit" disabled={busy||!selected} style={{...buttonStyles.secondary,minHeight:44}}>Submit repair proof</button>
  </form>;
}

export function ConstructionInspectionCorrections({tenantId,projectId,canManage,canWrite,attempts,evidence,focusId,openEvidence,openReadiness,openRecordedVisit}:{
  tenantId:string;projectId:string;canManage:boolean;canWrite:boolean;attempts:Source[];evidence:Source[];focusId?:string;openEvidence?:(inspectionId:string)=>void;
  openRecordedVisit?:(inspectionId:string,attemptId:string,version:number)=>void;
  openReadiness?:(inspectionId:string,correction:{id:string;version:number})=>void;
}){
  const [corrections,setCorrections]=useState<Correction[]>();
  const [team,setTeam]=useState<Member[]>();
  const [privateFilePilot,setPrivateFilePilot]=useState(false);
  const [privateChoices,setPrivateChoices]=useState<Record<string,PrivateFileChoice>>({});
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [working,setWorking]=useState(false);
  const [loadAttempt,setLoadAttempt]=useState(0);
  const [mayReload,setMayReload]=useState(false);
  const request=useRef<AbortController>();
  const [unverifiedPass,setUnverifiedPass]=useState<string>();
  const [pending,setPending]=useState<PendingCorrectionSubmission>();
  const references=useRef({attempts,evidence});
  references.current={attempts,evidence};
  const inFlight=useRef(false);
  const managerTicket=useRef<{key:string;id:string}>();
  const visitContext=useRef({canManage,attempts,openRecordedVisit});
  visitContext.current={canManage,attempts,openRecordedVisit};
  const api=endpoint(tenantId,projectId);

  useEffect(()=>{
    const ctrl=new AbortController();
    request.current=ctrl;setPrivateFilePilot(false);setPrivateChoices({});setMayReload(false);setCorrections(undefined);setTeam(undefined);setError('');setNotice('');setPending(undefined);setUnverifiedPass(undefined);setWorking(false);inFlight.current=false;managerTicket.current=undefined;
    const get=endpoint(tenantId,projectId);
    void get<{records:Correction[];capabilities?:{privateFiles?:boolean}}>('',{signal:ctrl.signal}).then(v=>{
      if(!ctrl.signal.aborted){setCorrections(v.records);setPrivateFilePilot(v.capabilities?.privateFiles===true);}
    },e=>{
      if(ctrl.signal.aborted)return;
      if(getActiveTenantId()===tenantId&&(!(e instanceof ReplyError)||e.status>=500)){
        setMayReload(true);
        setError('Could not load the assigned corrections. Reconnect and reload to find the current assignment.');
      }else setError(gray(e));
    });
    if(canManage&&canWrite)void get<{team:Member[]}>('/team',{signal:ctrl.signal}).then(v=>{
      if(!ctrl.signal.aborted)setTeam(v.team);
    },e=>{if(!ctrl.signal.aborted)setError(gray(e));});
    return ()=>ctrl.abort();
  },[tenantId,projectId,canManage,canWrite,loadAttempt]);

  useEffect(()=>{
    if(focusId&&corrections?.some(item=>item.id===focusId))document.getElementById('construction-record-'+focusId)?.focus();
  },[focusId,corrections]);

  function clearDenied(){
    setCorrections(undefined);setTeam(undefined);setPrivateFilePilot(false);setPrivateChoices({});setPending(undefined);setUnverifiedPass(undefined);setNotice('');
  }
  function reflectReadback(records:Correction[],ticket:PendingCorrectionSubmission,explicit:boolean,form?:HTMLFormElement){
    setCorrections(records);
    const latest=references.current;
    const failed=latest.attempts.find(a=>a.id===ticket.failureId&&a.data.outcome==='corrections_required');
    const repair=latest.evidence.find(a=>a.id===ticket.evidenceId);
    const row=records.find(a=>a.id===ticket.id);
    const stillEligible=!!failed&&!!repair&&!!repair.data.reference&&repair.data.inspectionId===failed.data.inspectionId&&
      repair.data.category!=='field_note'&&repair.id!==row?.data.returnedEvidenceId&&String(repair.data.observed)>=String(failed.data.occurred);
    const result=classifyCorrectionReadback(records,ticket,projectId,stillEligible);
    if(result.status==='confirmed'){
      setPending(undefined);setError('');setNotice(savedNotice);form?.reset();
      document.getElementById('construction-record-'+result.record.id)?.focus();
    }else if(result.status==='same'&&explicit&&!ticket.knownSaved){
      setPending(undefined);setError('');setNotice('No recorded submission was found. Review the evidence before choosing to submit again.');
    }else if(result.status==='same'){
      if(ticket.knownSaved){setError('');setNotice(knownSavedNotice);}
      else setError(uncertainNotice);
    }else{
      setPending(undefined);form?.reset();
      if(ticket.knownSaved){setError('');setNotice('Proof was saved. The assignment has since changed.');}
      else setError('The current assignment or its evidence changed. Review it before taking another action.');
    }
  }
  async function checkSavedAssignment(){
    if(inFlight.current||!request.current||!pending)return;
    const {signal}=request.current,ticket=pending;
    inFlight.current=true;setWorking(true);setError('');
    try{
      const latest=await api<{records:Correction[]}>('',{signal});
      if(!signal.aborted)reflectReadback(latest.records,ticket,true);
    }catch(e){
      if(!signal.aborted){
        if(accessLost(e)||getActiveTenantId()!==tenantId){clearDenied();setError(gray(e));}
        else if(ticket.knownSaved){setError('');setNotice(knownSavedNotice);}
        else setError(uncertainNotice);
      }
    }finally{
      if(!signal.aborted){inFlight.current=false;setWorking(false);}
    }
  }
  async function change(event:FormEvent<HTMLFormElement>,url:string,method:'POST'|'PATCH',
    payload:(f:FormData)=>Record<string,string|number>,message:string,submission?:Correction,privateFile?:PrivateFileSelection){
    event.preventDefault();
    if(inFlight.current||!request.current||(submission&&pending))return;
    const form=event.currentTarget,fields=new FormData(form),{signal}=request.current;
    inFlight.current=true;setWorking(true);setError('');setNotice('');
    let ticket:PendingCorrectionSubmission|undefined;
    try{
      const command=payload(fields);
      if(submission&&command.action==='submit'&&typeof command.evidenceId==='string'&&command.evidenceId&&
        typeof submission.data.assigneeId==='string'&&typeof submission.data.failureId==='string')
        ticket={id:submission.id,version:submission.version,evidenceId:command.evidenceId,assigneeId:submission.data.assigneeId,
          failureId:submission.data.failureId,knownSaved:false,...(privateFile?{privateFile}:{})};
      if(submission&&!ticket)throw new Error('This assignment or evidence could not be verified. Reload it before submitting.');
      const receipt=await api<{record?:Correction}>(url,{signal,method,body:JSON.stringify(privateFile?{...command,privateFile}:command)});
      if(ticket){
        const confirmed=receipt.record?.data&&findConfirmedCorrectionSubmission([receipt.record],ticket,projectId);
        ticket={...ticket,knownSaved:!!confirmed&&confirmed.data.failureId===ticket.failureId};
        // Hold a second write until the authorized read confirms this proof or allows deliberate retry.
        setPending(ticket);
      }
      const current=await api<{records:Correction[]}>('',{signal});
      if(!signal.aborted){
        managerTicket.current=undefined;
        if(ticket){
          reflectReadback(current.records,ticket,false,form);
          return;
        }
        setCorrections(current.records);form.reset();
        if(command.action==='reassign'){
          const id=url.slice(1);
          const exact=current.records.filter(row=>row.id===id&&row.status==='assigned'&&
            row.version===Number(command.expectedVersion)+1&&row.data.assigneeId===command.assigneeId&&row.data.projectId===projectId&&
            row.data.proofBoundary==='reassignment');
          if(exact.length===1){
            setNotice(message);document.getElementById('construction-record-'+id)?.focus();
          }else setNotice('The handoff was recorded, but the current assignment could not be verified as unchanged.');
        }else setNotice(message);
      }
    }catch(e){
      if(!signal.aborted){
        if(accessLost(e)||getActiveTenantId()!==tenantId){clearDenied();setError(gray(e));return;}
        if(ticket?.knownSaved){
          setPending(ticket);setNotice(knownSavedNotice);form.reset();return;
        }
        const unknown=ticket&&(!(e instanceof ReplyError)||e.status>=500)?ticket:undefined;
        if(unknown){setPending(unknown);setError('Could not confirm your submission. Checking the current assignment…');}
        else setError(gray(e));
        try{
          const current=await api<{records:Correction[]}>('',{signal});
          if(signal.aborted)return;
          if(unknown)reflectReadback(current.records,unknown,false,form);
          else setCorrections(current.records);
        }catch(refreshError){
          if(!signal.aborted){
            if(accessLost(refreshError)||getActiveTenantId()!==tenantId){clearDenied();setError(gray(refreshError));}
            else if(unknown)setError(uncertainNotice);
          }
        }
      }
    }finally{
      if(!signal.aborted){inFlight.current=false;setWorking(false);}
    }
  }
  async function verifyPassingVisit(event:FormEvent<HTMLFormElement>,item:Correction){
    event.preventDefault();
    if(inFlight.current||!request.current||unverifiedPass||!canManage||!canWrite)return;
    const reinspectionId=field(new FormData(event.currentTarget),'pass');
    if(!reinspectionId)return;
    const {signal}=request.current;
    inFlight.current=true;setWorking(true);setNotice('');setError('');
    let accepted=false;
    try{
      await api('/'+encodeURIComponent(item.id),{signal,method:'PATCH',body:JSON.stringify({
        action:'verify',expectedVersion:item.version,reinspectionId,
      })});
      accepted=true;
      const latest=await api<{records:Correction[];capabilities?:{manager:boolean}}>('',{signal});
      if(signal.aborted)return;
      if(latest.capabilities?.manager!==true){clearDenied();setError('Manager access could not be confirmed. Reopen this job.');return;}
      const matching=latest.records.filter(row=>row.id===item.id);
      const row=matching[0];
      if(matching.length!==1||row.status!=='verified'||row.version!==item.version+1||
        row.data.projectId!==projectId||row.data.failureId!==item.data.failureId||
        row.data.assigneeId!==item.data.assigneeId||row.data.evidenceId!==item.data.evidenceId||
        row.data.reinspectionId!==reinspectionId||row.data.privateFile!==item.data.privateFile||typeof row.data.verifiedBy!=='string'||!row.data.verifiedBy||
        row.data.verifiedBy===item.data.assigneeId||typeof row.data.verifiedAt!=='string'||!Number.isFinite(Date.parse(row.data.verifiedAt))){
        setUnverifiedPass(item.id);return;
      }
      setCorrections(latest.records);
      setNotice('Correction verified against the recorded reinspection.');
      document.getElementById('construction-record-'+item.id)?.focus();
    }catch(e){
      if(signal.aborted)return;
      if(accessLost(e)||getActiveTenantId()!==tenantId){clearDenied();setError(gray(e));}
      else if(accepted||!(e instanceof ReplyError)||e.status>=500)setUnverifiedPass(item.id);
      else setError(gray(e));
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
    const key=JSON.stringify([c.id,data]);if(managerTicket.current?.key!==key)managerTicket.current={key,id:crypto.randomUUID()};
    return {...data,requestId:managerTicket.current.id};
  }
  function transferCorrection(f:FormData,c:Correction){
    const data={action:'reassign',expectedVersion:c.version,expectedAssigneeId:String(c.data.assigneeId),
      assigneeId:field(f,'replacementWorker'),reason:field(f,'handoffReason').trim()};
    const key=JSON.stringify([c.id,data]);
    if(managerTicket.current?.key!==key)managerTicket.current={key,id:crypto.randomUUID()};
    return {...data,requestId:managerTicket.current.id};
  }
  if(!canManage&&corrections?.length===0&&!error)return null;
  const assigned=new Set(corrections?.map(item=>item.data.failureId));
  const unresolved=attempts.filter(a=>a.data.outcome==='corrections_required'&&!assigned.has(a.id));
  return <section aria-label="Assigned inspection corrections" style={formStyle}>
    <h4>Assigned inspection corrections</h4>
    <small>Internal work log only. Record the actual authority result in the inspection history; this does not book or submit an inspection.</small>
    {error&&<p role="alert">{error}</p>}
    {unverifiedPass&&<p role="alert">Could not confirm this exact reinspection verification. Reopen this job to check the saved correction before verifying again.</p>}
    {notice&&<p role="status">{notice}</p>}
    {mayReload&&<button type="button" style={buttonStyles.secondary} onClick={()=>{
      setMayReload(false);setError('');setLoadAttempt(value=>value+1);
    }}>Reload assigned corrections</button>}
    {pending&&<button type="button" disabled={working} style={buttonStyles.secondary}
      onClick={()=>void checkSavedAssignment()}>Check saved assignment</button>}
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
      const fileKey=[tenantId,projectId,item.id,item.version,item.data.assigneeId].join(':');
      const privateChoice=privateChoices[fileKey],privateFile=privateFilePilot?privateChoice?.clean:undefined;
      const submittedFile=privateFilePilot?readPrivateFilePin(item.data.privateFile,item.version):null;
      const recorded=passes.find(a=>a.id===item.data.reinspectionId&&Number.isSafeInteger(a.version));
      const managerTeamMember=team?.find(m=>m.id===item.data.assigneeId);
      const alternatives=team?.filter(m=>m.id!==item.data.assigneeId)??[];
      return <article key={item.id} id={'construction-record-'+item.id} tabIndex={-1} style={{...formStyle,paddingBlock:space.sm,borderTop:'1px solid currentColor'}}>
        <strong>{fail?.title??'Inspection correction'} · {statusLabels[item.status]}</strong>
        {canManage&&managerTeamMember&&<small>Assigned to {managerTeamMember.name}</small>}
        <small>Due {String(item.data.due)}</small>
        <p>{String(item.data.instructions)}</p>
        {proof&&<small>Submitted reference: {proof.title} · {String(proof.data.reference)}</small>}
        {canManage&&canWrite&&submittedFile&&['submitted','verified'].includes(item.status)&&
          <ConstructionPrivateCorrectionDownload key={fileKey} tenantId={tenantId} projectId={projectId}
            correctionId={item.id} version={item.version} file={submittedFile} disabled={working}/>}
        {!!item.returns?.length&&<details><summary>Returned proof history</summary><ol>{item.returns.map(r=><li key={r.id}>
          {evidence.find(e=>e.id===r.evidenceId)?.title??'Earlier repair proof'} · v{r.evidenceVersion} · {r.reason}
        </li>)}</ol></details>}
        {canManage&&canWrite&&item.status==='assigned'&&typeof item.data.assigneeId==='string'&&alternatives.length>0&&
          <details key={item.id+':'+item.version}><summary>Reassign this correction</summary>
            <form aria-label="Transfer exact correction" style={formStyle} onSubmit={e=>void change(e,'/'+item.id,'PATCH',
              f=>transferCorrection(f,item),'Correction reassigned. New repair proof is required.')}>
              <p>The replacement must record new repair proof. The failed inspection and due date do not change.</p>
              <label>Replacement worker <select name="replacementWorker" defaultValue="" required>
                <option value="" disabled>Choose a different worker</option>
                {alternatives.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
              </select></label>
              <label>Reason for handoff <textarea name="handoffReason" minLength={6} maxLength={200} required/></label>
              <button type="submit" style={buttonStyles.secondary} disabled={working}>Confirm reassignment</button>
            </form>
          </details>}
        {item.status==='assigned'&&(item.data.proofBoundary==='reassignment'?
          <p>Record new evidence after this assignment was transferred.</p>:
          item.data.lastReturnId&&<p>Record a new evidence reference for this assignment. The returned proof is preserved in history.</p>)}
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
        {canWrite&&item.canSubmit&&(privateFilePilot?<ConstructionPrivateCorrectionUpload key={fileKey}
          tenantId={tenantId} correctionId={item.id} version={item.version} disabled={working||Boolean(pending)} api={api}
          onChoice={choice=>setPrivateChoices(previous=>({...previous,[fileKey]:choice}))}/>:
          <ConstructionCorrectionLocalFileCheck key={fileKey} tenantId={tenantId}/>)}
        {canWrite&&item.canSubmit&&(proofChoices.length?<RepairReferencePicker key={item.version+':'+item.data.assigneeId}
          choices={proofChoices} busy={working||Boolean(pending)||Boolean(privateFilePilot&&privateChoice?.selected&&!privateFile)}
          onSubmit={e=>void change(e,'/'+item.id,'PATCH',f=>({action:'submit',expectedVersion:item.version,
            evidenceId:field(f,'proof')}),'Proof recorded for manager review.',item,privateFile)}/>:<p>First add a dated correction, photo, or report reference to this inspection’s evidence register.</p>)}
        {canWrite&&canManage&&item.status==='submitted'&&(passes.length?<form style={formStyle}
          onSubmit={e=>void verifyPassingVisit(e,item)}>
          <label>Passing reinspection <select name="pass" defaultValue="" required><option value="" disabled>Select a recorded pass</option>
            {passes.map(a=><option key={a.id} value={a.id}>{a.title} · {String(a.data.reference)}</option>)}</select></label>
          <button type="submit" disabled={working||Boolean(unverifiedPass)} style={buttonStyles.secondary}>Verify repair &amp; reinspection</button>
          <small>A manager other than the assigned worker must verify.</small>
        </form>:<p>Record a passing reinspection with an authority reference after the repair proof before verifying.</p>)}
      </article>;
    })}
  </section>;
}
