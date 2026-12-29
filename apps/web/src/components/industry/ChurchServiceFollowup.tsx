'use client';
import Link from 'next/link';
import ChurchFollowupBatch from './ChurchFollowupBatch';
import {useAuth} from '@/components/AuthProvider';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import {matchesChurchStaffingVerification,type ChurchStaffingVerificationBasis} from './church-staffing-verification-receipt';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';
type W=ReturnType<typeof useIndustryRecords>;
const base='/api/modules/church-ops/industry-operations/service-followups';
type Cue={id:string;status:string;time:string;version:number};
type Archive={id:string;title:string;serviceVersion:number;date:string;time:string;closedAt:string;cueArchiveTruncated:boolean;cues:Cue[]};
type ReturnReason='required-step-unverified'|'wrong-source-reviewed'|'operational-clarification-needed';
const returnReasons:Record<ReturnReason,string>={
  'required-step-unverified':'Required step still needs verification',
  'wrong-source-reviewed':'Wrong source reviewed',
  'operational-clarification-needed':'Operational clarification needed',
};
const dueReasons={
  'resource-unavailable':'Required resource unavailable','service-priority-changed':'Service priority changed',
  'agreed-work-window':'Agreed revised work window','incorrect-recorded-date':'Incorrect recorded date',
} as const;
type DueReason=keyof typeof dueReasons;
type DueRevision={receiptId:string;previousDue:string;reason:DueReason};
const transferReasons={'owner-unavailable':'Owner unavailable','owner-left-organization':'Owner left the organization','coverage-handoff':'Staff coverage handoff'} as const;
type OwnerTransfer={receiptId:string;previousStage:string;reason:keyof typeof transferReasons};
type Task={id:string;title:string;status:string;version:number;team:string;due:string;task:string;acknowledgedAt:string|null;completedAt:string|null;dueRevision?:DueRevision;ownerTransfer?:OwnerTransfer;verifiedReceiptId?:string;returned?:{receiptId:string;reason:ReturnReason;priorCompletedAt:string}};
async function api<T>(tenant:string,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const response=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before continuing.');
  const result=await response.json();
  if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
function RunSheet({archive}:{archive:Archive}) {
  return <section aria-label="Original run-sheet archive">
    <h4>{archive.title} · archived cue index</h4>
    <p>{archive.date} at {archive.time} · Service v{archive.serviceVersion} · Archive {archive.id}</p>
    <p>Recorded at service closure. This copy excludes notes, instructions, volunteer identities and attachments.</p>
    {archive.cueArchiveTruncated&&<p>The archive contains the first 1,000 timed cues; this run sheet exceeded the display limit.</p>}
    {archive.cues.length?<ol>{archive.cues.map(cue=><li key={cue.id}>Cue at {cue.time} · {cue.status} · v{cue.version}</li>)}</ol>:<p>No timed cues were recorded.</p>}
  </section>;
}
export function ChurchServiceFollowupCoordinator({tenantId,service,records,disabled,create,run,onChanged}:{
  tenantId:string;service:IndustryRecord;records:IndustryRecord[];disabled:boolean;create:W['create'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;onChanged?:()=>void;
}) {
  const [archive,setArchive]=useState<Archive|null>(null),[working,setWorking]=useState(false);
  const {user,captureIdentity}=useAuth(),[ownerEmail,setOwnerEmail]=useState(''),[verifiedOwner,setVerifiedOwner]=useState<{id:string;name:string;email:string;archiveId:string}|null>(null),[ownerError,setOwnerError]=useState('');
  const exactOwner=verifiedOwner&&verifiedOwner.email===ownerEmail.trim().toLowerCase()&&verifiedOwner.archiveId===archive?.id?verifiedOwner:null;
  const ownerScope=JSON.stringify([tenantId,service.id,archive?.id,user?.id,ownerEmail.trim().toLowerCase()]);
  const ownerScopeRef=useRef(ownerScope);ownerScopeRef.current=ownerScope;
  useEffect(()=>{const wipe=()=>{setVerifiedOwner(null);setOwnerEmail('');setOwnerError('');};const hide=()=>{if(document.visibilityState!=='visible')wipe();};
    wipe();window.addEventListener('storage',wipe);window.addEventListener('offline',wipe);document.addEventListener('visibilitychange',hide);
    return()=>{window.removeEventListener('storage',wipe);window.removeEventListener('offline',wipe);document.removeEventListener('visibilitychange',hide);};
  },[tenantId,service.id,archive?.id,user?.id]);
  async function verifyOwner(){
    if(disabled||busy.current||!user||!archive||!ownerEmail.trim()||getActiveTenantId()!==tenantId||!navigator.onLine)return;
    const email=ownerEmail.trim().toLowerCase(),identity=captureIdentity(user),scope=ownerScopeRef.current;
    setVerifiedOwner(null);setOwnerError('');busy.current=true;setWorking(true);
    try{
      const v=await api<{tenantId:string;serviceId:string;archiveId:string;id:string;name:string}>(tenantId,'/manager/'+service.id+'/owner-lookup',{email});
      if(!identity()||scope!==ownerScopeRef.current||document.visibilityState!=='visible')return;
      if(v.tenantId!==tenantId||v.serviceId!==service.id||v.archiveId!==archive.id||!v.id||!v.name)throw Error('Exact owner lookup did not match this archived service.');
      setVerifiedOwner({id:v.id,name:v.name,email,archiveId:v.archiveId});
    }catch(e){if(identity()&&scope===ownerScopeRef.current)setOwnerError(e instanceof Error?e.message:'No current owner could be verified.');}
    finally{busy.current=false;setWorking(false);}
  }

  const [returnReview,setReturnReview]=useState<{row:IndustryRecord;requestId:string}|null>(null);
  const [returnRecord,setReturnRecord]=useState<{task:Task;returnReceiptId:string}|null>(null);
  const [verifyReview,setVerifyReview]=useState<{row:IndustryRecord;requestId:string}|null>(null);
  const [verified,setVerified]=useState<Record<string,{id:string;tenantId:string;basis:ChurchStaffingVerificationBasis}>>({});
  const [operationalReview,setOperationalReview]=useState<{row:IndustryRecord;decision:'verify'|'return';requestId:string}|null>(null);
  const [operationalAttempt,setOperationalAttempt]=useState<Record<string,unknown>|null>(null);
  const [operationalResult,setOperationalResult]=useState<{taskId:string;decision:string;id:string;completionVersion:number}|null>(null);
  const busy=useRef(false);
  const rows=records.filter(row=>row.kind==='church_service_followup'&&row.data.serviceId===service.id);
  async function inspect(){
    if(busy.current||disabled)return;
    busy.current=true;setWorking(true);
    try{await run(async()=>setArchive((await api<{archive:Archive}>(tenantId,'/manager/'+service.id+'/archive')).archive));}
    finally{busy.current=false;setWorking(false);}
  }
  function assign(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!archive||disabled||working||!exactOwner||getActiveTenantId()!==tenantId)return;
    const form=event.currentTarget,data=new FormData(form);
    void run(()=>create({kind:'church_service_followup',status:'assigned',title:String(data.get('title')),data:{
      serviceId:service.id,team:String(data.get('team')),due:String(data.get('due')),task:String(data.get('task')),ownerUserId:exactOwner.id,
    }}),()=>{form.reset();setOwnerEmail('');setVerifiedOwner(null);});
  }
  function sendReturn(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(disabled||busy.current||!returnReview)return;
    const {row,requestId}=returnReview,fields=new FormData(event.currentTarget),reason=fields.get('reason');
    if(typeof reason!=='string'||!Object.hasOwn(returnReasons,reason)||!fields.has('confirmed'))return;
    busy.current=true;setWorking(true);
    void run(async()=>{
      const result=await api<{task:Task;returnReceiptId:string}>(tenantId,'/manager/task/'+row.id+'/return',{
        expectedVersion:row.version,expectedCompletedAt:row.data.completedAt,archiveId:row.data.staffingArchiveId,
        closeoutId:row.data.staffingCloseoutId,requestId,reason,confirmed:true,
      });
      if(result.task.id!==row.id||!result.returnReceiptId)throw new Error('Could not verify the exact returned task. Retry the same review.');
      setReturnRecord(result);setReturnReview(null);
    }).finally(()=>{busy.current=false;setWorking(false);});
  }
  function verifyCompletion(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(disabled||busy.current||!verifyReview)return;
    const {row,requestId}=verifyReview,fields=new FormData(event.currentTarget);
    if(fields.get('sourceReviewed')!=='on'||fields.get('outcomeVerified')!=='on')return;
    busy.current=true;setWorking(true);
    void run(async()=>{
      const input={expectedVersion:row.version,expectedCompletedAt:row.data.completedAt,archiveId:row.data.staffingArchiveId,
        closeoutId:row.data.staffingCloseoutId,requestId,sourceReviewed:true,outcomeVerified:true};
      const basis={taskId:row.id,...input};
      const {receipt}=await api<{receipt?:unknown}>(tenantId,'/manager/task/'+row.id+'/verify',input);
      if(!matchesChurchStaffingVerification(receipt,basis))
        throw new Error('The receipt did not match this task and original staffing source. Retry the same review to check the original request.');
      const id=receipt.id;
      setVerified(previous=>({...previous,[row.id]:{id,tenantId,basis}}));setVerifyReview(null);
    }).finally(()=>{busy.current=false;setWorking(false);});
  }
  async function recoverOperational(review:NonNullable<typeof operationalReview>,input:Record<string,unknown>){
    const row=review.row,path='/manager/task/'+row.id+'/operational-review';
    const {receipt}=await api<{receipt:{id:string;taskId:string;archiveId:string;requestId:string;ownerId:string;decision:string;completedAt:string;completionVersion:number;resultVersion:number;reason:string|null}}>(
      tenantId,path+'?requestId='+encodeURIComponent(review.requestId));
    if(!receipt?.id||receipt.taskId!==row.id||receipt.requestId!==review.requestId||receipt.archiveId!==input.archiveId||receipt.ownerId!==row.data.ownerUserId||
      receipt.decision!==review.decision||receipt.completedAt!==row.data.completedAt||receipt.completionVersion!==row.version||receipt.resultVersion!==row.version+1||
      receipt.reason!==(input.reason??null))throw Error('Exact operational review receipt could not be verified.');
    setOperationalResult(receipt);setOperationalReview(null);setOperationalAttempt(null);onChanged?.();
  }
  function sendOperational(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!operationalReview||!archive||disabled||busy.current||operationalAttempt)return;
    const review=operationalReview,row=review.row,fields=new FormData(event.currentTarget);
    if(fields.get('sourceReviewed')!=='on'||review.decision==='verify'&&fields.get('outcomeVerified')!=='on')return;
    const reason=String(fields.get('reason')??'');
    if(review.decision==='return'&&!Object.hasOwn(returnReasons,reason))return;
    const input={expectedVersion:row.version,expectedCompletedAt:row.data.completedAt,archiveId:archive.id,ownerId:row.data.ownerUserId,
      requestId:review.requestId,sourceReviewed:true,decision:review.decision,...(review.decision==='verify'?{outcomeVerified:true}:{reason})};
    setOperationalAttempt(input);busy.current=true;setWorking(true);
    void run(async()=>{try{await api(tenantId,'/manager/task/'+row.id+'/operational-review',input);}catch{/* one explicit write, recover by GET */}
      await recoverOperational(review,input);
    }).finally(()=>{busy.current=false;setWorking(false);});
  }
  if(service.status!=='completed')return null;
  return <details>
    <summary>Team handoff and after-action tasks</summary>
    <p>Assign a named team and one exact accountable member. This does not send a notification or grant broader workspace access.</p>
    <Link href="/church-followups">My assigned service follow-ups</Link>
    <p><button type="button" disabled={disabled||working} onClick={()=>void inspect()}>Load original archived run sheet</button></p>
    {archive&&<><RunSheet archive={archive}/><form aria-label="Assign after-action task" onSubmit={assign}>
      <label>Task title <input name="title" required maxLength={160}/></label>
      <label>Responsible team <input name="team" required maxLength={90}/></label>
      <label>Owner work email <input type="email" value={ownerEmail} maxLength={254} disabled={disabled||working} onChange={e=>{setOwnerEmail(e.target.value);setVerifiedOwner(null);setOwnerError('');}}/></label>
      <button type="button" disabled={disabled||working||!ownerEmail.trim()} onClick={()=>void verifyOwner()}>Verify current organization owner</button>
      {exactOwner&&<p role="status">Verified current owner: {exactOwner.name}</p>}
      {ownerError&&<p role="alert">{ownerError}</p>}
      <label>Due date <input name="due" type="date" required/></label>
      <label>Operational task only (no private or family details) <textarea name="task" required maxLength={450}/></label>
      <button type="submit" disabled={disabled||working||!exactOwner}>Assign handoff task</button>
    </form><ChurchFollowupBatch key={archive.id} tenantId={tenantId} serviceId={service.id} archiveId={archive.id} disabled={disabled||working} onSaved={()=>onChanged?.()}/></>}
    {returnRecord&&<p role="status">Returned to the same owner · Receipt {returnRecord.returnReceiptId}</p>}
    {operationalResult&&<p role="status">{operationalResult.decision==='verify'?'Operational completion independently verified.':'Operational completion returned to the same owner.'} Receipt {operationalResult.id}</p>}
    <ul aria-label="Assigned follow-ups">{rows.map(row=>{
      const isLocalReturn=returnRecord?.task.id===row.id&&returnRecord.task.version>=row.version;
      const hasReturn=isLocalReturn||!!row.data.staffingReturnReceiptId;
      const localProof=verified[row.id];
      const exactLocal=localProof?.tenantId===tenantId&&row.status==='completed'&&row.version===localProof.basis.expectedVersion&&
        row.data.completedAt===localProof.basis.expectedCompletedAt&&row.data.staffingArchiveId===localProof.basis.archiveId&&
        row.data.staffingCloseoutId===localProof.basis.closeoutId;
      const verification=row.data.staffingVerificationReceiptId||(exactLocal?localProof.id:null);
      return <li key={row.id}>{row.title} · {String(row.data.team)} · {isLocalReturn?returnRecord.task.status:row.status}
        {!isLocalReturn&&row.data.acknowledgedAt?' · Owner acknowledged':''}{!isLocalReturn&&row.data.completedAt?' · Owner completed':''}
        {hasReturn&&<p>Original completion retained in the private review receipt. The existing owner keeps this task.</p>}
        {!row.data.staffingCloseoutId&&row.data.operationalVerificationReceiptId&&<p>Operational completion independently verified. Receipt {String(row.data.operationalVerificationReceiptId)}</p>}
        {!row.data.staffingCloseoutId&&row.data.operationalReturnReceiptId&&<p>Prior operational completion retained; current owner must acknowledge and finish returned work.</p>}
        {archive&&row.status==='completed'&&!row.data.staffingCloseoutId&&!row.data.staffingArchiveId&&!!row.data.completedAt&&!row.data.operationalVerificationReceiptId&&
          !(operationalResult?.taskId===row.id&&operationalResult.completionVersion===row.version)&&<>
          <button type="button" disabled={disabled||working||!!returnReview||!!verifyReview||!!operationalReview} onClick={()=>setOperationalReview({row,decision:'verify',requestId:crypto.randomUUID()})}>Review operational completion of {row.title}</button>
          {!row.data.operationalReturnReceiptId&&<button type="button" disabled={disabled||working||!!returnReview||!!verifyReview||!!operationalReview}
            onClick={()=>setOperationalReview({row,decision:'return',requestId:crypto.randomUUID()})}>Review returning operational task {row.title}</button>}
        </>}
        {verification&&<p role="status">Independently verified · Receipt {String(verification)}</p>}
        {row.status==='completed'&&!!row.data.staffingCloseoutId&&!!row.data.staffingArchiveId&&!!row.data.completedAt&&!isLocalReturn&&!verification&&
          <button type="button" disabled={disabled||working||!!returnReview||!!verifyReview} onClick={()=>setVerifyReview({row,requestId:crypto.randomUUID()})}>
            Review final verification of {row.title}</button>}
        {row.status==='completed'&&!!row.data.staffingCloseoutId&&!!row.data.staffingArchiveId&&!!row.data.completedAt&&!hasReturn&&!verification&&
          <button type="button" disabled={disabled||working||!!returnReview||!!verifyReview} onClick={()=>setReturnReview({row,requestId:crypto.randomUUID()})}>
            Review return of {row.title}</button>}
      </li>;
    })}</ul>
    {operationalReview&&archive&&<form aria-label="Review exact operational task completion" onSubmit={sendOperational}>
      <p>{operationalReview.row.title} - completed task v{operationalReview.row.version}, archived run sheet {archive.id}. A different authorized manager must independently review the observed result.</p>
      {!operationalAttempt?<><label><input name="sourceReviewed" type="checkbox" required/> I reviewed the exact task and archived operational source.</label>
        {operationalReview.decision==='verify'?<label><input name="outcomeVerified" type="checkbox" required/> I independently verified the operational task was completed.</label>:
          <label>Return reason<select name="reason" required defaultValue=""><option value="">Choose reason</option>{Object.entries(returnReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}
        <button type="submit" disabled={disabled||working}>{operationalReview.decision==='verify'?'Verify operational completion':'Return operational task to same owner'}</button>
        <button type="button" disabled={working} onClick={()=>setOperationalReview(null)}>Cancel operational review</button>
      </>:<>
        <p>Check the original review receipt before performing another action.</p>
        <button type="button" disabled={disabled||working} onClick={()=>{busy.current=true;setWorking(true);void run(()=>recoverOperational(operationalReview,operationalAttempt)).finally(()=>{busy.current=false;setWorking(false);});}}>Check original operational review receipt</button>
        <button type="button" disabled={working} onClick={()=>{setOperationalReview(null);setOperationalAttempt(null);setArchive(null);onChanged?.();}}>Close uncertain review and refresh records</button>
      </>}
    </form>}
    {verifyReview&&<form aria-label="Verify exact staffing task completion" onSubmit={verifyCompletion}>
      <p>{verifyReview.row.title} · Completed task v{verifyReview.row.version}. This records independent verification without changing the owner’s original completion or the archived run sheet.</p>
      <label><input type="checkbox" name="sourceReviewed" required/> I checked this completion against its original staffing source.</label>
      <label><input type="checkbox" name="outcomeVerified" required/> I independently verified the stated operational task was completed.</label>
      <button type="submit" disabled={disabled||working}>Verify and close staffing follow-up</button>
      <button type="button" disabled={working} onClick={()=>setVerifyReview(null)}>Leave completion unverified</button>
    </form>}
    {returnReview&&<form aria-label="Return exact completed staffing follow-up" onSubmit={sendReturn}>
      <p>{returnReview.row.title} · Completed task v{returnReview.row.version}. The original receipt stays recorded. The same owner must acknowledge and complete again. No notice is sent.</p>
      <label>Reason for returning completion <select name="reason" required defaultValue=""><option value="">Choose a reason</option>
        {Object.entries(returnReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      <label><input type="checkbox" name="confirmed" required/> I reviewed this exact completion against its original source.</label>
      <button type="submit" disabled={disabled||working}>Return to original owner</button>
      <button type="button" disabled={working} onClick={()=>setReturnReview(null)}>Leave completion unchanged</button>
    </form>}
  </details>;
}
type QueueTask={
  id:string;version:number;title:string;team:string;task:string;status:'assigned'|'acknowledged';
  ownerUserId:string;ownerCurrentMember:boolean;assignedAt:string;acknowledgedAt:string|null;
  reassignment?:{archiveId:string;closeoutId:string}|null;operationalTransfer?:{archiveId:string}|null;lastReassignmentReceiptId?:string|null;lastDueRevision?:DueRevision;
  due:{state:'overdue'|'due-today'|'upcoming'|'clock-unverified'|'date-unverified';dueDate:string|null;localToday:string|null;timeZone:string|null};
  source:{serviceId:string;archiveId:string;title:string;serviceVersion:number;date:string;time:string;closedAt:string}|null;
};
const dueLabels:Record<QueueTask['due']['state'],string>={
  overdue:'Overdue','due-today':'Due today',upcoming:'Upcoming',
  'clock-unverified':'Campus clock not verified','date-unverified':'Due date not verified',
};
export function ChurchServiceFollowupQueue({tenantId,disabled}:{tenantId:string;disabled:boolean}){
  const [queue,setQueue]=useState<{tasks:QueueTask[];nextDueId:string|null}|null>(null);
  const [archive,setArchive]=useState<{taskId:string;record:Archive}|null>(null),[error,setError]=useState(''),[working,setWorking]=useState(false);
  const [lane,setLane]=useState<'all'|'overdue'|'due-today'|'upcoming'|'unverified'|'missing-owner'>('all');
  const [find,setFind]=useState('');
  const busy=useRef(false);
  async function load(action:()=>Promise<void>){
    if(busy.current||disabled)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify the manager handoff queue.');}
    finally{busy.current=false;setWorking(false);}
  }
  const [ownerReview,setOwnerReview]=useState<{taskId:string;version:number;requestId:string}|null>(null);
  const [ownerReceipt,setOwnerReceipt]=useState('');
  const [dueReview,setDueReview]=useState<{taskId:string;version:number;requestId:string}|null>(null);
  const [dueReceipt,setDueReceipt]=useState('');
  function reviseDate(event:FormEvent<HTMLFormElement>,row:QueueTask){
    event.preventDefault();const fields=new FormData(event.currentTarget);
    if(!dueReview||dueReview.taskId!==row.id||dueReview.version!==row.version||!row.source||!row.due.dueDate||
      fields.get('confirmed')!=='on')return;
    const input={expectedVersion:row.version,expectedOwnerId:row.ownerUserId,archiveId:row.source.archiveId,expectedDue:row.due.dueDate,
      newDue:String(fields.get('newDue')),requestId:dueReview.requestId,reason:String(fields.get('reason')),confirmed:true};
    void load(async()=>{
      const {receipt}=await api<{receipt:{id:string;taskId:string;requestId:string;archiveId:string;previousDue:string;newDue:string;reason:string;resultVersion:number}}>(
        tenantId,'/manager/task/'+row.id+'/revise-due',input);
      if(!receipt?.id||receipt.taskId!==row.id||receipt.requestId!==input.requestId||receipt.archiveId!==input.archiveId||
        receipt.previousDue!==input.expectedDue||receipt.newDue!==input.newDue||receipt.reason!==input.reason||receipt.resultVersion!==row.version+1)
        throw new Error('Deadline revision receipt did not match the review. Retry the exact request.');
      setDueReceipt(receipt.id);setDueReview(null);setQueue(null);setArchive(null);
      setQueue(await api(tenantId,'/manager/queue'));
    });
  }
  function reassign(event:FormEvent<HTMLFormElement>,row:QueueTask){
    event.preventDefault();const values=new FormData(event.currentTarget);
    const source=row.reassignment??row.operationalTransfer;
    if(!ownerReview||ownerReview.taskId!==row.id||ownerReview.version!==row.version||!source||values.get('verifiedAdult')!=='on')return;
    void load(async()=>{
      const input={expectedVersion:row.version,expectedOwnerId:row.ownerUserId,newOwnerId:String(values.get('newOwnerId')).trim(),
        ...source,requestId:ownerReview.requestId,verifiedAdult:true,confirmed:true,reason:String(values.get('reason'))};
      if(row.reassignment){
        const result=await api<{reassignmentReceiptId:string}>(tenantId,'/manager/task/'+row.id+'/reassign',input);
        if(!result.reassignmentReceiptId)throw Error('Could not confirm exact staffing transfer.');
        setOwnerReceipt(result.reassignmentReceiptId);
      }else{
        const {receipt}=await api<{receipt:{id:string;taskId:string;requestId:string;archiveId:string;oldOwnerId:string;newOwnerId:string;previousStage:string;resultVersion:number;reason:string}}>(
          tenantId,'/manager/task/'+row.id+'/reassign-operational',input);
        if(!receipt?.id||receipt.taskId!==row.id||receipt.requestId!==input.requestId||receipt.archiveId!==source.archiveId||
          receipt.oldOwnerId!==row.ownerUserId||receipt.newOwnerId!==input.newOwnerId||receipt.previousStage!==row.status||
          receipt.resultVersion!==row.version+1||receipt.reason!==input.reason)throw Error('Could not confirm exact operational transfer. Retry the same reviewed request.');
        setOwnerReceipt(receipt.id);
      }
      setOwnerReview(null);
      // A persisted reassignment makes the preceding owner and archive view stale.
      setQueue(null);setArchive(null);
      setQueue(await api(tenantId,'/manager/queue'));
    });
  }
  const next=queue?.tasks.find(row=>row.id===queue.nextDueId);
  const term=find.trim().toLowerCase();
  const shown=queue?.tasks.filter(row=>{
    const matchLane=lane==='all'||lane===row.due.state||
      (lane==='unverified'&&['clock-unverified','date-unverified'].includes(row.due.state))||
      (lane==='missing-owner'&&!row.ownerCurrentMember);
    return matchLane&&(!term||[row.title,row.team,row.source?.title??''].some(value=>value.toLowerCase().includes(term))||
      row.id.toLowerCase()===term||(/^[a-f0-9]{6,12}$/.test(term)&&row.id.toLowerCase().endsWith(term)));
  })??[];
  function clearFilters(){setLane('all');setFind('');setArchive(null);}
  return <details>
    <summary>Manager after-service handoff queue</summary>
    <p>Only recorded due dates are used. A task is overdue after its due date ends in the verified campus clock. No due time is assumed. Legacy services without a verified clock are listed separately.</p>
    <button type="button" disabled={disabled||working} onClick={()=>void load(async()=>{
      setQueue(null);setArchive(null);setOwnerReview(null);setDueReview(null);setQueue(await api(tenantId,'/manager/queue'));
    })}>Load manager handoff queue</button>
    {error&&<p role="alert">{error}</p>}
    {dueReceipt&&<p role="status">Deadline revised. Owner, acknowledgment and archive retained. Receipt {dueReceipt}.</p>}
    {ownerReceipt&&<p role="status">Owner changed. Original archive and due date retained. Receipt {ownerReceipt}.</p>}
    {queue&&<section aria-label="Open after-service handoffs">
      <h3>Open after-service handoffs</h3>
      {queue.tasks.length===0?<p>No pending or acknowledged handoffs.</p>:<>
        <p>{queue.tasks.filter(row=>row.due.state==='overdue').length} overdue · {queue.tasks.filter(row=>row.due.state==='due-today').length} due today</p>
        {next?<p>Next recorded campus due: <strong>{next.title}</strong> · {String(next.due.dueDate)} ({String(next.due.timeZone)})</p>
          :<p>No verified upcoming campus due date in this queue.</p>}
        <div style={{display:'flex',flexWrap:'wrap',gap:12}}>
          <label style={{display:'grid',gap:4,minWidth:0,maxWidth:'100%'}}>Show handoffs
            <select value={lane} disabled={working||!!ownerReview||!!dueReview} style={{minHeight:44,maxWidth:'100%'}}
              onChange={event=>{setLane(event.currentTarget.value as typeof lane);setArchive(null);}}>
              <option value="all">All open handoffs</option><option value="overdue">Verified overdue</option>
              <option value="due-today">Due today</option><option value="upcoming">Verified upcoming</option>
              <option value="unverified">Date or campus clock unverified</option><option value="missing-owner">Owner membership unverified</option>
            </select>
          </label>
          <label style={{display:'grid',gap:4,minWidth:0,maxWidth:'100%'}}>Find handoffs
            <input type="search" value={find} maxLength={120} placeholder="Title, team, service, or task reference"
              disabled={working||!!ownerReview||!!dueReview} style={{minHeight:44,minWidth:0,maxWidth:'100%'}}
              onChange={event=>{setFind(event.currentTarget.value);setArchive(null);}}/>
          </label>
        </div>
        {(lane!=='all'||term)&&<button type="button" disabled={working||!!ownerReview||!!dueReview} onClick={clearFilters}>Clear handoff filters</button>}
        <p role="status">{shown.length===0?'No handoffs match these filters.':`Showing ${shown.length} of ${queue.tasks.length} open handoffs.`}</p>
        {shown.map(row=><article key={row.id} aria-label={row.title} style={{paddingBlock:'0.7rem',borderBottom:'1px solid currentColor',overflowWrap:'anywhere'}}>
          <h4>{row.title}</h4>
          <p>Task reference {row.id}</p>
          <p>{dueLabels[row.due.state]} · {row.due.dueDate??'No verified recorded date'}{row.due.timeZone?' · '+row.due.timeZone:''}</p>
          <p>{row.team} · {row.status==='acknowledged'?'Owner acknowledged':'Awaiting owner acknowledgement'} · Task v{row.version}</p>
          <p>Exact owner account: {row.ownerUserId}{row.ownerCurrentMember?'':' · No current organization membership verified'}</p>
          <p>Assigned UTC: <time dateTime={row.assignedAt}>{row.assignedAt}</time>{row.acknowledgedAt&&<> · Acknowledged UTC: <time dateTime={row.acknowledgedAt}>{row.acknowledgedAt}</time></>}</p>
          <p>{row.task}</p>
          {row.lastDueRevision&&<p>Previous due date {row.lastDueRevision.previousDue} retained. {dueReasons[row.lastDueRevision.reason]} · Receipt {row.lastDueRevision.receiptId}.</p>}
          {row.source&&row.ownerCurrentMember&&row.due.dueDate&&row.due.localToday&&!(dueReview?.taskId===row.id&&dueReview.version===row.version)&&
            <button type="button" style={{minHeight:44}} disabled={disabled||working||!!ownerReview||!!dueReview}
              onClick={()=>setDueReview({taskId:row.id,version:row.version,requestId:crypto.randomUUID()})}>Review revised deadline for {row.title}</button>}
          {row.source&&row.due.localToday&&dueReview?.taskId===row.id&&dueReview.version===row.version&&
            <form aria-label="Review exact revised deadline" onSubmit={event=>reviseDate(event,row)} style={{display:'grid',gap:8}}>
              <p>Current deadline: {row.due.dueDate}. Campus clock: {row.due.timeZone}. This does not mark work complete or acknowledge a new deadline on behalf of the owner.</p>
              <label>New due date <input type="date" name="newDue" required min={row.due.localToday} defaultValue={row.due.state==='overdue'?row.due.localToday:row.due.dueDate??''}/></label>
              <label>Reason for deadline revision <select name="reason" required defaultValue=""><option value="">Choose reason</option>
                {Object.entries(dueReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}
              </select></label>
              <label><input name="confirmed" type="checkbox" required/> Confirm the reviewed deadline for this exact task. No notice is sent.</label>
              <button type="submit" disabled={disabled||working}>Save revised deadline</button>
              <button type="button" disabled={working} onClick={()=>setDueReview(null)}>Keep current deadline</button>
            </form>}
          {row.lastReassignmentReceiptId&&<p>Previous owner and acknowledgment retained in receipt {row.lastReassignmentReceiptId}.</p>}
          {(row.reassignment||row.operationalTransfer)&&row.source&&!(ownerReview?.taskId===row.id&&ownerReview.version===row.version)&&
            <button type="button" disabled={disabled||working||!!ownerReview||!!dueReview} onClick={()=>setOwnerReview({taskId:row.id,version:row.version,requestId:crypto.randomUUID()})}>
              {row.reassignment?'Review staffing follow-up owner change':'Review operational handoff owner change'}</button>}
          {(row.reassignment||row.operationalTransfer)&&row.source&&ownerReview?.taskId===row.id&&ownerReview.version===row.version&&
            <form aria-label="Review exact follow-up reassignment" onSubmit={event=>reassign(event,row)}>
              <p>Replace the current owner of task v{row.version}. The original workspace archive, prior acknowledgment and due date are kept.
                The new owner must acknowledge. No notice is sent.</p>
              <label>New verified owner account ID <input name="newOwnerId" required maxLength={36} autoComplete="off"/></label>
              <label>Reason for reassigning <select name="reason" required defaultValue="">
                <option value="">Choose a reason</option><option value="owner-unavailable">Owner unavailable</option>
                <option value="owner-left-organization">Owner left the organization</option><option value="coverage-handoff">Staff coverage handoff</option>
              </select></label>
              <label><input name="verifiedAdult" type="checkbox" required/> I verified the intended adult owner and exact account.</label>
              <button type="submit" disabled={disabled||working}>Confirm follow-up reassignment</button>
              <button type="button" disabled={working} onClick={()=>setOwnerReview(null)}>Keep current owner</button>
            </form>}
          {row.source?<><p>Archived source: {row.source.title} · {row.source.date} at {row.source.time} · source v{row.source.serviceVersion}</p>
            <button type="button" disabled={disabled||working||!!ownerReview||!!dueReview} aria-expanded={!disabled&&archive?.taskId===row.id}
              style={{minHeight:44}} onClick={()=>void load(async()=>{
                const source=row.source!;
                setArchive(null);
                const {archive:record}=await api<{archive:Archive|null}>(tenantId,'/manager/'+source.serviceId+'/archive');
                if(!record||record.id!==source.archiveId||record.title!==source.title||
                  record.serviceVersion!==source.serviceVersion||record.date!==source.date||
                  record.time!==source.time||record.closedAt!==source.closedAt||!Array.isArray(record.cues)){
                  throw new Error('Original archive no longer matches this handoff. Reopen it or reload the queue.');
                }
                setArchive({taskId:row.id,record});
              })}>Open original archive for {row.title}</button></>:<p>Original archive is unavailable for review.</p>}
          {!disabled&&archive?.taskId===row.id&&<>
            <RunSheet archive={archive.record}/>
            <button type="button" style={{minHeight:44}} onClick={event=>{
              const opener=event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
              setArchive(null);
              opener?.focus();
            }}>Close original archive</button>
          </>}
        </article>)}
      </>}
    </section>}
  </details>;
}

export default function ChurchServiceFollowupOwner(){
  const [tenant,setTenant]=useState(''),[rows,setRows]=useState<Task[]|null>(null),[archive,setArchive]=useState<Archive|null>(null);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [review,setReview]=useState<{row:Task;action:'acknowledge'|'complete'}|null>(null);
  const busy=useRef(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setRows(null);setArchive(null);setReview(null);setMessage('');setError('Organization changed. Load your tasks again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[]);
  async function run(action:()=>Promise<void>){
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify this action.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function fetchMine(){
    const active=getActiveTenantId();
    setRows(null);setArchive(null);
    if(!active)throw new Error('Sign in and select your organization first.');
    const result=await api<{tasks:Task[]}>(active,'');
    setTenant(active);setRows(result.tasks);
  }
  async function act(){
    if(!review)return;
    const {row,action}=review;
    const status=action==='acknowledge'?'acknowledged':'completed';
    const exact=(current:Task)=>current.id===row.id&&current.version===row.version+1&&current.status===status&&
      (current.returned?.receiptId??null)===(row.returned?.receiptId??null)&&
      (action==='acknowledge'?row.status==='assigned'&&!row.acknowledgedAt&&!!current.acknowledgedAt&&!current.completedAt:
        row.status==='acknowledged'&&!!row.acknowledgedAt&&current.acknowledgedAt===row.acknowledgedAt&&!row.completedAt&&!!current.completedAt);
    setMessage('');
    try{
      const {task}=await api<{task:Task}>(tenant,'/'+row.id+'/action',{action,expectedVersion:row.version});
      if(!exact(task))throw new Error('The exact action result could not be verified.');
      setRows(previous=>previous?.map(item=>item.id===row.id?task:item)??null);
      setMessage('Task '+status+'.');setReview(null);
    }catch{
      // An interrupted response does not establish failure or authorize a second write.
      setReview(null);setRows(null);
      try{
        const {tasks}=await api<{tasks:Task[]}>(tenant,'');
        if(!Array.isArray(tasks))throw new Error('Assigned tasks were not verified.');
        setRows(tasks);
        const matches=tasks.filter(task=>task.id===row.id);
        if(matches.length===1&&exact(matches[0])){
          setMessage('Current task is '+status+'. Verified from your assigned follow-ups.');
          return;
        }
      }catch{
        setArchive(null);
        throw new Error('Could not verify the current task. Load your follow-ups again before acting.');
      }
      setArchive(null);
      throw new Error('The action could not be confirmed. Review your current follow-ups before acting.');
    }
  }
  return <main style={{maxWidth:'42rem',padding:'1rem',margin:'auto'}}>
    <h1>My assigned service follow-ups</h1>
    <button type="button" disabled={working||!!review} onClick={()=>void run(fetchMine)}>Load my follow-ups</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {rows?.length===0&&<p>No tasks are assigned to this account.</p>}
    {rows?.map(row=><article key={row.id} aria-label={row.title}>
      <h2>{row.title}</h2><p>{row.team} · due {row.due} · {row.status}</p><p>{row.task}</p>
      {row.ownerTransfer&&<p>Transferred operational handoff. Prior owner stage: {row.ownerTransfer.previousStage}. {transferReasons[row.ownerTransfer.reason]} · Receipt {row.ownerTransfer.receiptId}. Acknowledge this assignment yourself.</p>}
      {row.dueRevision&&<p>Deadline changed from {row.dueRevision.previousDue}. {dueReasons[row.dueRevision.reason]} · Receipt {row.dueRevision.receiptId}.</p>}
      {row.verifiedReceiptId&&<p role="status">Independently verified · Receipt {row.verifiedReceiptId}</p>}
      {row.returned&&<section aria-label="Recorded return of previous completion">
        <p>{returnReasons[row.returned.reason]} · Return receipt {row.returned.receiptId}</p>
        <p>Prior completion kept: {row.returned.priorCompletedAt}. {row.status!=='completed'?'Acknowledge or finish the current task using the controls below.':'The returned task is complete.'}</p>
      </section>}
      <button type="button" disabled={working||!!review} onClick={()=>void run(async()=>{
        setArchive(null);setArchive((await api<{archive:Archive}>(tenant,'/'+row.id+'/archive')).archive);
      })}>Open original run-sheet archive</button>
      {row.status!=='completed'&&<button type="button" disabled={working||!!review} onClick={()=>setReview({
        row,action:row.status==='assigned'?'acknowledge':'complete',
      })}>{row.status==='assigned'?'Review acknowledgement':'Review completion'}</button>}
    </article>)}
    {archive&&<RunSheet archive={archive}/>}
    {review&&<section aria-label="Confirm owner task action">
      <p>{review.action==='acknowledge'?'Acknowledge that you own this task. This does not complete it.':'Record that you completed this task.'}</p>
      <button type="button" disabled={working} onClick={()=>void run(act)}>Confirm {review.action}</button>
      <button type="button" disabled={working} onClick={()=>setReview(null)}>Go back</button>
    </section>}
  </main>;
}
