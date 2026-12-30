'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Summary={caseId:string;caseVersion:number;access:'subject'|'assigned-care';openedAt:string;retentionUntil:string};
type Detail=Summary&{content:string};
type Recipient={rosterId:string;recipientId:string;caseVersion:number;displayName:string;availableUntil:string};
type Preview={caseVersion:number;assignmentId:string;assignmentVersion:number;expectedAssigneeId:string;recipientDisplayName:string;recipientAvailable:boolean;expiresAt:string;state:'not-shared'|'shared'|'revoked'};
type CareReview={caseId:string;caseVersion:number;access:'subject'|'assigned-care';openedAt:string;retentionUntil:string;checkedAt:string;
 state:'open'|'withdrawn'|'expired'|'purged'|'closed';consent:'inactive'|'not-selected'|'unconfirmed'|'revoked'|'expired'|'recipient-unavailable'|'shared'|'not-shared';
 consentUntil:string|null;storedEncryptedText:boolean;withdrawalReceipt:{caseId:string;caseVersion:number;requestId:string;withdrawnAt:string}|null;purgedAt:string|null};
type RetentionPolicy={retentionHours:number;rosterHours:number;expiredContentPurgeApproved:boolean;purgeWorkerConfigured:boolean;workerHealth?:{state:'not-scheduled'|'running'|'not-run'|'succeeded'|'unavailable';lastAttemptAt:string|null;lastCompletedAt:string|null;scope:'process-local-no-case-data'}};
type Roster={rosterId:string;version:number;state:string;validUntil:string|null;recipientId?:string;displayName?:string};
type Pending={path:string;body:Record<string,unknown>;kind:'open'|'select'|'grant'|'revoke'|'withdraw'|'volunteer';caseId?:string;recipient?:Recipient;preview?:Preview};
const endpoint='/api/modules/church-ops/industry-operations/private-care';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const clock=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const revision=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const summary=(v:unknown):v is Summary=>!!v&&typeof v==='object'&&uuid((v as Summary).caseId)&&revision((v as Summary).caseVersion)&&
 ['subject','assigned-care'].includes((v as Summary).access)&&clock((v as Summary).openedAt)&&clock((v as Summary).retentionUntil)&&Date.parse((v as Summary).retentionUntil)>Date.now();
const reviewRecord=(v:unknown):v is CareReview=>{
 if(!v||typeof v!=='object')return false;
 const r=v as CareReview;
 if(!uuid(r.caseId)||!revision(r.caseVersion)||!['subject','assigned-care'].includes(r.access)||!clock(r.openedAt)||!clock(r.retentionUntil)||!clock(r.checkedAt)||
    !['open','withdrawn','expired','purged','closed'].includes(r.state)||!['inactive','not-selected','unconfirmed','revoked','expired','recipient-unavailable','shared','not-shared'].includes(r.consent)||
    (r.consentUntil!==null&&!clock(r.consentUntil))||typeof r.storedEncryptedText!=='boolean'||(r.purgedAt!==null&&!clock(r.purgedAt)))return false;
 if(r.access==='assigned-care'&&(r.state!=='open'||r.consent!=='shared'||Date.parse(r.retentionUntil)<=Date.now()||r.withdrawalReceipt!==null||r.purgedAt!==null))return false;
 const w=r.withdrawalReceipt;
 if(r.state==='withdrawn')return r.access==='subject'&&!r.storedEncryptedText&&!!w&&w.caseId===r.caseId&&w.caseVersion===r.caseVersion&&uuid(w.requestId)&&clock(w.withdrawnAt);
 return w===null;
};
const retentionPolicy=(v:unknown):v is RetentionPolicy=>!!v&&typeof v==='object'&&Number.isInteger((v as RetentionPolicy).retentionHours)&&
 (v as RetentionPolicy).retentionHours>=24&&(v as RetentionPolicy).retentionHours<=168&&Number.isInteger((v as RetentionPolicy).rosterHours)&&
 (v as RetentionPolicy).rosterHours>=24&&(v as RetentionPolicy).rosterHours<=720&&typeof (v as RetentionPolicy).expiredContentPurgeApproved==='boolean'&&typeof (v as RetentionPolicy).purgeWorkerConfigured==='boolean';
const consentLabel=(c:CareReview['consent'])=>({'inactive':'not currently accessible','not-selected':'no recipient selected','unconfirmed':'cannot confirm consent','revoked':'revoked',
 'expired':'consent cutoff passed','recipient-unavailable':'recipient not currently eligible','shared':'shared with the exact recipient','not-shared':'selected but not shared'}[c]);
const stateLabel=(c:CareReview['state'])=>({open:'Current request',withdrawn:'Withdrawn',expired:'Access expired',purged:'Expired text removed',closed:'Closed / unavailable'}[c]);
const show=(v:string)=>new Date(v).toLocaleString();
const pageVisible=()=>document.visibilityState!=='hidden';

export default function ChurchPrivateCare({tenantId}:{tenantId:string}) {
 const actor=useRef<string|null>(null),generation=useRef(0),busy=useRef(false),abort=useRef<AbortController|null>(null);
 const [available,setAvailable]=useState<boolean|null>(null),[working,setWorking]=useState(false),[message,setMessage]=useState('');
 const [cases,setCases]=useState<Summary[]>([]),[retention,setRetention]=useState(0),[canReview,setCanReview]=useState(false);
 const [detail,setDetail]=useState<Detail|null>(null),[recipients,setRecipients]=useState<Recipient[]>([]),[preview,setPreview]=useState<Preview|null>(null);
 const [reviewList,setReviewList]=useState<CareReview[]|null>(null),[reviewDetail,setReviewDetail]=useState<CareReview|null>(null),[policy,setPolicy]=useState<RetentionPolicy|null>(null);
 const [self,setSelf]=useState<Roster|null>(null),[roster,setRoster]=useState<Roster[]>([]);
 const [content,setContent]=useState(''),[pending,setPending]=useState<Pending|null>(null),[confirm,setConfirm]=useState<'grant'|'revoke'|'withdraw'|null>(null);
 function clearCase(){setDetail(null);setPreview(null);setRecipients([]);setConfirm(null);}
 function clearReview(){setReviewList(null);setReviewDetail(null);setPolicy(null);}
 function invalidate(){
  generation.current++;abort.current?.abort();busy.current=false;setWorking(false);actor.current=null;
  clearCase();clearReview();setCases([]);setContent('');setPending(null);setRoster([]);setSelf(null);setAvailable(null);
 }
 useEffect(()=>{
  const hide=()=>{if(document.visibilityState==='hidden')invalidate();};
  const scope=()=>{if(getActiveTenantId()!==tenantId)invalidate();};
  document.addEventListener('visibilitychange',hide);window.addEventListener('storage',scope);
  return()=>{generation.current++;abort.current?.abort();document.removeEventListener('visibilitychange',hide);window.removeEventListener('storage',scope);};
 },[tenantId]);
 async function read(path:string,signal:AbortSignal,body?:Record<string,unknown>,options?:{missing?:boolean}){
  const started=generation.current;
  if(signal.aborted||getActiveTenantId()!==tenantId||!pageVisible())throw Error('scope');
  const response=await fetch(endpoint+path,{method:body?'POST':'GET',cache:'no-store',redirect:'error',credentials:'same-origin',signal,
   headers:{'X-Tenant-Id':tenantId,...(actor.current?{'X-Expected-Care-Actor':actor.current}:{}),...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(signal.aborted||generation.current!==started||getActiveTenantId()!==tenantId||!pageVisible())throw Error('scope');
  if(response.status===404&&options?.missing)return null;
  if(!response.ok)throw Error('unconfirmed');
  const value=await response.json();
  if(signal.aborted||generation.current!==started||getActiveTenantId()!==tenantId||!pageVisible())throw Error('scope');
  return value;
 }
 function run(op:(signal:AbortSignal)=>Promise<void>,failure='Could not confirm the result. Refresh or retry the exact original request.'){
  if(busy.current)return;busy.current=true;setWorking(true);setMessage('');
  const controller=new AbortController(),g=generation.current;abort.current=controller;
  void op(controller.signal).catch(()=>{if(g===generation.current&&!controller.signal.aborted){clearCase();clearReview();setMessage(failure);}})
  .finally(()=>{if(g===generation.current){busy.current=false;setWorking(false);}});
 }
 async function refresh(signal:AbortSignal){
  const result=await read('',signal,undefined,{missing:true});
  if(!result){actor.current=null;setAvailable(false);setCases([]);clearCase();clearReview();return;}
  if(!uuid(result.actorId)||actor.current&&actor.current!==result.actorId||!Array.isArray(result.cases)||!result.cases.every(summary)||
   !Number.isInteger(result.retentionHours)||result.retentionHours<24||result.retentionHours>168||typeof result.canManageRoster!=='boolean')throw Error('list');
  actor.current=result.actorId;setAvailable(true);setCases(result.cases);setRetention(result.retentionHours);setCanReview(result.canManageRoster);
  if(result.truncated===true)setMessage('Only the latest 100 requests are listed. Withdraw or review current records before opening more.');
 }
 async function loadReview(signal:AbortSignal){
  clearCase();clearReview();
  const result=await read('/review',signal);
  if(result?.actorId!==actor.current||!Array.isArray(result.records)||!result.records.every(reviewRecord)||
     (result.policy!==null&&(!canReview||!retentionPolicy(result.policy))))throw Error('review');
  setReviewList(result.records);setPolicy(result.policy);
  if(result.truncated===true)setMessage('Only the latest 100 scoped review records are listed.');
 }
 async function openReview(id:string,signal:AbortSignal){
  clearCase();setReviewDetail(null);
  const result=await read('/'+id+'/review',signal);
  if(result?.actorId!==actor.current||!reviewRecord(result.record)||result.record.caseId!==id)throw Error('review');
  setReviewDetail(result.record);
 }
 async function reviewRoster(signal:AbortSignal){
  clearReview();
  const result=await read('/roster',signal);
  if(!Array.isArray(result?.review))throw Error('roster');
  setSelf(result.self);setRoster(result.review);
 }
 async function open(id:string,signal:AbortSignal){
  clearCase();clearReview();
  const {detail:raw,actorId}=await read('/'+id,signal);
  const found=raw as Detail;
  if(actorId!==actor.current||!summary(found)||found.caseId!==id||typeof found.content!=='string'||found.content.length>2000)throw Error('detail');
  setDetail(found);
  if(found.access!=='subject')return;
  const consent=await read('/'+id+'/consent',signal,undefined,{missing:true});
  if(consent){
   const p=consent.preview;
   if(!p||p.caseVersion!==found.caseVersion||!uuid(p.assignmentId)||!revision(p.assignmentVersion)||!uuid(p.expectedAssigneeId)||
      !clock(p.expiresAt)||Date.parse(p.expiresAt)<=Date.now()||typeof p.recipientDisplayName!=='string'||typeof p.recipientAvailable!=='boolean'||!['not-shared','shared','revoked'].includes(p.state))throw Error('consent');
   setPreview(p);return;
  }
  const chosen=await read('/'+id+'/recipients',signal,undefined,{missing:true});
  if(chosen&&(!Array.isArray(chosen.recipients)||!chosen.recipients.every((r:Recipient)=>uuid(r.rosterId)&&uuid(r.recipientId)&&r.caseVersion===found.caseVersion&&
    typeof r.displayName==='string'&&r.displayName.length<=100&&clock(r.availableUntil)&&Date.parse(r.availableUntil)>Date.now())))throw Error('recipients');
  setRecipients(chosen?.recipients??[]);
 }
 function submit(command:Pending){
  if(!actor.current)return;
  run(async signal=>{
   clearReview();setPending(command);
   const {receipt}=await read(command.path,signal,command.body);
   if(receipt?.requestId!==command.body.requestId)throw Error('receipt');
   if(command.kind==='open'){
    if(!uuid(receipt.caseId)||!clock(receipt.retentionUntil))throw Error('intake');
    await refresh(signal);await open(receipt.caseId,signal);setContent('');
   }else if(command.kind==='select'){
    const recipient=command.recipient;
    if(!command.caseId||!recipient||receipt.recipientId!==recipient.recipientId||!uuid(receipt.assignmentId)||!revision(receipt.assignmentVersion))throw Error('select');
    const result=await read('/'+command.caseId+'/consent',signal);
    const p=result.preview;
    if(p?.assignmentId!==receipt.assignmentId||p.assignmentVersion!==receipt.assignmentVersion||p.expectedAssigneeId!==recipient.recipientId||
      p.caseVersion!==recipient.caseVersion||p.state!=='not-shared')throw Error('preview');
    await open(command.caseId,signal);
   }else if(command.kind==='grant'||command.kind==='revoke'){
    const p=command.preview;
    if(receipt.action!==command.kind||!p||!command.caseId)throw Error('decision');
    const result=await read('/'+command.caseId+'/consent',signal);
    const q=result.preview;
    if(q?.caseVersion!==p.caseVersion||q.assignmentId!==p.assignmentId||q.assignmentVersion!==p.assignmentVersion||q.expectedAssigneeId!==p.expectedAssigneeId||
      q.state!==(command.kind==='grant'?'shared':'revoked'))throw Error('readback');
    await open(command.caseId,signal);
   }else if(command.kind==='withdraw'){
    if(!command.caseId||receipt.caseId!==command.caseId||!clock(receipt.withdrawnAt))throw Error('withdraw');
    clearCase();await refresh(signal);await openReview(command.caseId,signal);
   }else if(command.kind==='volunteer'){await reviewRoster(signal);}
   setPending(null);setConfirm(null);
   setMessage(command.kind==='withdraw'?'Request withdrawn. Private text was removed from the operational record.':
    command.kind==='grant'?'Sharing confirmed only for the selected person.':command.kind==='revoke'?'Sharing revoked.':
    command.kind==='select'?'Recipient selected without sharing.':command.kind==='volunteer'?'Your opt-in awaits independent review.':'Private request saved.');
  });
 }
 useEffect(()=>{
  if(!detail)return;
  const expiry=Math.max(0,Date.parse(detail.retentionUntil)-Date.now());
  const timer=setTimeout(()=>{clearCase();setMessage('This private request reached its access cutoff.');},Math.min(expiry,2_147_483_647));
  return()=>clearTimeout(timer);
 },[detail?.caseId,detail?.retentionUntil]);
 // Review snapshots contain metadata, never private text. Drop a recipient's
 // snapshot at the exact server-issued access cutoff (refresh also rechecks).
 useEffect(()=>{
  const recipientRecords=[...(reviewList??[]),...(reviewDetail?[reviewDetail]:[])].filter(r=>r.access==='assigned-care');
  if(!recipientRecords.length)return;
  const deadline=Math.min(...recipientRecords.map(r=>Date.parse(r.retentionUntil)));
  const timer=setTimeout(()=>{clearReview();setMessage('A recipient access cutoff was reached. Recheck current review.');},Math.min(Math.max(0,deadline-Date.now()),2_147_483_647));
  return()=>clearTimeout(timer);
 },[reviewList,reviewDetail]);
 const disabled=working||!!pending;
 const begin=(e:FormEvent)=>{e.preventDefault();if(content.trim())submit({path:'',kind:'open',body:{requestId:crypto.randomUUID(),confirmed:true,content:content.trim()}});};
 return <section style={{...cardStyle,padding:space.md,display:'grid',gap:space.md}} aria-label="Private care and prayer" aria-busy={working}>
  <header><h2>Private care and prayer</h2><p>Only a signed requester and a specifically consented current recipient can open private text. No messages or emergencies are dispatched.</p></header>
  <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>{clearCase();clearReview();run(refresh);}}>Check private care availability and requests</button>
  {available===false&&<p>Private care is not enabled for this organization. Your manager must arrange approved retention and access policy.</p>}
  {available&&<>
   <form onSubmit={begin} style={{display:'grid',gap:space.sm}}>
    <h3>Open a private request</h3><p>Access ends after at most {retention} hours. Choose a recipient and separately confirm sharing; nobody can read your request before then.</p>
    <label>Private request text<textarea maxLength={2000} rows={4} value={content} disabled={disabled} required onChange={e=>setContent(e.target.value)} style={{display:'block',width:'100%'}}/></label>
    <button style={buttonStyles.primary} disabled={disabled||!content.trim()}>Save privately</button>
   </form>
   <section><h3>Your accessible requests</h3>{!cases.length&&<p>No current accessible requests.</p>}
    {cases.map(c=><p key={c.caseId}><button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>run(s=>open(c.caseId,s))}>
      {c.access==='subject'?'Your request':'Shared with you'} · {show(c.openedAt)}</button></p>)}
   </section>
   {detail&&<section aria-label="Exact current care request"><h3>{detail.access==='subject'?'Your private request':'Request shared with you'}</h3>
    <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{detail.content}</p>
    <p>Access no later than {show(detail.retentionUntil)}.</p>
    {detail.access==='subject'&&<>
      {preview?<><p>{preview.recipientDisplayName}: {preview.state==='shared'?(preview.recipientAvailable?'shared with this person only':'grant recorded; recipient currently unavailable'):preview.state==='revoked'?'revoked':'not shared'} until {show(preview.expiresAt)}.</p>
       {!confirm&&preview.state!=='revoked'&&(preview.state==='shared'||preview.recipientAvailable)&&<button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>setConfirm(preview.state==='shared'?'revoke':'grant')}>{preview.state==='shared'?'Review revocation':'Review sharing'}</button>}</>:
       <><p>Select an independently approved recipient. Selection alone does not share anything.</p>{recipients.map(r=><p key={r.rosterId}><button type="button" style={buttonStyles.secondary} disabled={disabled}
         onClick={()=>submit({path:'/'+detail.caseId+'/recipient',kind:'select',caseId:detail.caseId,recipient:r,body:{caseVersion:r.caseVersion,rosterId:r.rosterId,expectedAssigneeId:r.recipientId,requestId:crypto.randomUUID(),confirmed:true}})}>
         Select {r.displayName} without sharing</button></p>)}{!recipients.length&&<p>No eligible recipient selection is currently available.</p>}</>}
      {!confirm&&<button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>setConfirm('withdraw')}>Review withdrawal and text removal</button>}
      {confirm&&<div><p>{confirm==='withdraw'?'Withdraw this exact request and remove its encrypted text from the operational record? Backup retention follows separately approved policy.':confirm==='revoke'?'Remove this recipient’s access?':'Share the request text with this exact recipient until the displayed cutoff?'}</p>
       <button type="button" style={buttonStyles.primary} disabled={disabled} onClick={()=>{
        const id=detail.caseId,requestId=crypto.randomUUID();
        if(confirm==='withdraw')submit({path:'/'+id+'/withdraw',kind:'withdraw',caseId:id,body:{caseVersion:detail.caseVersion,requestId,confirmed:true}});
        else if(preview){const {caseVersion,assignmentId,assignmentVersion,expectedAssigneeId}=preview;submit({path:'/'+id+'/consent',kind:confirm,caseId:id,preview,body:{caseVersion,assignmentId,assignmentVersion,expectedAssigneeId,action:confirm,requestId,confirmed:true}});}
       }}>Confirm {confirm==='grant'?'sharing':confirm==='revoke'?'revocation':'withdrawal'}</button>
       <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>setConfirm(null)}>Cancel</button></div>}
    </>}
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={clearCase}>Hide private text</button>
   </section>}
   <section aria-label="Private care consent and retention review">
    <h3>Consent, retention and withdrawal review</h3>
    <p>Review signed current or past request metadata without opening private text. A manager can review policy settings, not other people’s records.</p>
    <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>run(loadReview)}>Review consent and retention without opening text</button>
    {policy&&<div aria-label="Manager retention settings"><h4>Configured tenant policy (read-only)</h4>
      <p>Request access limit: {policy.retentionHours} hours. Recipient approval limit: {policy.rosterHours} hours.</p>
      <p>Expired text cleanup policy: {policy.expiredContentPurgeApproved?'approved in configuration':'not approved in configuration'}. Worker switch: {policy.purgeWorkerConfigured?'configured on':'configured off'}.</p>
      {policy.workerHealth&&policy.workerHealth.scope==='process-local-no-case-data'&&<p>Worker observation: {policy.workerHealth.state==='succeeded'?'last scheduled batch completed':policy.workerHealth.state==='unavailable'?'last scheduled batch could not complete':policy.workerHealth.state==='running'?'batch in progress':policy.workerHealth.state==='not-run'?'scheduled; no observed completion':'not scheduled'}.
        {policy.workerHealth.lastCompletedAt&&Number.isFinite(Date.parse(policy.workerHealth.lastCompletedAt))?' Last completion: '+new Date(policy.workerHealth.lastCompletedAt).toLocaleString()+'.':''} This is process-local status only, not confirmation that a particular case was purged or erased from backups.</p>}
      <p>These settings do not confirm a cleanup run, backup erasure, or actual recovery.</p></div>}
    {reviewList&&<><p>{reviewList.length?'Select a record to check its exact latest state.':'No scoped review records.'}</p>
      {reviewList.map(r=><p key={r.caseId}><button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>run(signal=>openReview(r.caseId,signal))}>
      {stateLabel(r.state)} · {r.access==='subject'?'Your request':'Shared with you'} · {show(r.openedAt)}</button></p>)}</>}
    {reviewDetail&&<div aria-label="Exact consent and retention record">
      <h4>{stateLabel(reviewDetail.state)}</h4><p>Checked by server: {show(reviewDetail.checkedAt)}. Consent: {consentLabel(reviewDetail.consent)}.</p>
      <p>{reviewDetail.access==='assigned-care'?'Recipient access cutoff':'Request access cutoff'}: {show(reviewDetail.retentionUntil)}.</p>
      {reviewDetail.consentUntil&&<p>Recorded recipient cutoff: {show(reviewDetail.consentUntil)}.</p>}
      <p>{reviewDetail.storedEncryptedText?'Encrypted text was still stored in the operational record at the check. This does not imply it is accessible.':'No encrypted text remains in the operational record at the check. This is not proof of backup erasure.'}</p>
      {reviewDetail.withdrawalReceipt&&<div><h5>Exact withdrawal receipt</h5><p>Withdrawn at {show(reviewDetail.withdrawalReceipt.withdrawnAt)}.</p>
       <p style={{overflowWrap:'anywhere'}}>Request ID: {reviewDetail.withdrawalReceipt.requestId}</p><p>Record version {reviewDetail.withdrawalReceipt.caseVersion}</p></div>}
      {reviewDetail.purgedAt&&<p>Operational text cleanup recorded: {show(reviewDetail.purgedAt)}.</p>}
      <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setReviewDetail(null)}>Hide review record</button>
    </div>}
   </section>
   <section><h3>Recipient participation</h3><button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>run(reviewRoster)}>Load recipient settings</button>
    {self?<p>Your status: {self.state}{self.validUntil?' until '+show(self.validUntil):''}
      <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>run(async signal=>{
       await read('/roster/review',signal,{rosterId:self.rosterId,version:self.version,recipientId:actor.current,action:'withdraw',confirmed:true});await reviewRoster(signal);clearCase();await refresh(signal);
      })}>Withdraw recipient opt-in</button></p>:
     <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>submit({kind:'volunteer',path:'/roster',body:{requestId:crypto.randomUUID(),confirmed:true}})}>Opt in to receive care requests</button>}
    {canReview&&roster.map(r=><p key={r.rosterId}>{r.displayName}: {r.state}
      <button type="button" style={buttonStyles.secondary} disabled={disabled||r.recipientId===actor.current&&r.state==='pending'} onClick={()=>run(async signal=>{
       await read('/roster/review',signal,{rosterId:r.rosterId,version:r.version,recipientId:r.recipientId,action:r.state==='pending'?'approve':'withdraw',confirmed:true});await reviewRoster(signal);
      })}>{r.state==='pending'?'Approve':'Withdraw approval'}</button></p>)}
   </section>
  </>}
  {pending&&<div><p>The previous request could not be confirmed. Retry the same exact request or reload private care to check saved state. No automatic retry.</p>
    <button type="button" style={buttonStyles.primary} disabled={working} onClick={()=>submit(pending)}>Retry original request</button>
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>{setPending(null);clearCase();setContent('');run(refresh);}}>Discard local command and refresh</button></div>}
  <p role="status">{working?'Verifying current access…':message}</p>
 </section>;
}
