'use client';
import PropertyGovernanceReview from './PropertyGovernanceReview';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PropertyIssueMaintenance from './PropertyIssueMaintenance';
import PropertyIssueMaintenanceCheck from './PropertyIssueMaintenanceCheck';
const root='/api/modules/hoa-property-management/issue-cure';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Choice={id:string;name:string};
type Evidence={id:string;order:number;kind:'observation'|'cure_check'|'appeal_record';sourceRef:string;notes:string};
type Row={id:string;unitId:string|null;title:string;dueOn:string;revision:number;status:'unrouted'|'routed'|'reviewed';summary?:string;
  representedOn?:string|null;ownerReceiptId?:string|null;investigatorId?:string|null;reviewerId?:string|null;evidence?:Evidence[];digest?:string;resolutionHash?:string|null;resolutionReason?:string|null;
  outcome?:'cure_recorded'|'insufficient_evidence'|null};
type TimelineBasis={unitId:Row['unitId'];revision?:number};
type AppealDisposition={issueId:string;unitId:string;revision:number;appealEvidenceId:string;appealEvidenceDigest:string;reviewDigest:string;
  resolutionHash:string;outcome:'cure_recorded'|'insufficient_evidence'};
type AppealCommand={revision:number;digest:string;appealEvidenceId:string;outcome:AppealDisposition['outcome'];reason:string;internalOnlyConfirmed:true;reviewedMaintenanceDigest?:string};
type InvestigatorReplacement={issueId:string;unitId:string;oldInvestigatorId:string;newInvestigatorId:string;reviewerId:string;fromRevision:number;revision:number;reason:string;sourceDigest?:string};
type ReviewerReplacement={issueId:string;unitId:string;oldReviewerId:string;newReviewerId:string;investigatorId:string;fromRevision:number;revision:number;reason:string;sourceDigest?:string};
type FollowRound={entries:{issueId:string;unitId:string;revision:number;digest:string;oldDueOn:string;newDueOn:string;reason:string;internalOnlyConfirmed:true}[]};
type FollowUp={issueId:string;unitId:string;fromRevision:number;revision:number;oldDueOn:string;newDueOn:string;sourceDigest:string;reason:string};
type LinkedReview={workId:string;workVersion:number;evidenceId:string;reviewDigest:string}|{unavailable:true};
type Detail={current:Row;linkedMaintenanceReview?:LinkedReview;maintenanceCheckBasis?:{workId:string;workVersion:number;workDigest:string};maintenanceCheckRecorded?:{evidenceId:string;workId:string;workVersion:number};canCreateMaintenance?:true;maintenance?:{workId:string;status:string};canCorrectInitialDraft?:true;canRescheduleFollowUp?:true;followUpHistory?:FollowUp[];canFieldRound?:true;canRoute:boolean;canAdd:boolean;canResolve:boolean;canRecuse?:true;canReplaceInvestigator?:true;canReplaceReviewer?:true;reviewerReplacements?:ReviewerReplacement[];investigatorReplacements?:InvestigatorReplacement[];recusals?:{reviewerId:string;reason:string;returnedRevision:number}[];appealDisposition?:AppealDisposition;
  reinspection?:{canOpen:boolean;earliestDue:string;successor:{id:string;dueOn:string}|null};
  predecessor?:{id:string;resolutionHash:string}};
type FieldEntry={issueId:string;unitId:string;revision:number;digest:string;evidenceId:string;kind:'observation'|'cure_check';sourceRef:string;notes:string};
type FieldRound={entries:FieldEntry[];eachObservedConfirmed:true};
type FieldReceipt={issueId:string;unitId:string;revision:number;evidenceId:string;order:number;kind:string;sourceRef:string;notes:string};
type ReviewEntry={issueId:string;unitId:string;revision:number;digest:string;outcome:'cure_recorded'|'insufficient_evidence';reason:string};
type ReviewRound={entries:ReviewEntry[];eachIndependentlyReviewed:true};
type ReviewReceipt={issueId:string;unitId:string;revision:number;outcome:string;resolutionHash:string;resolvedAt:string};
type Pending={id:string;path:string;body:unknown;kind:'open'|'correct-initial-draft'|'route'|'evidence'|'resolve'|'reinspection'|'appeal'|'recuse'|'replace-investigator'|'replace-reviewer'|'internal-follow-up';correction?:{revision:number;title:string;summary:string;sourceDigest:string;reason:string;dueOn:string;ownerReceiptId:string|null;representedOn:string|null};reviewerReplacement?:ReviewerReplacement;followUp?:FollowUp;investigatorReplacement?:InvestigatorReplacement;expectedUnitId?:string;recusalRevision?:number;appealCommand?:AppealCommand;
  reinspectionRouting?:{investigatorId:string;reviewerId:string};evidenceReceipt?:Pick<Evidence,'id'|'kind'|'sourceRef'|'notes'>&{basisRevision:number}};
type IssueWriteResult=Row|{issue:Row;correctionDigest?:string;sourceDigest?:string;reason?:string;followUp?:FollowUp;evidence?:Evidence;appealDisposition?:AppealDisposition;investigatorReplacement?:InvestigatorReplacement;reviewerReplacement?:ReviewerReplacement};
function matchesEvidence(draft:Pending,issue:Row|undefined,entry:Evidence|undefined){
  const expected=draft.evidenceReceipt;
  return Boolean(expected&&issue&&entry&&issue.id===draft.id&&issue.unitId===draft.expectedUnitId&&
    Number.isSafeInteger(issue.revision)&&issue.revision>expected.basisRevision&&Number.isSafeInteger(entry.order)&&entry.order>0&&
    entry.id===expected.id&&entry.kind===expected.kind&&entry.sourceRef===expected.sourceRef&&entry.notes===expected.notes);
}
const labels={unrouted:'Awaiting internal assignment',routed:'Assigned for review',reviewed:'Internal review recorded',
  observation:'Observation',cure_check:'Cure check',appeal_record:'Recorded appeal reference'};
const errors:Record<number,string>={400:'Check the required issue fields.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'The issue or unit is no longer available.',409:'The evidence or designation changed, or the actor is ineligible. Reload the issue before reviewing.'};
class IssueError extends Error{constructor(readonly status:number,message?:string){super(message??errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown,method:'PUT'|'POST'='PUT'):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new IssueError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':method,cache:'no-store',credentials:'same-origin',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new IssueError(403);
  if(!response.ok)throw new IssueError(response.status);
  return await response.json() as T;
}

/** Mount only after server-side admission of a current, unfenced HOA manager. */
function LinkedMaintenanceReview({basis,disabled}:{basis:LinkedReview;disabled:boolean}){
  if('unavailable' in basis)return <p role="status">Linked accepted work could not be verified for this independent reviewer. Insufficient evidence remains available; cure cannot be recorded on this source.</p>;
  return <fieldset style={field}><legend>Review linked accepted maintenance and actual field check</legend>
    <p style={wrap}>Native work reference: {basis.workId} · Accepted version {basis.workVersion}. Field check reference: {basis.evidenceId}.</p>
    <p>Open the exact work in the maintenance board and review the performed field-check observation in this issue. The work acceptance alone does not establish cure.</p>
    <label><input key={basis.reviewDigest} name="linkedWorkReviewed" type="checkbox" disabled={disabled}/> I independently reviewed this exact accepted work and field check for any internal cure finding.</label>
  </fieldset>;
}
export default function PropertyIssueCureDesk({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [choices,setChoices]=useState<{units:Choice[];officers:Choice[]}|null>(null);
  const [list,setList]=useState<Row[]>([]);
  const [issueQuery,setIssueQuery]=useState('');
  const [issueUnit,setIssueUnit]=useState('');
  const [issueStage,setIssueStage]=useState<''|Row['status']>('');
  const [details,setDetails]=useState<Detail|null>(null);
  const [fieldSelection,setFieldSelection]=useState<Row[]>([]);
  const [pendingRound,setPendingRound]=useState<FieldRound|null>(null);
  const [reviewSelection,setReviewSelection]=useState<Row[]>([]);
  const [followSelection,setFollowSelection]=useState<Row[]>([]),[pendingFollow,setPendingFollow]=useState<FollowRound|null>(null);
  const [pendingReviews,setPendingReviews]=useState<ReviewRound|null>(null);
  const [creating,setCreating]=useState(false);
  const [unitId,setUnitId]=useState('');
  const [asOf,setAsOf]=useState('');
  const [represent,setRepresent]=useState(false);
  const [pin,setPin]=useState<{asOf:string;receiptId:string|null}|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const [reloadEvidenceIssueId,setReloadEvidenceIssueId]=useState<string|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNote('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof IssueError&&[401,403].includes(cause.status)){
          setChoices(null);setList([]);setDetails(null);setCreating(false);setPin(null);setRetry(null);setFieldSelection([]);setPendingRound(null);setReviewSelection([]);setPendingReviews(null);setFollowSelection([]);setPendingFollow(null);setReloadEvidenceIssueId(null);pending.current=null;
        }
        setError(cause instanceof IssueError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const refresh=useCallback(()=>void run(async signal=>{
    const [opts,index]=await Promise.all([request<{units:Choice[];officers:Choice[]}>(tenantId,'/routing-options',signal),
      request<{issues:Row[]}>(tenantId,'',signal)]);
    if(!signal.aborted){setChoices(opts);setList(index.issues);setFieldSelection(prev=>prev.filter(r=>index.issues.some(i=>i.id===r.id&&i.revision===r.revision&&i.unitId===r.unitId&&i.status==='routed')));setReviewSelection(prev=>prev.filter(r=>index.issues.some(i=>i.id===r.id&&i.revision===r.revision&&i.unitId===r.unitId&&i.status==='routed')));setFollowSelection(prev=>prev.filter(r=>index.issues.some(i=>i.id===r.id&&i.revision===r.revision&&i.unitId===r.unitId&&i.status!=='reviewed')));}
  }),[run,tenantId]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal,basis?:TimelineBasis){
    const data=await request<Detail>(tenantId,ref(id),signal);
    if(!data?.current||data.current.id!==id||!Number.isSafeInteger(data.current.revision)||data.current.revision<1||
      (basis&&(data.current.unitId!==basis.unitId||data.current.revision<(basis.revision??1))))
      throw new IssueError(409,'The issue timeline did not match the selected unit or version. Refresh the issue queue before reviewing.');
    if(!signal.aborted)setDetails(data);
  }
  function choose(id:string,linked?:TimelineBasis){
    const basis=linked??list.find(row=>row.id===id)??(details?.current.id===id?details.current:undefined);
    setDetails(null);setCreating(false);setReloadEvidenceIssueId(null);
    if(id)void run(signal=>read(id,signal,basis));
  }
  function submitRound(command:FieldRound,recover=false){
    if(active.current||pending.current)return;if(!recover)setPendingRound(command);
    void run(async signal=>{try{
      const result=await request<{receipts:FieldReceipt[]}>(tenantId,'/field-observation-round'+(recover?'/recover':''),signal,command,recover?'POST':'PUT');
      if(signal.aborted)return;
      if(!Array.isArray(result?.receipts)||result.receipts.length!==command.entries.length||command.entries.some((e,i)=>{const r=result.receipts[i];return !r||
        r.issueId!==e.issueId||r.unitId!==e.unitId||r.revision!==e.revision+1||r.evidenceId!==e.evidenceId||r.kind!==e.kind||
        r.sourceRef!==e.sourceRef||r.notes!==e.notes||!Number.isSafeInteger(r.order)||r.order<1;}))throw Error('Unconfirmed original field round');
      setPendingRound(null);setFieldSelection([]);setDetails(null);const index=await request<{issues:Row[]}>(tenantId,'',signal);if(!signal.aborted){setList(index.issues);setNote('Separate field observations recorded for independent review. No case outcome or notice was created.');}
    }catch(e){if(e instanceof IssueError&&[401,403,404].includes(e.status)||!recover&&e instanceof IssueError&&[400,409].includes(e.status)){setPendingRound(null);setFieldSelection([]);setDetails(null);}throw e;}});
  }
  function submitReviewRound(command:ReviewRound,recover=false){
    if(active.current||pending.current||pendingRound)return;if(!recover)setPendingReviews(command);
    void run(async signal=>{try{
      const result=await request<{receipts:ReviewReceipt[]}>(tenantId,'/independent-review-round'+(recover?'/recover':''),signal,command,recover?'POST':'PUT');
      if(signal.aborted)return;
      if(!Array.isArray(result?.receipts)||result.receipts.length!==command.entries.length)throw Error('Unconfirmed native review round');
      for(const [i,e] of command.entries.entries()){
        const r=result.receipts[i],digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([e.digest,e.outcome,e.reason])))),n=>n.toString(16).padStart(2,'0')).join('');
        if(!r||r.issueId!==e.issueId||r.unitId!==e.unitId||r.revision!==e.revision||r.outcome!==e.outcome||r.resolutionHash!==digest||!Number.isFinite(Date.parse(r.resolvedAt)))throw Error('Unconfirmed native review round');
      }
      if(signal.aborted)return;setPendingReviews(null);setReviewSelection([]);setDetails(null);const index=await request<{issues:Row[]}>(tenantId,'',signal);if(!signal.aborted){setList(index.issues);setNote('Separate internal review outcomes recorded. No notice, enforcement or financial action was created.');}
    }catch(e){if(e instanceof IssueError&&[401,403,404].includes(e.status)||!recover&&e instanceof IssueError&&[400,409].includes(e.status)){setPendingReviews(null);setReviewSelection([]);setDetails(null);}throw e;}});
  }
  function submitFollowRound(command:FollowRound,recover=false){
    if(active.current||pending.current||pendingRound||pendingReviews||!recover&&pendingFollow)return;if(!recover)setPendingFollow(command);
    void run(async signal=>{try{
      const result=await request<{receipts:{issue:Row;followUp:FollowUp}[];written:boolean}>(tenantId,'/internal-follow-up-round'+(recover?'/recover':''),signal,command,recover?'POST':'PUT');
      if(signal.aborted)return;
      if(!Array.isArray(result?.receipts)||result.receipts.length!==command.entries.length||typeof result.written!=='boolean'||recover&&result.written||command.entries.some((e,i)=>{const r=result.receipts[i],f=r?.followUp,issue=r?.issue;return !f||!issue||issue.id!==e.issueId||issue.unitId!==e.unitId||issue.revision!==e.revision+1||issue.dueOn!==e.newDueOn||f.issueId!==e.issueId||f.unitId!==e.unitId||f.fromRevision!==e.revision||f.revision!==e.revision+1||f.oldDueOn!==e.oldDueOn||f.newDueOn!==e.newDueOn||f.sourceDigest!==e.digest||f.reason!==e.reason;}))throw Error('Unconfirmed exact internal follow-up round');
      setPendingFollow(null);setFollowSelection([]);setDetails(null);const index=await request<{issues:Row[]}>(tenantId,'',signal);if(!signal.aborted){setList(index.issues);setNote('Separate internal follow-up dates revised. Evidence, independent reviewers and notices remain unchanged.');}
    }catch(e){if(e instanceof IssueError&&[401,403,404].includes(e.status)||!recover&&e instanceof IssueError&&[400,409].includes(e.status)){setPendingFollow(null);setFollowSelection([]);setDetails(null);}throw e;}});
  }
  function loadPin(){
    if(!unitId||!asOf)return;
    setPin(null);
    void run(async signal=>{
      const verified=await request<{asOf:string;receiptId:string|null}>(tenantId,'/designation'+ref(unitId)+'?asOf='+encodeURIComponent(asOf),signal);
      if(!signal.aborted)setPin(verified);
    });
  }
  function save(draft:Pending,recover=false){
    setReloadEvidenceIssueId(null);
    pending.current=draft;
    void run(async signal=>{
      let result:IssueWriteResult;
      try{
        result=await request<IssueWriteResult>(tenantId,draft.path+(recover?'/recover':''),signal,draft.body,recover?'POST':'PUT');
        if(draft.kind==='recuse'){
          const receipt=result as unknown as {id:string;unitId:string;revision:number;reviewerRecused:boolean};
          if(receipt.id!==draft.id||receipt.unitId!==draft.expectedUnitId||receipt.revision!==(draft.recusalRevision??0)+1||receipt.reviewerRecused!==true)
            throw Error('Unconfirmed reviewer recusal');
        }
        if(draft.kind==='correct-initial-draft'){
          const expected=draft.correction,item='issue' in result?result.issue:null,seal='issue' in result?result.correctionDigest:null;
          if(!expected||!item||item.id!==draft.id||item.unitId!==draft.expectedUnitId||item.status!=='unrouted'||
            item.revision!==expected.revision||item.title!==expected.title||item.summary!==expected.summary||item.dueOn!==expected.dueOn||
            item.ownerReceiptId!==expected.ownerReceiptId||item.representedOn!==expected.representedOn||
            item.investigatorId||item.reviewerId||item.evidence?.length!==0||!('issue' in result)||result.sourceDigest!==expected.sourceDigest||result.reason!==expected.reason||!seal||!/^[a-f0-9]{64}$/.test(seal))throw Error('Unconfirmed initial draft correction');
        }
        if(draft.kind==='internal-follow-up'){
          const expected=draft.followUp,receipt='issue' in result?result.followUp:null,item='issue' in result?result.issue:null;
          if(!expected||!receipt||!item||item.id!==expected.issueId||item.unitId!==expected.unitId||item.revision!==expected.revision||
            item.dueOn!==expected.newDueOn||item.status==='reviewed'||Object.entries(expected).some(([key,value])=>receipt[key as keyof FollowUp]!==value))throw Error('Unconfirmed internal follow-up revision');
        }
        if(draft.kind==='replace-reviewer'){
          const expected=draft.reviewerReplacement,receipt='issue' in result?result.reviewerReplacement:null,item='issue' in result?result.issue:null;
          if(!expected||!receipt||!item||item.id!==expected.issueId||item.unitId!==expected.unitId||item.revision!==expected.revision||
            Object.entries(expected).some(([key,value])=>receipt[key as keyof ReviewerReplacement]!==value))throw Error('Unconfirmed reviewer replacement');
        }
        if(draft.kind==='replace-investigator'){
          const expected=draft.investigatorReplacement,receipt='issue' in result?result.investigatorReplacement:null,item='issue' in result?result.issue:null;
          if(!expected||!receipt||!item||item.id!==expected.issueId||item.unitId!==expected.unitId||item.revision!==expected.revision||
            Object.entries(expected).some(([key,value])=>receipt[key as keyof InvestigatorReplacement]!==value))throw Error('Unconfirmed investigator replacement');
        }
        if(draft.kind==='evidence'&&(!result||!('issue' in result)||!matchesEvidence(draft,result.issue,result.evidence)))
          throw Error('Unconfirmed evidence receipt');
        if(draft.kind==='appeal'){
          const receipt='issue' in result?result.appealDisposition:null,item='issue' in result?result.issue:null,command=draft.appealCommand;
          if(!receipt||!item||!command||item.id!==draft.id||item.unitId!==draft.expectedUnitId||item.status!=='reviewed'||
            item.outcome!==command.outcome||item.resolutionReason!==command.reason||item.revision!==command.revision||
            receipt.issueId!==item.id||receipt.unitId!==item.unitId||receipt.revision!==item.revision||
            receipt.appealEvidenceId!==command.appealEvidenceId||receipt.reviewDigest!==command.digest||receipt.outcome!==command.outcome||
            receipt.resolutionHash!==item.resolutionHash||!/^[a-f0-9]{64}$/.test(receipt.appealEvidenceDigest)||
            !/^[a-f0-9]{64}$/.test(receipt.resolutionHash))
            throw new Error('Could not verify the exact internal appeal disposition.');
        }
        if(draft.kind==='reinspection'){
          const successor='issue' in result?result.issue:null;
          if(!successor||successor.id===draft.id||!/^[a-f0-9-]{36}$/i.test(successor.id)||successor.unitId!==draft.expectedUnitId||
            (draft.reinspectionRouting&&(successor.status!=='routed'||successor.investigatorId!==draft.reinspectionRouting.investigatorId||successor.reviewerId!==draft.reinspectionRouting.reviewerId)))
            throw Error('The reinspection receipt could not be verified');
        }
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof IssueError&&[400,401,403,404,409].includes(cause.status)&&!(recover&&cause.status===409)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status)&&draft.kind!=='open')setDetails(null);
            if(cause.status===409&&draft.kind==='open')setPin(null);
            if(draft.kind==='evidence'&&[404,409].includes(cause.status)){
              setReloadEvidenceIssueId(draft.id);
              const prefix=retry?'This retry could not confirm whether the earlier evidence was saved.':'No new evidence was recorded.';
              throw new IssueError(cause.status,prefix+' The selected issue or unit changed or is no longer available.');
            }
          }else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setCreating(false);setDetails(null);
      if(draft.kind==='recuse'){
        setNote('Exact reviewer assignment released. Private evidence is no longer available to this reviewer.');
        const current=await request<Detail>(tenantId,ref(draft.id),signal);
        if(signal.aborted)return;
        if(current.current.id!==draft.id||current.current.unitId!==draft.expectedUnitId||current.current.revision<(draft.recusalRevision??0)+1||
          current.canResolve||current.current.evidence!==undefined)throw Error('Current recusal scope could not be verified');
        const row=current.current;
        setList(rows=>rows.map(old=>old.id===row.id?{id:row.id,unitId:row.unitId,title:row.title,dueOn:row.dueOn,revision:row.revision,status:row.status}:old));
        setDetails(current);return;
      }
      const item='issue' in result?result.issue:result;
      const safe={id:item.id,unitId:item.unitId,title:item.title,dueOn:item.dueOn,revision:item.revision,status:item.status};
      setList(rows=>rows.some(row=>row.id===item.id)?rows.map(row=>row.id===item.id?safe:row):[safe,...rows].slice(0,100));
      if(draft.kind==='reinspection'&&draft.reinspectionRouting){
        const current=await request<Detail>(tenantId,ref(item.id),signal);if(signal.aborted)return;
        if(current.current.id!==item.id||current.current.unitId!==draft.expectedUnitId||current.current.investigatorId!==draft.reinspectionRouting.investigatorId||current.current.reviewerId!==draft.reinspectionRouting.reviewerId||current.predecessor?.id!==draft.id)throw Error('The current exact reinspection assignment could not be verified.');
        setDetails(current);setNote('New internal reinspection assigned. Prior review remains unchanged; no notice sent.');return;
      }
      setNote(({open:'Internal issue opened.','correct-initial-draft':'Initial draft corrected. Prior wording retained privately; no notice or review recorded.',route:'Investigator and independent reviewer assigned.',evidence:'Immutable evidence reference recorded.',
        'internal-follow-up':'Internal follow-up date revised; original evidence and independent reviewer retained. No notice sent.','replace-reviewer':'Unavailable reviewer replaced. Existing investigator, evidence and due date remain unchanged.','replace-investigator':'Replacement investigator assigned; retained evidence and existing independent reviewer unchanged.',resolve:'Independent internal resolution recorded.',appeal:'Independent internal appeal disposition recorded.',reinspection:'Internal reinspection opened. The original review was not changed.'})[draft.kind]);
      await read(draft.kind==='reinspection'?item.id:draft.id,signal);
    });
  }
  function checkSavedEvidence(draft:Pending){
    void run(async signal=>{
      const data=await request<Detail>(tenantId,ref(draft.id),signal);
      const entries=data.current?.evidence;
      const matchingEntries=Array.isArray(entries)?entries.filter(entry=>entry?.id===draft.evidenceReceipt?.id):[];
      if(matchingEntries.length!==1||!matchesEvidence(draft,data.current,matchingEntries[0]))
        throw new IssueError(0,'Exact evidence is not confirmed. The original entry is still available.');
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setDetails(data);
      const {id,unitId,title,dueOn,revision,status}=data.current;
      setList(rows=>rows.map(row=>row.id===id?{id,unitId,title,dueOn,revision,status}:row));
      setNote('Immutable evidence reference recorded.');
    });
  }
  const locked=busy||Boolean(retry)||Boolean(pendingRound)||Boolean(pendingReviews)||Boolean(pendingFollow);
  const current=details?.current;
  const query=issueQuery.trim().toLowerCase();
  const unitLabels=new Map(choices?.units.map(unit=>[unit.id,unit.name]));
  const matching=list.filter(row=>(!issueUnit||row.unitId===issueUnit)&&(!issueStage||row.status===issueStage)&&
    (!query||row.title.toLowerCase().includes(query)));
  const outside=current&&!matching.some(row=>row.id===current.id)?current:null;
  function issueLabel(row:Row){
    const caption=row.title+' · '+labels[row.status];
    const duplicate=list.filter(item=>item.id!==row.id&&item.title===row.title&&item.status===row.status);
    if(!duplicate.length)return caption;
    const unit=row.unitId?unitLabels.get(row.unitId):undefined;
    const same=duplicate.some(item=>item.unitId===row.unitId&&item.dueOn===row.dueOn);
    return caption+' · '+(unit??'Unit label unavailable')+' · '+row.dueOn+(same?' · '+row.id.slice(-6):'');
  }
  const successor=details?.reinspection?.successor;
  const predecessor=details?.predecessor;
  function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current)return;
    const data=new FormData(event.currentTarget);
    const representation=represent&&pin?.receiptId&&pin.asOf===asOf&&data.get('represented')==='on'?
      {asOf,receiptId:pin.receiptId,confirmed:true}:null;
    if(represent&&!representation)return;
    const id=crypto.randomUUID();
    save({id,path:ref(id),kind:'open',body:{unitId,title:String(data.get('title')??'').trim(),summary:String(data.get('summary')??'').trim(),
      dueOn:String(data.get('due')??''),representation}});
  }
  function linkedReviewDigest(data:FormData,outcome:string){
    const link=details?.linkedMaintenanceReview;
    if(outcome!=='cure_recorded'||!link)return undefined;
    if(!('reviewDigest' in link)||data.get('linkedWorkReviewed')!=='on'){
      setError('Review the exact linked accepted work and field check before recording cure.');return null;
    }
    return link.reviewDigest;
  }
  function command(event:FormEvent<HTMLFormElement>,kind:'route'|'evidence'|'resolve'){
    event.preventDefault();if(!current||pending.current)return;
    const data=new FormData(event.currentTarget),value=(key:string)=>String(data.get(key)??'').trim();
    if(kind==='resolve'&&(!current.digest||data.get('internal')!=='on'))return;
    if(kind==='evidence'){
      const evidenceKind=value('kind');
      if(!current.unitId||!(evidenceKind==='observation'||evidenceKind==='cure_check'||evidenceKind==='appeal_record'))return;
      const id=crypto.randomUUID();
      const body={revision:current.revision,kind:evidenceKind,sourceRef:value('ref'),notes:value('notes')};
      save({id:current.id,path:ref(current.id)+'/evidence'+ref(id),kind,body,expectedUnitId:current.unitId,
        evidenceReceipt:{id,kind:evidenceKind,sourceRef:body.sourceRef,notes:body.notes,basisRevision:current.revision}});
      return;
    }
    const linkedDigest=kind==='resolve'?linkedReviewDigest(data,value('outcome')):undefined;if(linkedDigest===null)return;
    const body=kind==='route'?{revision:current.revision,investigatorId:current.investigatorId??value('investigator'),reviewerId:value('reviewer')}:
      {revision:current.revision,digest:current.digest,outcome:value('outcome'),reason:value('reason'),internalOnlyConfirmed:true,...(linkedDigest?{reviewedMaintenanceDigest:linkedDigest}:{})};
    save({id:current.id,path:ref(current.id)+'/'+kind,kind,body});
  }
  function correctInitialDraft(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.unitId||!current.digest||!details?.canCorrectInitialDraft||pending.current)return;
    const fields=new FormData(event.currentTarget),title=String(fields.get('title')??'').trim(),summary=String(fields.get('summary')??'').trim(),reason=String(fields.get('reason')??'').trim();
    if(fields.get('confirmed')!=='on'||(title===current.title&&summary===current.summary))return;
    save({id:current.id,expectedUnitId:current.unitId,kind:'correct-initial-draft',path:ref(current.id)+'/correct-initial-draft',
      body:{revision:current.revision,digest:current.digest,title,summary,reason,confirmed:true},
      correction:{revision:current.revision+1,title,summary,reason,sourceDigest:current.digest,dueOn:current.dueOn,ownerReceiptId:current.ownerReceiptId??null,representedOn:current.representedOn??null}});
  }
  function recuse(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.unitId||!details?.canRecuse||pending.current||active.current)return;
    const fields=new FormData(event.currentTarget),reason=String(fields.get('recusalReason')??'').trim();
    if(fields.get('confirmRecusal')!=='on'||reason.length<8)return;
    const draft={id:current.id,expectedUnitId:current.unitId,recusalRevision:current.revision,path:ref(current.id)+'/recuse-reviewer',kind:'recuse' as const,
      body:{revision:current.revision,reason,confirmed:true}};
    setDetails(null);save(draft);
  }
  function rescheduleFollowUp(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.unitId||!current.digest||!details?.canRescheduleFollowUp||pending.current||active.current)return;
    const form=new FormData(event.currentTarget),newDueOn=String(form.get('newDueOn')??''),reason=String(form.get('reason')??'').trim();
    if(form.get('confirmed')!=='on'||!newDueOn||newDueOn===current.dueOn||reason.length<8)return;
    const body={revision:current.revision,digest:current.digest,oldDueOn:current.dueOn,newDueOn,reason,internalOnlyConfirmed:true};
    save({id:current.id,kind:'internal-follow-up',path:ref(current.id)+'/internal-follow-up',body,followUp:{issueId:current.id,unitId:current.unitId,fromRevision:current.revision,revision:current.revision+1,oldDueOn:current.dueOn,newDueOn,sourceDigest:current.digest,reason}});
  }
  function replaceInvestigator(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.unitId||!current.investigatorId||!current.reviewerId||!current.digest||!details?.canReplaceInvestigator||pending.current)return;
    const fields=new FormData(event.currentTarget),newInvestigatorId=String(fields.get('investigator')??''),reason=String(fields.get('reason')??'').trim();
    if(fields.get('confirmed')!=='on'||!newInvestigatorId||reason.length<8)return;
    const body={revision:current.revision,digest:current.digest,oldInvestigatorId:current.investigatorId,newInvestigatorId,reason,confirmed:true};
    save({id:current.id,path:ref(current.id)+'/replace-investigator',kind:'replace-investigator',body,investigatorReplacement:{issueId:current.id,unitId:current.unitId,oldInvestigatorId:current.investigatorId,newInvestigatorId,reviewerId:current.reviewerId,fromRevision:current.revision,revision:current.revision+1,sourceDigest:current.digest,reason}});
  }
  function replaceReviewer(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.unitId||!current.investigatorId||!current.reviewerId||!current.digest||!details?.canReplaceReviewer||pending.current)return;
    const fields=new FormData(event.currentTarget),newReviewerId=String(fields.get('reviewer')??''),reason=String(fields.get('reason')??'').trim();
    if(fields.get('confirmed')!=='on'||!newReviewerId||reason.length<8)return;
    const body={revision:current.revision,digest:current.digest,oldReviewerId:current.reviewerId,newReviewerId,reason,confirmed:true};
    save({id:current.id,path:ref(current.id)+'/replace-unavailable-reviewer',kind:'replace-reviewer',body,reviewerReplacement:{issueId:current.id,unitId:current.unitId,oldReviewerId:current.reviewerId,newReviewerId,investigatorId:current.investigatorId,fromRevision:current.revision,revision:current.revision+1,sourceDigest:current.digest,reason}});
  }
  function disposeAppeal(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.unitId||!current.digest||!details?.canResolve||pending.current||active.current)return;
    const data=new FormData(event.currentTarget),selected=String(data.get('appeal')??''),outcome=String(data.get('outcome')??'');
    if(data.get('confirm')!=='on'||!current.evidence?.some(e=>e.id===selected&&e.kind==='appeal_record')||
      !(outcome==='cure_recorded'||outcome==='insufficient_evidence'))return;
    const linkedDigest=linkedReviewDigest(data,outcome);if(linkedDigest===null)return;
    const body:AppealCommand={revision:current.revision,digest:current.digest,appealEvidenceId:selected,outcome,
      reason:String(data.get('reason')??'').trim(),internalOnlyConfirmed:true,...(linkedDigest?{reviewedMaintenanceDigest:linkedDigest}:{})};
    save({id:current.id,expectedUnitId:current.unitId,path:ref(current.id)+'/appeal-disposition',kind:'appeal',body,appealCommand:body});
  }
  return <section style={card} aria-label="Private issue and cure reviews">
    <h2 style={{margin:0}}>Internal issue and cure review</h2>
    <p>This is an internal timeline only. It does not send notices, decide a legal violation, assess a fine or create a lien.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {retry?.kind==='evidence'&&<button type="button" style={buttonStyles.secondary} disabled={busy}
      onClick={()=>checkSavedEvidence(retry)}>Check whether the exact evidence was saved</button>}
    {retry?.kind==='internal-follow-up'&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>save(retry,true)}>Check saved internal follow-up revision</button>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same {retry.kind}</button>}
    {reloadEvidenceIssueId&&<button type="button" style={buttonStyles.secondary} disabled={locked}
      onClick={()=>void run(async signal=>{
        await read(reloadEvidenceIssueId,signal);
        if(!signal.aborted)setReloadEvidenceIssueId(null);
      })}>Reload issue before adding evidence</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Refresh issue queue</button>
    <button type="button" style={buttonStyles.secondary} disabled={locked||!choices?.units.length}
      onClick={()=>{setDetails(null);setReloadEvidenceIssueId(null);setPin(null);setUnitId('');setAsOf('');setRepresent(false);setCreating(true);}}>Open internal issue</button>
    {list.length>0&&<div style={field}>
      <label style={field}>Find issues by title<input type="search" value={issueQuery} maxLength={120} disabled={locked}
        onChange={event=>setIssueQuery(event.target.value)}/></label>
      <label style={field}>Filter issues by unit<select value={issueUnit} disabled={locked} style={{width:'100%',minWidth:0}}
        onChange={event=>setIssueUnit(event.target.value)}>
        <option value="">All loaded units</option>
        {choices?.units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select></label>
      <label style={field}>Filter issues by stage<select value={issueStage} disabled={locked}
        onChange={event=>setIssueStage(event.target.value as ''|Row['status'])}>
        <option value="">All stages</option>
        <option value="unrouted">{labels.unrouted}</option>
        <option value="routed">{labels.routed}</option>
        <option value="reviewed">{labels.reviewed}</option>
      </select></label>
      <small>Filters apply only to the loaded issue queue.</small>
      {!matching.length&&<p>No loaded issues match these filters.</p>}
    </div>}
    {outside&&<p>The open issue is outside these filters.</p>}
    <label style={field}>Open existing issue<select style={{width:'100%',minWidth:0}} value={current?.id??''} onChange={e=>choose(e.target.value)} disabled={locked}>
      <option value="">Select an issue</option>
      {outside&&<option value={outside.id}>{issueLabel(outside)} (currently open)</option>}
      {matching.map(row=><option key={row.id} value={row.id}>{issueLabel(row)}</option>)}
    </select></label>
    {pendingFollow&&<section aria-label="Unconfirmed internal follow-up round" style={card}><p>Check the exact original individual date revisions without another write.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>submitFollowRound(pendingFollow,true)}>Check saved internal follow-up round</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setPendingFollow(null);setFollowSelection([]);setDetails(null);refresh();}}>Discard local recovery and reopen current issue queue</button></section>}
    {!pendingFollow&&followSelection.length>0&&<form aria-label="Separate internal follow-up date revisions" style={card} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);if(followSelection.length<2||data.get('allConfirmed')!=='on'||followSelection.some(r=>data.get('confirmed-'+r.id)!=='on'||!list.some(x=>x.id===r.id&&x.revision===r.revision&&x.unitId===r.unitId&&x.dueOn===r.dueOn)))return;
      submitFollowRound({entries:followSelection.map(r=>({issueId:r.id,unitId:r.unitId!,revision:r.revision,digest:r.digest!,oldDueOn:r.dueOn,newDueOn:String(data.get('date-'+r.id)),reason:String(data.get('reason-'+r.id)??'').trim(),internalOnlyConfirmed:true}))});}}>
      <h3>Revise separate internal follow-up dates ({followSelection.length})</h3><p>Each current issue keeps its evidence and independent reviewer. Follow-up dates are internal scheduling only, not a legal deadline or resident notification.</p>
      {followSelection.map(r=><fieldset key={r.id+':'+r.revision} style={{...field,margin:0,padding:8,border:'1px solid #64748b',overflowWrap:'anywhere'}}><legend>{r.title}</legend><small>Current {r.dueOn} | version {r.revision} | {choices?.units.find(u=>u.id===r.unitId)?.name??r.unitId}</small>
      <label style={field}>New internal follow-up date<input name={'date-'+r.id} type="date" required disabled={locked}/></label>
      <label style={field}>Separate internal scheduling reason<textarea name={'reason-'+r.id} required minLength={8} maxLength={500} disabled={locked} rows={2} style={{width:'100%',boxSizing:'border-box'}}/></label>
      <label><input type="checkbox" name={'confirmed-'+r.id} required disabled={locked}/> I reviewed this exact current issue and revised internal date.</label>
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setFollowSelection(old=>old.filter(x=>x.id!==r.id))}>Remove issue from follow-up round</button></fieldset>)}
      <label><input name="allConfirmed" type="checkbox" required disabled={locked}/> Confirm each separate date revision.</label><button style={buttonStyles.primary} disabled={locked||followSelection.length<2}>Record separate internal follow-up revisions</button></form>}
    {pendingReviews&&<section aria-label="Unconfirmed independent review round" style={card}><p>Check the original separate reviewed outcomes without issuing another decision.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>submitReviewRound(pendingReviews,true)}>Check saved independent review round</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>submitReviewRound(pendingReviews)}>Retry exact independent review round</button></section>}
    {!pendingReviews&&reviewSelection.length>0&&<form aria-label="Separate independent internal issue reviews" style={card} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);if(reviewSelection.length<2||data.get('allReviewed')!=='on'||reviewSelection.some(r=>data.get('reviewed-'+r.id)!=='on'))return;
      submitReviewRound({eachIndependentlyReviewed:true,entries:reviewSelection.map(r=>({issueId:r.id,unitId:r.unitId!,revision:r.revision,digest:r.digest!,outcome:String(data.get('outcome-'+r.id)) as ReviewEntry['outcome'],reason:String(data.get('reason-'+r.id)??'').trim()}))});}}>
      <h3>Finish separate independent reviews ({reviewSelection.length})</h3><p>Review all recorded evidence for each current assigned issue. Appeal records must be handled individually. These are internal findings, not legal determinations.</p>
      {reviewSelection.map(r=><fieldset key={r.id} style={{...field,gridTemplateColumns:'minmax(0,1fr)',margin:0,padding:8,border:'1px solid #64748b',overflowWrap:'anywhere'}}><legend>{r.title}</legend><p style={wrap}>{r.summary}</p><small>Exact version {r.revision}; {choices?.units.find(u=>u.id===r.unitId)?.name??r.unitId}</small>
        <ul style={{paddingInlineStart:20}}>{r.evidence?.map(e=><li key={e.id} style={wrap}>{labels[e.kind]} / {e.sourceRef}: {e.notes}</li>)}</ul>
        <label style={field}>Separate internal outcome<select name={'outcome-'+r.id} required defaultValue="" disabled={locked}><option value="">Choose reviewed outcome</option>{r.evidence?.some(e=>e.kind==='cure_check')&&<option value="cure_recorded">Cure documented internally</option>}<option value="insufficient_evidence">Insufficient evidence</option></select></label>
        <label style={field}>Separate review reason<textarea name={'reason-'+r.id} minLength={5} maxLength={600} required disabled={locked} style={{maxWidth:'100%',boxSizing:'border-box',minWidth:0}}/></label>
        <label><input name={'reviewed-'+r.id} type="checkbox" required disabled={locked}/> I independently reviewed all evidence for this exact issue.</label>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setReviewSelection(prev=>prev.filter(i=>i.id!==r.id))}>Remove issue from review round</button>
      </fieldset>)}
      <label><input name="allReviewed" type="checkbox" required disabled={locked}/> Each separate internal review is verified.</label><button style={buttonStyles.primary} disabled={locked||reviewSelection.length<2}>Record separate independent reviews</button>
    </form>}
    {pendingRound&&<section aria-label="Unconfirmed field observation round" style={card}><p>Check the original field observations without adding evidence again.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>submitRound(pendingRound,true)}>Check saved field observation round</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>submitRound(pendingRound)}>Retry exact field observation round</button></section>}
    {!pendingRound&&fieldSelection.length>0&&<form aria-label="Separate assigned field observations" style={card} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);if(fieldSelection.length<2||data.get('allObserved')!=='on'||fieldSelection.some(r=>data.get('verified-'+r.id)!=='on'))return;
      submitRound({eachObservedConfirmed:true,entries:fieldSelection.map(r=>({issueId:r.id,unitId:r.unitId!,revision:r.revision,digest:r.digest!,evidenceId:crypto.randomUUID(),kind:String(data.get('kind-'+r.id)) as FieldEntry['kind'],sourceRef:String(data.get('ref-'+r.id)??'').trim(),notes:String(data.get('notes-'+r.id)??'').trim()}))});}}>
      <h3>Record your actual field round ({fieldSelection.length})</h3><p>Each observation belongs to its own assigned current issue and independent reviewer. A cure check is not an outcome.</p>
      {fieldSelection.map(r=><fieldset key={r.id} style={{...field,gridTemplateColumns:'minmax(0,1fr)',margin:0,padding:8,border:'1px solid #64748b',overflowWrap:'anywhere'}}><legend>{r.title}</legend><p style={wrap}>{r.summary}</p><small>Exact version {r.revision}; {choices?.units.find(u=>u.id===r.unitId)?.name??r.unitId}</small>
        <label style={field}>Observed evidence type<select name={'kind-'+r.id} disabled={locked}><option value="observation">Observation</option><option value="cure_check">Cure check</option></select></label>
        <label style={field}>Separate physical evidence reference<input name={'ref-'+r.id} minLength={4} maxLength={100} required disabled={locked} style={{maxWidth:'100%',boxSizing:'border-box',minWidth:0}}/></label>
        <label style={field}>Separate observed findings<textarea name={'notes-'+r.id} minLength={5} maxLength={600} required disabled={locked} style={{maxWidth:'100%',boxSizing:'border-box',minWidth:0}}/></label>
        <label><input name={'verified-'+r.id} type="checkbox" required disabled={locked}/> I personally observed this exact issue and reference.</label>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setFieldSelection(prev=>prev.filter(i=>i.id!==r.id))}>Remove issue from field round</button>
      </fieldset>)}
      <label><input name="allObserved" type="checkbox" required disabled={locked}/> Each separate observation is confirmed.</label><button style={buttonStyles.primary} disabled={locked||fieldSelection.length<2}>Record separate field observations</button>
    </form>}
    {creating&&<form style={card} onSubmit={open}>
      <label style={field}>Exact property unit<select required value={unitId} disabled={locked} style={{width:'100%',minWidth:0}}
        onChange={e=>{setUnitId(e.target.value);setPin(null);}}>
        <option value="">Select a unit</option>{choices?.units.map(choice=><option key={choice.id} value={choice.id}>{choice.name}</option>)}
      </select></label>
      <label style={field}>Issue title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>
      <label style={field}>Internal observation<textarea name="summary" required minLength={10} maxLength={1500} rows={4} disabled={locked}/></label>
      <label style={field}>Internal follow-up date<input name="due" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}/></label>
      <label><input type="checkbox" checked={represent} disabled={locked} onChange={e=>{setRepresent(e.target.checked);setPin(null);}}/> Attach a verified primary designation</label>
      {represent&&<>
        <label style={field}>Designation effective as of<input type="date" required min="2000-01-01" max="2099-12-31"
          value={asOf} disabled={locked} onChange={e=>{setAsOf(e.target.value);setPin(null);}}/></label>
        <button type="button" style={buttonStyles.secondary} disabled={locked||!unitId||!asOf} onClick={loadPin}>Look up the designation receipt</button>
        {pin?.receiptId&&<><p style={wrap}>Recorded designation: {pin.receiptId}</p>
          <label key={pin.receiptId}><input name="represented" type="checkbox" required disabled={locked}/> I verified the recorded designation and date. This does not represent the owner’s consent.</label></>}
        {pin&&!pin.receiptId&&<p>No designation is recorded for that date. Continue without one or choose a different date.</p>}
      </>}
      <button disabled={locked||(represent&&!pin?.receiptId)} style={buttonStyles.primary}>Save internal issue</button>
    </form>}
    {current&&details&&<section style={card} aria-label="Selected issue timeline">
      <h3 style={wrap}>{current.title}</h3>
      <PropertyGovernanceReview tenantId={tenantId} kind="hearing" sourceId={current.id} sourceVersion={current.revision}/>
      <p>{labels[current.status]} · Version {current.revision} · Follow up {current.dueOn}</p>
      {current.summary&&<p style={wrap}>{current.summary}</p>}
      {current.ownerReceiptId&&<p style={wrap}>Verified owner designation as of {current.representedOn}: {current.ownerReceiptId}</p>}
      {details.maintenance&&<p style={wrap}>Linked operational maintenance reference: {details.maintenance.workId} · Current work status: {details.maintenance.status}. This is not an independent issue disposition.</p>}
      {details.maintenanceCheckRecorded&&<p style={wrap}>Performed field check recorded against accepted work version {details.maintenanceCheckRecorded.workVersion}. Independent issue review remains separate.</p>}
      {details.maintenanceCheckBasis&&current.unitId&&current.digest&&<PropertyIssueMaintenanceCheck key={current.id+':'+current.revision} tenantId={tenantId}
        issue={{id:current.id,unitId:current.unitId,revision:current.revision,digest:current.digest}} basis={details.maintenanceCheckBasis} disabled={locked}
        onChanged={()=>choose(current.id,current)}/>}
      {details.canCreateMaintenance&&current.unitId&&current.digest&&<PropertyIssueMaintenance key={current.id+':'+current.revision} tenantId={tenantId}
        issue={{id:current.id,unitId:current.unitId,revision:current.revision,digest:current.digest}} disabled={locked}
        onSaved={()=>choose(current.id,current)}/>}
      {details.canCorrectInitialDraft&&<form style={field} aria-label="Correct initial internal issue draft" key={current.id+':initial:'+current.revision} onSubmit={correctInitialDraft}>
        <p>Correct the initial wording before routing or recording any observation. The original wording is retained privately; the location, designation and follow-up date are unchanged.</p>
        <label style={field}>Corrected issue title<input name="title" defaultValue={current.title} minLength={4} maxLength={120} required disabled={locked}/></label>
        <label style={field}>Corrected initial summary<textarea name="summary" defaultValue={current.summary} minLength={10} maxLength={1500} required rows={3} disabled={locked}/></label>
        <label style={field}>Draft correction reason<textarea name="reason" minLength={8} maxLength={500} required rows={2} disabled={locked}/></label>
        <label><input name="confirmed" type="checkbox" required disabled={locked}/> I verified this is a wording correction of the original internal issue only.</label>
        <button style={buttonStyles.secondary} disabled={locked}>Save initial draft correction</button>
      </form>}
      {details.recusals?.map(r=><p key={r.returnedRevision} style={wrap}>Prior reviewer recusal: {r.reason}</p>)}
      {details.investigatorReplacements?.map(r=><p key={r.revision} style={wrap}>Prior investigator replacement at revision {r.revision}: {r.reason}</p>)}
      {details.followUpHistory?.map(r=><p key={r.revision} style={wrap}>Prior internal follow-up revision {r.revision}: {r.oldDueOn} to {r.newDueOn}. {r.reason}</p>)}
      {details.canRescheduleFollowUp&&current.unitId&&current.digest&&<button type="button" style={buttonStyles.secondary} disabled={locked||(!followSelection.some(r=>r.id===current.id)&&followSelection.length>=8)} onClick={()=>setFollowSelection(old=>old.some(r=>r.id===current.id)?old.filter(r=>r.id!==current.id):[...old,current])}>{followSelection.some(r=>r.id===current.id)?'Remove exact issue from follow-up round':'Add exact issue to follow-up round'}</button>}
      {details.canRescheduleFollowUp&&<form style={field} key={current.id+':'+current.revision} aria-label="Revise internal follow-up date" onSubmit={rescheduleFollowUp}>
        <p>Change only the team's internal follow-up date. Original observation, independent reviewer, owner designation and any external or legal deadline stay unchanged.</p>
        <label style={field}>New internal follow-up date<input name="newDueOn" type="date" required defaultValue={current.dueOn} disabled={locked}/></label>
        <label style={field}>Internal scheduling reason<textarea name="reason" minLength={8} maxLength={500} required rows={3} disabled={locked}/></label>
        <label><input name="confirmed" type="checkbox" required disabled={locked}/> I confirm this is an internal scheduling change only.</label>
        <button style={buttonStyles.secondary} disabled={locked}>Save internal follow-up revision</button>
      </form>}
      {details.reviewerReplacements?.map(r=><p key={r.revision} style={wrap}>Unavailable reviewer replaced: {r.reason}</p>)}
      {details.canReplaceReviewer&&<form style={field} aria-label="Replace unavailable independent reviewer" onSubmit={replaceReviewer}><p>The existing reviewer is no longer eligible for this exact issue. Retain current investigator, evidence and due date, and assign a different independently eligible reviewer.</p>
        <label style={field}>Replacement independent reviewer<select name="reviewer" required defaultValue="" disabled={locked}><option value="">Choose eligible reviewer</option>{choices?.officers.filter(p=>p.id!==current.investigatorId&&p.id!==current.reviewerId&&!details.recusals?.some(r=>r.reviewerId===p.id)&&!details.reviewerReplacements?.some(r=>r.oldReviewerId===p.id)&&!details.investigatorReplacements?.some(r=>r.oldInvestigatorId===p.id)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label style={field}>Reason for replacement<textarea name="reason" required minLength={8} maxLength={500} rows={3} disabled={locked}/></label><label><input type="checkbox" name="confirmed" required disabled={locked}/> Confirm independently eligible replacement for the exact unavailable reviewer.</label><button style={buttonStyles.secondary} disabled={locked}>Assign replacement independent reviewer</button></form>}
      {details.canReplaceInvestigator&&<form style={field} aria-label="Replace existing investigator" onSubmit={replaceInvestigator}>
        <p>Current investigator: {choices?.officers.find(p=>p.id===current.investigatorId)?.name??'Previously assigned officer'}. The existing independent reviewer and all original proof remain unchanged.</p>
        <label style={field}>Replacement investigator<select name="investigator" required defaultValue="" disabled={locked}><option value="">Choose another eligible officer</option>{choices?.officers.filter(p=>p.id!==current.investigatorId&&p.id!==current.reviewerId&&!details.recusals?.some(r=>r.reviewerId===p.id)&&!details.investigatorReplacements?.some(r=>r.oldInvestigatorId===p.id)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label style={field}>Reason for investigator replacement<textarea name="reason" minLength={8} maxLength={500} required rows={3} disabled={locked}/></label>
        <label><input type="checkbox" name="confirmed" required disabled={locked}/> Replace this exact investigator without changing the evidence or independent reviewer.</label><button style={buttonStyles.secondary} disabled={locked}>Assign replacement investigator</button>
      </form>}
      {details.canRoute&&<form style={field} onSubmit={e=>command(e,'route')}>
        {current.investigatorId?<p>Existing investigator retained: {choices?.officers.find(p=>p.id===current.investigatorId)?.name??'Previously assigned officer'}</p>:
          <label style={field}>Investigator<select name="investigator" defaultValue="" required disabled={locked}>
          <option value="">Choose an officer</option>{choices?.officers.filter(p=>!details.recusals?.some(r=>r.reviewerId===p.id)&&!details.investigatorReplacements?.some(r=>r.oldInvestigatorId===p.id)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        <label style={field}>Independent reviewer<select name="reviewer" defaultValue="" required disabled={locked}>
          <option value="">Choose a different officer</option>{choices?.officers.filter(p=>p.id!==current.investigatorId&&!details.recusals?.some(r=>r.reviewerId===p.id)&&!details.investigatorReplacements?.some(r=>r.oldInvestigatorId===p.id)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <button style={buttonStyles.secondary} disabled={locked}>{current.investigatorId?'Assign replacement reviewer':'Assign both officers'}</button>
      </form>}
      {details.canRecuse&&<form style={field} onSubmit={recuse} aria-label="Reviewer recusal">
        <label style={field}>Internal recusal reason<textarea name="recusalReason" required minLength={8} maxLength={500} rows={3} disabled={locked}/></label>
        <label><input type="checkbox" name="confirmRecusal" required disabled={locked}/> I relinquish this exact reviewer assignment without deciding the issue.</label>
        <button style={buttonStyles.secondary} disabled={locked}>Recuse from this review</button>
      </form>}
      {details.canFieldRound&&current.unitId&&current.digest&&<button type="button" style={buttonStyles.secondary} disabled={locked||(!fieldSelection.some(r=>r.id===current.id)&&fieldSelection.length>=8)} onClick={()=>setFieldSelection(prev=>prev.some(r=>r.id===current.id)?prev.filter(r=>r.id!==current.id):[...prev,current])}>{fieldSelection.some(r=>r.id===current.id)?'Remove exact issue from field round':'Add exact issue to field round'}</button>}
      {!!current.evidence?.length&&<ol style={{paddingInlineStart:20}}>{current.evidence.map(entry=><li key={entry.id} style={wrap}>
        <strong>{labels[entry.kind]}</strong> · {entry.sourceRef}<p>{entry.notes}</p>
      </li>)}</ol>}
      {details.canAdd&&current.unitId&&<form key={current.revision} style={field} onSubmit={e=>command(e,'evidence')}>
        <label style={field}>Evidence type<select name="kind" defaultValue="observation" disabled={locked}>
          <option value="observation">Observation</option><option value="cure_check">Cure check</option><option value="appeal_record">Recorded appeal reference</option>
        </select></label>
        <label style={field}>Evidence reference<input name="ref" required minLength={4} maxLength={100} disabled={locked}/></label>
        <label style={field}>Evidence notes<textarea name="notes" rows={3} required minLength={5} maxLength={600} disabled={locked}/></label>
        <small>Use an internal reference, not a URL or upload. Entries cannot be overwritten.</small>
        <button style={buttonStyles.secondary} disabled={locked}>Record evidence reference</button>
      </form>}
      {details.canResolve&&!details.linkedMaintenanceReview&&current.unitId&&current.digest&&current.evidence?.length&&!current.evidence.some(e=>e.kind==='appeal_record')&&<button type="button" style={buttonStyles.secondary} disabled={locked||(!reviewSelection.some(r=>r.id===current.id)&&reviewSelection.length>=8)} onClick={()=>setReviewSelection(prev=>prev.some(r=>r.id===current.id)?prev.filter(r=>r.id!==current.id):[...prev,current])}>{reviewSelection.some(r=>r.id===current.id)?'Remove exact issue from review round':'Add exact issue to independent review round'}</button>}
      {details.canResolve&&<form style={field} onSubmit={e=>command(e,'resolve')}>
        {details.linkedMaintenanceReview&&<LinkedMaintenanceReview basis={details.linkedMaintenanceReview} disabled={locked}/>}
        <label style={field}>Internal resolution<select name="outcome" defaultValue="" required disabled={locked}>
          <option value="">Select a review finding</option>
          {(!details.linkedMaintenanceReview||'reviewDigest' in details.linkedMaintenanceReview)&&!!current.evidence?.some(entry=>entry.kind==='cure_check')&&<option value="cure_recorded">Cure documented internally</option>}
          <option value="insufficient_evidence">Insufficient evidence</option>
        </select></label>
        <label style={field}>Resolution reason<textarea name="reason" rows={4} required minLength={5} maxLength={600} disabled={locked}/></label>
        <p style={wrap}>Exact evidence digest: {current.digest}</p>
        <label><input type="checkbox" name="internal" required disabled={locked}/> I independently reviewed this evidence. This does not authorize enforcement.</label>
        <button style={buttonStyles.primary} disabled={locked}>Record internal resolution</button>
      </form>}
      {details.canResolve&&current.evidence?.some(e=>e.kind==='appeal_record')&&<form style={field} onSubmit={disposeAppeal}
        aria-label="Independent internal appeal disposition">
        <h4>Disposition of recorded appeal evidence</h4>
        {details.linkedMaintenanceReview&&<LinkedMaintenanceReview basis={details.linkedMaintenanceReview} disabled={locked}/>}
        <p>Choose the exact recorded appeal; review all issue evidence before recording the existing internal cure or insufficient-evidence outcome. This is not a legal hearing ruling or authorization to enforce.</p>
        <label style={field}>Recorded appeal evidence<select name="appeal" required defaultValue="" disabled={locked}>
          <option value="">Choose the existing appeal record</option>{current.evidence.filter(e=>e.kind==='appeal_record').map(e=><option key={e.id} value={e.id}>{e.sourceRef} · Entry {e.order}</option>)}</select></label>
        <label style={field}>Internal appeal disposition<select name="outcome" required defaultValue="" disabled={locked}>
          <option value="">Select an internal outcome</option>
          {(!details.linkedMaintenanceReview||'reviewDigest' in details.linkedMaintenanceReview)&&current.evidence.some(e=>e.kind==='cure_check')&&<option value="cure_recorded">Cure documented internally</option>}
          <option value="insufficient_evidence">Insufficient evidence</option>
        </select></label>
        <label style={field}>Independent disposition reason<textarea name="reason" rows={3} minLength={5} maxLength={600} required disabled={locked}/></label>
        <label><input type="checkbox" name="confirm" required disabled={locked}/> I independently reviewed the exact appeal and all current evidence. Internal only; no enforcement.</label>
        <button style={buttonStyles.primary} disabled={locked}>Record internal appeal disposition</button>
      </form>}
      {details.appealDisposition&&<p style={wrap}>Recorded appeal disposition: {current.evidence?.find(e=>e.id===details.appealDisposition?.appealEvidenceId)?.sourceRef??'Retained appeal reference'} · {details.appealDisposition.outcome==='cure_recorded'?'Cure documented internally':'Insufficient evidence'} · Exact receipt {details.appealDisposition.resolutionHash}</p>}
      {current.resolutionHash&&<p style={wrap}>Resolution receipt: {current.resolutionHash} · {current.resolutionReason}</p>}
      {details.reinspection?.canOpen&&current.unitId&&current.digest&&current.resolutionHash&&
        <ReinspectionForm key={current.id+':'+current.resolutionHash} earliestDue={details.reinspection.earliestDue} officers={choices?.officers??[]} disabled={locked}
          onSubmit={({dueOn,plan,routing})=>{if(!pending.current&&current.unitId)save({id:current.id,path:ref(current.id)+'/reinspection',
            kind:'reinspection',expectedUnitId:current.unitId,reinspectionRouting:routing,body:{revision:current.revision,digest:current.digest,
              resolutionHash:current.resolutionHash,dueOn,plan,...(routing?{routing}:{}),confirmed:true}});}}/>}
      {successor&&<div>
        <p>Linked internal reinspection due {successor.dueOn} UTC.</p>
        <button type="button" style={buttonStyles.secondary} disabled={locked}
          onClick={()=>choose(successor.id,{unitId:current.unitId})}>Open the linked internal reinspection</button>
      </div>}
      {predecessor&&<div>
        <p>The prior insufficient-evidence decision stays in its original record.</p>
        <button type="button" style={buttonStyles.secondary} disabled={locked}
          onClick={()=>choose(predecessor.id,{unitId:current.unitId})}>Open the prior insufficient-evidence review</button>
      </div>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(current.id,current)}>Reload selected issue</button>
    </section>}
  </section>;
}

function ReinspectionForm({earliestDue,disabled,onSubmit,officers}:{earliestDue:string;disabled:boolean;officers:Choice[];
  onSubmit:(values:{dueOn:string;plan:string;routing?:{investigatorId:string;reviewerId:string}})=>void}){
  const [confirmed,setConfirmed]=useState(false),[routeNow,setRouteNow]=useState(false);
  return <form aria-label="Start linked internal reinspection" style={field} onSubmit={event=>{
    event.preventDefault();if(!confirmed||disabled)return;
    const fields=new FormData(event.currentTarget);
    const dueOn=String(fields.get('dueOn')??''),plan=String(fields.get('plan')??'').trim();
    if(!dueOn||plan.length<10)return;
    const investigatorId=String(fields.get('investigator')??''),reviewerId=String(fields.get('reviewer')??'');
    if(routeNow&&(!investigatorId||!reviewerId||investigatorId===reviewerId))return;
    onSubmit({dueOn,plan,...(routeNow?{routing:{investigatorId,reviewerId}}:{})});
  }}>
    <h4 style={{margin:0}}>Start a new check after insufficient evidence</h4>
    <p style={{margin:0}}>The original decision stays unchanged. This new check carries no designation, evidence or staff assignments forward. You can explicitly assign eligible officers now or later.</p>
    <label style={field}>New internal check due date<input name="dueOn" type="date" min={earliestDue} max="2099-12-31" required disabled={disabled}/></label>
    <label style={field}>New reinspection plan<textarea name="plan" rows={3} minLength={10} maxLength={1500} required disabled={disabled}/></label>
    <label><input type="checkbox" checked={routeNow} onChange={e=>setRouteNow(e.target.checked)} disabled={disabled}/> Assign fresh independent officers now</label>
    {routeNow&&<><label style={field}>New investigator<select name="investigator" required disabled={disabled}><option value="">Choose investigator</option>{officers.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label style={field}>New independent reviewer<select name="reviewer" required disabled={disabled}><option value="">Choose reviewer</option>{officers.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label></>}
    <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} required disabled={disabled}/>
      {' '}I am opening a new check, not recording a cure.</label>
    <button type="submit" style={buttonStyles.primary} disabled={disabled||!confirmed}>Open exact internal reinspection</button>
  </form>;
}
