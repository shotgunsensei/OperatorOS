'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {callbackConsentKey,candidateConsentKey,confirmationFieldChanged} from './permit-duplicate-consent';
type Evidence={id:string;sha256:string;reference:string;recordedAt:string};
type Callback={id:string;title:string;version:number;status:string;reported:string;evidence:Evidence|null;previousEvidenceId:string|null};
type Link={id:string;canonicalSha256:string;duplicateSha256:string;kind:'link'|'withdrawal';canonicalId:string;duplicateId:string;reference?:string;note:string;reported?:string;recordedAt:string;current:boolean;isLatest:boolean};
type Candidate={id:string;reported:string;reference:string;callbacks:Callback[]};
type Report={callbacks:Callback[];candidates:Candidate[];links:Link[]};
type Command={path:string;input:Record<string,unknown>;receipt:'evidence'|'link';expected:Record<string,unknown>;success:string;requestId:string};
class DuplicateReviewError extends Error{constructor(message:string,readonly status:number){super(message);}}
function exactReceipt(body:unknown,projectId:string,draft:Command){
  const row=body&&typeof body==='object'?(body as Record<string,unknown>)[draft.receipt]:null;
  if(!row||typeof row!=='object')return false;
  const saved=row as Record<string,unknown>;
  return saved.projectId===projectId&&typeof saved.id==='string'&&saved.id.length>0&&
    typeof saved.sha256==='string'&&/^[a-f0-9]{64}$/.test(saved.sha256)&&
    typeof saved.recordedAt==='string'&&Number.isFinite(Date.parse(saved.recordedAt))&&
    Object.entries(draft.expected).every(([key,value])=>saved[key]===value);
}
const val=(f:FormData,k:string)=>String(f.get(k)??'').trim();
const formStyle={display:'grid',gap:space.sm,maxWidth:'36rem'};
function clearChangedConfirmation(event:FormEvent<HTMLFormElement>){
  const field=event.target as HTMLInputElement;
  if(!confirmationFieldChanged(field.name))return;
  const checkbox=event.currentTarget.elements.namedItem('confirmed') as HTMLInputElement|null;
  if(checkbox)checkbox.checked=false;
}
type Props={tenantId:string;projectId:string;canWrite:boolean;sourceRevision:string};
export function ConstructionWarrantyDuplicates(props:Props){
  return <Desk key={JSON.stringify([props.tenantId,props.projectId])} {...props}/>;
}
function Desk({tenantId,projectId,canWrite,sourceRevision}:Props){
  const [opened,setOpened]=useState(false),[report,setReport]=useState<Report>(),[revision,setRevision]=useState(0);
  const [callbackId,setCallbackId]=useState(''),[withdraw,setWithdraw]=useState(''),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [working,setWorking]=useState(false),busy=useRef(false),pending=useRef<Command>();
  const [retry,setRetry]=useState<Command|null>(null);
  const saving=useRef<AbortController>();
  useEffect(()=>()=>saving.current?.abort(),[]);
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty-duplicate-review';
  async function api<T>(path:string,options:RequestInit={}):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this warranty job.');
    const response=await fetch(url+path,{...options,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this warranty job.');
    if(!response.ok)throw new DuplicateReviewError(typeof body?.error==='string'?body.error:'The duplicate review could not be confirmed.',response.status);
    return body as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const c=new AbortController();setReport(undefined);setError('');
    void api<Report>('',{signal:c.signal}).then(result=>{if(!c.signal.aborted)setReport(result);})
      .catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'Duplicate-review records did not load.');});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[url,tenantId,opened,revision,sourceRevision]);
  const chosen=report?.callbacks.find(c=>c.id===callbackId);
  async function send(draft:Command){
    if(!canWrite||busy.current)return;
    busy.current=true;setWorking(true);setMessage('');setError('');
    const controller=new AbortController();saving.current=controller;pending.current=draft;
    try{
      const body=await api<unknown>(draft.path,{method:'POST',signal:controller.signal,body:JSON.stringify({...draft.input,requestId:draft.requestId})});
      if(controller.signal.aborted)return;
      if(!exactReceipt(body,projectId,draft))throw new Error('The reply did not confirm the exact saved callback review.');
      pending.current=undefined;setRetry(null);setWithdraw('');setMessage(draft.success);setRevision(n=>n+1);
    }catch(e){
      if(controller.signal.aborted)return;
      if(e instanceof DuplicateReviewError&&[400,401,403,404,409].includes(e.status)){
        pending.current=undefined;setRetry(null);setError(e.message);
      }else{
        setRetry(draft);setError('The exact saved callback review could not be confirmed. Retry the same request without creating a new review.');
      }
    }finally{busy.current=false;if(!controller.signal.aborted)setWorking(false);}
  }
  function save(draft:Omit<Command,'requestId'>){
    if(!report||pending.current||working)return;
    void send({...draft,requestId:crypto.randomUUID()});
  }
  function keep(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!chosen)return;
    const f=new FormData(e.currentTarget);
    if(!f.has('confirmed'))return;
    const reference=val(f,'reference');
    save({path:'/evidence',input:{callbackId:chosen.id,expectedVersion:chosen.version,reference,
      previousEvidenceId:chosen.previousEvidenceId,confirmed:f.has('confirmed')},receipt:'evidence',
      expected:{kind:'evidence',callbackId:chosen.id,callbackVersion:chosen.version,reference,reported:chosen.reported,
        previousEvidenceId:chosen.previousEvidenceId},success:'Recorded the intake reference for this exact callback version.'});
  }
  function link(e:FormEvent<HTMLFormElement>,candidate:Candidate){
    e.preventDefault();
    const f=new FormData(e.currentTarget),primary=candidate.callbacks.find(r=>r.id===val(f,'canonical')),
      duplicate=candidate.callbacks.find(r=>r.id===val(f,'duplicate'));
    if(!f.has('confirmed'))return;
    if(!primary?.evidence||!duplicate?.evidence||primary.id===duplicate.id){setError('Choose two distinct callbacks in this exact candidate group.');return;}
    const prior=report?.links.find(l=>l.duplicateId===duplicate.id&&l.isLatest);
    const matched={canonicalId:primary.id,duplicateId:duplicate.id,canonicalSha256:primary.evidence.sha256,duplicateSha256:duplicate.evidence.sha256,
      previousLinkId:prior?.id??null,note:val(f,'reason')};
    save({path:'/links',input:{...matched,confirmed:f.has('confirmed')},receipt:'link',
      expected:{...matched,kind:'link',reference:primary.evidence.reference,reported:primary.reported},
      success:'Internal duplicate link recorded. Both original callbacks are unchanged.'});
  }
  const locked=working||!!retry;
  return <details style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}} onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>Review possible duplicate callbacks</summary>
    <p>Compare callbacks on this job only when both have the same reviewed intake record ID and the same reported date. A link is not a merge, coverage decision, or customer message.</p>
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setRevision(n=>n+1)}>Reload callback evidence</button>
    {error&&<p role="alert">{error}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={working} onClick={()=>void send(retry)}>Retry the same callback review</button>}
    {message&&<p role="status">{message}</p>}
    {opened&&!report&&!error&&<p>Checking callback references…</p>}
    {report&&<>
      {canWrite&&!!report.callbacks.length&&<form style={formStyle} onSubmit={keep} onChange={clearChangedConfirmation}>
        <label>Exact callback <select disabled={locked} value={callbackId} onChange={e=>setCallbackId(e.target.value)} required>
          <option value="">Select a callback</option>
          {report.callbacks.map(c=><option key={c.id} value={c.id}>{c.title} · {c.reported} · v{c.version}</option>)}
        </select></label>
        {chosen&&<div key={callbackConsentKey(chosen)} style={formStyle}>
          <label>Recorded intake reference <input name="reference" disabled={locked} required minLength={3} maxLength={96}
            placeholder="Case or intake record ID" defaultValue={chosen.evidence?.reference}/></label>
          <label><input type="checkbox" name="confirmed" disabled={locked} required/> I checked this reference against the actual intake record for this callback.</label>
          <button style={buttonStyles.primary} disabled={locked}>Record exact callback reference</button>
        </div>}
      </form>}
      {!report.candidates.length&&<p>No exact same-job candidate matches are confirmed.</p>}
      {report.candidates.map(group=><article key={group.id}>
        <h4>{group.reference} · {group.reported} · {group.callbacks.length} possible duplicates</h4>
        <ul>{group.callbacks.map(c=><li key={c.id}>{c.title} · v{c.version} · {c.status}</li>)}</ul>
        {canWrite&&<form key={candidateConsentKey(group)} style={formStyle} onSubmit={e=>link(e,group)} onChange={clearChangedConfirmation}>
          <label>Original callback <select name="canonical" disabled={locked} required defaultValue=""><option value="">Select original</option>
            {group.callbacks.map(c=><option key={c.id} value={c.id}>{c.title} · v{c.version}</option>)}</select></label>
          <label>Duplicate callback <select name="duplicate" disabled={locked} required defaultValue=""><option value="">Select duplicate</option>
            {group.callbacks.map(c=><option key={c.id} value={c.id}>{c.title} · v{c.version}</option>)}</select></label>
          <label>Link reason <textarea name="reason" disabled={locked} required minLength={6} maxLength={750}/></label>
          <label><input name="confirmed" type="checkbox" disabled={locked} required/> Both records refer to the same actual callback. Keep both originals.</label>
          <button style={buttonStyles.primary} disabled={locked}>Link reviewed duplicate</button>
        </form>}
      </article>)}
      {!!report.links.length&&<details><summary>Duplicate link history</summary>
        <ol>{report.links.map(entry=><li key={entry.id}>
          <p>{entry.kind==='withdrawal'?'Withdrawn':entry.current?'Current internal link':'Historical link · not current'} · {entry.recordedAt} · {entry.reference??''} {entry.reported??''}</p>
          <p>{report.callbacks.find(c=>c.id===entry.duplicateId)?.title??'Prior callback'} → {report.callbacks.find(c=>c.id===entry.canonicalId)?.title??'Original callback'} · {entry.note}</p>
          {canWrite&&entry.isLatest&&entry.kind==='link'&&withdraw!==entry.id&&<button type="button" style={buttonStyles.secondary}
            disabled={locked} onClick={()=>setWithdraw(entry.id)}>Withdraw this link</button>}
          {canWrite&&withdraw===entry.id&&<form style={formStyle} onSubmit={e=>{
            e.preventDefault();
            const note=val(new FormData(e.currentTarget),'note');
            save({path:'/links/'+encodeURIComponent(entry.id)+'/withdraw',input:{note},receipt:'link',
              expected:{kind:'withdrawal',canonicalId:entry.canonicalId,duplicateId:entry.duplicateId,canonicalSha256:entry.canonicalSha256,
                duplicateSha256:entry.duplicateSha256,previousLinkId:entry.id,note},success:'Link withdrawn. The originals and link history are preserved.'});
          }}><label>Withdrawal reason <textarea name="note" disabled={locked} required minLength={6} maxLength={750}/></label>
            <button style={buttonStyles.primary} disabled={locked}>Record withdrawal</button></form>}
        </li>)}</ol>
      </details>}
    </>}
  </details>;
}
