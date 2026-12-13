'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Deadline={id:string;kind:'inspection_correction'|'warranty';projectId:string;jobTitle:string;title:string;status:string;version:number;sourceReference:string|null};
type Review={id:string;decision:'triage_plan_recorded'|'exception_open';note:string;reviewedAt:string;deadlines:Deadline[]};
type Group={due:string;sha256:string;jobCount:number;deadlines:Deadline[];current:Review|null;history:Review[]};
type Desk={asOf:string;through:string;groups:Group[];historical:{due:string;reviews:Review[]}[]};
const status={triage_plan_recorded:'Internal triage plan recorded',exception_open:'Needs further follow-up'};
const formStyle={display:'grid',gap:space.sm,maxWidth:'38rem'};
const today=()=>{const x=new Date();return [x.getFullYear(),String(x.getMonth()+1).padStart(2,'0'),String(x.getDate()).padStart(2,'0')].join('-');};
function History({reviews,currentId}:{reviews:Review[];currentId?:string}){
  return <ol>{reviews.map(r=><li key={r.id}>
    {r.reviewedAt} · {r.id===currentId?'Current review':'Historical review'} · {status[r.decision]}: {r.note}
    <details><summary>Exact source records</summary><ul>{r.deadlines.map(d=><li key={d.id}>{d.jobTitle} · {d.title} · v{d.version}</li>)}</ul></details>
  </li>)}</ol>;
}
export function ConstructionDeadlineCollisions({tenantId,canWrite,open}:{tenantId:string;canWrite:boolean;open:(item:Deadline)=>void}){
  const [visible,setVisible]=useState(false),[desk,setDesk]=useState<Desk>(),[selection,setSelection]=useState('');
  const [loading,setLoading]=useState(false),[working,setWorking]=useState(false),[seq,setSeq]=useState(0);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  const busy=useRef(false),pending=useRef<{key:string;id:string}>();
  const base='/api/modules/permit-warranty/deadline-collisions';
  async function api<T>(path:string,options:RequestInit={}):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen job exceptions.');
    const r=await fetch(base+path,{...options,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await r.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen job exceptions.');
    if(!r.ok)throw new Error(typeof body.error==='string'?body.error:'The collision review could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!visible)return;
    const c=new AbortController();setDesk(undefined);setError('');setLoading(true);
    void api<Desk>('?asOf='+today(),{signal:c.signal}).then(d=>{if(!c.signal.aborted)setDesk(d);})
      .catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'The deadline queue did not load.');})
      .finally(()=>{if(!c.signal.aborted)setLoading(false);});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tenantId,visible,seq]);
  async function save(event:FormEvent<HTMLFormElement>,group:Group){
    event.preventDefault();if(!canWrite||busy.current||!desk)return;
    const f=new FormData(event.currentTarget);
    const input={expectedSha256:group.sha256,previousReviewId:group.history[0]?.id??null,
      decision:String(f.get('decision')??''),note:String(f.get('note')??'').trim()};
    const key=JSON.stringify([group.due,input]);
    if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    busy.current=true;setWorking(true);setError('');setNotice('');
    try{
      await api('/'+encodeURIComponent(group.due)+'/review',{method:'POST',body:JSON.stringify({...input,requestId:pending.current.id})});
      pending.current=undefined;setSelection('');setNotice('Internal review saved. No deadline changed and nobody was notified.');setSeq(n=>n+1);
    }catch(e){setError(e instanceof Error?e.message:'Reload or retry the same review.');}
    finally{busy.current=false;setWorking(false);}
  }
  return <details style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}} onToggle={e=>setVisible(e.currentTarget.open)}>
    <summary>Inspection and warranty deadlines on the same date</summary>
    <p>Compare exact dates already recorded for open inspection corrections and warranty follow-up. A shared date does not prove a scheduling conflict, change a deadline, or indicate an authority result.</p>
    <button type="button" style={buttonStyles.secondary} disabled={loading||working} onClick={()=>setSeq(n=>n+1)}>Reload mixed deadlines</button>
    {loading&&<p>Checking open dates…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {desk&&<>
      <p>Includes overdue dates and deadlines through {desk.through}.</p>
      {!desk.groups.length&&<p>No open inspection and warranty deadlines share a date in this view.</p>}
      {desk.groups.map(g=><article key={g.due} style={{paddingTop:space.md}}>
        <h4>{g.due} · {g.deadlines.length} open deadlines across {g.jobCount} {g.jobCount===1?'job':'jobs'}</h4>
        <p><strong>{g.current?status[g.current.decision]:g.history.length?'Source changed · review again':'Needs manager review'}</strong></p>
        <ul>{g.deadlines.map(d=><li key={d.id}>
          <strong>{d.kind==='inspection_correction'?'Inspection correction':'Warranty follow-up'}:</strong> {d.jobTitle} · {d.title} · {d.status}
          {d.sourceReference?' · '+d.sourceReference:''}{' '}
          <button type="button" style={buttonStyles.secondary} onClick={()=>open(d)}>Open {d.title}</button>
        </li>)}</ul>
        {canWrite&&selection!==g.due&&<button type="button" style={buttonStyles.secondary}
          onClick={()=>setSelection(g.due)}>{g.current?'Update internal review':'Review exact deadline group'}</button>}
        {canWrite&&selection===g.due&&<form key={g.sha256} style={formStyle} onSubmit={e=>void save(e,g)}>
          <label>Internal decision <select name="decision" required defaultValue=""><option value="">Select decision</option>
            <option value="triage_plan_recorded">Record internal triage plan</option><option value="exception_open">Keep exception open for follow-up</option></select></label>
          <label>Triage note <textarea name="note" required minLength={6} maxLength={750}/></label>
          <label><input type="checkbox" required/> I reviewed these exact open deadlines. This changes no underlying record.</label>
          <button style={buttonStyles.primary} disabled={working}>Save exact internal review</button>
          <button type="button" style={buttonStyles.secondary} onClick={()=>setSelection('')}>Cancel review</button>
        </form>}
        {!!g.history.length&&<details><summary>Mixed deadline review history</summary><History reviews={g.history} currentId={g.current?.id}/></details>}
      </article>)}
      {!!desk.historical.length&&<details><summary>Dates that no longer have a mixed group</summary>
        {desk.historical.map(item=><section key={item.due}><h4>{item.due}</h4><History reviews={item.reviews}/></section>)}
      </details>}
    </>}
  </details>;
}
