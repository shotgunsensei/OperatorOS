'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
export type DependencyMilestone={id:string;title:string;version:number;status:string;data:Record<string,string|number|boolean|null>};
type Link={id:string;ready?:boolean;recordedAt:string;data:{milestoneId:string;predecessorId:string|null;action:'link'|'clear';reason:string;
  milestoneVersion:number;predecessorVersion:number|null;edition:number;projectId:string;previousLinkId:string|null}};
type State={links:Link[];history:Link[]};
const form={display:'grid',gap:space.sm,maxWidth:'37rem'};
export function ConstructionCrewPredecessors({tenantId,projectId,canWrite,milestones}:{tenantId:string;projectId:string;canWrite:boolean;milestones:DependencyMilestone[]}){
  const [opened,setOpened]=useState(false),[state,setState]=useState<State>(),[rev,setRev]=useState(0),[target,setTarget]=useState('');
  const [problem,setProblem]=useState(''),[notice,setNotice]=useState(''),[working,setWorking]=useState(false);
  const pending=useRef<{key:string;id:string}>(),busy=useRef(false);
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/crew-dispatch/dependencies';
  async function api<T>(options:RequestInit={}):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the crew board.');
    const response=await fetch(url,{...options,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the crew board.');
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The predecessor review could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const c=new AbortController();setState(undefined);setProblem('');
    void api<State>({signal:c.signal}).then(v=>{if(!c.signal.aborted)setState(v);})
      .catch(e=>{if(!c.signal.aborted)setProblem(e instanceof Error?e.message:'The predecessor review did not load.');});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tenantId,projectId,opened,rev]);
  const child=milestones.find(m=>m.id===target);
  const last=state?.links.find(l=>l.data.milestoneId===target);
  const name=(id:string|null)=>milestones.find(m=>m.id===id)?.title??'Prior milestone';
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!child||!canWrite||!state||busy.current)return;
    const f=new FormData(e.currentTarget),v=(key:string)=>String(f.get(key)??'').trim(),action=v('action');
    const parent=milestones.find(m=>m.id===v('parent'));
    if(action==='link'&&!parent){setProblem('Choose an exact predecessor milestone.');return;}
    const payload={action,milestoneId:child.id,expectedMilestoneVersion:child.version,previousLinkId:last?.id??null,reason:v('reason'),
      ...(action==='link'&&parent?{predecessorId:parent.id,expectedPredecessorVersion:parent.version}:{})};
    const key=JSON.stringify(payload);if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    busy.current=true;setWorking(true);setProblem('');setNotice('');
    try{
      const receipt=await api<{link?:Link}|null>({method:'POST',body:JSON.stringify({...payload,requestId:pending.current.id})});
      const link=receipt?.link,detail=link?.data;
      if(!link||typeof link.id!=='string'||!link.id.trim()||link.id===payload.previousLinkId||
        typeof link.recordedAt!=='string'||!Number.isFinite(Date.parse(link.recordedAt))||
        detail?.projectId!==projectId||detail.milestoneId!==child.id||detail.milestoneVersion!==child.version||
        detail.action!==action||detail.previousLinkId!==payload.previousLinkId||detail.reason!==payload.reason||
        detail.predecessorId!==(action==='link'?parent?.id:null)||detail.predecessorVersion!==(action==='link'?parent?.version:null)||
        detail.edition!==(last?.data.edition??0)+1){
        throw new Error('This milestone prerequisite could not be verified. Your draft is still here; retry the same review.');
      }
      if(action==='clear')setAction('link');
      pending.current=undefined;setNotice('Internal prerequisite review saved. No existing confirmed dispatch was changed.');setRev(n=>n+1);
    }catch(e){setProblem(e instanceof Error?e.message:'Reload or retry the exact prerequisite.');}
    finally{busy.current=false;setWorking(false);}
  }
  const [action,setAction]=useState('link');
  return <details style={{...cardStyle,padding:space.sm,overflowWrap:'anywhere'}} onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>Internal milestone predecessors</summary>
    <p>Link a deliberate earlier milestone. A new worker confirmation waits for recorded native completion and proof. This does not book work or confirm any authority action.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setRev(n=>n+1)}>Reload milestone readiness</button>
    {problem&&<p role="alert">{problem}</p>}{notice&&<p role="status">{notice}</p>}
    {opened&&!problem&&!state&&<p>Checking the exact internal predecessor chain…</p>}
    {state&&<>
      {state.links.filter(l=>l.data.action==='link').map(link=><p key={link.id}>
        <strong>{name(link.data.milestoneId)} waits for {name(link.data.predecessorId)}</strong>
        {' · '}{link.ready?'Recorded predecessor completion verified':'Worker confirmation blocked until predecessor is completed'}</p>)}
      {canWrite&&<form style={form} onSubmit={e=>void save(e)}>
        <label>Dependent milestone <select value={target} disabled={working} onChange={e=>{setTarget(e.target.value);setAction('link');}} required>
          <option value="">Choose exact milestone</option>{milestones.filter(m=>m.status!=='complete').map(m=><option key={m.id} value={m.id}>{m.title} · v{m.version}</option>)}</select></label>
        {child&&<div key={target} style={form}>
          <label>Prerequisite action <select name="action" value={action} disabled={working} onChange={e=>setAction(e.target.value)}>
            <option value="link">Record predecessor link</option>{last?.data.action==='link'&&<option value="clear">Clear active predecessor</option>}</select></label>
          {action==='link'&&<label>Earlier predecessor milestone <select name="parent" disabled={working} required defaultValue=""><option value="">Choose exact predecessor</option>
            {milestones.filter(m=>m.id!==target&&String(m.data.due)<=String(child.data.start)).map(m=><option key={m.id} value={m.id}>{m.title} · v{m.version}</option>)}
          </select></label>}
          <label>Manager reason <textarea name="reason" disabled={working} required maxLength={750}/></label>
          <button style={buttonStyles.primary} disabled={working}>Save exact milestone prerequisite</button>
        </div>}
      </form>}
      {!!state.history.length&&<details><summary>Recorded prerequisite history</summary><ol>{state.history.map(link=><li key={link.id}>
        {link.recordedAt} · {name(link.data.milestoneId)} · {link.data.action==='clear'?'Cleared':name(link.data.predecessorId)}
        {' · '}Edition {link.data.edition} · {link.data.reason}
      </li>)}</ol></details>}
    </>}
  </details>;
}
