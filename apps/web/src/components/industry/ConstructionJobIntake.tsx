'use client';
import {ConstructionIntakeKickoff} from './ConstructionIntakeKickoff';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ConstructionIntakeCaptureGroup} from './ConstructionIntakeCaptureGroup';
import {ConstructionIntakeBatch} from './ConstructionIntakeBatch';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type FormFields={title:string;site:string;contact:string;targetDate:string;scopeNote:string};
type DispositionCommand={requestId:string;expectedVersion:number;confirmed:true;reason:string}&
 ({action:'not_proceeding'}|{action:'correct';correction:FormFields});
type Closure={id:string;action:'not_proceeding'|'correct';requestId:string;reviewedBy:string;recordedAt:string;reason:string;previousVersion:number;successorId:string|null};
type Followup={eventId:string;state:'planned'|'completed';ownerId:string;due:string;note:string;recordedAt:string};
type FollowupCommand={requestId:string;expectedVersion:number;expectedEventId:string|null;note:string}&({action:'plan';due:string}|{action:'complete'});
type FollowupAttempt={id:string;actor:string;command:FollowupCommand};
type Lead=FormFields&{id:string;status:string;version:number;closure?:Closure|null;followup?:Followup|null;
  receipt:{id:string;jobId:string;disposition:string;recordedAt:string;reason:string}|null};
type Match={id:string;title:string;site:string;contact:string;kind:'lead'|'job';sameSite:boolean;sameContact:boolean};
type Review={lead:Lead;reviewToken:string|null;matches:Match[];matchLimitExceeded?:boolean};
type Queue={leads:Lead[];hasMore:boolean};
type DispositionResult={lead:Lead;closure:Closure;successor:Lead|null};
function exactDisposition(result:DispositionResult|null,original:Lead,command:DispositionCommand,actor:string){
  if(!result)return null;
  const c=result.closure,l=result.lead;
  const fields=(x:FormFields)=>[x.title,x.site,x.contact,x.targetDate,x.scopeNote];
  if(!c||!l||c.id!==original.id||l.id!==original.id||c.action!==command.action||c.requestId!==command.requestId||
    c.reviewedBy!==actor||c.reason!==command.reason||c.previousVersion!==command.expectedVersion||l.version!==command.expectedVersion+1||
    l.status!==(command.action==='correct'?'superseded':'not_proceeding')||JSON.stringify(fields(l))!==JSON.stringify(fields(original))||
    JSON.stringify(l.closure)!==JSON.stringify(c)||!Number.isFinite(Date.parse(c.recordedAt)))throw Error('Exact disposition receipt not verified.');
  if(command.action==='correct'){
    if(!result.successor||result.successor.id===original.id||result.successor.id!==c.successorId||
      JSON.stringify(fields(result.successor))!==JSON.stringify(fields(command.correction)))throw Error('Exact corrected lead not verified.');
  }else if(result.successor!==null||c.successorId!==null)throw Error('Unexpected successor.');
  return result;
}
const desk={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const formStyle={display:'grid',gap:space.sm,maxWidth:'38rem'};
const input=(f:FormData,k:string)=>String(f.get(k)??'').trim();
class IntakeReplyError extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
function getIntake(tenantId:string) {
  return async <T,>(suffix:string,init:RequestInit={}):Promise<T>=>{
    const check=()=>{if(getActiveTenantId()!==tenantId)throw new IntakeReplyError(409,'Your organization changed. Reopen the queue.');};
    check();
    const response=await fetch('/api/modules/permit-warranty/job-intake'+suffix,{...init,credentials:'include',cache:'no-store',
      headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
    const packet=await response.json().catch(()=>null);
    check();
    if(!response.ok)throw new IntakeReplyError(response.status,typeof packet?.error==='string'?packet.error:'The intake request did not complete.');
    if(!packet||typeof packet!=='object')throw new Error('The intake response is unavailable.');
    return packet as T;
  };
}

export function ConstructionJobIntake({tenantId,canWrite,openJob}:{
  tenantId:string;canWrite:boolean;openJob:(id:string)=>void;
}){
  const {user,captureIdentity}=useAuth();
  const [dispositionMode,setDispositionMode]=useState<'not_proceeding'|'correct'>('not_proceeding');
  const [dispositionPending,setDispositionPending]=useState<{original:Lead;command:DispositionCommand;actor:string}|null>(null);
  const [retryAllowed,setRetryAllowed]=useState(false);
  const [queue,setQueue]=useState<Queue>();
  const [followupPending,setFollowupPending]=useState<FollowupAttempt|null>(null);
  const [review,setReview]=useState<Review>();
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [working,setWorking]=useState(false);
  const [kickoffPending,setKickoffPending]=useState(false);
  const [mode,setMode]=useState('new_job');
  const req=useRef<AbortController>();
  const pending=useRef(new Map<string,{fingerprint:string;requestId:string}>());
  const busy=useRef(false);
  const api=getIntake(tenantId);
  useEffect(()=>{
    const ctrl=new AbortController();
    req.current=ctrl;busy.current=false;pending.current.clear();
    setQueue(undefined);setReview(undefined);setKickoffPending(false);setError('');setNote('');setWorking(false);setDispositionPending(null);setRetryAllowed(false);setFollowupPending(null);
    void getIntake(tenantId)<Queue>('',{signal:ctrl.signal}).then(q=>{
      if(!ctrl.signal.aborted)setQueue(q);
    },e=>{if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'Unable to load intake.');});
    return ()=>ctrl.abort();
  },[tenantId,user?.id]);
  async function run(fn:(signal:AbortSignal)=>Promise<void>){
    if(busy.current||kickoffPending||!req.current)return;
    const {signal}=req.current;
    busy.current=true;setWorking(true);setError('');setNote('');
    try{await fn(signal);}
    catch(e){if(!signal.aborted){
      if(e instanceof IntakeReplyError&&(e.status===403||e.status===404)){setQueue(undefined);setReview(undefined);setDispositionPending(null);setRetryAllowed(false);}
      if(e instanceof IntakeReplyError&&e.status===409&&e.message.includes('Review this lead again'))setReview(undefined);
      setError(e instanceof Error?e.message:'The intake action could not be confirmed.');
    }}finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  const refresh=async (signal:AbortSignal)=>{
    const q=await api<Queue>('',{signal});if(!signal.aborted)setQueue(q);
  };
  async function inspect(id:string,signal:AbortSignal){
    const packet=await api<Review>('/'+encodeURIComponent(id),{signal});
    if(!signal.aborted){setReview(packet);setMode('new_job');setDispositionMode('not_proceeding');}
  }
  function requestId(key:string,fields:object) {
    const fingerprint=JSON.stringify(fields);
    const previous=pending.current.get(key);
    if(previous?.fingerprint===fingerprint)return previous.requestId;
    const id=crypto.randomUUID();
    pending.current.set(key,{fingerprint,requestId:id});
    return id;
  }
  function create(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const target=e.currentTarget, f=new FormData(target);
    void run(async signal=>{
      const data={title:input(f,'title'),site:input(f,'site'),contact:input(f,'contact'),targetDate:input(f,'targetDate'),
        scopeNote:input(f,'scopeNote')};
      const response=await api<{lead:Lead}>('',{signal,method:'POST',body:JSON.stringify({...data,requestId:requestId('create',data)})});
      if(signal.aborted)return;
      pending.current.delete('create');target.reset();setNote('Lead recorded. No job created yet.');
      await refresh(signal);await inspect(response.lead.id,signal);
    });
  }
  function convert(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!review?.reviewToken||dispositionPending||followupPending)return;
    const f=new FormData(e.currentTarget), id=review.lead.id;
    const data={reviewToken:review.reviewToken,disposition:mode,
      ...(mode==='link_existing'?{existingJobId:input(f,'existingJobId')}:{}),reason:input(f,'reason')};
    void run(async signal=>{
      const r=await api<{lead:Lead}>('/'+encodeURIComponent(id)+'/convert',{signal,method:'POST',
        body:JSON.stringify({...data,requestId:requestId(id,data)})});
      if(signal.aborted)return;
      pending.current.delete(id);setReview({lead:r.lead,reviewToken:null,matches:[]});
      setNote(r.lead.status==='linked'?'Lead linked. The existing job was not changed.':'One new job was created.');
      await refresh(signal);
    });
  }
  function reviewDisposition(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!review||review.lead.status!=='pending'||dispositionPending||followupPending||!user||!canWrite)return;
    const f=new FormData(e.currentTarget);
    if(!f.get('confirmed'))return;
    const common={requestId:crypto.randomUUID(),expectedVersion:review.lead.version,reason:input(f,'dispositionReason'),confirmed:true as const};
    const command:DispositionCommand=dispositionMode==='correct'?{...common,action:'correct',correction:{title:input(f,'correctTitle'),site:input(f,'correctSite'),
      contact:input(f,'correctContact'),targetDate:input(f,'correctDate'),scopeNote:input(f,'correctScope')}}:{...common,action:'not_proceeding'};
    const attempt={original:review.lead,command,actor:user.id};setDispositionPending(attempt);setRetryAllowed(false);
    void run(signal=>recoverDisposition(attempt,signal,true));
  }
  async function recoverDisposition(attempt:NonNullable<typeof dispositionPending>,signal:AbortSignal,write:boolean){
    if(!user||user.id!==attempt.actor||!canWrite)return;
    const still=captureIdentity(user),id=encodeURIComponent(attempt.original.id),c=attempt.command;
    setRetryAllowed(false);
    if(write){try{await api('/'+id+'/disposition',{signal,method:'POST',body:JSON.stringify(c)});}catch{/* Confirm by one exact authorized read, not another write. */}}
    if(signal.aborted||!still())return;
    const read=await api<{result:DispositionResult|null}>('/'+id+'/disposition?'+new URLSearchParams({requestId:c.requestId,expectedVersion:String(c.expectedVersion)}),{signal});
    const result=exactDisposition(read.result,attempt.original,c,attempt.actor);
    if(signal.aborted||!still())return;
    if(!result){setRetryAllowed(true);setError('This exact disposition is not recorded. You may explicitly retry the same unchanged command.');return;}
    setDispositionPending(null);setReview({lead:result.lead,reviewToken:null,matches:[]});
    setNote(c.action==='correct'?'Original lead superseded; one corrected pending lead recorded. No job was created.':'Lead marked not proceeding. No job was created or changed.');
    await refresh(signal);
  }
  function recordFollowup(e:FormEvent<HTMLFormElement>,action:'plan'|'complete'){
    e.preventDefault();if(!review||review.lead.status!=='pending'||!user||!canWrite||busy.current||followupPending||dispositionPending)return;
    const f=new FormData(e.currentTarget),lead=review.lead;
    const base={requestId:crypto.randomUUID(),expectedVersion:lead.version,expectedEventId:lead.followup?.eventId??null,note:input(f,'followupNote')};
    const command:FollowupCommand=action==='plan'?{...base,action,due:input(f,'followupDue')}:{...base,action};
    const attempt={id:lead.id,actor:user.id,command};setFollowupPending(attempt);
    void run(signal=>saveFollowup(attempt,signal,false));
  }
  async function saveFollowup(attempt:FollowupAttempt,signal:AbortSignal,retry:boolean){
    if(!user||user.id!==attempt.actor||!canWrite)return;
    const still=captureIdentity(user),c=attempt.command;
    type Response={receipt:{id:string;leadId:string;requestId:string;action:string;actorId:string;previousVersion:number;nextVersion:number;
      state:string;due:string;note:string;recordedAt:string};lead:Lead;replayed:boolean};
    let response:Response;
    try{response=await api<Response>('/'+encodeURIComponent(attempt.id)+'/followup',{signal,method:'POST',body:JSON.stringify(c)});}
    catch(e){if(!retry&&e instanceof IntakeReplyError&&[400,403,404,409].includes(e.status)){setFollowupPending(null);await refresh(signal);await inspect(attempt.id,signal);}throw e;}
    if(signal.aborted||!still())return;
    const r=response.receipt;
    if(!r?.id||r.leadId!==attempt.id||r.requestId!==c.requestId||r.action!==c.action||r.actorId!==attempt.actor||
      r.previousVersion!==c.expectedVersion||r.nextVersion!==c.expectedVersion+1||r.state!==(c.action==='plan'?'planned':'completed')||
      r.note!==c.note||(c.action==='plan'&&r.due!==c.due)||!Number.isFinite(Date.parse(r.recordedAt))||response.lead.id!==attempt.id)
      throw Error('Exact internal follow-up result unconfirmed. Recover the same request before another action.');
    if(!response.replayed&&(response.lead.status!=='pending'||response.lead.version!==r.nextVersion||response.lead.followup?.eventId!==r.id))
      throw Error('Exact saved lead follow-up not confirmed.');
    setFollowupPending(null);await refresh(signal);await inspect(attempt.id,signal);
    setNote(c.action==='plan'?'Internal follow-up plan recorded. No contact or job was created.':'Internal follow-up marked completed. The lead still requires its own review.');
  }
  const linkable=review?.matches.filter(m=>m.kind==='job'&&m.sameSite)??[];
  return <section aria-label="Lead intake and duplicate review" style={desk}>
    <h3>Lead intake &amp; duplicate review</h3>
    {canWrite&&!followupPending&&<><ConstructionIntakeCaptureGroup key={tenantId+':'+user?.id} tenantId={tenantId} onSaved={()=>void run(refresh)}/><ConstructionIntakeBatch tenantId={tenantId} openJob={openJob}/></>}
    <small>Private to managers. This records a potential job without sending any messages, booking work, or filing permits.</small>
    {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {canWrite&&!!queue&&<details><summary>Record a lead</summary>
      <form style={formStyle} onSubmit={create}>
        <label>Potential job name <input name="title" required minLength={2} maxLength={160}/></label>
        <label>Site address <input name="site" required maxLength={180}/></label>
        <label>Contact name <input name="contact" required maxLength={120}/></label>
        <label>Requested target date <input name="targetDate" type="date" required/></label>
        <label>Internal scope note <textarea name="scopeNote" maxLength={750}/></label>
        <button type="submit" disabled={working||kickoffPending||!!dispositionPending||!!followupPending} style={buttonStyles.secondary}>Record lead for review</button>
      </form></details>}
    {queue&&<div>
      <h4>Recent leads</h4>
      {!queue.leads.length&&<p>No leads recorded yet.</p>}
      <ul>{queue.leads.map(lead=><li key={lead.id}><button type="button" disabled={working||kickoffPending||!!dispositionPending||!!followupPending} style={buttonStyles.secondary}
        aria-pressed={review?.lead.id===lead.id} onClick={()=>void run(signal=>inspect(lead.id,signal))}>{lead.title} · {lead.status}{lead.status==='pending'&&lead.followup?.state==='planned'?' / Follow-up due '+lead.followup.due:''}</button></li>)}</ul>
      {queue.hasMore&&<p>Showing the first 100 recent leads.</p>}
    </div>}
    {review&&<article style={formStyle} aria-label="Selected lead review">
      <h4>{review.lead.title}</h4>
      <p>{review.lead.site} · {review.lead.contact} · {review.lead.targetDate}</p>
      {review.lead.scopeNote&&<p>{review.lead.scopeNote}</p>}
      {review.lead.closure?<div>
        <p>{review.lead.closure.action==='correct'?'Superseded by a corrected pending intake':'Not proceeding'} · {new Date(review.lead.closure.recordedAt).toLocaleDateString()}</p>
        <p>{review.lead.closure.reason}</p>
        <small>Original intake retained. This is not a job cancellation or approval.</small>
        {review.lead.closure.successorId&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending}
          onClick={()=>void run(signal=>inspect(review.lead.closure!.successorId!,signal))}>Review corrected lead</button>}
      </div>:review.lead.receipt?<div>
        <p>{review.lead.receipt.disposition==='link_existing'?'Linked to an existing job':'Converted into a new job'} · {new Date(review.lead.receipt.recordedAt).toLocaleDateString()}</p>
        {review.lead.receipt.reason&&<p>{review.lead.receipt.reason}</p>}
        <button type="button" style={buttonStyles.secondary} onClick={()=>openJob(review.lead.receipt!.jobId)}>Open the job</button>
      </div>:<>
        <section aria-label="Internal lead follow-up" style={{...desk,overflowWrap:'anywhere'}}>
          <h5 style={{margin:0}}>Internal lead follow-up</h5>
          {review.lead.followup&&<p>{review.lead.followup.state==='planned'?'Planned for '+review.lead.followup.due:'Internal work completed'} / {review.lead.followup.ownerId===user?.id?'My follow-up':'Another manager'}: {review.lead.followup.note}</p>}
          <small>Plan the actual next internal step and record its outcome. No call, email, booking, job conversion or official approval is performed here.</small>
          {followupPending?<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending} onClick={()=>void run(signal=>saveFollowup(followupPending,signal,true))}>Recover exact follow-up action</button>:
            canWrite&&review.lead.status==='pending'&&!dispositionPending&&(!review.lead.followup||review.lead.followup.state==='completed'||review.lead.followup.ownerId===user?.id)&&<>
              <details key={'plan:'+review.lead.id+':'+review.lead.version}><summary>{review.lead.followup?.state==='planned'?'Revise my internal follow-up':'Plan my internal follow-up'}</summary>
               <form style={formStyle} onSubmit={e=>recordFollowup(e,'plan')}>
                <label>Internal follow-up due date<input name="followupDue" type="date" required defaultValue={review.lead.followup?.state==='planned'?review.lead.followup.due:undefined}/></label>
                <label>Next internal step<textarea name="followupNote" required minLength={4} maxLength={750} defaultValue={review.lead.followup?.state==='planned'?review.lead.followup.note:undefined}/></label>
                <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={working||kickoffPending}>Save actual follow-up plan</button>
               </form>
              </details>
              {review.lead.followup?.state==='planned'&&<details key={'complete:'+review.lead.id+':'+review.lead.version}><summary>Record completed internal follow-up</summary>
               <form style={formStyle} onSubmit={e=>recordFollowup(e,'complete')}>
                <label>Actual internal follow-up outcome<textarea name="followupNote" required minLength={4} maxLength={750}/></label>
                <button type="submit" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending}>Record actual follow-up completion</button>
               </form>
              </details>}
            </>}
        </section>
        <h5>Potential matches</h5>
        {review.matchLimitExceeded?<p>Too many matching pending leads to convert safely. You can explicitly correct or close this original intake without creating a job.</p>:!review.matches.length?<p>No exact site or contact-name matches after normalizing case and spaces. Similar addresses are not compared.</p>:
          <ul>{review.matches.map(m=><li key={m.id}>
            <strong>{m.title}</strong> · {m.kind} · {[m.sameSite&&'same site',m.sameContact&&'same contact name'].filter(Boolean).join(' and ')}
            <br/>{m.site} · {m.contact}
          </li>)}</ul>}
        {canWrite&&review.reviewToken&&!dispositionPending&&!followupPending&&<ConstructionIntakeKickoff tenantId={tenantId} leadId={review.lead.id} leadTitle={review.lead.title} leadVersion={review.lead.version} targetDate={review.lead.targetDate} reviewToken={review.reviewToken} hasMatches={review.matches.length>0} disabled={working} onPending={setKickoffPending} onSaved={async jobId=>{if(!req.current)return;const signal=req.current.signal;setNote('Exact new job and initial work and turnover plan recorded.');try{await refresh(signal);await inspect(review.lead.id,signal);}catch{if(!signal.aborted)setError('Kickoff recorded. Refresh the intake queue to open the new job '+jobId+'.');}}}/>}
        {canWrite&&review.reviewToken&&!dispositionPending&&!followupPending&&<form style={formStyle} onSubmit={convert}>
          <label>Disposition <select value={mode} onChange={e=>setMode(e.target.value)}>
            <option value="new_job">Create one new job</option>
            {linkable.length>0&&<option value="link_existing">Link to a matching existing job</option>}</select></label>
          {mode==='link_existing'&&<label>Existing job <select name="existingJobId" required defaultValue="">
            <option value="" disabled>Choose the reviewed match</option>{linkable.map(m=><option key={m.id} value={m.id}>{m.title}</option>)}
          </select></label>}
          <label>Review reason <textarea name="reason" maxLength={750} required={review.matches.length>0}/></label>
          <button type="submit" disabled={working||kickoffPending||!!dispositionPending||!!followupPending} style={buttonStyles.secondary}>Confirm lead disposition</button>
        </form>}
        {canWrite&&review.lead.status==='pending'&&!dispositionPending&&!followupPending&&<details key={review.lead.id+':'+review.lead.version}>
          <summary>Correct or close this lead without creating a job</summary>
          <form style={formStyle} onSubmit={reviewDisposition}>
            <label>Intake action <select aria-label="Intake action" value={dispositionMode} onChange={e=>setDispositionMode(e.target.value as typeof dispositionMode)}>
              <option value="not_proceeding">Not proceeding</option><option value="correct">Correct intake and retain original</option></select></label>
            {dispositionMode==='correct'&&<>
              <label>Corrected job name <input name="correctTitle" defaultValue={review.lead.title} minLength={2} maxLength={160} required/></label>
              <label>Corrected site <input name="correctSite" defaultValue={review.lead.site} maxLength={180} required/></label>
              <label>Corrected contact <input name="correctContact" defaultValue={review.lead.contact} maxLength={120} required/></label>
              <label>Corrected target date <input name="correctDate" type="date" defaultValue={review.lead.targetDate} required/></label>
              <label>Corrected scope note <textarea name="correctScope" defaultValue={review.lead.scopeNote} maxLength={750}/></label>
            </>}
            <label>Internal disposition reason <textarea name="dispositionReason" minLength={6} maxLength={750} required/></label>
            <label><input name="confirmed" type="checkbox" required/> I confirm this exact intake action. No job will be created or changed.</label>
            <button type="submit" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending}>Record intake disposition</button>
          </form>
        </details>}
        {dispositionPending&&<section aria-label="Exact intake disposition recovery" style={formStyle}>
          <p>Check the original result before making another change.</p>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending}
            onClick={()=>void run(signal=>recoverDisposition(dispositionPending,signal,false))}>Check exact disposition receipt</button>
          {retryAllowed&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending}
            onClick={()=>void run(signal=>recoverDisposition(dispositionPending,signal,true))}>Retry the same unchanged disposition</button>}
        </section>}
      </>}
    </article>}
  </section>;
}
