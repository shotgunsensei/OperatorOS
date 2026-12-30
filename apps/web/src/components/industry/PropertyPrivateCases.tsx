'use client';
import PropertyCaseClarification from './PropertyCaseClarification';
import PropertyCaseMaintenance from './PropertyCaseMaintenance';
import PropertyCaseAcceptedNativeReview from './PropertyCaseAcceptedNativeReview';
import PropertyCaseDuplicateReview, {PropertyCaseClosedDuplicate} from './PropertyCaseDuplicateReview';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import { getActiveTenantId } from '@/lib/auth';
import {exactPrivateReport,exactPrivateFollowup,exactPrivateReview} from './property-private-exact-receipts';
import PropertyCaseAcknowledgment from './PropertyCaseAcknowledgment';
import PropertyOperations from './PropertyOperations';
import {useIndustryRecords} from './useIndustryRecords';
import PropertyVendorWork from './PropertyVendorWork';
import PropertyVendorOffersEntry from './PropertyVendorOffersEntry';
import PropertyPreventiveMaintenance from './PropertyPreventiveMaintenance';
import type {PreventiveNativeOrder} from './PropertyPreventiveWorkOrderDesk';
import PropertyOwnershipDesk from './PropertyOwnershipDesk';
import PropertyPolicyRecords from './PropertyPolicyRecords';
import PropertyBoardFollowthrough from './PropertyBoardFollowthrough';
import PropertyIssueCureDesk from './PropertyIssueCureDesk';
import PropertyArchitecturalReview from './PropertyArchitecturalReview';
import PropertyResidentArcIntake from './PropertyResidentArcIntake';
import {PropertyResidentAvailability} from './PropertyResidentAvailability';
import PropertyVendorCloseout from './PropertyVendorCloseout';
import PropertyBoardMinutes from './PropertyBoardMinutes';
import PropertyAdvisoryPollEntry from './PropertyAdvisoryPollEntry';
import PropertyGovernanceBudgetEntry from './PropertyGovernanceBudgetEntry';
import PropertyFinanceLedgerEntry from './PropertyFinanceLedgerEntry';
import PropertyPrivateEvidence from './PropertyPrivateEvidence';
import PropertyVendorHistoricalReferenceEntry from './PropertyVendorHistoricalReferenceEntry';
import PropertyArcConditionEntry from './PropertyArcConditionEntry';
import PropertyMaintenanceHandoffEntry from './PropertyMaintenanceHandoffEntry';
import PropertyAssessmentReviewDesk from './PropertyAssessmentReviewDesk';

type Status='received'|'under_review'|'closed';
type Receipt={id:string;status:Status;version:number;update:string|null};
type Review=Receipt & {description:string;internalNote:string|null;canReturnToRouting?:true;canCreateMaintenance?:true;maintenanceLink?:{workId:string|null;workStatus:string;canReviewAccepted?:true}};
type RouteItem=Receipt & {reviewerId:string|null;receivedAt?:string};
type RoutingBatch={requestId:string;reviewerId:string;entries:{id:string;expectedVersion:number;expectedReviewerId?:string|null}[]};
type RoutingBatchReceipt={requestId:string;reviewerId:string;assignments:{id:string;version:number}[]};
type ReviewStartBatch={requestId:string;entries:{id:string;expectedVersion:number}[]};
type ReviewStartReceipt={requestId:string;reviews:Receipt[]};
const progressStages={assessing:'The reviewer is assessing the work required.',visit_planning:'The reviewer is working on a suitable visit window.',parts_pending:'The reviewer is checking materials or parts needed for the repair.',work_in_progress:'The reported repair work is in progress.',verification_pending:'The repair is awaiting follow-up verification.',clarification_needed:'The reviewer needs further clarification before progressing the report.'} as const;
type ProgressStage=keyof typeof progressStages;
const startReviewUpdate='A reviewer has begun reviewing your report.';
const closureRequestNotes={
  resolved:'Resident requests reviewer closure: I believe the reported concern has been resolved. Please review before closing; this is not repair acceptance or a waiver.',
  no_longer_needed:'Resident requests reviewer closure: I no longer need action on this report. Please review before closing; this is not repair acceptance or a waiver.',
  duplicate:'Resident requests reviewer closure: I believe this duplicates another report. Please review before closing; this is not repair acceptance or a waiver.',
} as const;
type ClosureRequestReason=keyof typeof closureRequestNotes;
const closureReasonLabels={resolved:'I believe the concern has been resolved',no_longer_needed:'I no longer need action on this report',duplicate:'I believe this duplicates another report'} as const;

type ReturnDraft={id:string;version:number};
type ReturnReceipt={id:string;version:number;returnedToRouting:true};
type Unit={id:string;property:string;code:string};
type Choice={id:string;name:string};
type Mode='resident'|'reviewer'|'manager';
type Overview={units?:Unit[];reports?:Receipt[];assigned?:Receipt[];routing?:RouteItem[]};
type Followup={id:string;note:string;receivedAt:string};
type ClosureBasis={caseId:string;caseVersion:number;noteCount:number;digest:string|null};
type ClosureRequest={id:string;reason:ClosureRequestReason};
type Thread={caseId:string;notes:Followup[];closureBasis?:ClosureBasis;closureRequests?:ClosureRequest[]};
const reviewedThread=(item:Review,thread:Thread|null)=>{
  const basis=thread?.closureBasis;
  return thread?.caseId===item.id&&basis?.caseId===item.id&&basis.caseVersion===item.version&&basis.noteCount===thread.notes.length&&
    typeof basis.digest==='string'&&/^[a-f0-9]{64}$/.test(basis.digest)?basis.digest:null;
};
type CaseAccess={architecturalIntake?:boolean;portalOnly:boolean;canReview:boolean;canRoute?:boolean;followups?:boolean;canVendorWork?:boolean;canDispatchVendorWork?:boolean};
type Props={tenantId:string;mode:Mode;followups?:boolean;reviewerChoices?:Choice[];unitChoices?:Choice[];residentChoices?:Choice[]};
class CaseError extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
const root='/api/modules/hoa-property-management/private-cases';
const statuses={received:'Received',under_review:'Under review',closed:'Closed'};
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const dailyHero={...card,padding:'clamp(14px,3vw,24px)',background:'linear-gradient(100deg,#0b292cf7,#113a40de),url(/app-brand/hoa-property-management-hero.webp) center/cover #15373b',border:'1px solid #4d948a',color:'#f0fdfa',overflowWrap:'anywhere'} as const;
const split={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,20rem),1fr))',gap:space.md} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const label={display:'grid',gap:4} as const;
const text=(data:FormData,key:string)=>String(data.get(key)??'').trim();
const reference=(id:string)=>'/'+encodeURIComponent(id);
const fallback='Could not confirm the operation. Refresh and try again.';

async function request<T>(tenantId:string,path:string,signal:AbortSignal,method='GET',body?:unknown):Promise<T> {
  if(getActiveTenantId()!==tenantId) throw new CaseError(403,'Select this organization to open its workspace.');
  const res=await fetch(root+path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body!==undefined?{'Content-Type':'application/json'}:{})},
    ...(body!==undefined?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId) throw new CaseError(403,'Organization changed. Open the correct workspace.');
  if(!res.ok) {
    const messages:Record<number,string>={
      400:'Check the required fields.',
      401:'Sign in again to continue.',
      403:'This action is not available in your current role.',
      404:'This report or assignment is no longer available to you.',
      409:'The report changed. Refresh and try again.',
    };
    throw new CaseError(res.status,messages[res.status]??fallback);
  }
  const payload=await res.json() as T;
  if(getActiveTenantId()!==tenantId)throw new CaseError(403,'Organization changed. Open the correct workspace.');
  return payload;
}

/** Mount only on scoped HOA surfaces; no role authority is derived in the browser. */
export default function PropertyPrivateCases(props:Props) {
  return <Cases key={props.tenantId+':'+props.mode} {...props}/>;
}

function Cases({tenantId,mode,followups=false,reviewerChoices=[],unitChoices=[],residentChoices=[]}:Props) {
  const residentFormTitle=useId();
  const urgentTitle=useId();
  const urgentInstructions=useId();
  const [overview,setOverview]=useState<Overview|null>(null);
  const [selected,setSelected]=useState<Review|null>(null);
  const [thread,setThread]=useState<Thread|null>(null);
  const [reviewStatus,setReviewStatus]=useState<'under_review'|'closed'>('under_review');
  const [threadConfirmed,setThreadConfirmed]=useState(false);
  const [retryFollowup,setRetryFollowup]=useState(false);
  const [closureReason,setClosureReason]=useState<ClosureRequestReason|''>('');
  const [closureConfirmed,setClosureConfirmed]=useState(false);
  const [closureBasis,setClosureBasis]=useState<Receipt|null>(null);
  const followupForm=useRef<HTMLFormElement|null>(null);
  const pendingFollowup=useRef<{caseId:string;id:string;note:string}|null>(null);
  const [error,setError]=useState('');
  const [announcement,setAnnouncement]=useState('');
  const [busy,setBusy]=useState(false);
  const [retryReady,setRetryReady]=useState(false);
  const [receiptStatus,setReceiptStatus]=useState<Status|'all'>('all');
  const [routingNeedsRefresh,setRoutingNeedsRefresh]=useState(false);
  const [routingFilter,setRoutingFilter]=useState<'unassigned'|'unavailable'|'all'>('unassigned');
  const [batchSelection,setBatchSelection]=useState<string[]>([]);
  const [batchReviewer,setBatchReviewer]=useState('');
  const [batchConfirmed,setBatchConfirmed]=useState(false);
  const [batchRetry,setBatchRetry]=useState<RoutingBatch|null>(null);
  const [reviewStartRetry,setReviewStartRetry]=useState<ReviewStartBatch|null>(null);
  const [returnConfirmed,setReturnConfirmed]=useState(false);
  const [returnRetry,setReturnRetry]=useState<ReturnDraft|null>(null);
  const returnActive=useRef(false);
  const active=useRef<AbortController|null>(null);
  const residentForm=useRef<HTMLFormElement|null>(null);
  const unresolved=useRef<{id:string;unitId:string;description:string}|null>(null);
  const load=useCallback(async (signal:AbortSignal)=>{
    if(mode==='manager') return {routing:await request<RouteItem[]>(tenantId,'/routing'+(routingFilter==='all'?'':'?attention='+routingFilter),signal)};
    if(mode==='reviewer') return request<Overview>(tenantId,'/assigned',signal);
    return request<Overview>(tenantId,'/mine',signal);
  },[mode,tenantId,routingFilter]);

  const run=useCallback(async(operation:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current) return;
    const controller=new AbortController();
    active.current=controller;
    setBusy(true);setError('');
    try{await operation(controller.signal);}
    catch(problem){
      if(!controller.signal.aborted){
        if(problem instanceof CaseError && [401,403,404].includes(problem.status)){setSelected(null);setThread(null);}
        setError(problem instanceof CaseError?problem.message:fallback);
      }
    }finally{
      if(active.current===controller){
        active.current=null;
        if(!controller.signal.aborted)setBusy(false);
      }
    }
  },[]);

  useEffect(()=>{
    void run(async signal=>{const next=await load(signal);if(!signal.aborted)setOverview(next);});
    return ()=>{
      active.current?.abort();
      active.current=null;
      unresolved.current=null;
      pendingFollowup.current=null;
    };
  },[load,run]);

  function refresh() {
    setBatchSelection([]);setBatchConfirmed(false);setBatchRetry(null);setReviewStartRetry(null);
    setSelected(null);setThread(null);setAnnouncement('');setClosureReason('');setClosureConfirmed(false);setClosureBasis(null);
    void run(async signal=>{const next=await load(signal);if(!signal.aborted){setOverview(next);setRoutingNeedsRefresh(false);}});
  }
  function submitReport(event?:FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if(event && !unresolved.current) {
      const data=new FormData(event.currentTarget);
      unresolved.current={id:crypto.randomUUID(),unitId:text(data,'unit'),description:text(data,'description')};
    }
    const draft=unresolved.current;
    if(!draft)return;
    void run(async signal=>{
      try {
        const saved=await request<Receipt>(tenantId,reference(draft.id),signal,'PUT',{unitId:draft.unitId,description:draft.description});
        if(signal.aborted)return;
        if(!exactPrivateReport(saved,draft.id))throw new Error('The exact private report receipt could not be verified.');
        unresolved.current=null;setRetryReady(false);residentForm.current?.reset();
        setOverview(current=>({...current,reports:[saved,...(current?.reports??[]).filter(row=>row.id!==saved.id)].slice(0,100)}));
        setReceiptStatus('all');
        setAnnouncement('Private report received. Reference '+saved.id);
      } catch(problem) {
        if(!signal.aborted){
          if(problem instanceof CaseError && [400,403,404,409].includes(problem.status)){
            unresolved.current=null;
            setRetryReady(false);
          } else {
            setRetryReady(true);
            if(!(problem instanceof CaseError)||problem.status!==401){
              setError('Could not confirm whether your private report was received. For routine concerns, retry the same report below.');
              return;
            }
          }
        }
        throw problem;
      }
    });
  }
  function setResident(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    const unit=text(fields,'unit'),person=text(fields,'person'),enabled=text(fields,'access')==='grant';
    void run(async signal=>{
      await request<{active:boolean}>(tenantId,'/residency'+reference(unit)+reference(person),signal,'PUT',{active:enabled});
      if(!signal.aborted)setAnnouncement(enabled?'Private report access granted for this unit.':'Private report access removed for this unit.');
    });
  }
  function limitToPortal(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    if(data.get('confirm')!=='on')return;
    const userId=text(data,'limitedPerson');
    void run(async signal=>{
      await request<{portalOnly:boolean}>(tenantId,'/portal-only'+reference(userId),signal,'PUT',{});
      if(!signal.aborted)setAnnouncement('This account is restricted to the private property portal.');
    });
  }
  function route(event:FormEvent<HTMLFormElement>,item:RouteItem) {
    event.preventDefault();
    if(routingNeedsRefresh||batchRetry)return;
    const user=text(new FormData(event.currentTarget),'reviewer')||null;
    const recovering=routingFilter==='unavailable';
    if(recovering&&(!user||user===item.reviewerId||!item.reviewerId||new FormData(event.currentTarget).get('recoverConfirmed')!=='on'))return;
    const same=user===item.reviewerId;
    const version=item.version+(same?0:1);
    const exact=(row:Partial<RouteItem>|null|undefined)=>row?.id===item.id&&row.reviewerId===user&&
      row.version===version&&row.status===item.status;
    setAnnouncement('');
    void run(async signal=>{
      let confirmed=false;
      try{
        const saved=await request<RouteItem>(tenantId,reference(item.id)+(recovering?'/replace-unavailable-reviewer':'/reviewer'),signal,'PUT',{expectedVersion:item.version,reviewerId:user,...(recovering?{expectedReviewerId:item.reviewerId,confirmed:true}:{})});
        confirmed=exact(saved);
      }catch(problem){
        if(signal.aborted)return;
        if(problem instanceof CaseError&&[400,401,403,404,409].includes(problem.status)){
          if([401,403,404].includes(problem.status))setOverview(null);
          if(problem.status===409)setRoutingNeedsRefresh(true);
          throw problem;
        }
      }
      if(!confirmed){
        try{
          const rows=await request<RouteItem[]>(tenantId,'/routing',signal);
          const matches=rows.filter(row=>row.id===item.id);
          confirmed=matches.length===1&&exact(matches[0]);
        }catch(problem){
          if(signal.aborted)return;
          if(problem instanceof CaseError&&[401,403,404].includes(problem.status)){
            setOverview(null);
            throw problem;
          }
        }
      }
      if(signal.aborted)return;
      if(!confirmed){
        setRoutingNeedsRefresh(true);
        setError('The exact reviewer assignment could not be confirmed. Refresh cases before making another change.');
        return;
      }
      // After exact confirmation, never leave the old actionable row on a failed reload.
      setOverview(null);setBatchSelection([]);setBatchConfirmed(false);
      setAnnouncement(same?(user?'Reviewer already assigned.':'Case already unassigned.'):user?'Reviewer assigned.':'Assignment removed.');
      const next=await load(signal);
      if(!signal.aborted){setOverview(next);setRoutingNeedsRefresh(false);}
    });
  }
  function routeBatch(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(routingNeedsRefresh||batchRetry||!batchConfirmed||!batchReviewer||batchSelection.length<2||batchSelection.length>20)return;
    const rows=(overview?.routing??[]).filter(row=>batchSelection.includes(row.id)&&row.status!=='closed'&&row.reviewerId!==batchReviewer&&(routingFilter==='all'||row.reviewerId===null));
    if(rows.length!==batchSelection.length){setRoutingNeedsRefresh(true);return;}
    commitBatch({requestId:crypto.randomUUID(),reviewerId:batchReviewer,entries:rows.map(row=>({id:row.id,expectedVersion:row.version,...(routingFilter==='all'?{expectedReviewerId:row.reviewerId}:{} )}))});
  }
  function commitBatch(draft:RoutingBatch){
    setAnnouncement('');
    void run(async signal=>{
      try{
        const saved=await request<RoutingBatchReceipt>(tenantId,'/routing-batch'+reference(draft.requestId),signal,'PUT',
          {reviewerId:draft.reviewerId,entries:draft.entries,confirmed:true});
        if(signal.aborted)return;
        if(saved.requestId!==draft.requestId||saved.reviewerId!==draft.reviewerId||
          !Array.isArray(saved.assignments)||saved.assignments.length!==draft.entries.length||
          !draft.entries.every(entry=>saved.assignments.filter(row=>row.id===entry.id&&row.version===entry.expectedVersion+1).length===1))
          throw new Error('The exact routing batch receipt could not be verified.');
        setBatchRetry(null);setBatchSelection([]);setBatchConfirmed(false);setOverview(null);
        setAnnouncement(draft.entries.some(e=>e.expectedReviewerId)?'Routed '+draft.entries.length+' private cases to the selected reviewer. Existing status and notes unchanged. No notices were sent.':'Assigned '+draft.entries.length+' private cases to the selected reviewer. No notices were sent.');
      }catch(problem){
        if(signal.aborted)return;
        if(problem instanceof CaseError&&[400,401,403,404,409].includes(problem.status)){
          setBatchRetry(null);setBatchConfirmed(false);setRoutingNeedsRefresh(true);
          if([401,403,404].includes(problem.status))setOverview(null);
          throw problem;
        }
        setBatchRetry(draft);
        throw new CaseError(503,'The exact batch outcome could not be confirmed. Recheck the same batch below without creating another assignment.');
      }
      const next=await load(signal);
      if(!signal.aborted){setOverview(next);setRoutingNeedsRefresh(false);}
    });
  }
  function startReviewBatch(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(selected||reviewStartRetry||!batchConfirmed||batchSelection.length<2||batchSelection.length>20)return;
    const rows=(overview?.assigned??[]).filter(row=>batchSelection.includes(row.id)&&row.status==='received'&&row.update===null);
    if(rows.length!==batchSelection.length){setError('The selected reports changed. Refresh cases.');return;}
    commitReviewStart({requestId:crypto.randomUUID(),entries:rows.map(row=>({id:row.id,expectedVersion:row.version}))});
  }
  function commitReviewStart(draft:ReviewStartBatch){
    setAnnouncement('');
    void run(async signal=>{
      try{
        const saved=await request<ReviewStartReceipt>(tenantId,'/review-start-batch'+reference(draft.requestId),signal,'PUT',
          {entries:draft.entries,confirmed:true});
        if(signal.aborted)return;
        if(saved.requestId!==draft.requestId||!Array.isArray(saved.reviews)||saved.reviews.length!==draft.entries.length||
          !draft.entries.every(entry=>saved.reviews.filter(row=>row.id===entry.id&&row.version===entry.expectedVersion+1&&
            row.status==='under_review'&&row.update===startReviewUpdate).length===1))throw new Error('Unconfirmed review batch');
        setReviewStartRetry(null);setBatchSelection([]);setBatchConfirmed(false);
        setOverview(current=>({...current,assigned:(current?.assigned??[]).map(row=>saved.reviews.find(changed=>changed.id===row.id)??row)}));
        setAnnouncement('Review started for '+draft.entries.length+' reports. No notices were sent.');
      }catch(problem){
        if(signal.aborted)return;
        if(problem instanceof CaseError&&[400,401,403,404,409].includes(problem.status)){
          setReviewStartRetry(null);setBatchConfirmed(false);setBatchSelection([]);setOverview(null);throw problem;
        }
        setReviewStartRetry(draft);
        throw new CaseError(503,'Could not confirm the start-review batch. Recheck the exact same selected reviews.');
      }
    });
  }
  const threadPath=(id:string)=>reference(id)+'/follow-ups';
  async function readThread(id:string,signal:AbortSignal,forClosure=false) {
    const result=await request<{followups:Followup[];closureBasis?:ClosureBasis;closureRequests?:ClosureRequest[]}>(tenantId,threadPath(id)+(forClosure?'?forClosure=1':''),signal);
    if(!signal.aborted)setThread({caseId:id,notes:result.followups,closureBasis:result.closureBasis,closureRequests:result.closureRequests});
  }
  function openFollowups(id:string) {
    setThread(null);setClosureReason('');setClosureConfirmed(false);setClosureBasis(null);
    void run(signal=>readThread(id,signal));
  }
  function prepareClosure(row:Receipt){
    if(mode!=='resident'||thread?.caseId!==row.id||busy||retryFollowup)return;
    setClosureBasis(null);setClosureReason('');setClosureConfirmed(false);
    void run(async signal=>{
      const current=await request<Receipt>(tenantId,reference(row.id),signal);
      if(!exactPrivateReport(current,row.id)||current.status==='closed')throw new CaseError(409,'The report is no longer open. Refresh its receipt.');
      await readThread(row.id,signal);
      if(!signal.aborted){setClosureBasis(current);setOverview(prior=>({...prior,reports:prior?.reports?.map(item=>item.id===row.id?current:item)}));}
    });
  }
  function requestClosure(event:FormEvent<HTMLFormElement>,row:Receipt){
    event.preventDefault();
    if(mode!=='resident'||!closureReason||!closureConfirmed||retryFollowup||busy||row.status==='closed'||thread?.caseId!==row.id||closureBasis?.id!==row.id||closureBasis.version!==row.version)return;
    const reason=closureReason,note=closureRequestNotes[reason];
    if(thread.notes.some(item=>item.note===note))return;
    void run(async signal=>{
      try{
        const current=await request<{caseId:string;followup:Followup}>(tenantId,reference(row.id)+'/request-closure',signal,'PUT',{expectedVersion:row.version,reason,confirmed:true});
        if(current.caseId!==row.id||!exactPrivateFollowup(current.followup,current.followup?.id,note))throw new Error('The request could not be verified.');
        const [receipt,notes]=await Promise.all([
          request<Receipt>(tenantId,reference(row.id),signal),request<{followups:Followup[]}>(tenantId,threadPath(row.id),signal),
        ]);
        if(!exactPrivateReport(receipt,row.id)||!Array.isArray(notes.followups)||!notes.followups.some(item=>exactPrivateFollowup(item,current.followup.id,note)))throw new Error('The exact request readback could not be verified.');
        if(signal.aborted)return;
        setOverview(prior=>({...prior,reports:prior?.reports?.map(item=>item.id===row.id?receipt:item)}));
        setThread({caseId:row.id,notes:notes.followups});setClosureReason('');setClosureConfirmed(false);setClosureBasis(null);
        setAnnouncement('Closure request recorded privately. Only the assigned reviewer can decide whether to close the report.');
      }catch(problem){
        if(!signal.aborted){setThread(null);setClosureConfirmed(false);setClosureReason('');setClosureBasis(null);}
        throw problem instanceof CaseError?problem:new CaseError(409,'The request could not be confirmed. Reopen follow-ups and check whether it is already recorded before trying again.');
      }
    });
  }
  function sendFollowup(caseId:string,event?:FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if(event && !pendingFollowup.current) {
      pendingFollowup.current={caseId,id:crypto.randomUUID(),note:text(new FormData(event.currentTarget),'followup')};
    }
    const draft=pendingFollowup.current;
    if(!draft||draft.caseId!==caseId)return;
    void run(async signal=>{
      try{
        const saved=await request<Followup>(tenantId,threadPath(caseId)+reference(draft.id),signal,'PUT',{note:draft.note});
        if(signal.aborted)return;
        if(!exactPrivateFollowup(saved,draft.id,draft.note))throw new Error('The exact follow-up receipt could not be verified.');
        pendingFollowup.current=null;setRetryFollowup(false);followupForm.current?.reset();
        setThread(current=>current?.caseId===caseId?{caseId,notes:[...current.notes.filter(row=>row.id!==saved.id),saved]}:current);
        setAnnouncement('Follow-up received.');
        setClosureBasis(null);setClosureReason('');setClosureConfirmed(false);
      }catch(problem){
        if(!signal.aborted){
          if(problem instanceof CaseError&&[400,401,403,404,409].includes(problem.status)){
            pendingFollowup.current=null;setRetryFollowup(false);
          }else setRetryFollowup(true);
        }
        throw problem;
      }
    });
  }
  const noteList=(notes:Followup[])=>notes.length?<ul style={{paddingInlineStart:20}}>
    {notes.map(note=><li key={note.id}><time dateTime={note.receivedAt}>{new Date(note.receivedAt).toLocaleString()}</time><p style={wrap}>{note.note}</p></li>)}
  </ul>:<p>No follow-ups yet.</p>;

  function openReview(id:string) {
    setSelected(null);setThread(null);setReviewStatus('under_review');setThreadConfirmed(false);setReturnConfirmed(false);
    void run(async signal=>{
      const detail=await request<Review>(tenantId,reference(id)+'/review',signal);
      if(signal.aborted)return;
      if(!exactPrivateReview(detail,id))throw new CaseError(409,'The returned private report did not match the selected review. Reopen the assigned report.');
      if(followups)await readThread(id,signal,detail.status!=='closed');
      if(!signal.aborted)setSelected(detail);
    });
  }
  function decideClosure(event:FormEvent<HTMLFormElement>,item:Review){
    event.preventDefault();const fields=new FormData(event.currentTarget),digest=reviewedThread(item,thread),id=text(fields,'requestId'),decision=text(fields,'decision'),reason=text(fields,'reason');
    if(mode!=='reviewer'||busy||item.status!=='under_review'||!digest||fields.get('confirm')!=='on'||!thread?.closureRequests?.some(row=>row.id===id)||!['close','continue'].includes(decision)||reason.length<3||reason.length>240)return;
    const update=(decision==='close'?'Closure request reviewed; report closed. ':'Closure request reviewed; report remains open. ')+reason;
    void run(async signal=>{
      try{
        const receipt=await request<Receipt>(tenantId,reference(item.id)+'/closure-decision',signal,'PUT',{expectedVersion:item.version,digest,requestId:id,decision,reason,reviewConfirmed:true});
        if(!exactPrivateReport(receipt,item.id)||receipt.version!==item.version+1||receipt.status!==(decision==='close'?'closed':'under_review')||receipt.update!==update)throw new Error('Unconfirmed closure decision');
        if(signal.aborted)return;
        setSelected(null);setThread(null);setThreadConfirmed(false);
        setOverview(current=>({...current,assigned:(current?.assigned??[]).map(row=>row.id===receipt.id?receipt:row)}));
        setAnnouncement(decision==='close'?'Reviewed closure request; report closed.':'Reviewed closure request; report remains open.');
      }catch(cause){
        if(!signal.aborted){setSelected(null);setThread(null);setThreadConfirmed(false);}
        throw cause instanceof CaseError?cause:new CaseError(409,'The decision could not be confirmed. Reopen the exact assigned report before another action.');
      }
    });
  }

  function saveReview(event:FormEvent<HTMLFormElement>,item:Review) {
    event.preventDefault();const fields=new FormData(event.currentTarget),status=text(fields,'status');
    const acknowledge=status==='closed'&&followups&&thread?.caseId===item.id&&thread.notes.length>0;
    const digest=acknowledge?reviewedThread(item,thread):null;
    if(acknowledge&&(!digest||!threadConfirmed)){setError('Review the current follow-ups before closing.');return;}
    void run(async signal=>{
      let receipt:Receipt;
      try{
        receipt=await request<Receipt>(tenantId,reference(item.id)+'/review',signal,'PATCH',{
          expectedVersion:item.version,status,residentUpdate:text(fields,'update'),internalNote:text(fields,'internal')||null,
          ...(digest?{followupReview:{digest,confirmed:true}}:{}),
        });
      }catch(cause){
        if(!signal.aborted&&cause instanceof CaseError&&cause.status===409){setSelected(null);setThread(null);setThreadConfirmed(false);}
        throw cause;
      }
      if(signal.aborted)return;
      setSelected(null);
      setOverview(current=>({...current,assigned:(current?.assigned??[]).map(row=>row.id===receipt.id?receipt:row)}));
      setAnnouncement('Review saved.');
    });
  }

  function returnReview(draft:ReturnDraft){
    if(mode!=='reviewer'||returnActive.current||active.current)return;
    returnActive.current=true;setSelected(null);setThread(null);setThreadConfirmed(false);setReturnConfirmed(false);setAnnouncement('');
    void run(async signal=>{
      try{
        const saved=await request<ReturnReceipt>(tenantId,reference(draft.id)+'/return-to-routing',signal,'PUT',{
          expectedVersion:draft.version,returnConfirmed:true,
        });
        if(signal.aborted)return;
        if(saved.id!==draft.id||saved.version!==draft.version+1||saved.returnedToRouting!==true)throw Error('Unconfirmed case return');
        setReturnRetry(null);
        setOverview(current=>({...current,assigned:(current?.assigned??[]).filter(row=>row.id!==draft.id)}));
        setAnnouncement('Review returned to manager routing. The resident’s update did not change.');
      }catch(problem){
        if(signal.aborted)return;
        if(problem instanceof CaseError&&[400,401,403,404,409].includes(problem.status)){
          setReturnRetry(null);
          throw problem;
        }
        setReturnRetry(draft);
        setError('Could not confirm whether this review was returned. Retry the same case return.');
      }finally{returnActive.current=false;}
    });
  }

  const reports=overview?.reports??[];
  const matchesReceipt=(row:Receipt)=>receiptStatus==='all'||row.status===receiptStatus;
  // Keep the same keyed row mounted while its follow-up form has focus or a draft.
  const visibleReports=reports.filter(row=>matchesReceipt(row)||thread?.caseId===row.id);
  const closingWithNotes=reviewStatus==='closed'&&followups&&selected&&thread?.caseId===selected.id&&thread.notes.length>0;
  const mayConfirm=Boolean(closingWithNotes&&selected&&reviewedThread(selected,thread));
  return <section style={{display:'grid',gap:space.md}} aria-label="Private property case workspace">
    <header style={card}>
      <h1 style={{margin:0}}>{mode==='resident'?'Private concerns':mode==='manager'?'Route private cases':'Assigned private reviews'}</h1>
      <p style={{margin:0,color:semantic.textMuted}}>{mode==='resident'?'Report a concern and track the status privately. Not an emergency service.':
        mode==='manager'?'Designate a reviewer. This queue does not show the report or board notes.':'Only open cases that you are assigned to review.'}</p>
      <button type="button" disabled={busy||retryFollowup||Boolean(returnRetry)} style={buttonStyles.secondary} onClick={refresh}>Refresh cases</button>
    </header>
    {mode==='resident'&&<section aria-labelledby={urgentTitle}
      style={{...card,borderInlineStart:`3px solid ${semantic.accentWarning}`}}>
      <h2 id={urgentTitle} style={{margin:0,fontSize:'1rem'}}>Need urgent help?</h2>
      <p id={urgentInstructions} style={{margin:0}}>
        If anyone is in immediate danger, call local emergency services. For an urgent building issue, use your property’s published emergency contact if available.
        {' '}This portal is for routine reports and is not monitored for immediate response. Do not wait for a reply here.
      </p>
    </section>}
    {busy&&<p role="status">Working…</p>}
    {error&&<p role="alert">{error}</p>}
    {announcement&&<p role="status" style={wrap}>{announcement}</p>}
    {returnRetry&&<button type="button" style={buttonStyles.primary} disabled={busy}
      onClick={()=>returnReview(returnRetry)}>Retry the same case return</button>}
    {overview&&mode==='resident'&&<div style={split}>
      <form ref={residentForm} aria-labelledby={residentFormTitle} style={card} onSubmit={submitReport}>
        <h2 id={residentFormTitle} style={{margin:0}}>Send a private concern</h2>
        {!overview.units?.length?<p>No units are linked to your account. Ask your property manager to verify your access.</p>:<>
          <label style={label}>Unit<select name="unit" required defaultValue="" disabled={busy||retryReady}>
            <option value="" disabled>Select a unit</option>
            {overview.units.map(unit=><option key={unit.id} value={unit.id}>{unit.property} · {unit.code}</option>)}
          </select></label>
          <label style={label}>Concern<textarea name="description" aria-describedby={urgentInstructions} required minLength={10} maxLength={2000}
            rows={6} disabled={busy||retryReady}/></label>
          {retryReady?<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>submitReport()}>Retry the same report</button>:
            <button style={buttonStyles.primary} disabled={busy}>Send private report</button>}
          {retryReady&&<p>The first attempt may already be saved. Retrying keeps the original reference.</p>}
        </>}
      </form>
      <section style={card} aria-label="Your report receipts">
        <h2 style={{margin:0}}>Your report receipts</h2>
        {reports.length>0&&<label style={label}>Receipt status
          <select value={receiptStatus} disabled={busy||retryFollowup||retryReady} style={{minHeight:44,maxWidth:'100%'}}
            onChange={event=>setReceiptStatus(event.currentTarget.value as Status|'all')}>
            <option value="all">All statuses</option>
            <option value="received">Received</option>
            <option value="under_review">Under review</option>
            <option value="closed">Closed</option>
          </select>
        </label>}
        {!reports.length?<p>No report receipts to show.</p>:
          !reports.some(matchesReceipt)&&<p role="status">No receipts match this status.</p>}
        {visibleReports.length>0&&<ul style={{display:'grid',gap:space.sm,paddingInlineStart:20}}>
          {visibleReports.map(row=><li key={row.id} style={wrap}><strong>{statuses[row.status]}</strong>
            {!matchesReceipt(row)&&<p>Open follow-up kept visible</p>}
            <div>Reference: {row.id}</div>{row.update&&<p>{row.update}</p>}
            <PropertyPrivateEvidence tenantId={tenantId} kind="repair_photo" sourceId={row.id}/>
            {followups&&<PropertyCaseClarification key={'clarify:'+row.id+':'+row.version} tenantId={tenantId} item={row} mode="resident" disabled={busy||retryFollowup||retryReady} onChanged={refresh}/>}
            {row.update&&<PropertyCaseAcknowledgment key={row.id+':'+row.version} tenantId={tenantId} item={row} mode="resident" disabled={busy||retryFollowup||retryReady}/>}
            {followups&&<button type="button" style={buttonStyles.secondary} disabled={busy||retryFollowup}
              onClick={()=>openFollowups(row.id)}>View follow-ups</button>}
            {followups&&thread?.caseId===row.id&&<section aria-label="Private follow-ups" style={card}>
              {noteList(thread.notes)}
              {row.status!=='closed'&&<form ref={followupForm} onSubmit={event=>sendFollowup(row.id,event)} style={label}>
                <label style={label}>Follow-up note<textarea name="followup" required maxLength={1500} rows={3} disabled={busy||retryFollowup}/></label>
                <small>Only you and the reviewer assigned to this report can see the note.</small>
                {retryFollowup?<button type="button" style={buttonStyles.primary} disabled={busy}
                  onClick={()=>sendFollowup(row.id)}>Retry the same follow-up</button>:
                  <button style={buttonStyles.primary} disabled={busy}>Send follow-up</button>}
              </form>}
            {row.status!=='closed'&&<form style={label} aria-label="Request reviewer closure" onSubmit={event=>requestClosure(event,row)}>
                  <h3 style={{margin:0}}>No further action needed?</h3>
                  <p style={{margin:0}}>You can request closure privately. The original report and follow-ups stay on record; a reviewer still decides whether the report should close.</p>
                  {thread.notes.some(note=>Object.values(closureRequestNotes).some(value=>value===note.note))&&<p role="status">A closure request is already recorded in this thread. If circumstances change, add a follow-up.</p>}
                  {closureBasis?.id!==row.id?<button type="button" style={buttonStyles.secondary} disabled={busy||retryFollowup} onClick={()=>prepareClosure(row)}>Check current report for closure request</button>:<>
                  <p>Current status: {statuses[closureBasis.status]} · version {closureBasis.version}</p>
                  <label style={label}>Reason for requesting closure<select required value={closureReason} disabled={busy||retryFollowup} onChange={event=>{setClosureReason(event.target.value as ClosureRequestReason|'');setClosureConfirmed(false);}}>
                    <option value="">Choose the current reason</option>{Object.entries(closureReasonLabels).map(([key,value])=><option key={key} value={key} disabled={thread.notes.some(note=>note.note===closureRequestNotes[key as ClosureRequestReason])}>{value}</option>)}
                  </select></label>
                  <label><input type="checkbox" required checked={closureConfirmed} disabled={busy||retryFollowup||!closureReason} onChange={event=>setClosureConfirmed(event.target.checked)}/> I am requesting reviewer closure, not certifying repairs or waiving rights.</label>
                  <button type="submit" style={buttonStyles.secondary} disabled={busy||retryFollowup||!closureReason||!closureConfirmed}>Request reviewer closure</button></>}
                </form>}
              </section>}</li>)}
        </ul>}
      </section>
    </div>}
    {overview&&mode==='manager'&&<div style={split}>
      <section style={card} aria-label="Resident reporting access">
        <h2 style={{margin:0}}>Resident reporting access</h2>
        {!unitChoices.length||!residentChoices.length?<p>Link a verified unit and resident from the authorized directory to manage reporting access.</p>:
          <form style={label} onSubmit={setResident}>
            <label style={label}>Unit<select name="unit" defaultValue="" required disabled={busy}>
              <option value="" disabled>Select a unit</option>{unitChoices.map(choice=><option value={choice.id} key={choice.id}>{choice.name}</option>)}
            </select></label>
            <label style={label}>Resident<select name="person" defaultValue="" required disabled={busy}>
              <option value="" disabled>Select a resident</option>{residentChoices.map(choice=><option value={choice.id} key={choice.id}>{choice.name}</option>)}
            </select></label>
            <label style={label}>Private reporting access<select name="access" defaultValue="grant" disabled={busy}>
              <option value="grant">Grant access</option><option value="revoke">Remove access</option>
            </select></label>
            <small>Granting resident reporting also limits this account to the private portal. Removing residency does not restore operations access; any old same-unit reviewer assignment is also cleared so private access cannot return accidentally.</small>
            <button style={buttonStyles.primary} disabled={busy}>Save resident access</button>
          </form>}
        {!!unitChoices.length&&<ResidencyRevocationDesk tenantId={tenantId} units={unitChoices} disabled={busy} onChanged={refresh}/>}
        {!!residentChoices.length&&<details>
          <summary>Restrict a vendor or reviewer to the portal</summary>
          <form style={label} onSubmit={limitToPortal}>
            <label style={label}>Account<select name="limitedPerson" defaultValue="" required disabled={busy}>
              <option value="" disabled>Select an account</option>{residentChoices.map(choice=><option value={choice.id} key={choice.id}>{choice.name}</option>)}
            </select></label>
            <label><input name="confirm" type="checkbox" required disabled={busy}/> Keep this account out of the general HOA workspace.</label>
            <small>This does not grant access to reports. A reviewer still needs an explicit case assignment.</small>
            <button style={buttonStyles.secondary} disabled={busy}>Restrict account</button>
          </form>
        </details>}
      </section>
      <section style={card} aria-label="Case routing queue">
      <label style={label}>Case queue<select value={routingFilter} disabled={busy||Boolean(batchRetry)} onChange={event=>{
        setOverview(null);setAnnouncement('');setBatchSelection([]);setBatchConfirmed(false);setRoutingFilter(event.target.value==='all'?'all':event.target.value==='unavailable'?'unavailable':'unassigned');
      }}>
        <option value="unassigned">Needs a reviewer (oldest first)</option><option value="unavailable">Assigned reviewer unavailable</option><option value="all">All open cases</option>
      </select></label>
      {routingFilter==='unassigned'&&<small>Up to 100 open reports from active units, oldest first. No report content is shown.</small>}
      {routingFilter==='unavailable'&&<small>Up to 100 active-unit reports assigned to an inactive, missing or viewer-only reviewer. Choose an eligible replacement. No report content is shown or notice sent.</small>}
      {!overview.routing?.length&&<p>{routingFilter==='unassigned'?'No open reports from active units are awaiting a reviewer.':routingFilter==='unavailable'?'No open reports with an unavailable member were found.':'No open cases to show.'}</p>}
      {routingFilter!=='unavailable'&&((overview.routing?.length??0)>=2||batchRetry)&&<form style={card} aria-label="Route selected private cases" onSubmit={routeBatch}>
        <h3 style={{margin:0}}>Route several cases together</h3>
        <small>{routingFilter==='all'?'Choose 2–20 open cases and one eligible replacement reviewer different from their existing assignments. Reassignment ends the former reviewer’s access immediately; existing case status and notes remain.':'Choose 2–20 unassigned cases and one eligible reviewer.'} Every exact assignment is checked again; if any changed, none are assigned. No report content or notifications.</small>
        {overview.routing?.filter(row=>routingFilter==='all'||row.reviewerId===null).map(row=><label key={row.id} style={wrap}>
          <input type="checkbox" checked={batchSelection.includes(row.id)} disabled={busy||routingNeedsRefresh||Boolean(batchRetry)||row.reviewerId===batchReviewer||(!batchSelection.includes(row.id)&&batchSelection.length>=20)}
            onChange={event=>{const checked=event.target.checked;setBatchConfirmed(false);setBatchSelection(current=>checked?[...current,row.id]:current.filter(id=>id!==row.id));}}/>
          {' '+row.id+' — '+statuses[row.status]}{routingFilter==='all'&&' · '+(row.reviewerId?(reviewerChoices.find(person=>person.id===row.reviewerId)?.name??'Existing reviewer'):'Unassigned')}
        </label>)}
        <label style={label}>Batch reviewer<select value={batchReviewer} required disabled={busy||routingNeedsRefresh||Boolean(batchRetry)}
          onChange={event=>{const next=event.target.value;setBatchReviewer(next);setBatchConfirmed(false);setBatchSelection(prior=>prior.filter(id=>!overview.routing?.some(row=>row.id===id&&row.reviewerId===next)));}}>
          <option value="">Select a reviewer</option>{reviewerChoices.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
        </select></label>
        <label><input type="checkbox" checked={batchConfirmed} required disabled={busy||routingNeedsRefresh||Boolean(batchRetry)}
          onChange={event=>setBatchConfirmed(event.target.checked)}/> Confirm these exact assignments.</label>
        <button style={buttonStyles.primary} disabled={busy||routingNeedsRefresh||Boolean(batchRetry)||!batchConfirmed||!batchReviewer||batchSelection.length<2}>
          Assign {batchSelection.length} selected cases together
        </button>
        {batchRetry&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>commitBatch(batchRetry)}>Recheck same routing batch</button>}
      </form>}
      {overview.routing?.map(row=><form key={row.id+':'+row.version} aria-label={'Private case '+row.id} style={card} onSubmit={event=>route(event,row)}>
        <strong style={wrap}>{row.id} · {statuses[row.status]}</strong>
        {row.receivedAt&&<small>Received <time dateTime={row.receivedAt}>{row.receivedAt.slice(0,10)}</time> UTC</small>}
        <label style={label}>Designated reviewer<select name="reviewer" defaultValue={routingFilter==='unavailable'?'':row.reviewerId??''} disabled={busy||routingNeedsRefresh||Boolean(batchRetry)}>
          <option value="">{routingFilter==='unavailable'?'Select replacement reviewer':'No reviewer'}</option>
          {routingFilter!=='unavailable'&&row.reviewerId&&!reviewerChoices.some(person=>person.id===row.reviewerId)&&<option value={row.reviewerId}>Existing assignment</option>}
          {reviewerChoices.filter(person=>routingFilter!=='unavailable'||person.id!==row.reviewerId).map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
        </select></label>
        {routingFilter==='unavailable'&&<label><input name="recoverConfirmed" type="checkbox" required disabled={busy||routingNeedsRefresh}/> Replace only this currently unavailable assignment, keeping current status and private evidence.</label>}
        <button style={buttonStyles.primary} disabled={busy||routingNeedsRefresh||Boolean(batchRetry)}>{routingFilter==='unavailable'?'Replace unavailable reviewer':'Save reviewer assignment'}</button>
      </form>)}
    </section></div>}
    {overview&&mode==='reviewer'&&<div style={split}>
      <section style={card} aria-label="Assigned reports">
        {!overview.assigned?.length&&<p>No private cases are assigned to you.</p>}
        {!selected&&!returnRetry&&!reviewStartRetry&&<RepairProgressDesk tenantId={tenantId} assigned={overview.assigned??[]} disabled={busy} onChanged={refresh}/>}
        {!selected&&!returnRetry&&((overview.assigned?.filter(row=>row.status==='received'&&row.update===null).length??0)>=2||reviewStartRetry)&&
          <form style={card} aria-label="Begin selected private reviews" onSubmit={startReviewBatch}>
            <h3 style={{margin:0}}>Start reviewing several new reports</h3>
            <small>Choose 2–20 reports already assigned to you. Each moves to Under review and shows only this fixed resident update: "{startReviewUpdate}" This does not close any report or notify anyone.</small>
            {overview.assigned?.filter(row=>row.status==='received'&&row.update===null).map(row=><label key={row.id} style={wrap}>
              <input type="checkbox" checked={batchSelection.includes(row.id)} disabled={busy||Boolean(reviewStartRetry)||(!batchSelection.includes(row.id)&&batchSelection.length>=20)}
                onChange={event=>{const checked=event.target.checked;setBatchConfirmed(false);setBatchSelection(current=>checked?[...current,row.id]:current.filter(id=>id!==row.id));}}/>
              {' '+row.id}
            </label>)}
            <label><input type="checkbox" checked={batchConfirmed} required disabled={busy||Boolean(reviewStartRetry)}
              onChange={event=>setBatchConfirmed(event.target.checked)}/> Confirm starting these exact reviews.</label>
            <button style={buttonStyles.primary} disabled={busy||Boolean(reviewStartRetry)||!batchConfirmed||batchSelection.length<2}>Begin {batchSelection.length} selected reviews</button>
            {reviewStartRetry&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>commitReviewStart(reviewStartRetry)}>Recheck same review batch</button>}
          </form>}
        {overview.assigned?.map(row=><button key={row.id} type="button" style={{...buttonStyles.secondary,...wrap}} disabled={busy||Boolean(returnRetry)||Boolean(reviewStartRetry)}
          aria-pressed={selected?.id===row.id} onClick={()=>{setBatchSelection([]);setBatchConfirmed(false);openReview(row.id);}}>{statuses[row.status]} · {row.id}</button>)}
      </section>
      {selected&&<section style={card} aria-label="Private evidence">
        <h2 style={{margin:0}}>Resident’s report</h2>
        <p style={wrap}>{selected.description}</p>
        <PropertyPrivateEvidence tenantId={tenantId} kind="repair_photo" sourceId={selected.id}/>
        {selected.update&&<PropertyCaseAcknowledgment key={selected.id+':'+selected.version} tenantId={tenantId} item={selected} mode="reviewer" disabled={busy}/>}
        {followups&&thread?.caseId===selected.id&&<section aria-label="Resident follow-ups"><h3>Resident follow-ups</h3>{noteList(thread.notes)}</section>}
        {followups&&selected.status==='closed'&&selected.update==='Duplicate report reviewed and closed. The related concern remains under review.'&&<PropertyCaseClosedDuplicate key={selected.id+':closed:'+selected.version} tenantId={tenantId} caseId={selected.id} caseVersion={selected.version} disabled={busy} onOpen={openReview}/>}
        {selected.status==='under_review'&&thread?.caseId===selected.id&&thread.closureRequests?.some(row=>row.reason==='duplicate')&&<PropertyCaseDuplicateReview key={selected.id+':duplicate'} tenantId={tenantId} caseId={selected.id} caseVersion={selected.version} closureDigest={reviewedThread(selected,thread)?thread.closureBasis?.digest??null:null} disabled={busy} onChanged={()=>openReview(selected.id)}/>}
        {selected.status==='under_review'&&thread?.caseId===selected.id&&reviewedThread(selected,thread)&&!!thread.closureRequests?.length&&<form style={card} aria-label="Decide resident closure request" key={selected.id+':closure:'+selected.version} onSubmit={event=>decideClosure(event,selected)}>
          <h3 style={{margin:0}}>Decide resident closure request</h3>
          <p style={{margin:0}}>Review the full current thread and the original report. Decide whether work is complete or needs further attention; private board notes remain unchanged. This is not an external notice or legal release.</p>
          <label style={label}>Current resident request<select name="requestId" required disabled={busy}>
            <option value="">Choose an exact request</option>{thread.closureRequests.map(row=><option key={row.id} value={row.id}>{closureReasonLabels[row.reason]}</option>)}
          </select></label>
          <label style={label}>Reviewer decision<select name="decision" required disabled={busy}><option value="">Select a decision</option><option value="close">Close this reviewed report</option><option value="continue">Keep open for further action</option></select></label>
          <label style={label}>Resident-visible reason<textarea name="reason" rows={3} required minLength={3} maxLength={240} disabled={busy}/></label>
          <label><input type="checkbox" name="confirm" required disabled={busy}/> I reviewed the exact current report and all resident follow-ups before deciding.</label>
          <button style={buttonStyles.primary} disabled={busy}>Save closure request decision</button>
        </form>}
        {selected.status==='closed'?
          <><p>Case closed.</p>{selected.internalNote&&<p style={wrap}>{selected.internalNote}</p>}</>:
          <form style={label} onSubmit={event=>saveReview(event,selected)}>
            <label style={label}>Status<select name="status" value={reviewStatus} onChange={event=>{
              setReviewStatus(event.target.value==='closed'?'closed':'under_review');setThreadConfirmed(false);
            }} disabled={busy}>
              <option value="under_review">Under review</option>{selected.status==='under_review'&&<option value="closed">Closed</option>}
            </select></label>
            <label style={label}>Update the resident will see<textarea name="update" required maxLength={300} rows={3}
              defaultValue={selected.update??''} disabled={busy}/></label>
            <label style={label}>Board-only note<textarea name="internal" maxLength={2000} rows={4}
              defaultValue={selected.internalNote??''} disabled={busy}/></label>
            {closingWithNotes&&(mayConfirm?
              <label><input type="checkbox" checked={threadConfirmed} required disabled={busy}
                onChange={event=>setThreadConfirmed(event.target.checked)}/> I reviewed these exact resident follow-ups before closing.</label>:
              <p>Reopen this assigned report to refresh its exact follow-ups before closing.</p>)}
            <button style={buttonStyles.primary} disabled={busy||Boolean(closingWithNotes&&(!mayConfirm||!threadConfirmed))}>Save review</button>
          </form>}
        {selected.maintenanceLink&&<p style={wrap}>Linked native maintenance: {selected.maintenanceLink.workId??'Original work unavailable'} · {selected.maintenanceLink.workStatus.replaceAll('_',' ')}. This state does not close the report.</p>}
        {selected.maintenanceLink?.canReviewAccepted&&selected.maintenanceLink.workId&&<PropertyCaseAcceptedNativeReview key={'accepted-native:'+selected.id+':'+selected.version} tenantId={tenantId} caseId={selected.id} caseVersion={selected.version} workId={selected.maintenanceLink.workId} disabled={busy||Boolean(returnRetry)} onChanged={()=>openReview(selected.id)}/>}
        {selected.canCreateMaintenance&&<PropertyCaseMaintenance key={'maintenance:'+selected.id+':'+selected.version} tenantId={tenantId} item={selected} disabled={busy||Boolean(returnRetry)}/>}
        {followups&&<PropertyCaseClarification key={'clarify:'+selected.id+':'+selected.version} tenantId={tenantId} item={selected} mode="reviewer" disabled={busy||Boolean(returnRetry)} onChanged={refresh}/>}
        {selected.status!=='closed'&&selected.canReturnToRouting&&<form style={label} onSubmit={event=>{
          event.preventDefault();if(returnConfirmed)returnReview({id:selected.id,version:selected.version});
        }}>
          <p style={{margin:0}}>Return this report for manager reassignment without changing the resident’s update. Unsaved edits are not sent, and your evidence access ends on return.</p>
          <label><input type="checkbox" required checked={returnConfirmed} disabled={busy}
            onChange={event=>setReturnConfirmed(event.target.checked)}/> I am returning this assignment without closing the report.</label>
          <button style={buttonStyles.secondary} disabled={busy||!returnConfirmed}>Return review to routing</button>
        </form>}
        <button type="button" style={buttonStyles.secondary} onClick={()=>setSelected(null)}>Close evidence view</button>
      </section>}
    </div>}
  </section>;
}

/** Launch only from the approved, separate portal route; never mount the
 * tenant-wide operations app behind this component. */
export function PropertyResidentPortal({tenantId}:{tenantId:string}) {
  return <ResidentPortal key={tenantId} tenantId={tenantId}/>;
}

function VendorWorkWithOffers({tenantId,mode}:{tenantId:string;mode:'vendor'|'manager'}){
  const [workRevision,setWorkRevision]=useState(0);
  const [offersRevision,setOffersRevision]=useState(0);
  return <>
    <PropertyVendorOffersEntry key={'offers:'+tenantId+':'+mode+':'+offersRevision} tenantId={tenantId} mode={mode}
      onAssignmentChanged={()=>setWorkRevision(value=>value+1)}/>
    <PropertyVendorWork key={'work:'+tenantId+':'+mode+':'+workRevision} tenantId={tenantId} mode={mode}
      onManualRefresh={mode==='vendor'?()=>setOffersRevision(value=>value+1):undefined}/>
  </>;
}

function ResidentPortal({tenantId}:{tenantId:string}) {
  const [ready,setReady]=useState<CaseAccess|null>(null);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [mode,setMode]=useState<'resident'|'reviewer'|'vendor'>('resident');

  useEffect(()=>{
    const controller=new AbortController();
    setReady(null);setError('');setMode('resident');
    void request<CaseAccess>(tenantId,'/access',controller.signal)
      .then(data=>{if(!controller.signal.aborted)setReady(data);})
      .catch(reason=>{if(!controller.signal.aborted)setError(reason instanceof CaseError?reason.message:fallback);});
    return ()=>controller.abort();
  },[tenantId,revision]);

  return <section style={{display:'grid',gap:space.md}} aria-label="Resident portal">
    {error&&<p role="alert">{error}</p>}
    {!ready&&!error&&<p role="status">Checking your portal access…</p>}
    {ready&&!ready.portalOnly&&<p>This login is not scoped to the resident portal.</p>}
    <div><button type="button" style={buttonStyles.secondary} onClick={()=>setRevision(n=>n+1)}>Recheck portal access</button></div>
    {ready?.portalOnly&&<>
      {(ready.canReview||ready.canVendorWork)&&<nav aria-label="Portal workspaces" style={{display:'flex',gap:space.sm,flexWrap:'wrap'}}>
        <button type="button" style={mode==='resident'?buttonStyles.primary:buttonStyles.secondary}
          aria-pressed={mode==='resident'} onClick={()=>setMode('resident')}>My private reports</button>
        {ready.canReview&&<button type="button" style={mode==='reviewer'?buttonStyles.primary:buttonStyles.secondary}
          aria-pressed={mode==='reviewer'} onClick={()=>setMode('reviewer')}>Assigned reviews</button>}
        {ready.canVendorWork&&<button type="button" style={mode==='vendor'?buttonStyles.primary:buttonStyles.secondary}
          aria-pressed={mode==='vendor'} onClick={()=>setMode('vendor')}>Assigned vendor work</button>}
      </nav>}
      {mode==='vendor'&&ready.canVendorWork?<VendorWorkWithOffers tenantId={tenantId} mode="vendor"/>:
        <PropertyPrivateCases tenantId={tenantId} mode={mode==='reviewer'&&ready.canReview?'reviewer':'resident'} followups={ready.followups}/>}
      {mode==='resident'&&ready.architecturalIntake&&<PropertyResidentArcIntake tenantId={tenantId} mode="resident"/>}
      {mode==='resident'&&<PropertyResidentAvailability tenantId={tenantId}/>}
    </>}
  </section>;
}

/** Intended integration entry. Do not construct the ordinary board before
 * the server resolves whether the active subject is portal-only. */
type EntryProps={tenantId:string;canWrite:boolean;renderLegacy?:()=>ReactNode};
export function PropertyWorkspaceEntry(props:EntryProps) {
  return <WorkspaceEntry key={props.tenantId} {...props}/>;
}

function WorkspaceEntry({tenantId,canWrite,renderLegacy}:EntryProps) {
  const [access,setAccess]=useState<CaseAccess|null>(null);
  const [choices,setChoices]=useState<{units:Choice[];residents:Choice[];reviewers:Choice[]}|null>(null);
  const [error,setError]=useState('');
  const [directoryError,setDirectoryError]=useState('');
  const [reload,setReload]=useState(0);
  const [preventiveOrder,setPreventiveOrder]=useState<PreventiveNativeOrder|null>(null);
  const [dailyMaintenanceFilter,setDailyMaintenanceFilter]=useState('all');
  const [view,setView]=useState<'daily'|'operations'|'routing'|'review'|'dispatch'|'preventive'|'ownership'|'assessment'|'board-minutes'|'vendor-closeout'|'arc'|'issue-cure'|'board-followthrough'|'policy-records'>('operations');
  const [moreOpen,setMoreOpen]=useState(false);
  const secondaryId=useId();
  const secondaryLabel: string|undefined=({'routing':'Private case routing','ownership':'Primary ownership','assessment':'Assessment review','board-minutes':'Board minutes','vendor-closeout':'Vendor closeout review','arc':'Architectural review','issue-cure':'Issue and cure review','board-followthrough':'Board follow-through','policy-records':'Policy and records','dispatch':'Dispatch vendor work','review':'Assigned private reviews'} as Partial<Record<typeof view,string>>)[view];

  useEffect(()=>{
    const controller=new AbortController();
    setAccess(null);setError('');setDirectoryError('');setChoices(null);setPreventiveOrder(null);setDailyMaintenanceFilter('all');setView('operations');setMoreOpen(false);
    void request<CaseAccess>(tenantId,'/access',controller.signal)
      .then(data=>{if(!controller.signal.aborted)setAccess(data);})
      .catch(reason=>{if(!controller.signal.aborted)setError(reason instanceof CaseError?reason.message:fallback);});
    return ()=>controller.abort();
  },[tenantId,reload]);

  useEffect(()=>{
    if(!access?.canRoute||access.portalOnly||view!=='routing')return;
    const controller=new AbortController();
    void request<{units:Choice[];residents:Choice[];reviewers:Choice[]}>(tenantId,'/routing-options',controller.signal)
      .then(data=>{if(!controller.signal.aborted)setChoices(data);})
      .catch(reason=>{if(!controller.signal.aborted)setDirectoryError(reason instanceof CaseError?reason.message:fallback);});
    return ()=>controller.abort();
  },[access,tenantId,view]);

  if(!access)return <section style={card} aria-label="Property workspace access">
    {error?<><p role="alert">{error}</p><button type="button" style={buttonStyles.secondary} onClick={()=>setReload(n=>n+1)}>Check access again</button></>:
      <p role="status">Checking property workspace access…</p>}
  </section>;
  if(access.portalOnly)return <PropertyResidentPortal tenantId={tenantId}/>;
  return <section style={{display:'grid',gap:space.md}} aria-label="Property workspace">
    {(access.canRoute||access.canReview||access.canDispatchVendorWork)&&<nav aria-label="Property workspaces" className="hoa-workspaces">
      <style>{`
        .hoa-workspaces {display:flex;gap:8px;flex-wrap:wrap;align-items:start;min-width:0;padding:12px;border:1px solid #4b7b75;border-radius:10px;background:rgba(10,39,42,.42)}
        .hoa-workspaces button {min-height:44px;max-width:100%;white-space:normal;text-align:left}
        .hoa-workspaces button[aria-pressed='true'] {box-shadow:inset 0 -3px #5eead4;outline:1px solid #5eead4}
        .hoa-workspaces .hoa-workspace-label {flex-basis:100%;font-weight:800;font-size:.8rem;text-transform:uppercase;letter-spacing:.11em;color:#99f6e4}
        .hoa-workspaces .hoa-secondary-label {flex-basis:100%;font-size:.8rem;color:#99f6e4;margin-top:6px}
        .hoa-workspaces .hoa-more-button,.hoa-workspaces .hoa-secondary-current {display:none}
        .hoa-workspaces .hoa-secondary-actions {display:contents}
        @media(max-width:600px) {
          .hoa-workspaces .hoa-more-button {display:inline-flex;align-items:center}
          .hoa-workspaces .hoa-secondary-current {display:block;flex-basis:100%;font-size:.875rem}
          .hoa-workspaces .hoa-secondary-actions {display:none}
          .hoa-workspaces .hoa-secondary-actions[data-expanded='true'] {display:flex;flex-basis:100%;gap:8px;flex-wrap:wrap}
        }
      `}</style>
      <div className="hoa-workspace-label">Property workday</div>
      {access.canRoute&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='daily'} onClick={()=>setView('daily')}>Daily property work</button>}
      <button type="button" style={buttonStyles.secondary} aria-pressed={view==='operations'} onClick={()=>{setPreventiveOrder(null);setDailyMaintenanceFilter('all');setView('operations');}}>Property operations</button>
      {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='preventive'} onClick={()=>setView('preventive')}>Preventive maintenance</button>}
      <button type="button" className="hoa-more-button" style={{...buttonStyles.secondary,display:undefined}}
        aria-expanded={moreOpen} aria-controls={secondaryId} onClick={()=>setMoreOpen(open=>!open)}>More property tools</button>
      {!moreOpen&&secondaryLabel&&<span className="hoa-secondary-current">Current: {secondaryLabel}</span>}
      <div id={secondaryId} className="hoa-secondary-actions" data-expanded={moreOpen}>
        <div className="hoa-secondary-label">Private review, governance and supporting property tools</div>
        {access.canRoute&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='routing'} onClick={()=>{setDirectoryError('');setView('routing');}}>Private case routing</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='ownership'} onClick={()=>setView('ownership')}>Primary ownership</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='assessment'} onClick={()=>setView('assessment')}>Assessment review</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='board-minutes'} onClick={()=>setView('board-minutes')}>Board minutes</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='vendor-closeout'} onClick={()=>setView('vendor-closeout')}>Vendor closeout review</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='arc'} onClick={()=>setView('arc')}>Architectural review</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='issue-cure'} onClick={()=>setView('issue-cure')}>Issue and cure review</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='board-followthrough'} onClick={()=>setView('board-followthrough')}>Board follow-through</button>}
        {access.canRoute&&canWrite&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='policy-records'} onClick={()=>setView('policy-records')}>Policy and records</button>}
        {access.canDispatchVendorWork&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='dispatch'} onClick={()=>setView('dispatch')}>Dispatch vendor work</button>}
        {access.canReview&&<button type="button" style={buttonStyles.secondary} aria-pressed={view==='review'} onClick={()=>setView('review')}>Assigned private reviews</button>}
      </div>
    </nav>}
    {access.canRoute&&canWrite&&<PropertyAdvisoryPollEntry key={'advisory:'+tenantId} tenantId={tenantId} managerDeskAdmitted={access.canRoute&&canWrite}/>}
    {access.canRoute&&canWrite&&<PropertyGovernanceBudgetEntry key={'budget:'+tenantId} tenantId={tenantId} managerDeskAdmitted={access.canRoute&&canWrite}/>}
    {access.canRoute&&canWrite&&<PropertyFinanceLedgerEntry key={'finance:'+tenantId} tenantId={tenantId} managerDeskAdmitted={access.canRoute&&canWrite}/>}
    {access.canRoute&&canWrite&&<PropertyVendorHistoricalReferenceEntry key={'vendor-ref:'+tenantId} tenantId={tenantId} managerDeskAdmitted={access.canRoute&&canWrite}/>}
    {access.canRoute&&canWrite&&<PropertyArcConditionEntry key={'arc-conditions:'+tenantId} tenantId={tenantId} managerDeskAdmitted={access.canRoute&&canWrite}/>}
    {access.canRoute&&canWrite&&<PropertyMaintenanceHandoffEntry key={'maintenance-handoff:'+tenantId} tenantId={tenantId} managerDeskAdmitted={access.canRoute&&canWrite}/>}
    {view==='daily'&&access.canRoute&&<PropertyDailyWork key={tenantId} tenantId={tenantId} canWrite={canWrite} access={access}
      onOpen={next=>{setPreventiveOrder(null);setDirectoryError('');if(next==='assign'||next==='schedule'||next==='accept'){setDailyMaintenanceFilter(({assign:'reported',schedule:'assigned',accept:'awaiting_acceptance'})[next]);setView('operations');}else{setDailyMaintenanceFilter('all');setView(next);}}}/>}
    {view==='operations'&&<><PropertyOperations key={tenantId+':'+dailyMaintenanceFilter} tenantId={tenantId} canWrite={canWrite} preventiveOrder={preventiveOrder} initialFilter={dailyMaintenanceFilter}/>{renderLegacy?.()}</>}
    {view==='routing'&&access.canRoute&&<>
      {directoryError&&<p role="alert">{directoryError}</p>}
      {!choices&&!directoryError&&<p role="status">Loading authorized routing choices…</p>}
      <PropertyPrivateCases tenantId={tenantId} mode="manager" reviewerChoices={choices?.reviewers}
        unitChoices={choices?.units} residentChoices={choices?.residents}/>
    </>}
    {view==='preventive'&&access.canRoute&&canWrite&&<PropertyPreventiveMaintenance tenantId={tenantId} onOpenOrder={order=>{setPreventiveOrder(order);setDailyMaintenanceFilter('all');setView('operations');}}/>}
    {view==='ownership'&&access.canRoute&&canWrite&&<PropertyOwnershipDesk tenantId={tenantId}/>}
    {view==='assessment'&&access.canRoute&&canWrite&&<PropertyAssessmentReviewDesk tenantId={tenantId}/>}
    {view==='board-minutes'&&access.canRoute&&canWrite&&<PropertyBoardMinutes tenantId={tenantId}/>}
    {view==='vendor-closeout'&&access.canRoute&&canWrite&&<PropertyVendorCloseout tenantId={tenantId}/>}
    {view==='arc'&&access.canRoute&&canWrite&&<PropertyArchitecturalReview tenantId={tenantId} residentIntake={access.architecturalIntake}/>}
    {view==='issue-cure'&&access.canRoute&&canWrite&&<PropertyIssueCureDesk tenantId={tenantId}/>}
    {view==='board-followthrough'&&access.canRoute&&canWrite&&<PropertyBoardFollowthrough tenantId={tenantId}/>}
    {view==='policy-records'&&access.canRoute&&canWrite&&<PropertyPolicyRecords tenantId={tenantId}/>}
    {view==='dispatch'&&access.canDispatchVendorWork&&<VendorWorkWithOffers tenantId={tenantId} mode="manager"/>}
    {view==='review'&&access.canReview&&<PropertyPrivateCases tenantId={tenantId} mode="reviewer" followups={access.followups}/>}
  </section>;
}


type DailyView='assign'|'schedule'|'accept'|'routing'|'review'|'dispatch'|'preventive';
type DailyCount={state:'loading'|'unavailable'|'ready';count?:number};
const dailyPending:DailyCount={state:'loading'};
function PropertyDailyWork({tenantId,canWrite,access,onOpen}:{tenantId:string;canWrite:boolean;access:CaseAccess;onOpen:(view:DailyView)=>void}){
 const ops=useIndustryRecords('hoa-property-management',tenantId,canWrite);
 const [revision,setRevision]=useState(0),[routing,setRouting]=useState<DailyCount>(dailyPending),[review,setReview]=useState<DailyCount>(dailyPending),[vendor,setVendor]=useState<DailyCount>(dailyPending),[hidden,setHidden]=useState(false);
 const batch=useRef<AbortController|null>(null);
 useEffect(()=>{
  const clear=()=>{batch.current?.abort();setHidden(true);setRouting(dailyPending);setReview(dailyPending);setVendor(dailyPending);};
  const visibility=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',visibility);
  return()=>{batch.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',visibility);};
 },[tenantId]);
 useEffect(()=>{
  const controller=new AbortController();batch.current=controller;
  setRouting(dailyPending);setReview(dailyPending);setVendor(dailyPending);
  if(hidden||!access.canRoute||access.portalOnly)return()=>controller.abort();
  const publish=(setter:(value:DailyCount)=>void,count?:number)=>{if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setter(count===undefined?{state:'unavailable'}:{state:'ready',count});};
  void request<RouteItem[]>(tenantId,'/routing?attention=unassigned',controller.signal).then(rows=>{
   if(!Array.isArray(rows))throw Error();publish(setRouting,rows.filter(row=>row.reviewerId===null&&row.status!=='closed').length);
  }).catch(()=>publish(setRouting));
  if(access.canReview)void request<Overview>(tenantId,'/assigned',controller.signal).then(result=>{
   if(!Array.isArray(result.assigned))throw Error();publish(setReview,result.assigned.filter(row=>row.status!=='closed').length);
  }).catch(()=>publish(setReview));
  if(access.canDispatchVendorWork)void (async()=>{
   if(getActiveTenantId()!==tenantId)throw Error();
   const response=await fetch('/api/modules/hoa-property-management/vendor-work/routing',{signal:controller.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
   if(!response.ok)throw Error();
   const result=await response.json() as {work?:{state:string;revokedAt?:string|null}[]};
   if(!Array.isArray(result.work))throw Error();publish(setVendor,result.work.filter(row=>row.state==='proof_submitted'&&row.revokedAt===null).length);
  })().catch(()=>publish(setVendor));
  return()=>controller.abort();
 },[tenantId,access,revision,hidden]);
 const nativeReady=!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===tenantId;
 const active=ops.records.filter(row=>row.tenantId===tenantId&&row.kind==='maintenance'&&row.status!=='accepted');
 const count=(n:number):DailyCount=>nativeReady?{state:'ready',count:n}:ops.loading?dailyPending:{state:'unavailable'};
 const items:{title:string;description:string;result:DailyCount;view:DailyView;action:string}[]=[
  {title:'New private reports',description:'Route unassigned reports to an eligible reviewer. No private descriptions are loaded here.',result:routing,view:'routing',action:'Open unassigned case routing'},
  {title:'Maintenance assignments',description:'Open reported work needing a responsible staff member or vendor.',result:count(active.filter(row=>row.status==='reported').length),view:'assign',action:canWrite?'Assign reported maintenance':'View reported maintenance'},
  {title:'Maintenance scheduling',description:'Open assigned work needing a scheduled work date.',result:count(active.filter(row=>row.status==='assigned').length),view:'schedule',action:canWrite?'Schedule assigned maintenance':'View assigned maintenance'},
  {title:'Maintenance completion review',description:'Inspect current work awaiting independent acceptance.',result:count(active.filter(row=>row.status==='awaiting_acceptance').length),view:'accept',action:'Open maintenance acceptance desk'},
 ];
 if(access.canReview)items.push({title:'My private reviews',description:'Review reports already assigned to this login.',result:review,view:'review',action:'Open my assigned reviews'});
 if(access.canDispatchVendorWork)items.push({title:'Vendor proof review',description:'Inspect submitted proof from current, non-revoked assignments.',result:vendor,view:'dispatch',action:'Open vendor proof desk'});
 const visible=!hidden&&getActiveTenantId()===tenantId;
 return <section aria-label="Daily property work desk" style={{...card,gap:space.md}}>
  <header style={dailyHero}><div style={{display:'flex',alignItems:'center',gap:12,minWidth:0}}><img src="/app-brand/hoa-property-management-mark.svg" alt="" width={44} height={44}/><div style={{minWidth:0}}><small style={{color:'#a7f3d0',letterSpacing:'.12em',fontWeight:800}}>PROPERTY DESK / DAILY OPERATIONS</small><h1 style={{margin:'4px 0',fontSize:'clamp(23px,4vw,34px)'}}>What needs attention?</h1></div></div><p style={{margin:0,color:'#d1fae5'}}>Current work in authorized native queues. Counts describe records returned by each desk, not an organization-wide audit.</p></header>
  <button type="button" style={{...buttonStyles.secondary,justifySelf:'start',minHeight:44}} onClick={()=>{if(getActiveTenantId()!==tenantId||!navigator.onLine)return;batch.current?.abort();setRouting(dailyPending);setReview(dailyPending);setVendor(dailyPending);setHidden(false);ops.reload();setRevision(n=>n+1);}}>Refresh daily work</button>
  {!visible?<p role="status">Refresh this workspace to view current queues.</p>:([
   {title:'Maintenance and acceptance',detail:'Assign and schedule the open repair work, then review completed jobs.',views:['assign','schedule','accept']},
   {title:'Private reports and vendor proof',detail:'Route and review only the queues available to your current property role.',views:['routing','review','dispatch']},
  ]).map(group=><section key={group.title} aria-label={group.title} style={{display:'grid',gap:8,minWidth:0}}><div><h2 style={{margin:'4px 0'}}>{group.title}</h2><p style={{color:semantic.textMuted,margin:0}}>{group.detail}</p></div><div style={split}>{items.filter(item=>group.views.includes(item.view)).map(item=><article key={item.title} style={{...card,alignContent:'start',borderInlineStart:'4px solid '+(item.result.state==='ready'&&(item.result.count??0)>0?'#2dd4bf':'#64748b')}}>
   <h3 style={{fontSize:'1rem',margin:0}}>{item.title}</h3>
   <strong style={{fontSize:'1.4rem',lineHeight:1.3}}>{item.result.state==='ready'?`${item.result.count} in current queue`:item.result.state==='loading'?'Checking…':'Unavailable — open desk to verify'}</strong>
   <p style={{margin:0,color:semantic.textMuted}}>{item.description}</p>
   <button type="button" style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}} disabled={item.result.state==='loading'} onClick={()=>{if(getActiveTenantId()===tenantId)onOpen(item.view);}}>{item.action}</button>
  </article>)}</div></section>)}
  {visible&&canWrite&&<button type="button" style={{...buttonStyles.secondary,justifySelf:'start'}} onClick={()=>{if(getActiveTenantId()===tenantId)onOpen('preventive');}}>Open preventive scheduling</button>}
 </section>;
}


function RepairProgressDesk({tenantId,assigned,disabled,onChanged}:{tenantId:string;assigned:Receipt[];disabled:boolean;onChanged:()=>void}){
 const [selected,setSelected]=useState<string[]>([]),[loaded,setLoaded]=useState<{row:Receipt;description:string}[]|null>(null),[stages,setStages]=useState<Record<string,ProgressStage|''>>({}),[confirmed,setConfirmed]=useState(false),[sent,setSent]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setSelected([]);setLoaded(null);setStages({});setConfirmed(false);setSent(false);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);return()=>{running.current?.abort();running.current=null;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenantId]);
 const available=assigned.filter(r=>r.status==='under_review');
 async function run(op:(s:AbortSignal)=>Promise<void>){if(disabled||running.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;const c=new AbortController();running.current=c;setBusy(true);setMessage('');try{await op(c.signal);}catch{if(!c.signal.aborted)setMessage('The exact progress changes could not be confirmed. Check current assigned reports or reload before another action.');}finally{if(running.current===c){running.current=null;setBusy(false);}}}
 function load(){if(!selected.length||sent)return;const chosen=available.filter(r=>selected.includes(r.id));if(chosen.length!==selected.length)return;
  void run(async signal=>{const next=[];for(const row of chosen){const r=await request<Review>(tenantId,reference(row.id)+'/review',signal);if(r.id!==row.id||r.version!==row.version||r.status!=='under_review'||r.update!==row.update||typeof r.description!=='string')throw Error();next.push({row,description:r.description});}if(!signal.aborted){setLoaded(next);setStages({});setConfirmed(false);}});}
 function entries(){return loaded?.map(({row})=>({id:row.id,expectedVersion:row.version,stage:stages[row.id]}))??[];}
 const valid=!!loaded&&loaded.length>0&&loaded.every(({row})=>{const stage=stages[row.id];return !!stage&&progressStages[stage]!==row.update;});
 const exact=(reports:Receipt[],p:ReturnType<typeof entries>)=>p.every(e=>!!e.stage&&reports.some(r=>r.id===e.id&&r.version===e.expectedVersion+1&&r.status==='under_review'&&r.update===progressStages[e.stage as ProgressStage]));
 function save(){if(!valid||!confirmed||sent)return;const p=entries();void run(async signal=>{setSent(true);try{const r=await request<{reports:Receipt[]}>(tenantId,'/review-progress',signal,'PUT',{entries:p,confirmed:true});if(signal.aborted)return;if(!Array.isArray(r.reports)||r.reports.length!==p.length||!exact(r.reports,p))throw Error();setMessage('Current resident-visible repair progress updated. No report was closed and no notifications were sent.');setLoaded(null);setSelected([]);setSent(false);onChanged();}catch{if(!signal.aborted)setMessage('Progress was not confirmed. Check the exact currently assigned reports without resending.');}});}
 function check(){if(!sent)return;const p=entries();void run(async signal=>{const current=await request<Overview>(tenantId,'/assigned',signal);if(signal.aborted)return;if(!Array.isArray(current.assigned)||!exact(current.assigned,p))throw Error();setMessage('Exact resident-visible progress is currently recorded; no write was repeated.');setLoaded(null);setSelected([]);setSent(false);onChanged();});}
 if(!available.length&&!loaded)return null;
 return <details style={card}><summary>Update resident repair progress</summary><section aria-label="Resident repair progress desk" style={card}>
 <p>Choose current reports assigned to you and record their actual operational stage. Private staff notes, closure and external communications are unchanged.</p>
 {!loaded&&<>{available.map(row=><label key={row.id} style={wrap}><input type="checkbox" checked={selected.includes(row.id)} disabled={disabled||busy||(!selected.includes(row.id)&&selected.length>=20)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,row.id]:ids.filter(id=>id!==row.id))}/> Load report {row.id} — {row.update??'Under review'}</label>)}<button type="button" style={buttonStyles.secondary} disabled={disabled||busy||!selected.length} onClick={load}>Load exact repair report context</button></>}
 {loaded&&<>{loaded.map(({row,description})=><article key={row.id} style={card}><strong style={wrap}>{row.id}</strong><p style={wrap}>{description}</p><small style={wrap}>Current resident update: {row.update??'None'}</small><label style={label}>Progress stage for {row.id}<select style={{maxWidth:'100%',minWidth:0}} disabled={busy||disabled||sent} value={stages[row.id]??''} onChange={e=>{setConfirmed(false);setStages(prior=>({...prior,[row.id]:e.target.value as ProgressStage|''}));}}><option value="">Select actual current stage</option>{Object.entries(progressStages).map(([stage,update])=><option key={stage} value={stage} disabled={update===row.update}>{update}</option>)}</select></label></article>)}
 {!sent?<><label><input type="checkbox" checked={confirmed} disabled={busy||disabled||!valid} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed each report and selected its actual current progress.</label><button type="button" style={buttonStyles.primary} disabled={busy||disabled||!valid||!confirmed} onClick={save}>Record selected resident progress stages</button></>:<button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={check}>Check current exact repair progress without writing</button>}
 <button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>{setLoaded(null);setSent(false);setSelected([]);setStages({});setConfirmed(false);onChanged();}}>Close progress review and reload</button></>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}


type ResidencyGrant={userId:string;name:string;active:boolean;epoch:string};
function ResidencyRevocationDesk({tenantId,units,disabled,onChanged}:{tenantId:string;units:Choice[];disabled:boolean;onChanged:()=>void}){
 const [unit,setUnit]=useState(''),[grants,setGrants]=useState<ResidencyGrant[]|null>(null),[selected,setSelected]=useState<string[]>([]),[more,setMore]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{unit:string;entries:{userId:string;epoch:string}[]}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setUnit('');setGrants(null);setSelected([]);setMore(false);setConfirmed(false);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();active.current=null;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenantId]);
 async function run(op:(signal:AbortSignal)=>Promise<void>){if(disabled||active.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;const c=new AbortController();active.current=c;setBusy(true);setMessage('');try{await op(c.signal);}catch{if(!c.signal.aborted)setMessage('Exact current access state could not be verified. Check the current unit access or reload before another action.');}finally{if(active.current===c){active.current=null;setBusy(false);}}}
 async function fetchLedger(id:string,signal:AbortSignal){const r=await request<{unitId:string;grants:ResidencyGrant[];more:boolean}>(tenantId,'/residency-ledger'+reference(id),signal);if(r.unitId!==id||typeof r.more!=='boolean'||!Array.isArray(r.grants)||!r.grants.every(g=>typeof g.userId==='string'&&typeof g.epoch==='string'&&typeof g.name==='string'&&typeof g.active==='boolean')||new Set(r.grants.map(g=>g.userId)).size!==r.grants.length)throw Error();return r;}
 function load(){if(!unit||pending)return;setGrants(null);setSelected([]);setConfirmed(false);void run(async signal=>{const r=await fetchLedger(unit,signal);if(!signal.aborted){setGrants(r.grants);setMore(r.more);}});}
 function apply(){if(!grants||!confirmed||pending||!selected.length)return;const entries=grants.filter(g=>g.active&&selected.includes(g.userId)).map(g=>({userId:g.userId,epoch:g.epoch}));if(entries.length!==selected.length||entries.length>20)return;
  const draft={unit,entries};void run(async signal=>{setPending(draft);try{const r=await request<{unitId:string;revoked:{userId:string;active:boolean;epoch:string;previousEpoch:string;reviewerAssignmentsRemoved:number}[]}>(tenantId,'/residency-ledger'+reference(unit)+'/revoke',signal,'PUT',{entries,revocationConfirmed:true});if(signal.aborted)return;
    if(r.unitId!==unit||!Array.isArray(r.revoked)||r.revoked.length!==entries.length||!entries.every(e=>r.revoked.filter(x=>x.userId===e.userId&&x.active===false&&x.previousEpoch===e.epoch&&x.epoch!==e.epoch&&Number.isInteger(x.reviewerAssignmentsRemoved)&&x.reviewerAssignmentsRemoved>=0).length===1))throw Error();
    const current=await fetchLedger(unit,signal);if(signal.aborted)return;setPending(null);setSelected([]);setConfirmed(false);setGrants(current.grants);setMore(current.more);setMessage('Selected unit access revoked. '+r.revoked.reduce((n,x)=>n+x.reviewerAssignmentsRemoved,0)+' old same-unit reviewer assignments cleared; other unit access and portal limits preserved.');onChanged();
   }catch{if(!signal.aborted)setMessage('Revocation response was not confirmed. Check the exact current access without sending again.');}});
 }
 function check(){if(!pending)return;const draft=pending;void run(async signal=>{const r=await fetchLedger(draft.unit,signal);if(signal.aborted)return;if(!draft.entries.every(e=>r.grants.some(g=>g.userId===e.userId&&!g.active&&g.epoch!==e.epoch)))throw Error();setPending(null);setSelected([]);setConfirmed(false);setGrants(r.grants);setMore(r.more);setMessage('Selected grants currently show revoked. This check did not resend a write or attribute who revoked them.');onChanged();});}
 return <details><summary>Review and revoke current unit access</summary><section aria-label="Exact resident access ledger" style={card}>
 <p>Review existing private reporting grants for one unit. Revocation also removes old same-unit reviewer assignments for the selected accounts, preventing access returning after move-out. Other unit grants and permanent portal limits are not changed.</p>
 <label style={label}>Unit access ledger<select value={unit} disabled={disabled||busy||!!pending} onChange={e=>{setUnit(e.target.value);setGrants(null);setSelected([]);setConfirmed(false);setMessage('');}}><option value="">Choose unit</option>{units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
 <button type="button" style={buttonStyles.secondary} disabled={disabled||busy||!unit||!!pending} onClick={load}>Load exact current resident grants</button>
 {more&&<p>Showing up to 100 existing grants for this unit.</p>}{grants&&!grants.length&&<p>No private reporting grants exist for this unit.</p>}
 {grants?.map(g=><div key={g.userId} style={wrap}>{g.active?<label><input type="checkbox" checked={selected.includes(g.userId)} disabled={disabled||busy||!!pending||(!selected.includes(g.userId)&&selected.length>=20)} onChange={e=>{setConfirmed(false);setSelected(ids=>e.target.checked?[...ids,g.userId]:ids.filter(id=>id!==g.userId));}}/> Revoke {g.name} ({g.userId})</label>:<p>Revoked: {g.name} ({g.userId})</p>}</div>)}
 {selected.length>0&&!pending&&<><label><input type="checkbox" checked={confirmed} disabled={disabled||busy} onChange={e=>setConfirmed(e.target.checked)}/> Revoke these exact grant epochs and clear any old masked same-unit reviewer assignments only.</label><button type="button" style={buttonStyles.primary} disabled={disabled||busy||!confirmed} onClick={apply}>Revoke selected exact unit access</button></>}
 {pending&&<><button type="button" style={buttonStyles.secondary} disabled={disabled||busy} onClick={check}>Check current exact revoked grants</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setPending(null);setSelected([]);setGrants(null);setConfirmed(false);}}>Close uncertain action and reload</button></>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
