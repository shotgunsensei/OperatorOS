'use client';
import {useCallback,useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import PropertyBoardProgress from './PropertyBoardProgress';
import PropertyBoardOfficerTransfer from './PropertyBoardOfficerTransfer';
import PropertyBoardCorrectionCohort from './PropertyBoardCorrectionCohort';
import PropertyBoardReturnCohort from './PropertyBoardReturnCohort';
import PropertyBoardCompletionCohort from './PropertyBoardCompletionCohort';
import {officerFilterOptions,officerFilterMatches} from './hoa-board-officer-filter';
import {signedAssignmentDefaults,fillSignedAssignmentBlanks,eligibleAssignmentOfficers,type AssignmentFields} from './hoa-signed-assignment-defaults';
import {boardOpenChecklist,sameBoardChecklist,printBoardChecklist} from './hoa-board-open-checklist';
import {badgeStyles,buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/board-followthrough';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const relationGrid={display:'grid',gap:space.sm,minWidth:0,
  gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,18rem),1fr))'} as const;
const relationCard={...wrap,display:'grid',alignContent:'start',gap:space.xs,minWidth:0,
  padding:space.sm,border:'1px solid '+semantic.border,borderRadius:8} as const;

type RecordView={id:string;meetingId:string;revision:number;itemId:string;sourceDigest:string;officerId:string|null;dueOn:string;directive:string;
  acknowledgment:string|null;acknowledgedAt:string|null;assignedAt?:string;completionStatus?:CompletionStatus};
type CompletionStatus='none'|'submitted'|'returned'|'internally-reviewed'|'unavailable';
type Officer={id:string;name:string};
type Completion={status:CompletionStatus;canSubmit:boolean;canVerify:boolean;acknowledgmentDigest?:string;
  reviewerChoices?:Officer[];replacementChoices?:Officer[];evidenceReference?:string;completionSummary?:string;evidenceDigest?:string;
  returnReason?:string;returnDigest?:string;correctionCount?:number;returnLimitReached?:boolean};
type DueTiming='overdue'|'due'|'upcoming';
type Action={meetingId:string;meetingTitle:string;revision:number;itemId:string;topic:string;decision:string;sourceOwnerId:string;sourceDueOn:string;
  sourceAction:string;signedAt:string;sourceDigest:string;followthrough:RecordView|null;canAcknowledge:boolean;dueTiming?:DueTiming;trackingDueOn?:string;timing:DueTiming|'acknowledged';completion?:Completion;progressAccess?:boolean;canTransferUnavailableOfficer?:boolean;previousAcknowledgments?:{officerId:string;notes:string;acknowledgedAt:string}[]};
type Queue={current:Action[];superseded:RecordView[];officers:Officer[];more?:boolean};
type DeskView='actions'|'assigned-reviews';
type AssignmentWitness=Pick<RecordView,'id'|'meetingId'|'revision'|'itemId'|'sourceDigest'|'officerId'|'dueOn'|'directive'>;
type CompletionInput={sourceDigest:string;acknowledgmentDigest:string;reviewerId:string;evidenceReference:string;
  completionSummary:string;workPerformedConfirmed:true;supersedesReturnDigest?:string};
type HandoffBody={meetingId:string;revision:number;items:Array<{followId:string;itemId:string;sourceDigest:string}>;signedAssignmentsConfirmed:true};
type ReviewPin={followId:string;sourceDigest:string;evidenceDigest:string;evidenceReviewedConfirmed:true};
type ReviewReceipt={followId:string;sourceDigest:string;evidenceDigest:string;status:string;reviewedAt:string};
type Draft={path:string}&(
  {kind:'assign';witness:AssignmentWitness;body:unknown}|
  {kind:'handoff';witnesses:AssignmentWitness[];body:HandoffBody}|
  {kind:'review-cohort';body:{items:ReviewPin[]}}|
  {kind:'ack-cohort';witnesses:(AssignmentWitness&{notes:string})[];body:{items:{followId:string;sourceDigest:string;notes:string}[];assignmentsReviewedConfirmed:true}}|
  {kind:'acknowledge';witness:AssignmentWitness;notes:string;body:unknown}|
  {kind:'complete';followId:string;recorderId:string;body:CompletionInput}|
  {kind:'replace';followId:string;recorderId:string;acknowledgmentDigest:string;evidenceReference:string;completionSummary:string;body:{sourceDigest:string;evidenceDigest:string;reviewerId:string;reason:string;replacementConfirmed:true}}|
  {kind:'verify';followId:string;expectedEvidenceDigest:string;body:{sourceDigest:string;evidenceDigest:string;evidenceReviewedConfirmed:true}}|
  {kind:'return';followId:string;body:{sourceDigest:string;evidenceDigest:string;reason:string;evidenceReturnConfirmed:true}});
async function expectedCompletionDigest(tenantId:string,draft:Extract<Draft,{kind:'complete'}>){
  const {sourceDigest,acknowledgmentDigest,reviewerId,evidenceReference,completionSummary}=draft.body;
  // Match the narrow native receipt without asking it to expose private evidence.
  const input=JSON.stringify(['hoa-board-completion-evidence-v1',tenantId,draft.followId,sourceDigest,acknowledgmentDigest,
    draft.recorderId,reviewerId.toLowerCase(),evidenceReference.trim(),completionSummary.trim()]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
async function expectedReplacementDigest(tenantId:string,draft:Extract<Draft,{kind:'replace'}>){
  const input=JSON.stringify(['hoa-board-completion-evidence-v1',tenantId,draft.followId,draft.body.sourceDigest,draft.acknowledgmentDigest,
    draft.recorderId,draft.body.reviewerId.toLowerCase(),draft.evidenceReference,draft.completionSummary]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
async function expectedReturnDigest(tenantId:string,draft:Extract<Draft,{kind:'return'}>){
  const input=JSON.stringify(['hoa-board-completion-return-v1',tenantId,draft.followId,draft.body.evidenceDigest,draft.body.reason.trim()]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
function sameAssignment(receipt:RecordView|null,witness:AssignmentWitness){
  return receipt&&receipt.id===witness.id&&receipt.meetingId===witness.meetingId&&receipt.revision===witness.revision&&
    receipt.itemId===witness.itemId&&receipt.sourceDigest===witness.sourceDigest&&receipt.officerId===witness.officerId&&
    receipt.dueOn===witness.dueOn&&receipt.directive===witness.directive;
}
function sameHandoff(entries:RecordView[]|undefined,witnesses:AssignmentWitness[]){
 return Array.isArray(entries)&&entries.length===witnesses.length&&new Set(entries.map(row=>row.id)).size===witnesses.length&&
  new Set(entries.map(row=>row.assignedAt)).size===1&&entries.every(row=>typeof row.assignedAt==='string'&&Number.isFinite(Date.parse(row.assignedAt)))&&
  witnesses.every(witness=>entries.some(row=>sameAssignment(row,witness)));
}
function sameAckCohort(entries:RecordView[]|undefined,witnesses:(AssignmentWitness&{notes:string})[]){
 return Array.isArray(entries)&&entries.length===witnesses.length&&new Set(entries.map(r=>r.id)).size===witnesses.length&&
  new Set(entries.map(r=>r.acknowledgedAt)).size===1&&entries.every(r=>typeof r.acknowledgedAt==='string'&&Number.isFinite(Date.parse(r.acknowledgedAt)))&&
  witnesses.every(w=>entries.some(r=>sameAssignment(r,w)&&r.acknowledgment===w.notes));
}
function sameReviewCohort(receipts:ReviewReceipt[]|undefined,pins:ReviewPin[]){
 return Array.isArray(receipts)&&receipts.length===pins.length&&new Set(receipts.map(row=>row.followId)).size===pins.length&&
  new Set(receipts.map(row=>row.reviewedAt)).size===1&&receipts.every(row=>row.status==='internally-reviewed'&&typeof row.reviewedAt==='string'&&Number.isFinite(Date.parse(row.reviewedAt)))&&
  pins.every(pin=>receipts.some(row=>row.followId===pin.followId&&row.sourceDigest===pin.sourceDigest&&row.evidenceDigest===pin.evidenceDigest));
}
const trackedCompletion:Record<CompletionStatus,string>={
 none:'Completion not recorded',submitted:'Completion evidence submitted; independent review pending.',
 returned:'Completion evidence returned; correction required.',
 'internally-reviewed':'Completion evidence independently reviewed for internal tracking.',
 unavailable:'Completion evidence could not be verified.',
};
const actionLabels:Record<Draft['kind'],string>={assign:'assignment',handoff:'signed action handoff','review-cohort':'selected evidence reviews','ack-cohort':'selected officer acknowledgments',acknowledge:'acknowledgment',complete:'completion evidence',replace:'reviewer replacement',verify:'completion review',return:'evidence return'};
const confirmations:Record<Draft['kind'],string>={assign:'Follow-through officer and due date recorded.',handoff:'Selected signed actions assigned in one internal handoff.','review-cohort':'Selected evidence independently reviewed for internal tracking.','ack-cohort':'Selected assigned actions acknowledged in one operation. No work was marked complete.',acknowledge:'Officer acknowledgment recorded.',
 complete:'Completion evidence recorded for independent review.',replace:'Existing completion evidence assigned to a new eligible independent reviewer.',verify:'Independent internal review recorded.',
 return:'Evidence returned to the assigned officer for correction.'};
const timing={overdue:'Overdue',due:'Due today',upcoming:'Upcoming'};
const dateStatus=(action:Action)=>action.dueTiming??(action.timing==='acknowledged'?null:action.timing);
const lookupText=(value:string)=>value.normalize('NFKC').trim().toLowerCase();
const acknowledged=(action:Action)=>Boolean(action.followthrough?.acknowledgedAt);
const dateLabel=(action:Action)=>{const status=dateStatus(action);return status?timing[status]:'Date status unavailable';};
const stageLabels={
  unassigned:'Needs follow-through assignment',unacknowledged:'Acknowledgment pending',
  evidence:'Needs completion evidence',submitted:'Awaiting independent review',returned:'Correction required',
  'internally-reviewed':'Completion reviewed internally',unavailable:'Evidence unavailable',
} as const;
type Stage=keyof typeof stageLabels;
function stageOf(action:Action):Stage{
  if(!action.followthrough)return 'unassigned';
  const status=action.completion?.status;
  if(!acknowledged(action))return status==='submitted'||status==='returned'||status==='internally-reviewed'?'unavailable':'unacknowledged';
  if(status==='none')return 'evidence';
  return status==='submitted'||status==='returned'||status==='internally-reviewed'?status:'unavailable';
}
const messages:Record<number,string>={400:'Check the officer, date and follow-up notes.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'This signed action or assignment is not available.',409:'The signed decision or assignment changed. Reload current signed actions before trying again.'};
class FollowError extends Error{constructor(readonly status:number){super(messages[status]??'Could not confirm this operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown,method:'PUT'|'POST'='PUT'):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new FollowError(403);
  const res=await fetch(root+path,{method:body===undefined?'GET':method,signal,credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new FollowError(403);
  if(!res.ok)throw new FollowError(res.status);
  return await res.json() as T;
}

/** Staff-only opt-in desk. A tracking assignment never gives access to this route. */
export default function PropertyBoardFollowthrough({tenantId}:{tenantId:string}){
  return <Desk key={tenantId} tenantId={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [queue,setQueue]=useState<Queue|null>(null);
  const [view,setView]=useState<DeskView>('actions');
  const [filter,setFilter]=useState<'all'|DueTiming|'acknowledged'|'internally-reviewed'>('all');
  const [search,setSearch]=useState('');
  const [stage,setStage]=useState<'all'|Stage>('all');
  const [officerFilter,setOfficerFilter]=useState('all');
  const officerFilterId=useId();
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState<Draft|null>(null);
  const searchInput=useRef<HTMLInputElement>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Draft|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setMessage('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof FollowError&&[401,403,404,409].includes(cause.status))setQueue(null);
        setError(cause instanceof FollowError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(next:DeskView,signal:AbortSignal)=>{
    if(next==='assigned-reviews'){
      const result=await request<{current:Action[];more:boolean}>(tenantId,'/my-completion-reviews',signal);
      if(!Array.isArray(result.current)||typeof result.more!=='boolean')throw Error('Unconfirmed assigned reviews');
      if(!signal.aborted)setQueue({current:result.current,superseded:[],officers:[],more:result.more});
    }else{
      const data=await request<Queue>(tenantId,'',signal);
      if(!signal.aborted)setQueue(data);
    }
  },[tenantId]);
  const refresh=useCallback((next:DeskView)=>void run(async signal=>{
    setQueue(null);
    await load(next,signal);
  }),[run,load]);
  useEffect(()=>{refresh('actions');return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  function changeView(next:DeskView){
    if(view===next||active.current||pending.current)return;
    setQueue(null);setSearch('');setView(next);refresh(next);
  }
  function save(draft:Draft){
    if((draft.kind==='complete'||draft.kind==='return'||draft.kind==='replace')&&!globalThis.crypto?.subtle){
      setError('A secure connection is required to confirm completion evidence. Nothing was submitted.');return;
    }
    pending.current=draft;
    void run(async signal=>{
      try{
        const expected=draft.kind==='complete'?await expectedCompletionDigest(tenantId,draft):draft.kind==='return'?await expectedReturnDigest(tenantId,draft):draft.kind==='replace'?await expectedReplacementDigest(tenantId,draft):null;
        if(signal.aborted)return;
        const response=await request<RecordView&{entries?:RecordView[];receipts?:ReviewReceipt[];evidenceDigest?:string;status?:CompletionStatus;returnDigest?:string;returnedAt?:string}>(tenantId,draft.path,signal,draft.body);
        if(draft.kind==='handoff'&&!sameHandoff(response.entries,draft.witnesses))throw Error('Unconfirmed signed action handoff');
        if(draft.kind==='ack-cohort'&&!sameAckCohort(response.entries,draft.witnesses))throw Error('Unconfirmed acknowledgments');
        if(draft.kind==='review-cohort'&&!sameReviewCohort(response.receipts,draft.body.items))throw Error('Unconfirmed selected evidence reviews');
        if(draft.kind==='assign'||draft.kind==='acknowledge'){
          if(!sameAssignment(response,draft.witness)||
            (draft.kind==='acknowledge'&&(response.acknowledgment!==draft.notes||
              typeof response.acknowledgedAt!=='string'||!Number.isFinite(Date.parse(response.acknowledgedAt)))))
            throw Error('Unconfirmed follow-through receipt');
        }
        if(draft.kind==='complete'||draft.kind==='verify'||draft.kind==='return'||draft.kind==='replace'){
          if(typeof response.evidenceDigest!=='string'||!/^[a-f0-9]{64}$/.test(response.evidenceDigest)||
            (draft.kind==='replace'&&(response.evidenceDigest!==expected||response.status!=='submitted'))||
            (draft.kind==='verify'&&(response.evidenceDigest!==draft.expectedEvidenceDigest||response.status!=='internally-reviewed'))||
            (draft.kind==='complete'&&(response.evidenceDigest!==expected||
              (response.status!=='submitted'&&response.status!=='returned'&&response.status!=='internally-reviewed')))||
            (draft.kind==='return'&&(response.evidenceDigest!==draft.body.evidenceDigest||response.status!=='returned'||
              response.returnDigest!==expected||typeof response.returnedAt!=='string'||!Number.isFinite(Date.parse(response.returnedAt)))))throw Error('Unconfirmed completion evidence');
        }
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof FollowError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setQueue(null);
      setMessage(confirmations[draft.kind]);
      await load(view,signal);
    });
  }
  function checkGrouped(draft:Extract<Draft,{kind:'handoff'|'review-cohort'|'ack-cohort'}>){
    if(active.current||pending.current!==draft)return;
    void run(async signal=>{
      try{
        const result=await request<{entries?:RecordView[];receipts?:ReviewReceipt[]}>(tenantId,draft.path+'/recover',signal,draft.body,'POST');
        if(draft.kind==='handoff'?!sameHandoff(result.entries,draft.witnesses):draft.kind==='ack-cohort'?!sameAckCohort(result.entries,draft.witnesses):!sameReviewCohort(result.receipts,draft.body.items))throw Error('Unconfirmed original grouped receipts');
      }catch(cause){
        if(signal.aborted)return;
        setQueue(null);
        if(cause instanceof FollowError&&[401,403].includes(cause.status)){pending.current=null;setRetry(null);setError('Current manager access is no longer available.');return;}
        setError(draft.kind==='handoff'?'The exact original handoff could not be confirmed. No assignment was repeated.':draft.kind==='ack-cohort'?'The exact acknowledgments could not be confirmed. No write was repeated.':'The exact selected reviews could not be confirmed. No review was repeated.');return;
      }
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      pending.current=null;setRetry(null);setQueue(null);setMessage(confirmations[draft.kind]+' Confirmed by exact retained receipts; no write repeated.');
      await load(view,signal);
    });
  }
  function checkCompletion(draft:Extract<Draft,{kind:'complete'|'verify'|'return'|'replace'}>){
    if(active.current||pending.current!==draft)return;
    void run(async signal=>{
      const sourceDigest=draft.body.sourceDigest;
      const evidenceDigest=draft.kind==='complete'?await expectedCompletionDigest(tenantId,draft):draft.kind==='return'?draft.body.evidenceDigest:draft.kind==='replace'?await expectedReplacementDigest(tenantId,draft):draft.expectedEvidenceDigest;
      const returnDigest=draft.kind==='return'?await expectedReturnDigest(tenantId,draft):undefined;
      if(signal.aborted)return;
      const params=new URLSearchParams({kind:draft.kind==='replace'?'complete':draft.kind,sourceDigest,evidenceDigest,...(returnDigest?{returnDigest}:{})});
      try{
        const receipt=await request<{followId:string;sourceDigest:string;evidenceDigest:string;status:string;returnDigest?:string;returnedAt?:string}>(tenantId,
          '/'+encodeURIComponent(draft.followId)+'/completion/receipt?'+params,signal);
        if(receipt.followId!==draft.followId||receipt.sourceDigest!==sourceDigest||receipt.evidenceDigest!==evidenceDigest||
          (draft.kind==='verify'?receipt.status!=='internally-reviewed':draft.kind==='return'?
            receipt.status!=='returned'||receipt.returnDigest!==returnDigest||typeof receipt.returnedAt!=='string'||!Number.isFinite(Date.parse(receipt.returnedAt)):
            !['submitted','returned','internally-reviewed'].includes(receipt.status)))
          throw Error('Receipt did not match exact evidence');
      }catch(cause){
        if(signal.aborted)return;
        // No successful receipt means no assertion that the write did or did not happen.
        // Hold the original draft and explicit retry; never show stale private evidence on denial.
        setQueue(null);
        if(cause instanceof FollowError&&[401,403].includes(cause.status)){
          pending.current=null;setRetry(null);
          setError('Current access is no longer available. The original receipt could not be confirmed.');return;
        }
        setError('The exact original completion receipt could not be confirmed. No write was repeated.');return;
      }
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      pending.current=null;setRetry(null);setQueue(null);
      setMessage(confirmations[draft.kind]+' Confirmed by the original signed receipt; no write repeated.');
      await load(view,signal);
    });
  }
  function assign(event:FormEvent<HTMLFormElement>,action:Action){
    event.preventDefault();if(pending.current)return;
    const data=new FormData(event.currentTarget);
    const id=crypto.randomUUID(),body={
      meetingId:action.meetingId,revision:action.revision,itemId:action.itemId,sourceDigest:action.sourceDigest,
      officerId:String(data.get('officer')??''),dueOn:String(data.get('due')??''),directive:String(data.get('directive')??'').trim(),
    };
    save({path:'/'+id,kind:'assign',body,witness:{id,...body}});
  }
  function ack(event:FormEvent<HTMLFormElement>,action:Action){
    event.preventDefault();if(pending.current||!action.followthrough||!action.canAcknowledge)return;
    const data=new FormData(event.currentTarget);
    const {id,officerId,dueOn,directive}=action.followthrough;
    const {meetingId,revision,itemId,sourceDigest}=action;
    const notes=String(data.get('ack')??'').trim();
    save({path:'/'+encodeURIComponent(id)+'/acknowledge',kind:'acknowledge',body:{sourceDigest,notes},
      witness:{id,meetingId,revision,itemId,sourceDigest,officerId,dueOn,directive},notes});
  }
  const locked=busy||Boolean(retry);
  const checklist=view==='actions'?boardOpenChecklist(queue):null;
  function downloadChecklist(){
    if(!checklist?.rows.length||view!=='actions'||active.current||pending.current||getActiveTenantId()!==tenantId)return;
    const reviewed=checklist;
    void run(async signal=>{
      const fresh=await request<Queue>(tenantId,'',signal);
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      const latest=boardOpenChecklist(fresh);
      if(!sameBoardChecklist(reviewed,latest)){
        setQueue(null);
        setError('Current open board actions changed. Reload current signed actions and review before downloading again.');return;
      }
      const url=URL.createObjectURL(new Blob([printBoardChecklist(reviewed)],{type:'text/html;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download='open-board-action-checklist.html';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      setMessage('Internal open action checklist downloaded. No board actions were changed or notices sent.');
    });
  }
  const name=(id:string|null)=>(id&&queue?.officers.find(p=>p.id===id)?.name)||'Previously designated officer';
  const officerOptions=officerFilterOptions(queue?.officers??[]);
  const timingMatches=queue?.current.filter(action=>{
    if(view==='assigned-reviews')return action.completion?.status==='submitted'&&action.completion.canVerify;
    if(!officerFilterMatches(action,queue?.officers??[],officerFilter))return false;
    if(filter==='all')return true;
    if(filter==='acknowledged')return acknowledged(action);
    if(filter==='internally-reviewed')return action.completion?.status==='internally-reviewed';
    return action.completion?.status!=='internally-reviewed'&&dateStatus(action)===filter;
  })??[];
  const stageCounts=new Map<Stage,number>();
  for(const action of timingMatches){
    const phase=stageOf(action);stageCounts.set(phase,(stageCounts.get(phase)??0)+1);
  }
  const staged=view==='actions'&&stage!=='all'?timingMatches.filter(action=>stageOf(action)===stage):timingMatches;
  const terms=lookupText(search).split(/\s+/).filter(Boolean);
  const found=(action:Action)=>{
    const label=lookupText(action.topic+' '+action.meetingTitle);
    return terms.every(term=>label.includes(term));
  };
  const searchMatches=new Set(staged.filter(found));
  const noSearchMatches=terms.length>0&&staged.length>0&&searchMatches.size===0;
  // Hide filtered current cards rather than unmounting their unsent forms. A fresh authorized read still clears the old view.
  const renderedActions=view==='actions'?queue?.current??[]:staged;
  return <section aria-label="Signed board action follow-through" style={card}>
    <h2 style={{margin:0}}>Signed board action follow-through</h2>
    <p>Review actions from current signed minutes. Follow-through assignments do not modify the minutes or send notices.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {retry&&(retry.kind==='complete'||retry.kind==='verify'||retry.kind==='return'||retry.kind==='replace')&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}}
      disabled={busy} onClick={()=>checkCompletion(retry)}>Check saved {actionLabels[retry.kind]} without resubmitting</button>}
    {retry?.kind==='handoff'&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>checkGrouped(retry)}>Check saved signed handoff without resubmitting</button>}
    {retry?.kind==='ack-cohort'&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>checkGrouped(retry)}>Check saved officer acknowledgments without resubmitting</button>}
    {retry?.kind==='review-cohort'&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>checkGrouped(retry)}>Check saved evidence reviews without resubmitting</button>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>
      Retry the same {actionLabels[retry.kind]}</button>}
    <div role="group" aria-label="Board follow-through views" style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>
      <button type="button" style={buttonStyles.secondary} aria-pressed={view==='actions'} disabled={locked}
        onClick={()=>changeView('actions')}>All current actions</button>
      <button type="button" style={buttonStyles.secondary} aria-pressed={view==='assigned-reviews'} disabled={locked}
        onClick={()=>changeView('assigned-reviews')}>Reviews assigned to me</button>
    </div>
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>refresh(view)}>
      {view==='actions'?'Reload current signed actions':'Reload my assigned reviews'}</button>
    {view==='actions'&&queue&&<div style={field}>
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={locked||!checklist?.rows.length} onClick={downloadChecklist}>Download open action checklist ({checklist?.rows.length??0})</button>
      <small>Internal working copy of all loaded open actions, irrespective of the filters below. Excludes completion evidence, signed action wording and superseded records. Reloads the exact current list before download.</small>
      {checklist?.partial&&<p role="status">Only part of the current action queue is loaded.</p>}
    </div>}
    {view==='actions'&&queue&&<PropertyBoardCompletionCohort tenantId={tenantId} actions={queue.current} disabled={locked} onChanged={()=>void run(signal=>load('actions',signal))}/>}
    {view==='actions'&&queue&&<PropertyBoardCorrectionCohort tenantId={tenantId} actions={queue.current} disabled={locked} onChanged={()=>void run(signal=>load('actions',signal))}/>}
    {view==='actions'&&queue&&<OfficerAcknowledgments queue={queue} locked={locked} onSave={draft=>{if(!pending.current)save(draft);}}/>}
    {view==='actions'&&queue&&<SignedHandoff queue={queue} locked={locked} onSave={draft=>{if(!pending.current)save(draft);}}/>}
    {view==='assigned-reviews'&&queue&&<SelectedEvidenceReviews queue={queue} locked={locked} onSave={draft=>{if(!pending.current)save(draft);}}/>}
    {view==='assigned-reviews'&&queue&&<PropertyBoardReturnCohort tenantId={tenantId} actions={queue.current} disabled={locked} onChanged={()=>void run(signal=>load('assigned-reviews',signal))}/>}
    {view==='actions'&&<label style={field}>Action timing<select value={filter} disabled={locked} onChange={event=>setFilter(event.target.value as typeof filter)}>
      <option value="all">All current signed actions</option><option value="overdue">Overdue</option><option value="due">Due today</option>
      <option value="upcoming">Upcoming</option><option value="acknowledged">Acknowledged</option>
      <option value="internally-reviewed">Completion reviewed internally</option>
    </select></label>}
    {view==='actions'&&<div style={field}>
      <label htmlFor={officerFilterId}>Responsible officer</label>
      <select id={officerFilterId} aria-describedby={officerFilterId+'-help'} value={officerFilter} disabled={!queue||locked} onChange={event=>setOfficerFilter(event.target.value)}>
        <option value="all">All responsible officers</option>
        <option value="unverified">Officer unavailable or not verified</option>
        {officerFilter!=='all'&&officerFilter!=='unverified'&&!officerOptions.some(option=>option.key===officerFilter)&&<option value={officerFilter} disabled>Previously selected officer unavailable</option>}
        {officerOptions.map(option=><option key={option.key} value={option.key}>{option.label}</option>)}
      </select>
      <small id={officerFilterId+'-help'}>Uses the assigned follow-through officer when present, otherwise the original signed owner.</small>
    </div>}
    {view==='actions'&&<div style={field}>
      <label style={field}>Follow-through stage<select value={stage} disabled={!queue||locked} onChange={event=>setStage(event.target.value as typeof stage)}>
        <option value="all">All follow-through stages{queue?' ('+timingMatches.length+')':''}</option>
        {(Object.entries(stageLabels) as [Stage,string][]).map(([id,label])=>
          <option key={id} value={id}>{label}{queue?' ('+(stageCounts.get(id)??0)+')':''}</option>)}
      </select></label>
      <small>Counts are for loaded current actions matching the timing and responsible-officer filters. Submitted evidence is not completion.</small>
    </div>}
    <div style={field}>
      <label style={field}>Find signed action<input ref={searchInput} type="search" value={search} maxLength={120}
        disabled={!queue||locked} onChange={event=>setSearch(event.target.value)}/></label>
      <small>Search the topic and meeting title in the loaded view.</small>
      {search&&<button type="button" style={buttonStyles.secondary} disabled={!queue||locked} onClick={()=>{setSearch('');searchInput.current?.focus();}}>Clear action search</button>}
    </div>
    {view==='actions'&&queue&&(filter!=='all'||stage!=='all'||officerFilter!=='all')&&<button type="button"
      style={{...buttonStyles.secondary,minHeight:44}} disabled={locked} onClick={()=>{
        setFilter('all');setStage('all');setOfficerFilter('all');setSearch('');searchInput.current?.focus();
      }}>Reset action filters</button>}
    {noSearchMatches&&<p role="status">No loaded actions match this search.</p>}
    {queue&&!staged.length&&!queue.more&&<p>{view==='actions'?'No signed actions match this view.':'No current completion reviews are assigned to you.'}</p>}
    {view==='assigned-reviews'&&queue?.more&&<p>More reviews are pending. Finish the earliest reviews and reload for the next items.</p>}
    {renderedActions.map(action=><article hidden={!searchMatches.has(action)} style={searchMatches.has(action)?card:{display:'none'}} key={action.meetingId+':'+action.revision+':'+action.itemId} aria-label={action.topic}>
      <header style={field}>
        <small style={wrap}>{action.meetingTitle} · Signed version {action.revision}</small>
        <h3 style={{...wrap,margin:0}}>{action.topic}</h3>
        <div aria-label="Action status" role="group" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
          <span style={dateStatus(action)==='overdue'&&stageOf(action)!=='internally-reviewed'?badgeStyles.warning:badgeStyles.neutral}>
            {stageOf(action)==='internally-reviewed'?'Internally reviewed':dateLabel(action)}</span>
          {stageOf(action)!=='internally-reviewed'&&<span style={badgeStyles.neutral}>{stageLabels[stageOf(action)]}</span>}
          {acknowledged(action)&&<span style={badgeStyles.neutral}>{action.completion?'Acknowledged':'Acknowledged; completion not tracked'}</span>}
        </div>
      </header>
      <div style={relationGrid}>
        <section aria-label="Original signed action" style={relationCard}>
          <strong>Original signed action</strong>
          <span style={wrap}>Signed action: {action.sourceAction}</span>
          <small>{view==='actions'&&<>Original owner: {name(action.sourceOwnerId)} · </>}Original due {action.sourceDueOn}</small>
        </section>
        {action.followthrough&&<section aria-label="Assigned follow-through" style={relationCard}>
          <strong>Assigned follow-through</strong>
          <span style={wrap}>{action.followthrough.directive}</span>
          <small>{view==='actions'&&<>{name(action.followthrough.officerId)} · </>}{action.trackingDueOn?'Original follow-through due':'Follow-through due'} {action.followthrough.dueOn}</small>
          {action.trackingDueOn&&<small>Current internal tracking target {action.trackingDueOn}</small>}
        </section>}
      </div>
      <details style={{minWidth:0}}>
        <summary style={{minHeight:44,alignContent:'center'}}>Signed action audit details</summary>
        <p style={{...wrap,marginBlock:space.xs}}>Signed action digest: {action.sourceDigest}</p>
      </details>
      {action.followthrough?<>
        {action.previousAcknowledgments?.map(prior=><p key={prior.acknowledgedAt} style={wrap}>Retained prior officer acknowledgment ({prior.acknowledgedAt}): {prior.notes}</p>)}
        {action.canTransferUnavailableOfficer&&<PropertyBoardOfficerTransfer key={action.followthrough.id+':transfer'} tenantId={tenantId} followId={action.followthrough.id} sourceDigest={action.sourceDigest} disabled={locked} onChanged={()=>refresh(view)}/>}
        {action.progressAccess&&<PropertyBoardProgress key={action.followthrough.id+':'+action.sourceDigest} tenantId={tenantId} followId={action.followthrough.id} sourceDigest={action.sourceDigest} disabled={locked} onChanged={()=>refresh(view)}/>}

        {action.followthrough.acknowledgment&&<p style={wrap}>Officer acknowledgment: {action.followthrough.acknowledgment}</p>}
        {action.canAcknowledge&&<form style={field} onSubmit={event=>ack(event,action)}>
          <label style={field}>Acknowledgment notes<textarea name="ack" required minLength={5} maxLength={600} rows={3} disabled={locked}/></label>
          <button style={buttonStyles.primary} disabled={locked}>Acknowledge assigned follow-through</button>
        </form>}
        {action.completion&&<CompletionDesk key={action.completion.evidenceDigest??action.sourceDigest} action={action} completion={action.completion} locked={locked}
          onSave={draft=>{if(!pending.current)save(draft);}}/>}
      </>:view==='actions'&&<AssignmentForm action={action} officers={queue?.officers??[]} locked={locked} onAssign={event=>assign(event,action)}/>}
    </article>)}
    {!!queue?.superseded.length&&<section aria-label="Superseded follow-through history" style={card}>
      <h3>Superseded follow-through</h3><p>History only. Review the newer signed minutes before acting.</p>
      {queue.superseded.map(old=><p key={old.id} style={wrap}>Signed version {old.revision} · Follow-through due {old.dueOn} · {old.directive}
        {old.acknowledgment&&' · Acknowledgment: '+old.acknowledgment}
        {old.completionStatus&&' · '+trackedCompletion[old.completionStatus]}</p>)}
    </section>}
  </section>;
}

function SelectedEvidenceReviews({queue,locked,onSave}:{queue:Queue;locked:boolean;onSave:(draft:Extract<Draft,{kind:'review-cohort'}>)=>void}){
 const [open,setOpen]=useState(false),[confirmed,setConfirmed]=useState<string[]>([]);
 const eligible=queue.current.flatMap(action=>{
  const completion=action.completion,follow=action.followthrough;
  if(!follow||completion?.status!=='submitted'||!completion.canVerify||!completion.evidenceReference||!completion.completionSummary||
    !completion.evidenceDigest||!/^[a-f0-9]{64}$/.test(completion.evidenceDigest))return [];
  const pin:ReviewPin={followId:follow.id,sourceDigest:action.sourceDigest,evidenceDigest:completion.evidenceDigest,evidenceReviewedConfirmed:true};
  return [{action,completion,pin,key:JSON.stringify(pin)}];
 });
 if(eligible.length<2)return null;
 const selected=eligible.filter(row=>confirmed.includes(row.key));
 function toggle(key:string){setConfirmed(rows=>rows.includes(key)?rows.filter(row=>row!==key):rows.length<8?[...rows,key]:rows);}
 function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(locked||selected.length<2||selected.length!==confirmed.length)return;
  onSave({kind:'review-cohort',path:'/review-cohort',body:{items:selected.map(row=>row.pin)}});
 }
 return <section aria-label="Review selected assigned evidence" style={card}>
  <button type="button" style={buttonStyles.secondary} aria-expanded={open} disabled={locked} onClick={()=>setOpen(value=>!value)}>Review several assigned actions</button>
  {open&&<form style={field} onSubmit={submit}>
   <p>Review the exact evidence for each action separately. Check only those you have independently reviewed for internal tracking. Select 2-8; this does not certify legal compliance.</p>
   {eligible.map(({action,completion,key})=><section key={key} style={relationCard} aria-label={'Evidence for '+action.topic}>
    <strong>{action.topic}</strong><small>{action.meetingTitle} / Signed version {action.revision}</small>
    <span>Signed action: {action.sourceAction}</span><span>Assigned follow-through: {action.followthrough?.directive}</span>
    <span>Evidence reference: {completion.evidenceReference}</span><span>Recorded work: {completion.completionSummary}</span>
    <label><input type="checkbox" checked={confirmed.includes(key)} disabled={locked||confirmed.length>=8&&!confirmed.includes(key)} onChange={()=>toggle(key)}/> I reviewed the exact evidence for {action.topic}.</label>
   </section>)}
   <p>{selected.length} individual reviews confirmed</p>
   <button style={buttonStyles.primary} disabled={locked||selected.length<2||selected.length!==confirmed.length}>Record selected independent reviews</button>
  </form>}
 </section>;
}

function SignedHandoff({queue,locked,onSave}:{queue:Queue;locked:boolean;onSave:(draft:Extract<Draft,{kind:'handoff'}>)=>void}){
 const [open,setOpen]=useState(false),[meeting,setMeeting]=useState(''),[selected,setSelected]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false);
 const groups=new Map<string,Action[]>();
 for(const action of queue.current){
   const defaults=signedAssignmentDefaults(action,queue.officers);
   if(action.followthrough||!defaults.officer||!defaults.due||!defaults.directive)continue;
   const key=action.meetingId+':'+action.revision;groups.set(key,[...(groups.get(key)??[]),action]);
 }
 const choices=[...groups.entries()].filter(([,actions])=>actions.length>=2);
 if(!choices.length)return null;
 const actions=groups.get(meeting)??[],chosen=actions.filter(action=>selected.includes(action.itemId));
 function toggle(id:string){setSelected(rows=>rows.includes(id)?rows.filter(row=>row!==id):rows.length<8?[...rows,id]:rows);setConfirmed(false);}
 function submit(event:FormEvent<HTMLFormElement>){
   event.preventDefault();if(locked||!confirmed||chosen.length<2||chosen.length!==selected.length)return;
   const witnesses=chosen.map(action=>({id:crypto.randomUUID(),meetingId:action.meetingId,revision:action.revision,itemId:action.itemId,
     sourceDigest:action.sourceDigest,officerId:action.sourceOwnerId,dueOn:action.sourceDueOn,directive:action.sourceAction}));
   const body:HandoffBody={meetingId:witnesses[0].meetingId,revision:witnesses[0].revision,
     items:witnesses.map(({id,itemId,sourceDigest})=>({followId:id,itemId,sourceDigest})),signedAssignmentsConfirmed:true};
   onSave({kind:'handoff',path:'/signed-handoff',body,witnesses});
 }
 return <section aria-label="Signed meeting action handoff" style={card}>
  <button type="button" style={buttonStyles.secondary} aria-expanded={open} disabled={locked} onClick={()=>setOpen(value=>!value)}>Hand off signed meeting actions</button>
  {open&&<form style={field} onSubmit={submit}>
   <p>Select 2-8 unassigned actions from one signed meeting. Each keeps its signed eligible officer, due date and directive. This records internal follow-through only.</p>
   <label style={field}>Signed meeting<select value={meeting} disabled={locked} onChange={event=>{setMeeting(event.currentTarget.value);setSelected([]);setConfirmed(false);}} required>
     <option value="">Select a signed meeting</option>{choices.map(([id,rows])=><option key={id} value={id}>{rows[0].meetingTitle} / Signed version {rows[0].revision}</option>)}
   </select></label>
   {actions.map(action=><label key={action.itemId} style={{display:'flex',gap:8,alignItems:'start',minWidth:0,minHeight:44}}>
    <input type="checkbox" checked={selected.includes(action.itemId)} disabled={locked||selected.length>=8&&!selected.includes(action.itemId)} onChange={()=>toggle(action.itemId)}/>
    <span style={wrap}><strong>{action.topic}</strong><br/>{queue.officers.find(p=>p.id===action.sourceOwnerId)?.name} / Due {action.sourceDueOn}<br/>{action.sourceAction}</span>
   </label>)}
   <p>{chosen.length} selected</p>
   <label><input type="checkbox" checked={confirmed} disabled={locked||chosen.length<2} onChange={event=>setConfirmed(event.currentTarget.checked)}/> I reviewed these exact signed actions, officers and due dates.</label>
   <button style={buttonStyles.primary} disabled={locked||!confirmed||chosen.length<2}>Record selected signed assignments</button>
  </form>}
 </section>;
}

function AssignmentForm({action,officers,locked,onAssign}:{action:Action;officers:Officer[];locked:boolean;onAssign:(event:FormEvent<HTMLFormElement>)=>void}){
  const [draft,setDraft]=useState<AssignmentFields>({officer:'',due:'',directive:''});
  const eligible=eligibleAssignmentOfficers(officers);
  const defaults=signedAssignmentDefaults(action,officers);
  const filled=fillSignedAssignmentBlanks(draft,defaults);
  const canFill=filled.officer!==draft.officer||filled.due!==draft.due||filled.directive!==draft.directive;
  const officerOptions=officerFilterOptions(eligible);
  return <form style={field} onSubmit={onAssign}>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={locked||!canFill}
      onClick={()=>setDraft(current=>fillSignedAssignmentBlanks(current,defaults))}>Use signed details</button>
    <small>Fill empty fields from the signed action. Your edits stay unchanged; review and assign separately.</small>
    {!defaults.officer&&<small>The original signed officer is not in the current eligible list. Choose an eligible follow-through officer.</small>}
    <label style={field}>Follow-through officer<select name="officer" required value={draft.officer} disabled={locked}
      onChange={event=>setDraft(current=>({...current,officer:event.target.value}))}>
      <option value="">Select an eligible officer</option>
      {officerOptions.map(option=><option key={option.key} value={option.key.slice('officer:'.length)}>{option.label}</option>)}
    </select></label>
    <label style={field}>Next due date<input name="due" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}
      value={draft.due} onChange={event=>setDraft(current=>({...current,due:event.target.value}))}/></label>
    <label style={field}>Next step<textarea name="directive" required minLength={5} maxLength={600} rows={3} disabled={locked}
      value={draft.directive} onChange={event=>setDraft(current=>({...current,directive:event.target.value}))}/></label>
    <button style={buttonStyles.primary} disabled={locked||!eligible.some(person=>person.id===draft.officer)}>Assign follow-through</button>
  </form>;
}

function CompletionDesk({action,completion,locked,onSave}:{action:Action;completion:Completion;locked:boolean;onSave:(draft:Draft)=>void}){
  const [attest,setAttest]=useState(false);
  const [review,setReview]=useState(false);
  const [returnConfirmed,setReturnConfirmed]=useState(false);
  const [replaceConfirmed,setReplaceConfirmed]=useState(false);
  const follow=action.followthrough;
  if(!follow)return null;
  const path='/'+encodeURIComponent(follow.id)+'/completion';
  const returned=completion.status==='returned';
  const canSubmit=completion.canSubmit&&Boolean(follow.officerId&&completion.acknowledgmentDigest&&completion.reviewerChoices?.length&&(!returned||completion.returnDigest));
  const canVerify=completion.canVerify&&Boolean(completion.evidenceDigest);
  return <section aria-label="Internal completion evidence" style={card}>
    <p style={{margin:0}}>{trackedCompletion[completion.status]??trackedCompletion.unavailable}</p>
    {!!completion.evidenceReference&&<p style={wrap}>Evidence reference: {completion.evidenceReference}</p>}
    {!!completion.completionSummary&&<p style={wrap}>Recorded work: {completion.completionSummary}</p>}
    {returned&&completion.returnReason&&<p style={wrap}>Correction required: {completion.returnReason}</p>}
    {!!completion.correctionCount&&<p>Prior returned evidence retained: {completion.correctionCount}</p>}
    {completion.returnLimitReached&&<p>Correction limit reached. Resolve through a separately reviewed signed board action; this evidence remains unverified until independently accepted.</p>}
    {canSubmit&&<form style={field} onSubmit={event=>{
      event.preventDefault();
      if(!attest||locked||!follow.officerId||!completion.acknowledgmentDigest)return;
      const fields=new FormData(event.currentTarget);
      onSave({path,kind:'complete',followId:follow.id,recorderId:follow.officerId,
       body:{sourceDigest:action.sourceDigest,acknowledgmentDigest:completion.acknowledgmentDigest,
       reviewerId:String(fields.get('reviewOfficer')??''),evidenceReference:String(fields.get('evidenceRef')??'').trim(),
       completionSummary:String(fields.get('workSummary')??'').trim(),workPerformedConfirmed:true,
       ...(returned&&completion.returnDigest?{supersedesReturnDigest:completion.returnDigest}:{})}});
    }}>
      <label style={field}>Independent reviewing officer<select name="reviewOfficer" required defaultValue={returned?completion.reviewerChoices?.[0]?.id??'':''} disabled={locked}>
        <option value="">Select a different eligible officer</option>
        {completion.reviewerChoices?.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      <label style={field}>Internal evidence reference<input name="evidenceRef" required minLength={6} maxLength={120} disabled={locked}/></label>
      <label style={field}>Actual work recorded<textarea name="workSummary" required minLength={8} maxLength={500} rows={3} disabled={locked}/></label>
      <label><input type="checkbox" required disabled={locked} checked={attest} onChange={event=>setAttest(event.target.checked)}/>
        {' '}I performed the signed follow-through and recorded the evidence above.</label>
      <button style={buttonStyles.primary} disabled={locked||!attest}>{returned?'Submit corrected completion for review':'Record completion for review'}</button>
    </form>}
    {!!completion.replacementChoices?.length&&follow.officerId&&completion.evidenceDigest&&completion.acknowledgmentDigest&&completion.evidenceReference&&completion.completionSummary&&<form style={field} aria-label="Replace unavailable board evidence reviewer" onSubmit={event=>{
      event.preventDefault();if(locked||!replaceConfirmed||!follow.officerId||!completion.evidenceDigest||!completion.acknowledgmentDigest||!completion.evidenceReference||!completion.completionSummary)return;
      const fields=new FormData(event.currentTarget),reviewerId=String(fields.get('newReviewer')??'');
      if(!completion.replacementChoices?.some(person=>person.id===reviewerId))return;
      onSave({path:path+'/replace-reviewer',kind:'replace',followId:follow.id,recorderId:follow.officerId,acknowledgmentDigest:completion.acknowledgmentDigest,evidenceReference:completion.evidenceReference,completionSummary:completion.completionSummary,
        body:{sourceDigest:action.sourceDigest,evidenceDigest:completion.evidenceDigest,reviewerId,reason:String(fields.get('replacementReason')??'').trim(),replacementConfirmed:true}});
    }}>
      <h3 style={{margin:0}}>Independent reviewer no longer eligible</h3>
      <p>The recorded work and previous assignment stay on record. Select a different existing eligible officer to independently review the same evidence. This does not change the signed action or approve completion.</p>
      <label style={field}>Replacement independent reviewer<select name="newReviewer" required disabled={locked}><option value="">Choose an eligible officer</option>{completion.replacementChoices.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
      <label style={field}>Reason for reviewer replacement<textarea name="replacementReason" required minLength={8} maxLength={500} rows={3} disabled={locked}/></label>
      <label><input type="checkbox" required checked={replaceConfirmed} disabled={locked} onChange={event=>setReplaceConfirmed(event.target.checked)}/> I confirmed the original evidence is unchanged and requires independent review.</label>
      <button style={buttonStyles.primary} disabled={locked||!replaceConfirmed}>Assign replacement reviewer</button>
    </form>}
    {canVerify&&<form style={field} onSubmit={event=>{
      event.preventDefault();if(!review||locked||!completion.evidenceDigest)return;
      onSave({path:path+'/verify',kind:'verify',followId:follow.id,expectedEvidenceDigest:completion.evidenceDigest,body:{
       sourceDigest:action.sourceDigest,evidenceDigest:completion.evidenceDigest,evidenceReviewedConfirmed:true}});
    }}>
      <label><input type="checkbox" required disabled={locked} checked={review} onChange={event=>setReview(event.target.checked)}/>
        {' '}I independently checked the exact evidence above.</label>
      <button style={buttonStyles.primary} disabled={locked||!review}>Verify internal completion evidence</button>
    </form>}
    {canVerify&&!completion.returnLimitReached&&<details style={{minWidth:0}}>
      <summary style={{minHeight:44,alignContent:'center'}}>Return insufficient evidence</summary>
      <form style={field} onSubmit={event=>{
        event.preventDefault();if(!returnConfirmed||locked||!completion.evidenceDigest)return;
        const fields=new FormData(event.currentTarget);
        onSave({path:path+'/return',kind:'return',followId:follow.id,body:{sourceDigest:action.sourceDigest,
          evidenceDigest:completion.evidenceDigest,reason:String(fields.get('returnReason')??'').trim(),evidenceReturnConfirmed:true}});
      }}>
        <label style={field}>Correction reason<textarea name="returnReason" required minLength={8} maxLength={500} rows={3} disabled={locked}/></label>
        <label><input type="checkbox" required disabled={locked} checked={returnConfirmed} onChange={event=>setReturnConfirmed(event.target.checked)}/>
          {' '}I am returning the exact evidence for correction.</label>
        <p>The signed action and original submission stay intact and open. No notice is sent.</p>
        <button style={buttonStyles.secondary} disabled={locked||!returnConfirmed}>Return evidence for correction</button>
      </form>
    </details>}
  </section>;
}


function OfficerAcknowledgments({queue,locked,onSave}:{queue:Queue;locked:boolean;onSave:(draft:Extract<Draft,{kind:'ack-cohort'}>)=>void}){
  const [selected,setSelected]=useState<Record<string,string>>({});
  const [confirmed,setConfirmed]=useState(false);
  const options=queue.current.filter(a=>a.canAcknowledge&&a.followthrough&&!a.followthrough.acknowledgedAt);
  const picked=options.filter(a=>a.followthrough&&Object.prototype.hasOwnProperty.call(selected,a.followthrough.id));
  if(options.length<2)return null;
  const ready=picked.length>=2&&picked.length<=8&&picked.every(a=>selected[a.followthrough!.id].trim().length>=5);
  return <section aria-label="Officer acknowledgment group" style={card}>
    <h3 style={{margin:0}}>Acknowledge my assigned board actions together</h3>
    <p>Record separate acknowledgment notes for each current assignment you own. This is not completion or a change to signed minutes.</p>
    {options.map(a=>{const f=a.followthrough!,included=Object.prototype.hasOwnProperty.call(selected,f.id);return <div key={f.id} style={field}>
      <label style={wrap}><input type="checkbox" checked={included} disabled={locked||(!included&&picked.length>=8)} onChange={e=>{setConfirmed(false);setSelected(prior=>{const next={...prior};if(e.target.checked)next[f.id]='';else delete next[f.id];return next;});}}/> Include acknowledgment for {a.topic}</label>
      {included&&<><p style={wrap}>{a.meetingTitle}, version {a.revision}; due {f.dueOn}: {f.directive}</p><label style={field}>Acknowledgment for {a.topic}<textarea rows={2} maxLength={600} value={selected[f.id]} disabled={locked} onChange={e=>{setConfirmed(false);setSelected(prior=>({...prior,[f.id]:e.target.value}));}}/></label></>}
    </div>;})}
    <label><input type="checkbox" checked={confirmed} disabled={locked||!ready} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed each selected assignment and its individual acknowledgment.</label>
    <button type="button" style={buttonStyles.primary} disabled={locked||!ready||!confirmed} onClick={()=>{
      const witnesses=picked.map(a=>{const f=a.followthrough!;return {id:f.id,meetingId:a.meetingId,revision:a.revision,itemId:a.itemId,sourceDigest:a.sourceDigest,officerId:f.officerId,dueOn:f.dueOn,directive:f.directive,notes:selected[f.id].trim()};});
      onSave({path:'/acknowledge-cohort',kind:'ack-cohort',witnesses,body:{items:witnesses.map(w=>({followId:w.id,sourceDigest:w.sourceDigest,notes:w.notes})),assignmentsReviewedConfirmed:true}});
    }}>Record selected officer acknowledgments</button>
  </section>;
}
