'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Lead={id:string;title:string;status:string;site:string;contact:string;targetDate:string;scopeNote:string;
  receipt:{id:string;jobId:string;disposition:string;recordedAt:string;reason:string}|null};
type Match={id:string;title:string;site:string;contact:string;kind:'lead'|'job';sameSite:boolean;sameContact:boolean};
type Review={lead:Lead;reviewToken:string|null;matches:Match[]};
type Queue={leads:Lead[];hasMore:boolean};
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
  const [queue,setQueue]=useState<Queue>();
  const [review,setReview]=useState<Review>();
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [working,setWorking]=useState(false);
  const [mode,setMode]=useState('new_job');
  const req=useRef<AbortController>();
  const pending=useRef(new Map<string,{fingerprint:string;requestId:string}>());
  const busy=useRef(false);
  const api=getIntake(tenantId);
  useEffect(()=>{
    const ctrl=new AbortController();
    req.current=ctrl;busy.current=false;pending.current.clear();
    setQueue(undefined);setReview(undefined);setError('');setNote('');setWorking(false);
    void getIntake(tenantId)<Queue>('',{signal:ctrl.signal}).then(q=>{
      if(!ctrl.signal.aborted)setQueue(q);
    },e=>{if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'Unable to load intake.');});
    return ()=>ctrl.abort();
  },[tenantId]);
  async function run(fn:(signal:AbortSignal)=>Promise<void>){
    if(busy.current||!req.current)return;
    const {signal}=req.current;
    busy.current=true;setWorking(true);setError('');setNote('');
    try{await fn(signal);}
    catch(e){if(!signal.aborted){
      if(e instanceof IntakeReplyError&&(e.status===403||e.status===404)){setQueue(undefined);setReview(undefined);}
      if(e instanceof IntakeReplyError&&e.status===409&&e.message.includes('Review this lead again'))setReview(undefined);
      setError(e instanceof Error?e.message:'The intake action could not be confirmed.');
    }}finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  const refresh=async (signal:AbortSignal)=>{
    const q=await api<Queue>('',{signal});if(!signal.aborted)setQueue(q);
  };
  async function inspect(id:string,signal:AbortSignal){
    const packet=await api<Review>('/'+encodeURIComponent(id),{signal});
    if(!signal.aborted){setReview(packet);setMode('new_job');}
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
    if(!review?.reviewToken)return;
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
  const linkable=review?.matches.filter(m=>m.kind==='job'&&m.sameSite)??[];
  return <section aria-label="Lead intake and duplicate review" style={desk}>
    <h3>Lead intake &amp; duplicate review</h3>
    <small>Private to managers. This records a potential job without sending any messages, booking work, or filing permits.</small>
    {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {canWrite&&!!queue&&<details><summary>Record a lead</summary>
      <form style={formStyle} onSubmit={create}>
        <label>Potential job name <input name="title" required minLength={2} maxLength={160}/></label>
        <label>Site address <input name="site" required maxLength={180}/></label>
        <label>Contact name <input name="contact" required maxLength={120}/></label>
        <label>Requested target date <input name="targetDate" type="date" required/></label>
        <label>Internal scope note <textarea name="scopeNote" maxLength={750}/></label>
        <button type="submit" disabled={working} style={buttonStyles.secondary}>Record lead for review</button>
      </form></details>}
    {queue&&<div>
      <h4>Recent leads</h4>
      {!queue.leads.length&&<p>No leads recorded yet.</p>}
      <ul>{queue.leads.map(lead=><li key={lead.id}><button type="button" disabled={working} style={buttonStyles.secondary}
        aria-pressed={review?.lead.id===lead.id} onClick={()=>void run(signal=>inspect(lead.id,signal))}>{lead.title} · {lead.status}</button></li>)}</ul>
      {queue.hasMore&&<p>Showing the first 100 recent leads.</p>}
    </div>}
    {review&&<article style={formStyle} aria-label="Selected lead review">
      <h4>{review.lead.title}</h4>
      <p>{review.lead.site} · {review.lead.contact} · {review.lead.targetDate}</p>
      {review.lead.scopeNote&&<p>{review.lead.scopeNote}</p>}
      {review.lead.receipt?<div>
        <p>{review.lead.receipt.disposition==='link_existing'?'Linked to an existing job':'Converted into a new job'} · {new Date(review.lead.receipt.recordedAt).toLocaleDateString()}</p>
        {review.lead.receipt.reason&&<p>{review.lead.receipt.reason}</p>}
        <button type="button" style={buttonStyles.secondary} onClick={()=>openJob(review.lead.receipt!.jobId)}>Open the job</button>
      </div>:<>
        <h5>Potential matches</h5>
        {!review.matches.length?<p>No exact site or contact-name matches after normalizing case and spaces. Similar addresses are not compared.</p>:
          <ul>{review.matches.map(m=><li key={m.id}>
            <strong>{m.title}</strong> · {m.kind} · {[m.sameSite&&'same site',m.sameContact&&'same contact name'].filter(Boolean).join(' and ')}
            <br/>{m.site} · {m.contact}
          </li>)}</ul>}
        {canWrite&&review.reviewToken&&<form style={formStyle} onSubmit={convert}>
          <label>Disposition <select value={mode} onChange={e=>setMode(e.target.value)}>
            <option value="new_job">Create one new job</option>
            {linkable.length>0&&<option value="link_existing">Link to a matching existing job</option>}</select></label>
          {mode==='link_existing'&&<label>Existing job <select name="existingJobId" required defaultValue="">
            <option value="" disabled>Choose the reviewed match</option>{linkable.map(m=><option key={m.id} value={m.id}>{m.title}</option>)}
          </select></label>}
          <label>Review reason <textarea name="reason" maxLength={750} required={review.matches.length>0}/></label>
          <button type="submit" disabled={working} style={buttonStyles.secondary}>Confirm lead disposition</button>
        </form>}
      </>}
    </article>}
  </section>;
}
