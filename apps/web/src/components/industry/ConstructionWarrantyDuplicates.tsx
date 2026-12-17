'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Evidence={id:string;sha256:string;reference:string;recordedAt:string};
type Callback={id:string;title:string;version:number;status:string;reported:string;evidence:Evidence|null;previousEvidenceId:string|null};
type Link={id:string;kind:'link'|'withdrawal';canonicalId:string;duplicateId:string;reference?:string;note:string;reported?:string;recordedAt:string;current:boolean;isLatest:boolean};
type Candidate={id:string;reported:string;reference:string;callbacks:Callback[]};
type Report={callbacks:Callback[];candidates:Candidate[];links:Link[]};
const val=(f:FormData,k:string)=>String(f.get(k)??'').trim();
const formStyle={display:'grid',gap:space.sm,maxWidth:'36rem'};
export function ConstructionWarrantyDuplicates({tenantId,projectId,canWrite,sourceRevision}:{
  tenantId:string;projectId:string;canWrite:boolean;sourceRevision:string;
}){
  const [opened,setOpened]=useState(false),[report,setReport]=useState<Report>(),[revision,setRevision]=useState(0);
  const [callbackId,setCallbackId]=useState(''),[withdraw,setWithdraw]=useState(''),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [working,setWorking]=useState(false),busy=useRef(false),pending=useRef<{id:string;key:string}>();
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty-duplicate-review';
  async function api<T>(path:string,options:RequestInit={}):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this warranty job.');
    const response=await fetch(url+path,{...options,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this warranty job.');
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The duplicate review could not be confirmed.');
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
  async function save(path:string,input:Record<string,unknown>,success:string){
    if(!report||!canWrite||busy.current)return;
    busy.current=true;setWorking(true);setMessage('');setError('');
    const key=JSON.stringify([path,input]);if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    try{
      await api(path,{method:'POST',body:JSON.stringify({...input,requestId:pending.current.id})});
      pending.current=undefined;setWithdraw('');setMessage(success);setRevision(n=>n+1);
    }catch(e){setError(e instanceof Error?e.message:'Reload or retry the exact same review.');}
    finally{busy.current=false;setWorking(false);}
  }
  function keep(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!chosen)return;
    const f=new FormData(e.currentTarget);
    void save('/evidence',{callbackId:chosen.id,expectedVersion:chosen.version,reference:val(f,'reference'),
      previousEvidenceId:chosen.previousEvidenceId,confirmed:f.has('confirmed')},'Recorded the intake reference for this exact callback version.');
  }
  function link(e:FormEvent<HTMLFormElement>,candidate:Candidate){
    e.preventDefault();
    const f=new FormData(e.currentTarget),primary=candidate.callbacks.find(r=>r.id===val(f,'canonical')),
      duplicate=candidate.callbacks.find(r=>r.id===val(f,'duplicate'));
    if(!primary?.evidence||!duplicate?.evidence||primary.id===duplicate.id){setError('Choose two distinct callbacks in this exact candidate group.');return;}
    const prior=report?.links.find(l=>l.duplicateId===duplicate.id&&l.isLatest);
    void save('/links',{canonicalId:primary.id,duplicateId:duplicate.id,canonicalSha256:primary.evidence.sha256,duplicateSha256:duplicate.evidence.sha256,
      previousLinkId:prior?.id??null,confirmed:f.has('confirmed'),note:val(f,'reason')},'Internal duplicate link recorded. Both original callbacks are unchanged.');
  }
  return <details style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}} onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>Review possible duplicate callbacks</summary>
    <p>Compare callbacks on this job only when both have the same reviewed intake record ID and the same reported date. A link is not a merge, coverage decision, or customer message.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setRevision(n=>n+1)}>Reload callback evidence</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {opened&&!report&&!error&&<p>Checking callback references…</p>}
    {report&&<>
      {canWrite&&!!report.callbacks.length&&<form style={formStyle} onSubmit={keep}>
        <label>Exact callback <select value={callbackId} onChange={e=>setCallbackId(e.target.value)} required>
          <option value="">Select a callback</option>
          {report.callbacks.map(c=><option key={c.id} value={c.id}>{c.title} · {c.reported} · v{c.version}</option>)}
        </select></label>
        {chosen&&<div key={chosen.id+':'+(chosen.evidence?.id??'none')} style={formStyle}>
          <label>Recorded intake reference <input name="reference" required minLength={3} maxLength={96}
            placeholder="Case or intake record ID" defaultValue={chosen.evidence?.reference}/></label>
          <label><input type="checkbox" name="confirmed" required/> I checked this reference against the actual intake record for this callback.</label>
          <button style={buttonStyles.primary} disabled={working}>Record exact callback reference</button>
        </div>}
      </form>}
      {!report.candidates.length&&<p>No exact same-job candidate matches are confirmed.</p>}
      {report.candidates.map(group=><article key={group.id}>
        <h4>{group.reference} · {group.reported} · {group.callbacks.length} possible duplicates</h4>
        <ul>{group.callbacks.map(c=><li key={c.id}>{c.title} · v{c.version} · {c.status}</li>)}</ul>
        {canWrite&&<form style={formStyle} onSubmit={e=>link(e,group)}>
          <label>Original callback <select name="canonical" required defaultValue=""><option value="">Select original</option>
            {group.callbacks.map(c=><option key={c.id} value={c.id}>{c.title} · v{c.version}</option>)}</select></label>
          <label>Duplicate callback <select name="duplicate" required defaultValue=""><option value="">Select duplicate</option>
            {group.callbacks.map(c=><option key={c.id} value={c.id}>{c.title} · v{c.version}</option>)}</select></label>
          <label>Link reason <textarea name="reason" required minLength={6} maxLength={750}/></label>
          <label><input name="confirmed" type="checkbox" required/> Both records refer to the same actual callback. Keep both originals.</label>
          <button style={buttonStyles.primary} disabled={working}>Link reviewed duplicate</button>
        </form>}
      </article>)}
      {!!report.links.length&&<details><summary>Duplicate link history</summary>
        <ol>{report.links.map(entry=><li key={entry.id}>
          <p>{entry.kind==='withdrawal'?'Withdrawn':entry.current?'Current internal link':'Historical link · not current'} · {entry.recordedAt} · {entry.reference??''} {entry.reported??''}</p>
          <p>{report.callbacks.find(c=>c.id===entry.duplicateId)?.title??'Prior callback'} → {report.callbacks.find(c=>c.id===entry.canonicalId)?.title??'Original callback'} · {entry.note}</p>
          {canWrite&&entry.isLatest&&entry.kind==='link'&&withdraw!==entry.id&&<button type="button" style={buttonStyles.secondary}
            onClick={()=>setWithdraw(entry.id)}>Withdraw this link</button>}
          {canWrite&&withdraw===entry.id&&<form style={formStyle} onSubmit={e=>{
            e.preventDefault();void save('/links/'+entry.id+'/withdraw',{note:val(new FormData(e.currentTarget),'note')},'Link withdrawn. The originals and link history are preserved.');
          }}><label>Withdrawal reason <textarea name="note" required minLength={6} maxLength={750}/></label>
            <button style={buttonStyles.primary} disabled={working}>Record withdrawal</button></form>}
        </li>)}</ol>
      </details>}
    </>}
  </details>;
}
