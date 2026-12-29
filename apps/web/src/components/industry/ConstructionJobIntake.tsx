'use client';
import {ConstructionLeadSiteHandoff} from './ConstructionLeadSiteHandoff';
import {ConstructionLeadSiteAssessment} from './ConstructionLeadSiteAssessment';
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
type ContactMethod='phone'|'email'|'in_person'|'other';
type ContactOutcome='reached'|'no_answer'|'awaiting_information'|'wrong_contact';
type ContactAttempt={method:ContactMethod;observedOn:string;outcome:ContactOutcome;reference:string;nextDue:string|null};
type FollowupCommand={requestId:string;expectedVersion:number;expectedEventId:string|null;note:string}&({action:'plan';due:string}|{action:'complete'}|({action:'contact_attempt';confirmedActualContact:true}&ContactAttempt));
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
    if((suffix.endsWith('/contact-attempts')||typeof init.body==='string'&&init.body.includes('\"action\":\"contact_attempt\"'))&&!response.headers.get('cache-control')?.includes('no-store'))throw new Error('Exact private contact attempt response unavailable.');
    if(!packet||typeof packet!=='object')throw new Error('The intake response is unavailable.');
    return packet as T;
  };
}

const contactMethods:Record<ContactMethod,string>={phone:'Phone',email:'Email',in_person:'In person',other:'Other actual contact'};
const contactOutcomes:Record<ContactOutcome,string>={reached:'Reached contact',no_answer:'No answer',awaiting_information:'Awaiting information',wrong_contact:'Incorrect contact details'};
function ContactAttemptForm({plan,disabled,onSubmit}:{plan:Followup;disabled:boolean;onSubmit:(e:FormEvent<HTMLFormElement>)=>void}){
 const [outcome,setOutcome]=useState<ContactOutcome|''>(''),[method,setMethod]=useState<ContactMethod|''>(''),[nextDue,setNextDue]=useState(''),today=new Date().toISOString().slice(0,10);
 return <form style={formStyle} onSubmit={onSubmit}><p>Record an actual contact attempt that already occurred. This does not call, send an email or approve a lead. Keep private reference identifiers only.</p><label>Actual contact method<select name="contactMethod" value={method} required onChange={e=>setMethod(e.target.value as ContactMethod)}><option value="">Choose actual method</option>{Object.entries(contactMethods).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label>Actual contact date<input name="contactDate" type="date" required min={plan.recordedAt.slice(0,10)} max={today}/></label>
 <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>{Object.entries(contactOutcomes).map(([k,v])=><button type="button" key={k} aria-pressed={outcome===k} style={{...(outcome===k?buttonStyles.primary:buttonStyles.secondary),minHeight:44}} disabled={disabled} onClick={()=>setOutcome(k as ContactOutcome)}>{v}</button>)}</div><label>Actual outcome<select name="contactOutcome" value={outcome} required onChange={e=>setOutcome(e.target.value as ContactOutcome)}><option value="">Choose actual outcome</option>{Object.entries(contactOutcomes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 <label>Distinct actual contact attempt reference<input name="contactReference" required minLength={3} maxLength={160}/></label><label>Actual outcome and next internal step<textarea name="followupNote" required minLength={4} maxLength={750}/></label><label>Next internal follow-up date{outcome==='reached'?' (optional; leave blank only if this internal step is complete)':' (required when unresolved)'}<input name="contactNextDue" type="date" min={today} required={outcome!==''&&outcome!=='reached'} value={nextDue} onChange={e=>setNextDue(e.target.value)}/></label><label><input name="confirmedActualContact" type="checkbox" required/> I recorded an actual contact attempt and its observed outcome.</label><button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={disabled||!method||!outcome||outcome!=='reached'&&!nextDue}>Record actual contact attempt and next step</button></form>;
}
function LeadContactHistory({tenantId,leadId}:{tenantId:string;leadId:string}){
 const {user,captureIdentity}=useAuth(),active=useRef<AbortController>(),[rows,setRows]=useState<(ContactAttempt&{id:string;recordedAt:string;own:boolean;note:string})[]>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[truncated,setTruncated]=useState(false);
 const key=JSON.stringify([tenantId,leadId,user?.id]),latest=useRef(key);latest.current=key;
 useEffect(()=>{active.current?.abort();active.current=undefined;setRows(undefined);setBusy(false);setError('');setTruncated(false);return()=>active.current?.abort();},[key]);
 async function load(){if(!user||active.current||getActiveTenantId()!==tenantId)return;const c=new AbortController(),identity=captureIdentity(user);active.current=c;setBusy(true);setRows(undefined);setError('');const still=()=>!c.signal.aborted&&identity()&&latest.current===key&&getActiveTenantId()===tenantId;
  try{const r=await getIntake(tenantId)<{leadId:string;attempts:NonNullable<typeof rows>;truncated:boolean}>('/'+encodeURIComponent(leadId)+'/contact-attempts',{signal:c.signal});if(!still())return;if(r.leadId!==leadId||!Array.isArray(r.attempts)||r.attempts.length>40||typeof r.truncated!=='boolean'||r.attempts.some(a=>!a.id||!Object.hasOwn(contactMethods,a.method)||!Object.hasOwn(contactOutcomes,a.outcome)||!/^\d{4}-\d{2}-\d{2}$/.test(a.observedOn)||typeof a.reference!=='string'||typeof a.note!=='string'||typeof a.own!=='boolean'||!Number.isFinite(Date.parse(a.recordedAt))||a.nextDue!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(a.nextDue)))throw Error('Exact actual contact history could not be verified.');setRows(r.attempts);setTruncated(r.truncated);}
  catch(e){if(still())setError(e instanceof Error?e.message:'Actual contact history unavailable.');}finally{if(active.current===c){active.current=undefined;if(still())setBusy(false);}}}
 return <details style={formStyle}><summary>Actual recorded contact attempts</summary><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void load()}>Load actual contact history</button>{error&&<p role="alert">{error}</p>}{truncated&&<small>Latest 40 exact recorded attempts shown.</small>}{rows?.length===0&&<p>No actual contact attempts recorded.</p>}{rows?.map(a=><article key={a.id}><strong>{a.observedOn} · {contactMethods[a.method]} · {contactOutcomes[a.outcome]}</strong><p>{a.reference} · {a.note}</p><small>{a.nextDue?'Next internal follow-up '+a.nextDue:'Internal step completed'} · {a.own?'Recorded by me':'Recorded by authorized manager'}</small></article>)}</details>;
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
  const [kickoffPending,setKickoffPending]=useState(false),[assessmentPending,setAssessmentPending]=useState(false);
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
    if(busy.current||kickoffPending||assessmentPending||!req.current)return;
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
    if(!review?.reviewToken||dispositionPending||followupPending||assessmentPending)return;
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
    if(!review||review.lead.status!=='pending'||dispositionPending||followupPending||assessmentPending||!user||!canWrite)return;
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
  function recordFollowup(e:FormEvent<HTMLFormElement>,action:'plan'|'complete'|'contact_attempt'){
    e.preventDefault();if(!review||review.lead.status!=='pending'||!user||!canWrite||busy.current||followupPending||dispositionPending||assessmentPending)return;
    const f=new FormData(e.currentTarget),lead=review.lead;
    const base={requestId:crypto.randomUUID(),expectedVersion:lead.version,expectedEventId:lead.followup?.eventId??null,note:input(f,'followupNote')};
    if(action==='contact_attempt'&&!f.get('confirmedActualContact'))return;
    const command:FollowupCommand=action==='plan'?{...base,action,due:input(f,'followupDue')}:action==='contact_attempt'?{...base,action,method:input(f,'contactMethod') as ContactMethod,observedOn:input(f,'contactDate'),outcome:input(f,'contactOutcome') as ContactOutcome,reference:input(f,'contactReference'),nextDue:input(f,'contactNextDue')||null,confirmedActualContact:true}:{...base,action};
    const attempt={id:lead.id,actor:user.id,command};setFollowupPending(attempt);
    void run(signal=>saveFollowup(attempt,signal,false));
  }
  async function saveFollowup(attempt:FollowupAttempt,signal:AbortSignal,retry:boolean){
    if(!user||user.id!==attempt.actor||!canWrite)return;
    const still=captureIdentity(user),c=attempt.command;
    type Response={receipt:{id:string;leadId:string;requestId:string;action:string;actorId:string;previousVersion:number;nextVersion:number;
      state:string;due:string;note:string;recordedAt:string;contactAttempt?:ContactAttempt};lead:Lead;replayed:boolean};
    let response:Response;
    try{response=await api<Response>('/'+encodeURIComponent(attempt.id)+'/followup',{signal,method:'POST',body:JSON.stringify(c)});}
    catch(e){if(!retry&&e instanceof IntakeReplyError&&[400,403,404,409].includes(e.status)){setFollowupPending(null);await refresh(signal);await inspect(attempt.id,signal);}throw e;}
    if(signal.aborted||!still())return;
    const r=response.receipt;
    if(!r?.id||r.leadId!==attempt.id||r.requestId!==c.requestId||r.action!==c.action||r.actorId!==attempt.actor||
      r.previousVersion!==c.expectedVersion||r.nextVersion!==c.expectedVersion+1||r.state!==(c.action==='plan'||c.action==='contact_attempt'&&c.nextDue!==null?'planned':'completed')||
      r.note!==c.note||(c.action==='plan'&&r.due!==c.due)||(c.action==='contact_attempt'&&(!r.contactAttempt||r.contactAttempt.method!==c.method||r.contactAttempt.observedOn!==c.observedOn||r.contactAttempt.outcome!==c.outcome||r.contactAttempt.reference!==c.reference||r.contactAttempt.nextDue!==c.nextDue||c.nextDue!==null&&r.due!==c.nextDue))||!Number.isFinite(Date.parse(r.recordedAt))||response.lead.id!==attempt.id)
      throw Error('Exact internal follow-up result unconfirmed. Recover the same request before another action.');
    if(!response.replayed&&(response.lead.status!=='pending'||response.lead.version!==r.nextVersion||response.lead.followup?.eventId!==r.id))
      throw Error('Exact saved lead follow-up not confirmed.');
    setFollowupPending(null);await refresh(signal);await inspect(attempt.id,signal);
    setNote(c.action==='contact_attempt'?'Actual contact attempt recorded. '+(c.nextDue?'Next internal follow-up '+c.nextDue+'.':'Internal step completed.')+' No contact was sent or lead approved.':c.action==='plan'?'Internal follow-up plan recorded. No contact or job was created.':'Internal follow-up marked completed. The lead still requires its own review.');
  }
  const linkable=review?.matches.filter(m=>m.kind==='job'&&m.sameSite)??[];
  return <section aria-label="Lead intake and duplicate review" style={desk}>
    <h3>Lead intake &amp; duplicate review</h3>
    {canWrite&&!followupPending&&!assessmentPending&&<><ConstructionIntakeCaptureGroup key={tenantId+':'+user?.id} tenantId={tenantId} onSaved={()=>void run(refresh)}/><ConstructionIntakeBatch tenantId={tenantId} openJob={openJob}/></>}
    <small>Private to managers. This records a potential job without sending any messages, booking work, or filing permits.</small>
    {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {canWrite&&!!queue&&<details><summary>Record a lead</summary>
      <form style={formStyle} onSubmit={create}>
        <label>Potential job name <input name="title" required minLength={2} maxLength={160}/></label>
        <label>Site address <input name="site" required maxLength={180}/></label>
        <label>Contact name <input name="contact" required maxLength={120}/></label>
        <label>Requested target date <input name="targetDate" type="date" required/></label>
        <label>Internal scope note <textarea name="scopeNote" maxLength={750}/></label>
        <button type="submit" disabled={working||kickoffPending||assessmentPending||!!dispositionPending||!!followupPending} style={buttonStyles.secondary}>Record lead for review</button>
      </form></details>}
    {queue&&<div>
      <h4>Recent leads</h4>
      {!queue.leads.length&&<p>No leads recorded yet.</p>}
      <ul>{queue.leads.map(lead=><li key={lead.id}><button type="button" disabled={working||kickoffPending||assessmentPending||!!dispositionPending||!!followupPending} style={buttonStyles.secondary}
        aria-pressed={review?.lead.id===lead.id} onClick={()=>void run(signal=>inspect(lead.id,signal))}>{lead.title} · {lead.status}{lead.status==='pending'&&lead.followup?.state==='planned'?' / Follow-up due '+lead.followup.due:''}</button></li>)}</ul>
      {queue.hasMore&&<p>Showing the first 100 recent leads.</p>}
    </div>}
    {review&&<article style={formStyle} aria-label="Selected lead review">
      <h4>{review.lead.title}</h4>
      <p>{review.lead.site} · {review.lead.contact} · {review.lead.targetDate}</p>
      {review.lead.scopeNote&&<p>{review.lead.scopeNote}</p>}
      <LeadContactHistory key={review.lead.id+':'+review.lead.version} tenantId={tenantId} leadId={review.lead.id}/>
      <ConstructionLeadSiteAssessment key={'assessment:'+review.lead.id+':'+review.lead.version} tenantId={tenantId} leadId={review.lead.id} leadVersion={review.lead.version} canWrite={canWrite} disabled={working||kickoffPending||!!followupPending||!!dispositionPending} onPending={setAssessmentPending}/>
      {review.lead.closure?<div>
        <p>{review.lead.closure.action==='correct'?'Superseded by a corrected pending intake':'Not proceeding'} · {new Date(review.lead.closure.recordedAt).toLocaleDateString()}</p>
        <p>{review.lead.closure.reason}</p>
        <small>Original intake retained. This is not a job cancellation or approval.</small>
        {review.lead.closure.successorId&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending||assessmentPending}
          onClick={()=>void run(signal=>inspect(review.lead.closure!.successorId!,signal))}>Review corrected lead</button>}
      </div>:review.lead.receipt?<div>
        <p>{review.lead.receipt.disposition==='link_existing'?'Linked to an existing job':'Converted into a new job'} · {new Date(review.lead.receipt.recordedAt).toLocaleDateString()}</p>
        {review.lead.receipt.reason&&<p>{review.lead.receipt.reason}</p>}
        <button type="button" style={buttonStyles.secondary} onClick={()=>openJob(review.lead.receipt!.jobId)}>Open the job</button>
        <ConstructionLeadSiteHandoff key={'site-handoff:'+review.lead.id+':'+review.lead.version} tenantId={tenantId} leadId={review.lead.id} leadVersion={review.lead.version} canWrite={canWrite}/>
      </div>:<>
        <section aria-label="Internal lead follow-up" style={{...desk,overflowWrap:'anywhere'}}>
          <h5 style={{margin:0}}>Internal lead follow-up</h5>
          {review.lead.followup&&<p>{review.lead.followup.state==='planned'?'Planned for '+review.lead.followup.due:'Internal work completed'} / {review.lead.followup.ownerId===user?.id?'My follow-up':'Another manager'}: {review.lead.followup.note}</p>}
          <small>Plan the actual next internal step and record its outcome. No call, email, booking, job conversion or official approval is performed here.</small>
          {followupPending?<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending||assessmentPending} onClick={()=>void run(signal=>saveFollowup(followupPending,signal,true))}>Recover exact follow-up action</button>:
            canWrite&&review.lead.status==='pending'&&!dispositionPending&&(!review.lead.followup||review.lead.followup.state==='completed'||review.lead.followup.ownerId===user?.id)&&<>
              <details key={'plan:'+review.lead.id+':'+review.lead.version}><summary>{review.lead.followup?.state==='planned'?'Revise my internal follow-up':'Plan my internal follow-up'}</summary>
               <form style={formStyle} onSubmit={e=>recordFollowup(e,'plan')}>
                <label>Internal follow-up due date<input name="followupDue" type="date" required defaultValue={review.lead.followup?.state==='planned'?review.lead.followup.due:undefined}/></label>
                <label>Next internal step<textarea name="followupNote" required minLength={4} maxLength={750} defaultValue={review.lead.followup?.state==='planned'?review.lead.followup.note:undefined}/></label>
                <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={working||kickoffPending||assessmentPending}>Save actual follow-up plan</button>
               </form>
              </details>
              {review.lead.followup?.state==='planned'&&<details key={'contact-attempt:'+review.lead.id+':'+review.lead.version}><summary>Record actual contact attempt and next step</summary><ContactAttemptForm plan={review.lead.followup} disabled={working||kickoffPending||assessmentPending} onSubmit={e=>recordFollowup(e,'contact_attempt')}/></details>}
              {review.lead.followup?.state==='planned'&&<details key={'complete:'+review.lead.id+':'+review.lead.version}><summary>Record completed internal follow-up</summary>
               <form style={formStyle} onSubmit={e=>recordFollowup(e,'complete')}>
                <label>Actual internal follow-up outcome<textarea name="followupNote" required minLength={4} maxLength={750}/></label>
                <button type="submit" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending||assessmentPending}>Record actual follow-up completion</button>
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
        {canWrite&&review.reviewToken&&!dispositionPending&&!followupPending&&!assessmentPending&&<ConstructionIntakeKickoff tenantId={tenantId} leadId={review.lead.id} leadTitle={review.lead.title} leadVersion={review.lead.version} targetDate={review.lead.targetDate} reviewToken={review.reviewToken} hasMatches={review.matches.length>0} disabled={working} onPending={setKickoffPending} onSaved={async jobId=>{if(!req.current)return;const signal=req.current.signal;setNote('Exact new job and initial work and turnover plan recorded.');try{await refresh(signal);await inspect(review.lead.id,signal);}catch{if(!signal.aborted)setError('Kickoff recorded. Refresh the intake queue to open the new job '+jobId+'.');}}}/>}
        {canWrite&&review.reviewToken&&!dispositionPending&&!followupPending&&!assessmentPending&&<form style={formStyle} onSubmit={convert}>
          <label>Disposition <select value={mode} onChange={e=>setMode(e.target.value)}>
            <option value="new_job">Create one new job</option>
            {linkable.length>0&&<option value="link_existing">Link to a matching existing job</option>}</select></label>
          {mode==='link_existing'&&<label>Existing job <select name="existingJobId" required defaultValue="">
            <option value="" disabled>Choose the reviewed match</option>{linkable.map(m=><option key={m.id} value={m.id}>{m.title}</option>)}
          </select></label>}
          <label>Review reason <textarea name="reason" maxLength={750} required={review.matches.length>0}/></label>
          <button type="submit" disabled={working||kickoffPending||assessmentPending||!!dispositionPending||!!followupPending} style={buttonStyles.secondary}>Confirm lead disposition</button>
        </form>}
        {canWrite&&review.lead.status==='pending'&&!dispositionPending&&!followupPending&&!assessmentPending&&<details key={review.lead.id+':'+review.lead.version}>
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
            <button type="submit" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending||assessmentPending}>Record intake disposition</button>
          </form>
        </details>}
        {dispositionPending&&<section aria-label="Exact intake disposition recovery" style={formStyle}>
          <p>Check the original result before making another change.</p>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending||assessmentPending}
            onClick={()=>void run(signal=>recoverDisposition(dispositionPending,signal,false))}>Check exact disposition receipt</button>
          {retryAllowed&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||kickoffPending||assessmentPending}
            onClick={()=>void run(signal=>recoverDisposition(dispositionPending,signal,true))}>Retry the same unchanged disposition</button>}
        </section>}
      </>}
    </article>}
  </section>;
}
