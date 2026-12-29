'use client';
import {ConstructionTriageDispatch} from './ConstructionTriageDispatch';
import {ConstructionWarrantyParts} from './ConstructionWarrantyParts';
import {ConstructionWarrantyProofReturn} from './ConstructionWarrantyProofReturn';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {reviewWarrantyServiceWindow} from './construction-warranty-service-window';
import {ConstructionWarrantyAcceptClose} from './ConstructionWarrantyAcceptClose';
import {ConstructionWarrantyServiceHistory} from './ConstructionWarrantyServiceHistory';
import {confirmsWarrantyAcceptance,confirmsWarrantyDecline} from './permit-warranty-acceptance-receipt';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Fields=Record<string,string|number|boolean|null>;
type Hold={id:string;createdAt:string;action:'hold'|'release';reviewOn:string|null;reason:string};
type Visit={partsPending?:boolean;proofReturns?:{id:string;proofReference:string;repairSummary:string;proofSubmittedAt:string;reason:string;recordedAt:string;returnedVersion:number}[];id:string;status:string;version:number;data:Fields;reviewActorId?:string|null;canAcknowledgeDispatch?:boolean;canArrive:boolean;canHandBack?:boolean;canReportMissedWindow?:boolean;canSubmit:boolean;canAccept:boolean;canDecline?:boolean;canResolve?:boolean;canReviewHold?:boolean;canAmendHold?:boolean;canReleaseHold?:boolean;holdReview?:Hold|null;holdHistory?:Hold[];canReopen:boolean;canReplaceUnstarted?:boolean};
type Team={id:string;name:string};
type ServiceUpdate=Record<string,string|number|null>;
class ServiceRejected extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
function confirmsDispatchAcknowledgment(rows:Visit[],original:Visit,projectId:string,claimId:string){
 const matches=rows.filter(r=>r.id===original.id),row=matches[0],owner=original.data.assigneeId;
 return matches.length===1&&original.status==='assigned'&&typeof owner==='string'&&row?.status==='assigned'&&row.version===original.version+1&&row.data.projectId===projectId&&row.data.claimId===claimId&&row.data.assigneeId===owner&&row.data.dispatchAcknowledgedBy===owner&&row.data.dispatchAcknowledgedFromVersion===original.version&&typeof row.data.dispatchAcknowledgedAt==='string'&&Number.isFinite(Date.parse(row.data.dispatchAcknowledgedAt))&&row.data.startsAt===original.data.startsAt&&row.data.endsAt===original.data.endsAt&&row.data.workNote===original.data.workNote&&row.data.arrivedAt==null&&row.data.arrivedBy==null;
}
function confirmsArrival(rows:Visit[]|undefined,original:Visit,projectId:string,claimId:string){
  if(!Array.isArray(rows))return false;
  const matches=rows.filter(row=>row?.id===original.id), row=matches[0];
  const {assigneeId,startsAt,endsAt}=original.data;
  return matches.length===1&&!!row.data&&original.status==='assigned'&&original.data.projectId===projectId&&
    original.data.claimId===claimId&&original.data.arrivedAt==null&&original.data.arrivedBy==null&&
    typeof assigneeId==='string'&&assigneeId.length>0&&typeof startsAt==='string'&&typeof endsAt==='string'&&
    row.status==='arrived'&&row.version===original.version+1&&row.data.assigneeId===assigneeId&&row.data.arrivedBy===assigneeId&&
    row.data.projectId===projectId&&row.data.claimId===claimId&&row.data.startsAt===startsAt&&row.data.endsAt===endsAt&&
    typeof row.data.arrivedAt==='string'&&Number.isFinite(Date.parse(row.data.arrivedAt));
}
function confirmsSubmittedProof(rows:Visit[],original:Visit,attempt:ServiceUpdate,projectId:string,claimId:string){
  const matches=rows.filter(row=>row.id===original.id);
  const row=matches[0];
  const assignee=original.data.assigneeId;
  return matches.length===1&&!!row.data&&original.status==='arrived'&&typeof assignee==='string'&&original.data.arrivedBy===assignee&&
    row.status==='proof_submitted'&&row.version===original.version+1&&row.data.assigneeId===assignee&&
    row.data.projectId===projectId&&row.data.claimId===claimId&&
    row.data.arrivedAt===original.data.arrivedAt&&row.data.arrivedBy===assignee&&row.data.proofSubmittedBy===assignee&&
    typeof row.data.proofSubmittedAt==='string'&&Number.isFinite(Date.parse(row.data.proofSubmittedAt))&&
    row.data.repairSummary===attempt.repairSummary&&row.data.proofReference===attempt.proofReference;
}
function confirmsHandback(rows:Visit[],original:Visit,attempt:ServiceUpdate,projectId:string,claimId:string){
  const matches=rows.filter(row=>row.id===original.id);
  const row=matches[0];
  const assignee=original.data.assigneeId;
  return matches.length===1&&!!row.data&&['assigned','arrived'].includes(original.status)&&typeof assignee==='string'&&assignee.length>0&&
    row.status==='handed_back'&&row.version===original.version+1&&row.data.assigneeId===assignee&&row.data.handbackBy===assignee&&
    row.data.projectId===projectId&&row.data.claimId===claimId&&row.data.handbackFromState===original.status&&
    row.data.handbackFromVersion===original.version&&row.data.arrivedAt===original.data.arrivedAt&&
    row.data.arrivedBy===original.data.arrivedBy&&typeof row.data.handbackAt==='string'&&
    Number.isFinite(Date.parse(row.data.handbackAt))&&row.data.handbackReasonCode===attempt.reasonCode&&
    row.data.handbackDetail===attempt.detail;
}
function confirmsRecurrence(rows:Visit[],original:Visit,attempt:ServiceUpdate,projectId:string,claimId:string){
  const old=rows.find(v=>v.id===original.id),matches=rows.filter(v=>v.data.reopensVisitId===original.id&&v.data.projectId===projectId&&v.data.claimId===claimId);
  const next=matches[0];
  return matches.length===1&&old?.status==='reopened'&&old.version===original.version+1&&old.data.successorId===next.id&&
    old.data.ackReference===original.data.ackReference&&old.data.proofReference===original.data.proofReference&&old.data.reopenReason===attempt.reason&&
    next.data.assigneeId===attempt.assigneeId&&next.data.startsAt===attempt.startsAt&&next.data.endsAt===attempt.endsAt&&next.data.workNote===attempt.workNote&&
    next.data.dispatchBy===original.reviewActorId&&next.data.recurrenceReference===attempt.reportReference&&next.data.recurrenceDate===attempt.reportDate&&
    next.data.recurrenceFromClaimVersion===attempt.expectedClaimVersion&&next.data.recurrenceClaimVersion===Number(attempt.expectedClaimVersion)+1&&
    typeof next.data.priorResolutionReceiptId==='string'&&!!next.data.priorResolutionReceiptId;
}
const card={...cardStyle,padding:space.md,display:'grid',gap:space.sm,overflowWrap:'anywhere' as const};
const formStyle={display:'grid',gridTemplateColumns:'minmax(0,1fr)',minWidth:0,gap:space.sm,maxWidth:'38rem'};
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const stamp=(v:unknown)=>new Date(String(v)).toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
const reasons={access_unavailable:'Access unavailable',parts_required:'Parts needed',unsafe_to_continue:'Unsafe to continue',
  outside_assigned_scope:'Outside assigned scope',scheduled_window_missed:'Scheduled visit window missed'};
const statuses:Record<string,string>={assigned:'Assigned',arrived:'Arrival recorded',proof_submitted:'Repair proof submitted',accepted:'Service acceptance recorded',declined:'Homeowner declined repair — internal record',handed_back:'Handed back for manager review',reopened:'Reopened for follow-up'};
type ReturnedProof=NonNullable<Visit['proofReturns']>[number];
function WarrantyRepairProofForm({busy,submit,returned,priorReferences=[]}:{busy:boolean;submit:(e:FormEvent<HTMLFormElement>)=>void;returned?:ReturnedProof;priorReferences?:string[]}){
 const [guided,setGuided]=useState(false),[observed,setObserved]=useState(''),[action,setAction]=useState(''),[verified,setVerified]=useState(''),[remaining,setRemaining]=useState(''),[summary,setSummary]=useState(''),[reference,setReference]=useState(''),[correctionOpen,setCorrectionOpen]=useState(false),[priorWork,setPriorWork]=useState(''),[correction,setCorrection]=useState(''),[correctionRetest,setCorrectionRetest]=useState(''),[builtCorrection,setBuiltCorrection]=useState(false),[verifiedCorrection,setVerifiedCorrection]=useState(false);
 const draft=[['Observed defect',observed],['Work performed',action],['Retest / observed result',verified],['Remaining limitation',remaining]].filter(([,v])=>v.trim()).map(([label,v])=>label+': '+v.trim()).join('\n');
 const complete=!!observed.trim()&&!!action.trim()&&!!verified.trim()&&draft.length<=750;
 const correctionDraft=[['Prior actual work (retained record)',priorWork],['Actual correction / additional evidence',correction],['Actual recheck or remaining limitation',correctionRetest]].filter(([,v])=>v.trim()).map(([k,v])=>k+': '+v.trim()).join('\n');
 const correctionReady=!!returned&&!!priorWork.trim()&&correction.trim().length>=3&&correctionRetest.trim().length>=3&&correctionDraft.length<=750;
 const normalized=(v:string)=>v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
 const repeatedReference=!!returned&&!!reference.trim()&&priorReferences.some(x=>normalized(x)===normalized(reference));
 function submitActual(e:FormEvent<HTMLFormElement>){if(builtCorrection&&(!verifiedCorrection||repeatedReference)){e.preventDefault();return;}submit(e);}

 return <form style={formStyle} onSubmit={submitActual}>
  {returned&&<section aria-label="Correct actual returned warranty proof" style={{...formStyle,border:'1px solid currentColor',borderRadius:8,padding:10}}><strong>Correct the exact returned repair documentation</strong><p>Manager return: {returned.reason}</p><p>Original reference: {returned.proofReference}</p><details><summary>Original actual repair report</summary><p>{returned.repairSummary}</p></details><button type="button" style={buttonStyles.secondary} disabled={busy||!!summary.trim()||correctionOpen} onClick={()=>{setPriorWork(returned.repairSummary);setCorrectionOpen(true);setGuided(false);}}>Use prior actual work as a correction draft</button>
  {correctionOpen&&<><label>Retained actual work context (editable)<textarea value={priorWork} maxLength={750} disabled={busy||builtCorrection} onChange={e=>setPriorWork(e.target.value)}/></label><label>Actual correction or additional evidence<textarea value={correction} maxLength={350} disabled={busy||builtCorrection} onChange={e=>setCorrection(e.target.value)}/></label><label>Actual recheck or remaining limitation<textarea value={correctionRetest} maxLength={300} disabled={busy||builtCorrection} onChange={e=>setCorrectionRetest(e.target.value)}/></label><small>{correctionDraft.length}/750 characters. Shorten retained context if needed; original full report remains in native history.</small><button type="button" style={buttonStyles.secondary} disabled={busy||builtCorrection||!!summary.trim()||!correctionReady} onClick={()=>{setSummary(correctionDraft);setBuiltCorrection(true);setVerifiedCorrection(false);}}>Build editable corrected repair report</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setCorrectionOpen(false);setBuiltCorrection(false);setVerifiedCorrection(false);setPriorWork('');setCorrection('');setCorrectionRetest('');setSummary('');}}>Discard correction draft</button></>}
 </section>}
  <section aria-label="Guided actual warranty repair" style={{...formStyle,border:'1px solid currentColor',borderRadius:8,padding:10}}><strong>Actual repair and retest</strong><p>Record observed condition, actual work, and actual check or why a retest was unavailable. No customer acceptance is inferred.</p>
   <button type="button" style={buttonStyles.secondary} aria-expanded={guided} disabled={busy||correctionOpen} onClick={()=>setGuided(old=>!old)}>{guided?'Hide repair guide':'Use guided repair report'}</button>
   {guided&&<><label>Observed defect<textarea value={observed} maxLength={180} disabled={busy} onChange={e=>setObserved(e.target.value)}/></label><label>Work actually performed<textarea value={action} maxLength={220} disabled={busy} onChange={e=>setAction(e.target.value)}/></label><label>Actual retest or reason unavailable<textarea value={verified} maxLength={180} disabled={busy} onChange={e=>setVerified(e.target.value)}/></label><label>Remaining limitation (optional)<textarea value={remaining} maxLength={100} disabled={busy} onChange={e=>setRemaining(e.target.value)}/></label><button type="button" style={buttonStyles.secondary} disabled={!complete||!!summary.trim()||busy} onClick={()=>{setSummary(draft);setGuided(false);}}>Build editable repair summary</button>{summary.trim()&&<small>Clear the existing editable summary before rebuilding it.</small>}</>}
  </section>
  <label>Repair work completed <textarea name="repair" maxLength={750} required disabled={busy} value={summary} onChange={e=>{setSummary(e.target.value);setVerifiedCorrection(false);}}/></label>
  <label>Repair proof reference <input name="reference" minLength={2} maxLength={240} required disabled={busy} value={reference} onChange={e=>{setReference(e.target.value);setVerifiedCorrection(false);}}/></label>{repeatedReference&&<p role="note">This reference was previously returned. Use a distinct actual corrected proof reference; the original remains in history.</p>}{builtCorrection&&<label><input type="checkbox" checked={verifiedCorrection} disabled={busy} onChange={e=>setVerifiedCorrection(e.target.checked)}/> I verified the actual corrected work, recheck or limitation and distinct new evidence reference.</label>}
  <button type="submit" style={buttonStyles.secondary} disabled={busy||!summary.trim()||builtCorrection&&(!verifiedCorrection||repeatedReference)}>Submit repair proof</button>
 </form>;
}
export function ConstructionWarrantyAssignedService({tenantId,projectId,claimId,canManage,canWrite,claimVersion,claimStatus,onResolved,focusVisitId,onWorkPending}:{
  tenantId:string;projectId:string;claimId:string;canManage:boolean;canWrite:boolean;claimVersion?:number;claimStatus?:string;onResolved?:()=>void;focusVisitId?:string;onWorkPending?:(busy:boolean)=>void;
}){
  const [visits,setVisits]=useState<Visit[]>();
  const [team,setTeam]=useState<Team[]>([]);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [nativeWorking,setWorking]=useState(false),[compoundPending,setCompoundPending]=useState(false),[proofReturnPending,setProofReturnPending]=useState(false),[triagePending,setTriagePending]=useState(false);
  const working=nativeWorking||compoundPending||proofReturnPending||triagePending;
  const [unverifiedArrival,setUnverifiedArrival]=useState<Visit>();
  const [unverifiedProof,setUnverifiedProof]=useState<{visit:Visit;attempt:ServiceUpdate}>();
  const [unverifiedAcceptance,setUnverifiedAcceptance]=useState<{visit:Visit;attempt:ServiceUpdate}>();
  useEffect(()=>{onWorkPending?.(working||!!unverifiedArrival||!!unverifiedAcceptance||!!unverifiedProof);},[working,unverifiedArrival,unverifiedAcceptance,unverifiedProof,onWorkPending]);
  useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
  const ctrl=useRef<AbortController>();
  const saving=useRef(false);
  const request=useRef<{key:string;id:string}>();
  const job='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  const base=job+'/warranty/'+encodeURIComponent(claimId)+'/service-dispatch';
  function confirmTenant(){
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the warranty claim.');
  }
  async function api<T>(path:string,opts:RequestInit={}){
    confirmTenant();
    const response=await fetch(path,{...opts,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const data=await response.json();
    confirmTenant();
    if(!response.ok)throw new ServiceRejected(response.status,typeof data.error==='string'?data.error:'The service request could not be confirmed.');
    return data as T;
  }
  useEffect(()=>{
    const c=new AbortController();ctrl.current=c;request.current=undefined;saving.current=false;
    setVisits(undefined);setTeam([]);setError('');setMessage('');setWorking(false);setUnverifiedArrival(undefined);setUnverifiedAcceptance(undefined);setUnverifiedProof(undefined);
    async function get<T>(path:string){
      if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the warranty claim.');
      const response=await fetch(path,{signal:c.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
      const data=await response.json();
      if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the warranty claim.');
      if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Could not load signed warranty service.');
      return data as T;
    }
    void (async()=>{
      try{
        const status=await get<{visits:Visit[]}>(base);
        if(!c.signal.aborted)setVisits(status.visits);
        if(canManage&&canWrite){
          const roster=await get<{team:Team[]}>(job+'/inspection-corrections/team');
          if(!c.signal.aborted)setTeam(roster.team);
        }
      }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not load warranty service.');}
    })();
    return()=>c.abort();
  },[tenantId,base,job,canManage,canWrite]);
  async function checkArrival(original:Visit,signal:AbortSignal){
    const data=await api<{visits:Visit[]}>(base,{signal});
    if(signal.aborted||!confirmsArrival(data?.visits,original,projectId,claimId))return false;
    setVisits(data.visits);setUnverifiedArrival(undefined);
    setMessage('Verified your original arrival was saved. No second submission was sent.');
    return true;
  }
  async function recheckArrival(){
    if(!unverifiedArrival||saving.current||!ctrl.current)return;
    const {signal}=ctrl.current;saving.current=true;setWorking(true);setError('');
    try{if(await checkArrival(unverifiedArrival,signal))return;}catch{/* A failed read cannot confirm arrival. */}
    finally{if(!signal.aborted){saving.current=false;setWorking(false);}}
    if(!signal.aborted)setError('Could not verify this exact arrival. No second submission was sent.');
  }
  async function checkProof(original:Visit,attempt:ServiceUpdate,signal:AbortSignal){
    const data=await api<{visits:Visit[]}>(base,{signal});
    if(signal.aborted||!Array.isArray(data?.visits)||!confirmsSubmittedProof(data.visits,original,attempt,projectId,claimId))return false;
    setVisits(data.visits);setUnverifiedProof(undefined);setMessage('Verified your original repair proof was saved. No second submission was sent.');return true;
  }
  async function recheckProof(){
    if(!unverifiedProof||saving.current||!ctrl.current)return;
    const {signal}=ctrl.current;saving.current=true;setWorking(true);setError('');
    try{if(await checkProof(unverifiedProof.visit,unverifiedProof.attempt,signal))return;}catch{/* Never resubmit ambiguous proof. */}
    finally{if(!signal.aborted){saving.current=false;setWorking(false);}}
    if(!signal.aborted)setError('Could not verify your exact repair proof. Keep the original submission and check again; no second submission was sent.');
  }
  async function checkAcceptance(original:Visit,attempt:ServiceUpdate,signal:AbortSignal){
    const data=await api<{visits:Visit[]}>(base,{signal});
    const declined=attempt.action==='decline';
    if(signal.aborted||!(declined?confirmsWarrantyDecline:confirmsWarrantyAcceptance)(data?.visits,original,attempt,projectId,claimId))return false;
    setVisits(data.visits);setUnverifiedAcceptance(undefined);
    setMessage(declined?'Verified your original declined repair acknowledgment was saved. No second submission was sent.':'Verified your original independent service acceptance was saved. No second submission was sent.');
    return true;
  }
  async function recheckAcceptance(){
    if(!unverifiedAcceptance||saving.current||!ctrl.current)return;
    const {signal}=ctrl.current;saving.current=true;setWorking(true);setError('');
    try{if(await checkAcceptance(unverifiedAcceptance.visit,unverifiedAcceptance.attempt,signal))return;}catch{/* Never resubmit ambiguous acceptance. */}
    finally{if(!signal.aborted){saving.current=false;setWorking(false);}}
    if(!signal.aborted)setError(unverifiedAcceptance.attempt.action==='decline'?'Could not verify the declined repair acknowledgment. No second submission was sent. Reopen this claim to review its history.':'Could not verify your exact acceptance. No second submission was sent. Reopen this claim to review its current history.');
  }
  async function save(path:string,method:'POST'|'PATCH',body:()=>ServiceUpdate,success:string,
    target?:HTMLFormElement,onSaved?:()=>void,recoverableVisit?:Visit){
    if(saving.current||compoundPending||proofReturnPending||!ctrl.current)return;
    const {signal}=ctrl.current;saving.current=true;setWorking(true);setError('');setMessage('');
    const refresh=async()=>{
      const data=await api<{visits:Visit[]}>(base,{signal});
      if(!signal.aborted)setVisits(data.visits);
      return data.visits;
    };
    const completed=(notice:string)=>{
      request.current=undefined;target?.reset();setMessage(notice);onSaved?.();
    };
    let recoverableAttempt:ServiceUpdate|undefined;
    const recurrence=path.endsWith('/recur')&&!!recoverableVisit;
    try{
      let data=body();
      if(method==='POST'){
        const key=path+JSON.stringify(data);
        if(request.current?.key!==key)request.current={key,id:crypto.randomUUID()};
        data={...data,requestId:request.current.id};
      }
      if(recoverableVisit&&(data.action==='acknowledge_dispatch'||data.action==='submit_proof'||data.action==='hand_back'||data.action==='arrive'||data.action==='accept'||data.action==='decline'))recoverableAttempt=data;
      if(recurrence)recoverableAttempt=data;
      const saved=await api<{visit?:Visit}>(base+path,{method,signal,body:JSON.stringify(data)});
      if(signal.aborted)return;
      if(recurrence&&recoverableVisit&&recoverableAttempt){
        if(!confirmsRecurrence(await refresh(),recoverableVisit,recoverableAttempt,projectId,claimId))throw new Error('The exact recurrence could not be verified.');
        completed(success);return;
      }
      if(recoverableVisit&&recoverableAttempt){
        const rows=saved?.visit?[saved.visit]:[];
        const confirms=recoverableAttempt.action==='hand_back'?confirmsHandback:confirmsSubmittedProof;
        const exact=recoverableAttempt.action==='acknowledge_dispatch'?confirmsDispatchAcknowledgment(rows,recoverableVisit,projectId,claimId):recoverableAttempt.action==='arrive'?confirmsArrival(rows,recoverableVisit,projectId,claimId):
          recoverableAttempt.action==='accept'?confirmsWarrantyAcceptance(rows,recoverableVisit,recoverableAttempt,projectId,claimId):
          recoverableAttempt.action==='decline'?confirmsWarrantyDecline(rows,recoverableVisit,recoverableAttempt,projectId,claimId):
          confirms(rows,recoverableVisit,recoverableAttempt,projectId,claimId);
        if(!exact){
          // A 2xx alone is not a receipt. Re-read the signed visit list without replaying.
          throw new Error('The service reply did not match this visit.');
        }
        if(recoverableAttempt.action==='acknowledge_dispatch'||recoverableAttempt.action==='arrive'||recoverableAttempt.action==='accept'||recoverableAttempt.action==='decline'){
          const verified=rows[0];
          setVisits(current=>current?.map(row=>row.id===verified.id?verified:row));
          completed(success);
          return;
        }
      }
      recoverableAttempt=undefined;
      completed(success);
      try{await refresh();}catch{
        if(!signal.aborted){setVisits(undefined);setError('Saved. Reload this warranty claim to see the current visit.');}
      }
    }catch(e){
      if(!signal.aborted){
        const mayHaveCommitted=!(e instanceof ServiceRejected)||e.status===408||e.status>=500;
        if(recurrence&&recoverableVisit&&recoverableAttempt&&mayHaveCommitted){
          try{if(confirmsRecurrence(await refresh(),recoverableVisit,recoverableAttempt,projectId,claimId)){completed('Verified the original recurrence and successor visit. No second submission was sent.');return;}}catch{/* Never repeat ambiguous recurrence. */}
          setVisits(undefined);setError('Could not verify the exact recurrence. Reopen this claim to review the original closure and successor; no second submission was sent.');
        }else if(recoverableVisit&&recoverableAttempt?.action==='acknowledge_dispatch'&&mayHaveCommitted){
          try{if(confirmsDispatchAcknowledgment(await refresh(),recoverableVisit,projectId,claimId)){completed('Verified your original dispatch acknowledgment. No arrival or second submission was recorded.');return;}}catch{/* Do not repeat an uncertain dispatch acknowledgment. */}
          if(!signal.aborted){setVisits(undefined);setError('Could not verify the original dispatch acknowledgment. Reopen this exact visit before continuing.');}
        }else if(recoverableVisit&&recoverableAttempt?.action==='arrive'&&mayHaveCommitted){
          try{if(await checkArrival(recoverableVisit,signal))return;}catch{/* Never resubmit an unverified arrival. */}
          if(!signal.aborted){
            setVisits(undefined);setUnverifiedArrival(recoverableVisit);
            setError('Could not verify this exact arrival. Check the original arrival before recording repair proof.');
          }
        }else if(recoverableVisit&&(recoverableAttempt?.action==='accept'||recoverableAttempt?.action==='decline')&&mayHaveCommitted){
          try{if(await checkAcceptance(recoverableVisit,recoverableAttempt,signal))return;}catch{/* Never resubmit unverified acceptance. */}
          if(!signal.aborted){
            setVisits(undefined);setUnverifiedAcceptance({visit:recoverableVisit,attempt:recoverableAttempt});
            setError(recoverableAttempt.action==='decline'?'Could not verify the declined repair acknowledgment. Check the original response before recording another decision.':'Could not verify your exact acceptance. Check the original acceptance before resolving this callback.');
          }
        }else if(recoverableVisit&&recoverableAttempt?.action==='submit_proof'&&mayHaveCommitted){
          try{if(await checkProof(recoverableVisit,recoverableAttempt,signal))return;}catch{/* Read-only verification, never auto-retry. */}
          if(!signal.aborted){setVisits(undefined);setUnverifiedProof({visit:recoverableVisit,attempt:recoverableAttempt});setError('Could not verify this exact repair proof. Check the original submission before continuing.');}
        }else if(recoverableVisit&&recoverableAttempt&&mayHaveCommitted){
          const handback=recoverableAttempt.action==='hand_back';
          try{
            const scopedRows=await refresh();
            if(signal.aborted)return;
            const matches=handback?confirmsHandback(scopedRows,recoverableVisit,recoverableAttempt,projectId,claimId):
              confirmsSubmittedProof(scopedRows,recoverableVisit,recoverableAttempt,projectId,claimId);
            if(matches){
              completed(handback?'Verified your original handback was saved. No second submission was sent.':
                'Verified your original repair proof was saved. No second submission was sent.');
              return;
            }
          }catch{/* A failed read cannot confirm a write. */}
          if(!signal.aborted)setError(handback?
            (e instanceof ServiceRejected?e.message+' ':'')+'Could not verify this exact handback. Check the visit history before submitting again.':
            'Could not verify this exact repair proof. Check the visit history before submitting again.');
        }else{
          setError(e instanceof Error?e.message:'The service update could not be confirmed.');
          try{await refresh();}catch{/* Preserve only last confirmed data. */}
        }
      }
    }finally{if(!signal.aborted){saving.current=false;setWorking(false);}}
  }
  function schedule(e:FormEvent<HTMLFormElement>,previous?:Visit,replacing=false){
    e.preventDefault();
    const target=e.currentTarget,f=new FormData(target);
    const recurring=!!previous&&!replacing&&claimStatus==='resolved';
    if(recurring&&(claimVersion===undefined||previous.status!=='accepted'||!f.get('confirmRecurrence')))return;
    if(replacing&&(!previous?.canReplaceUnstarted||claimVersion===undefined||!canManage||!canWrite||
      !['reported','scheduled'].includes(claimStatus??'')||!f.get('confirmReplacement')||
      text(f,'technician')===previous.data.assigneeId||typeof previous.data.assigneeId!=='string'))return;
    const window=reviewWarrantyServiceWindow(text(f,'start'),text(f,'end'));
    if(!window.ok){
      setMessage('');
      setError(window.field==='start'?'Enter a valid local start for this service visit.':
        'Enter a valid local end after the start, no more than 16 hours later.');
      (target.elements.namedItem(window.field) as HTMLInputElement|null)?.focus();
      return;
    }
    void save(previous?'/'+previous.id+(replacing?'/replace-unstarted':recurring?'/recur':'/reopen'):'','POST',()=>({assigneeId:text(f,'technician'),
      startsAt:window.startsAt,endsAt:window.endsAt,workNote:text(f,'work'),...(previous?
        {expectedVersion:previous.version,reason:text(f,'reason')}:{}),
      ...(replacing?{expectedClaimVersion:claimVersion!,expectedAssigneeId:String(previous?.data.assigneeId)}:{}),
      ...(recurring?{expectedClaimVersion:claimVersion!,reportReference:text(f,'reportReference'),reportDate:text(f,'reportDate')}:{}),
    }),recurring?'Recurring callback reopened and follow-up visit assigned. Prior closure preserved; coverage unchanged.':replacing?'Replacement assigned. The original visit remains in history. No message was sent.':previous?'A new follow-up visit was assigned. The prior visit proof was preserved.':'Service visit assigned. No message was sent.',target,recurring?onResolved:undefined,recurring?previous:undefined);
  }
  function dispatch(previous?:Visit,replacing=false){
    const recurring=!!previous&&!replacing&&claimStatus==='resolved';
    const available=replacing?team.filter(t=>t.id!==previous?.data.assigneeId):team;
    return <form style={formStyle} onSubmit={e=>schedule(e,previous,replacing)}>
      <label>Assigned service technician <select style={{display:'block',width:'100%',minWidth:0,maxWidth:'100%'}} name="technician" defaultValue={replacing?'':String(previous?.data.assigneeId??'')} required>
        <option value="" disabled>Choose a technician</option>{available.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <label>{replacing?'Replacement local start':previous?'Follow-up local start':'Service local start'} <input name="start" type="datetime-local" required/></label>
      <label>{replacing?'Replacement local end':previous?'Follow-up local end':'Service local end'} <input name="end" type="datetime-local" required/></label>
      <label>Service work note <textarea name="work" maxLength={750}/></label>
      {previous&&<label>{replacing?'Replacement reason':'Reason for reopening'} <textarea name="reason" minLength={replacing?6:1} maxLength={replacing?300:750} required/></label>}
      {recurring&&<><p>Record an actual new report after the independently accepted repair. This reopens the internal callback and schedules a new visit in one operation. The previous closure is retained; no coverage change or customer notification.</p><label>Recurrence report reference <input name="reportReference" required minLength={2} maxLength={240}/></label><label>Actual recurrence report date <input name="reportDate" type="date" required min={String(previous?.data.ackDate??'')} max={new Date().toISOString().slice(0,10)}/></label><label><input type="checkbox" name="confirmRecurrence" required/> I verified the recurrence was actually reported.</label></>}
      {replacing&&<label><input type="checkbox" name="confirmReplacement" required/> I confirmed the original technician had not arrived.</label>}
      <button type="submit" style={buttonStyles.secondary} disabled={working}>{recurring?'Reopen recurring callback and assign':replacing?'Assign replacement visit':previous?'Reopen with a new visit':'Assign service visit'}</button>
    </form>;
  }
  function proof(e:FormEvent<HTMLFormElement>,visit:Visit){
    e.preventDefault();
    const target=e.currentTarget,f=new FormData(target);
    void save('/'+visit.id,'PATCH',()=>({action:'submit_proof',expectedVersion:visit.version,
      repairSummary:text(f,'repair'),proofReference:text(f,'reference')}),'Repair proof reference submitted for independent review.',target,undefined,visit);
  }
  function handBack(e:FormEvent<HTMLFormElement>,visit:Visit){
    e.preventDefault();
    const target=e.currentTarget,f=new FormData(target);
    void save('/'+visit.id,'PATCH',()=>({action:'hand_back',expectedVersion:visit.version,
      reasonCode:text(f,'reasonCode'),detail:text(f,'detail')}),'Visit handed back for manager review. No repair was accepted.',target,undefined,visit);
  }
  function hold(e:FormEvent<HTMLFormElement>,visit:Visit,action:'hold'|'release'){
    e.preventDefault();
    if(claimVersion===undefined)return;
    const target=e.currentTarget,f=new FormData(target);
    void save('/'+visit.id+'/handback-review','POST',()=>({action,expectedVisitVersion:visit.version,expectedClaimVersion:claimVersion,
      previousReviewId:visit.holdReview?.id??null,reason:text(f,'holdReason'),...(action==='hold'?{reviewOn:text(f,'reviewOn')}:{})}),
      action==='hold'?'Internal hold recorded. Nothing was scheduled or sent.':'Internal hold released. Review a new visit separately.',target);
  }
  function accept(e:FormEvent<HTMLFormElement>,visit:Visit){
    e.preventDefault();
    const target=e.currentTarget,f=new FormData(target);
    void save('/'+visit.id,'PATCH',()=>({action:'accept',expectedVersion:visit.version,ackReference:text(f,'ack'),ackDate:text(f,'ackDate')}),
      'Service acceptance recorded. No coverage decision was changed.',target,undefined,visit);
  }
  function decline(e:FormEvent<HTMLFormElement>,visit:Visit){
    e.preventDefault();if(claimVersion===undefined)return;
    const target=e.currentTarget,f=new FormData(target);
    void save('/'+visit.id,'PATCH',()=>({action:'decline',expectedVersion:visit.version,expectedClaimVersion:claimVersion,
      ackReference:text(f,'declineRef'),ackDate:text(f,'declineDate'),declineReason:text(f,'declineReason')}),
      'Homeowner response recorded as declined. This callback remains open.',target,undefined,visit);
  }
  return <section aria-label="Assigned warranty service" style={card}>
    <h4>Assigned warranty service</h4>
    <p>Internal dispatch and externally verified service references only. No messages, uploads, or coverage decisions. Dates and times shown in your device’s time zone.</p>
     {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {unverifiedArrival&&<button type="button" style={buttonStyles.secondary} disabled={working}
      onClick={()=>void recheckArrival()}>Check original arrival</button>}
    {unverifiedProof&&<section aria-label="Original repair proof awaiting confirmation" style={{...card,border:'1px solid currentColor'}}><strong>Original repair proof awaiting confirmation</strong><p>The submitted repair reference and summary are retained while the native receipt is checked. Do not submit a second repair report.</p><p>{String(unverifiedProof.attempt.proofReference)}: {String(unverifiedProof.attempt.repairSummary)}</p><button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void recheckProof()}>Check original repair proof</button></section>}
    {unverifiedAcceptance&&<button type="button" style={buttonStyles.secondary} disabled={working}
      onClick={()=>void recheckAcceptance()} >{unverifiedAcceptance.attempt.action==='decline'?'Check original declined response':'Check original acceptance'}</button>}
    {canManage&&claimVersion!==undefined&&<ConstructionWarrantyServiceHistory key={tenantId+':'+projectId+':'+claimId+':'+claimVersion} tenantId={tenantId} projectId={projectId} claimId={claimId} claimVersion={claimVersion} disabled={working||!!unverifiedArrival||!!unverifiedProof||!!unverifiedAcceptance}/> }
    {visits?.length===0&&<p>{canManage?'No assigned service visits for this claim yet.':'No service visits assigned to you on this claim.'}</p>}
    {canWrite&&canManage&&team.length>0&&visits?.length===0&&claimStatus==='reported'&&claimVersion!==undefined&&<ConstructionTriageDispatch tenantId={tenantId} projectId={projectId} claimId={claimId} claimVersion={claimVersion} team={team} disabled={nativeWorking||compoundPending||proofReturnPending} onPending={setTriagePending} onSaved={id=>{setMessage('Confirmed native technician visit '+id+' and scheduled callback from exact triage. No message sent or coverage decision.');const c=ctrl.current;if(c)void api<{visits:Visit[]}>(base,{signal:c.signal}).then(result=>{if(ctrl.current===c&&!c.signal.aborted)setVisits(result.visits);}).catch(()=>{if(ctrl.current===c&&!c.signal.aborted){setVisits(undefined);setError('Linked dispatch confirmed. Reopen this claim to see the actual visit before another action.');}});onResolved?.();}}/>}
    {canWrite&&canManage&&team.length>0&&visits?.length===0&&<details><summary>Dispatch a service visit</summary>{dispatch()}</details>}
    {canManage&&visits?.[0]?.status==='handed_back'&&<p><strong>Manager review needed:</strong> The most recent visit was handed back. Review the reason before assigning a follow-up.</p>}
    {focusVisitId&&visits&&!visits.some(v=>v.id===focusVisitId)&&<p>Exact assigned visit is no longer visible. Refresh your assigned work before another action.</p>}
    {visits?.filter(v=>!focusVisitId||v.id===focusVisitId).map(visit=>{
      const assignee=team.find(t=>t.id===visit.data.assigneeId);
      const canReopen=visit.id===visits[0]?.id&&visit.canReopen;
      const replaced=visit.data.supersessionKind==='manager_replaced_unstarted';
      const canReplace=canManage&&canWrite&&visit.id===visits[0]?.id&&visit.canReplaceUnstarted&&claimVersion!==undefined&&
        ['reported','scheduled'].includes(claimStatus??'')&&team.some(t=>t.id!==visit.data.assigneeId);
      return <article key={visit.id} style={{...formStyle,paddingBlock:space.sm,borderTop:'1px solid currentColor'}}>
        <h5>{replaced?'Replaced before arrival':statuses[visit.status]??visit.status}</h5>
        <p>{stamp(visit.data.startsAt)} to {stamp(visit.data.endsAt)}{assignee?' · '+assignee.name:''}</p>
        {visit.data.workNote&&<p>{String(visit.data.workNote)}</p>}
        {visit.data.triageCompletionId&&<p><strong>Native first visit assigned from completed internal callback triage.</strong> Coverage remains separate.</p>}
        {visit.data.preparedPartsReviewId&&<p><strong>Independently reviewed internal parts preparation:</strong> {String(visit.data.preparedPartsSummary||'No additional parts listed after documented count correction.')}</p>}
        {visit.data.dispatchAcknowledgedAt&&<p><strong>Technician acknowledged dispatch</strong> {stamp(visit.data.dispatchAcknowledgedAt)}. Arrival is separate.</p>}
        {canWrite&&visit.canAcknowledgeDispatch&&<button type="button" style={buttonStyles.primary} disabled={working} onClick={()=>void save('/'+visit.id,'PATCH',()=>({action:'acknowledge_dispatch',expectedVersion:visit.version}),'Acknowledged current dispatch instructions. No arrival recorded.',undefined,undefined,visit)}>Acknowledge my dispatch instructions</button>}
        {visit.data.arrivedAt&&<small>Arrival: {stamp(visit.data.arrivedAt)}</small>}
        {visit.data.proofReturnId&&visit.status==='arrived'&&<p><strong>Manager requested corrected repair documentation:</strong> {String(visit.data.proofReturnReason)}. Your original arrival stays recorded; submit a distinct actual corrected reference.</p>}
        {!!visit.proofReturns?.length&&<details><summary>Earlier repair documentation returned ({visit.proofReturns.length})</summary>{visit.proofReturns.map(h=><article key={h.id}><p>{h.proofReference} · {h.repairSummary}</p><p>Internal return: {h.reason} ({stamp(h.recordedAt)}). No homeowner decline.</p></article>)}</details>}
        {visit.data.repairSummary&&<p>{String(visit.data.repairSummary)} · Repair reference: {String(visit.data.proofReference)}</p>}
        {visit.data.ackReference&&<p>Recorded acknowledgment: {String(visit.data.ackReference)} · {String(visit.data.ackDate)}</p>}
        {visit.data.declinedAt&&<p><strong>Recorded homeowner-declined response:</strong> {String(visit.data.declineReference)} · {String(visit.data.declineDate)} · {String(visit.data.declineReason)}. No service acceptance or coverage decision.</p>}
        {visit.data.handbackAt&&<p>Handback: {reasons[String(visit.data.handbackReasonCode) as keyof typeof reasons]} · {String(visit.data.handbackDetail)} · {stamp(visit.data.handbackAt)}</p>}
        {visit.data.recurrenceReference&&<p>Recurring report: {String(visit.data.recurrenceReference)} on {String(visit.data.recurrenceDate)}. Prior closure receipt: {String(visit.data.priorResolutionReceiptId)}.</p>}
          {visit.data.reopenReason&&<p>{replaced?'Replacement reason:':'Follow-up reason:'} {String(visit.data.reopenReason)}</p>}
        {canWrite&&visit.canArrive&&<button type="button" style={buttonStyles.secondary} disabled={working}
          onClick={()=>void save('/'+visit.id,'PATCH',()=>({action:'arrive',expectedVersion:visit.version}),'Server-stamped arrival recorded.',undefined,undefined,visit)}>Record my arrival now</button>}
        {canWrite&&visit.canHandBack&&<details><summary>Hand back this visit</summary>
          <form style={formStyle} onSubmit={e=>handBack(e,visit)}>
            <label>Handback reason <select name="reasonCode" defaultValue="" required><option value="" disabled>Choose a reason</option>
              {Object.entries(reasons).filter(([value])=>value!=='scheduled_window_missed'||visit.canReportMissedWindow===true).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
            <label>Internal detail <textarea name="detail" minLength={6} maxLength={300} required/></label>
            <button type="submit" style={buttonStyles.secondary} disabled={working}>Send to internal review</button>
          </form></details>}
        {canWrite&&visit.canSubmit&&<WarrantyRepairProofForm key={visit.id+':'+visit.version} busy={working} submit={e=>proof(e,visit)} returned={visit.proofReturns?.find(h=>h.id===visit.data.proofReturnId&&h.returnedVersion===visit.version)} priorReferences={visit.proofReturns?.map(h=>h.proofReference)??[]}/>}
        {canWrite&&canManage&&visit.id===visits[0]?.id&&visit.canAccept&&claimVersion!==undefined&&['reported','scheduled'].includes(claimStatus??'')&&<ConstructionWarrantyProofReturn tenantId={tenantId} projectId={projectId} claimId={claimId} claimVersion={claimVersion} visit={visit} disabled={nativeWorking||compoundPending||!!unverifiedArrival||!!unverifiedProof||!!unverifiedAcceptance} onPending={setProofReturnPending} onSaved={async()=>{if(!ctrl.current)return;const signal=ctrl.current.signal;setMessage('Exact repair documentation returned internally to technician. No homeowner response or new visit recorded.');try{const result=await api<{visits:Visit[]}>(base,{signal});if(!signal.aborted)setVisits(result.visits);}catch{if(!signal.aborted){setVisits(undefined);setError('Return confirmed. Reopen this warranty claim to see its current visit before recording another action.');}}}}/>}
        {canWrite&&canManage&&visit.id===visits[0]?.id&&visit.canAccept&&claimVersion!==undefined&&['reported','scheduled'].includes(claimStatus??'')&&<ConstructionWarrantyAcceptClose key={'accept-close:'+visit.id+':'+visit.version+':'+claimVersion} tenantId={tenantId} projectId={projectId} claimId={claimId} claimVersion={claimVersion} visit={visit} disabled={nativeWorking||proofReturnPending||!!unverifiedArrival||!!unverifiedProof||!!unverifiedAcceptance} onPending={setCompoundPending} onRecorded={id=>{setMessage('Confirmed independent repair acceptance and internal callback closure. Receipt '+id+'. Coverage did not change.');setVisits(undefined);onResolved?.();}}/>}
        {canWrite&&canManage&&visit.canAccept&&<details><summary>Record service acceptance</summary>
          <form style={formStyle} onSubmit={e=>accept(e,visit)}>
            <label>External acknowledgment reference <input name="ack" minLength={2} maxLength={240} required/></label>
            <label>Acknowledgment date <input name="ackDate" type="date" min={String(visit.data.proofSubmittedAt).slice(0,10)}
              max={new Date().toISOString().slice(0,10)} required/></label>
            <button type="submit" style={buttonStyles.secondary} disabled={working}>Save independent service acceptance</button>
          </form></details>}
        {canWrite&&canManage&&visit.id===visits[0]?.id&&visit.canDecline&&claimVersion!==undefined&&['reported','scheduled'].includes(claimStatus??'')&&<details><summary>Record homeowner-declined repair</summary>
          <form style={formStyle} onSubmit={e=>decline(e,visit)}>
            <p>Record a response actually received outside this app. This is an internal manager acknowledgment, not a verified homeowner signature or coverage decision. The callback remains open for a follow-up. Use a traceable reference and repair-specific reason; omit names, contact details and sensitive information.</p>
            <label>Homeowner response reference <input name="declineRef" minLength={2} maxLength={240} required/></label>
            <label>Response date <input name="declineDate" type="date" min={String(visit.data.proofSubmittedAt).slice(0,10)} max={new Date().toISOString().slice(0,10)} required/></label>
            <label>Reason homeowner declined <textarea name="declineReason" minLength={6} maxLength={400} required/></label>
            <label><input type="checkbox" required/> I reviewed the actual homeowner response</label>
            <button type="submit" style={buttonStyles.secondary} disabled={working}>Save declined repair acknowledgment</button>
          </form></details>}
        {canWrite&&canManage&&visit.id===visits[0]?.id&&visit.canResolve&&claimVersion!==undefined&&
          ['reported','scheduled'].includes(claimStatus??'')&&<details><summary>Resolve callback from accepted repair</summary>
          <form style={formStyle} onSubmit={e=>{
            e.preventDefault();const target=e.currentTarget;
            void save('/'+visit.id+'/resolve-callback','POST',()=>({expectedClaimVersion:claimVersion,expectedVisitVersion:visit.version}),
              'Callback resolved from this accepted repair. Coverage did not change.',target,onResolved);
          }}>
            <p>Use this exact accepted repair and its acknowledgment. No repair details need to be entered again.</p>
            <label><input type="checkbox" required/> I reviewed this repair and want to close the internal callback.</label>
            <button type="submit" style={buttonStyles.secondary} disabled={working}>Resolve from accepted repair</button>
          </form></details>}
        {visit.partsPending&&<p><strong>Actual parts preparation pending.</strong> Follow-up dispatch is blocked until the exact plan is independently reviewed.</p>}
        {canManage&&visit.data.handbackReasonCode==='parts_required'&&['handed_back','reopened'].includes(visit.status)&&<ConstructionWarrantyParts key={'parts:'+tenantId+':'+visit.id} tenantId={tenantId} projectId={projectId} claimId={claimId} visitId={visit.id} canWrite={canWrite} disabled={working} onChanged={()=>{const c=ctrl.current;if(c)void api<{visits:Visit[]}>(base,{signal:c.signal}).then(result=>{if(ctrl.current===c&&!c.signal.aborted)setVisits(result.visits);}).catch(()=>{if(ctrl.current===c&&!c.signal.aborted){setVisits(undefined);setError('Parts action confirmed. Reopen this claim to see current dispatch availability.');}});}}/>}
        {visit.holdReview&&<p><strong>{visit.holdReview.action==='hold'?'Manager hold · review on '+visit.holdReview.reviewOn:'Manager hold released'}</strong>
          {' · '}{visit.holdReview.reason}</p>}
        {!!visit.holdHistory?.length&&<details><summary>Manager hold history</summary><ol>{visit.holdHistory.map(h=><li key={h.id}>
          {h.action==='hold'?'Held until reviewed · '+h.reviewOn:'Released'} · {h.reason} · {stamp(h.createdAt)}
        </li>)}</ol></details>}
        {canWrite&&canManage&&visit.canReviewHold&&visit.id===visits[0]?.id&&claimVersion!==undefined&&
          ['reported','scheduled'].includes(claimStatus??'')&&<details><summary>Review handed-back visit</summary>
            <p>Keep this visit on hold while you resolve the recorded blocker. The review date does not schedule a visit, notify anyone, or change coverage.</p>
            {visit.canAmendHold&&<form style={formStyle} onSubmit={e=>hold(e,visit,'hold')}>
              <label>Internal review date <input name="reviewOn" type="date" min={new Date().toISOString().slice(0,10)} required/></label>
              <label>Hold reason <textarea name="holdReason" minLength={6} maxLength={400} required/></label>
              <button type="submit" style={buttonStyles.secondary} disabled={working}>Record internal hold</button>
            </form>}
            {visit.holdReview?.action==='hold'&&!visit.canReleaseHold&&<p>A different current manager must release this hold.</p>}
            {visit.holdReview?.action==='hold'&&visit.canReleaseHold&&<form style={formStyle} onSubmit={e=>hold(e,visit,'release')}>
              <label>Release reason <textarea name="holdReason" minLength={6} maxLength={400} required/></label>
              <button type="submit" style={buttonStyles.secondary} disabled={working}>Release internal hold</button>
            </form>}
          </details>}
        {canReplace&&<details><summary>Replace this unstarted visit</summary>{dispatch(visit,true)}</details>}
        {canWrite&&canReopen&&team.length>0&&(claimStatus!=='resolved'||visit.status==='accepted'&&claimVersion!==undefined)&&<details><summary>{claimStatus==='resolved'?'Record recurring repair concern':'Reopen this service visit'}</summary>{dispatch(visit)}</details>}
      </article>;
    })}
  </section>;
}
