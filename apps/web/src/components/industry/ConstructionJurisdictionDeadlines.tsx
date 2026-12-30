'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ConstructionPermitRenewal,type RenewalReceipt} from './ConstructionPermitRenewal';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type EntrySource={id:string;title:string;kind:'permit'|'inspection';version:number;permitId:string;permitVersion:number};
type Entry={id:string;recordedAt:string;data:{purpose:string;deadline:string;reference:string;sha256:string}};
type Review={id:string;recordedAt:string;data:{decision:string;note:string}};
type JobRow={source:{jobId:string;jobTitle:string;sourceId:string;sourceTitle:string;sourceVersion:number;permitId:string;permitVersion:number};
  stage:string;latestReview:Review|null;edition:Entry;canPrepareRenewal?:boolean;renewal?:RenewalReceipt|null;history:{edition:Entry;reviews:Review[]}[]};
const purposes={permit_response:'Permit response',permit_expiration:'Permit expiration',inspection_response:'Inspection response',inspection_follow_up:'Inspection follow-up'};
const stages:Record<string,string>={source_changed:'Source changed · verify again',unreviewed:'Needs review',acknowledged:'Acknowledged internally',escalated:'Escalated internally'};
const formStyle={display:'grid',gap:space.sm,maxWidth:'36rem'};
const value=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const purposeName=(p:string)=>purposes[p as keyof typeof purposes]??p;

export function ConstructionJurisdictionDeadlines({tenantId,projectId,sources,canWrite,openJob}:{
  tenantId:string;projectId?:string;sources:EntrySource[];canWrite:boolean;openJob:(jobId:string,sourceId:string,permitId:string)=>void;
}){
  const [rows,setRows]=useState<JobRow[]>([]),[loaded,setLoaded]=useState(false),[revision,setRevision]=useState(0);
  const [sourceId,setSourceId]=useState(''),[purpose,setPurpose]=useState(''),[selectedReview,setSelectedReview]=useState('');
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
  const pending=useRef<{id:string;key:string}>();
  const busy=useRef(false);
  const root='/api/modules/permit-warranty';
  async function api<T>(path:string,init:RequestInit={}):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the deadline desk.');
    const res=await fetch(root+path,{...init,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await res.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the deadline desk.');
    if(!res.ok)throw new Error(typeof body.error==='string'?body.error:'The deadline request could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    const c=new AbortController();setLoaded(false);setError('');
    void api<{rows:JobRow[]}>('/jurisdiction-deadlines',{signal:c.signal})
      .then(value=>{if(!c.signal.aborted){setRows(value.rows);setLoaded(true);}})
      .catch(err=>{if(!c.signal.aborted)setError(err instanceof Error?err.message:'The queue could not load.');});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tenantId,revision]);
  useEffect(()=>{setSourceId('');setPurpose('');},[projectId]);
  const source=sources.find(s=>s.id===sourceId);
  const existing=rows.find(row=>row.source.jobId===projectId&&row.source.sourceId===sourceId&&row.edition.data.purpose===purpose);
  async function post(path:string,input:Record<string,unknown>,confirmation:string){
    if(!loaded||busy.current||!canWrite)return false;
    busy.current=true;setWorking(true);setError('');setNote('');
    const key=JSON.stringify([path,input]);
    if(pending.current?.key!==key)pending.current={id:crypto.randomUUID(),key};
    try{
      await api(path,{method:'POST',body:JSON.stringify({...input,requestId:pending.current.id})});
      pending.current=undefined;setNote(confirmation);setSelectedReview('');setRevision(n=>n+1);return true;
    }catch(err){setError(err instanceof Error?err.message:'Reload or retry the same request.');return false;}
    finally{busy.current=false;setWorking(false);}
  }
  async function record(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!source||!projectId||!purpose)return;
    const form=e.currentTarget,f=new FormData(form),path='/projects/'+encodeURIComponent(projectId)+'/jurisdiction-deadlines';
    if(await post(path,{sourceId,sourceVersion:source.version,permitVersion:source.permitVersion,previousId:existing?.edition.id??null,
      purpose,deadline:value(f,'deadline'),reference:value(f,'reference')},'Recorded the stated deadline. No authority or notification action was taken.'))form.reset();
  }
  async function review(e:FormEvent<HTMLFormElement>,row:JobRow){
    e.preventDefault();
    const f=new FormData(e.currentTarget),path='/projects/'+encodeURIComponent(row.source.jobId)+'/jurisdiction-deadlines/'+row.edition.id+'/review';
    await post(path,{sourceVersion:row.source.sourceVersion,permitVersion:row.source.permitVersion,deadlineSha256:row.edition.data.sha256,
      previousReviewId:row.latestReview?.id??null,decision:value(f,'decision'),note:value(f,'note')},'Internal review recorded. No notice was sent.');
  }
  return <section style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}}>
    <h3>Jurisdiction deadline reviews</h3>
    <p>Across jobs, see only dates copied from an actual notice or authority record. Calendar dates are not calculated or represented as legal determinations. Internal escalation sends nothing.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setRevision(n=>n+1)}>Reload deadlines</button>
    {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {loaded&&!rows.length&&<p>No expressly recorded jurisdiction deadlines.</p>}
    {loaded&&canWrite&&!!sources.length&&<form style={formStyle} onSubmit={e=>void record(e)}>
      <h4>Record a stated date for the selected job</h4>
      <label>Permit or inspection <select value={sourceId} onChange={e=>{setSourceId(e.target.value);setPurpose('');}} required>
        <option value="">Select the exact record</option>{sources.map(s=><option key={s.id} value={s.id}>{s.title} · {s.kind} v{s.version}</option>)}
      </select></label>
      {source&&<>
        <label>Deadline purpose <select value={purpose} onChange={e=>setPurpose(e.target.value)} required>
          <option value="">Choose purpose</option>{Object.entries(purposes).filter(([key])=>key.startsWith(source.kind+'_')).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        {purpose&&<div key={source.id+':'+purpose+':'+(existing?.edition.id??'new')} style={formStyle}>
          {existing&&<p>Prior recorded edition: {existing.edition.data.deadline} · {existing.edition.data.reference}. Saving preserves that edition.</p>}
          <label>Stated jurisdiction date <input name="deadline" type="date" required defaultValue={existing?.edition.data.deadline}/></label>
          <label>Authority record reference <input name="reference" required minLength={2} maxLength={200} defaultValue={existing?.edition.data.reference}/></label>
          <label><input type="checkbox" required/> I checked the exact date against the referenced record.</label>
          <button style={buttonStyles.primary} disabled={working}>{existing?'Record corrected deadline edition':'Record jurisdiction deadline'}</button>
        </div>}
      </>}
    </form>}
    {loaded&&rows.map(row=><article key={row.edition.id} style={{paddingTop:space.md}}>
      <h4>{row.source.jobTitle} · {purposeName(row.edition.data.purpose)}</h4>
      <p>{row.edition.data.deadline} · {row.edition.data.reference} · <strong>{stages[row.stage]}</strong></p>
      <button type="button" style={buttonStyles.secondary} onClick={()=>openJob(row.source.jobId,row.source.sourceId,row.source.permitId)}>Open {row.source.sourceTitle}</button>
      {canWrite&&['unreviewed','acknowledged'].includes(row.stage)&&<button type="button" style={buttonStyles.secondary}
        onClick={()=>setSelectedReview(row.edition.id)}>
          {row.stage==='acknowledged'?'Escalate reviewed deadline':'Review exact deadline'}
      </button>}
      {selectedReview===row.edition.id&&['unreviewed','acknowledged'].includes(row.stage)&&<form style={formStyle} onSubmit={e=>void review(e,row)}>
        <label>Internal action <select name="decision" required defaultValue=""><option value="">Choose action</option>
          {row.stage==='unreviewed'&&<option value="acknowledged">Acknowledge exact date</option>}<option value="escalated">Flag for internal follow-up only</option>
        </select></label>
        <label>Internal review note <textarea name="note" required minLength={4} maxLength={750}/></label>
        <button style={buttonStyles.primary} disabled={working}>Save internal review</button>
        <button type="button" style={buttonStyles.secondary} onClick={()=>setSelectedReview('')}>Cancel review</button>
      </form>}
      {row.edition.data.purpose==='permit_expiration'&&(row.canPrepareRenewal||row.renewal)&&<ConstructionPermitRenewal tenantId={tenantId} projectId={row.source.jobId} permitId={row.source.permitId} permitTitle={row.source.sourceTitle} deadlineId={row.edition.id} deadlineSha256={row.edition.data.sha256} reviewId={row.latestReview?.id} sourceVersion={row.source.sourceVersion} permitVersion={row.source.permitVersion} existing={row.renewal} canPrepare={row.canPrepareRenewal} canWrite={canWrite} disabled={working} onCreated={()=>setRevision(n=>n+1)} openJob={openJob}/>}
      <details><summary>Recorded editions and review history</summary><ol>{row.history.map(h=><li key={h.edition.id}>
        {h.edition.data.deadline} · {h.edition.data.reference} · recorded {h.edition.recordedAt}
        {h.edition.id!==row.edition.id&&' · Historical edition'}
        <ul>{h.reviews.map(v=><li key={v.id}>{v.recordedAt} · {stages[v.data.decision]} · {v.data.note}</li>)}</ul>
      </li>)}</ol></details>
    </article>)}
  </section>;
}
