'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {matchesDeadlineHandoffReceipt} from './construction-deadline-handoff-receipt';
import {findDeadlineResolutionReceipt,matchesDeadlineResolutionReceipt} from './construction-deadline-resolution-receipt';
import {matchesDeadlineReviewReceipt} from './construction-deadline-review-receipt';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Deadline={id:string;kind:'inspection_correction'|'warranty';projectId:string;jobTitle:string;title:string;status:string;version:number;sourceReference:string|null};
type Review={id:string;decision:'triage_plan_recorded'|'exception_open';note:string;reviewedAt:string;deadlines:Deadline[]};
type Task={id:string;version:number;due:string;projectId:string;correctionId:string;correctionVersion:number;instruction:string;
  workerNote:string|null;managerNote:string|null;status:'assigned'|'acknowledged'|'returned'|'resolved';current:boolean};
type Group={due:string;sha256:string;jobCount:number;deadlines:Deadline[];current:Review|null;history:Review[];followThrough?:Task[]};
type Desk={asOf:string;through:string;groups:Group[];historical:{due:string;reviews:Review[]}[]};
const status={triage_plan_recorded:'Internal triage plan recorded',exception_open:'Needs further follow-up'};
const formStyle={display:'grid',gap:space.sm,maxWidth:'38rem'};
const today=()=>{const x=new Date();return [x.getFullYear(),String(x.getMonth()+1).padStart(2,'0'),String(x.getDate()).padStart(2,'0')].join('-');};
const normalize=(value:string)=>value.normalize('NFKC').toLowerCase().trim();
const currentTasks=(group:Group)=>(group.followThrough??[]).filter(task=>task.current);
function handoffWitness(group:Group){
  // Match the exact review and active follow-through as well as the API's deadline digest.
  return JSON.stringify([group.due,group.sha256,group.jobCount,
    group.deadlines.map(row=>[row.id,row.kind,row.projectId,row.jobTitle,row.title,row.status,row.version]),
    group.current?[group.current.id,group.current.decision,group.current.reviewedAt]:null,
    currentTasks(group).map(task=>[task.id,task.version,task.projectId,task.correctionId,task.correctionVersion,task.status])]);
}
const oneLine=(value:string)=>value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu,' ').trim();
function handoffText(group:Group){
  const tasks=currentTasks(group);
  return ['INTERNAL DEADLINE HANDOFF','Recorded date: '+group.due,
    group.deadlines.length+' open deadlines across '+group.jobCount+' job(s)',
    'Manager review: '+(group.current?status[group.current.decision]:'Needs manager review'),'',
    ...group.deadlines.map(row=>{
      const assigned=tasks.filter(task=>row.kind==='inspection_correction'&&task.correctionId===row.id&&
        task.projectId===row.projectId&&task.correctionVersion===row.version);
      const follow=assigned.length===1?' · Follow-through: '+oneLine(assigned[0].status):'';
      return '• '+oneLine(row.jobTitle)+' | '+oneLine(row.title)+' | '+
        (row.kind==='inspection_correction'?'Inspection correction':'Warranty follow-up')+
        ' · Recorded status: '+oneLine(row.status).replaceAll('_',' ')+follow;
    }), '', 'Internal coordination only. This is not a schedule change, authority record, or notification.', ''].join('\n');
}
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
  const [uncertainResolutions,setUncertainResolutions]=useState<ReadonlySet<string>>(new Set());
  const [search,setSearch]=useState(''),[reviewState,setReviewState]=useState<'all'|'needs-review'|Review['decision']>('all');
  const searchBox=useRef<HTMLInputElement>(null);
  const opened=useRef<HTMLDetailsElement>(null);
  const busy=useRef(false),pending=useRef<{key:string;id:string}>();
  const reviewRequests=useRef(new Map<string,string>());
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
  async function downloadHandoff(group:Group){
    if(!canWrite||!desk||loading||busy.current||!opened.current?.open||!/^\d{4}-\d{2}-\d{2}$/.test(group.due))return;
    busy.current=true;setWorking(true);setNotice('');setError('');
    try{
      const asOf=today();
      const fresh=await api<Desk>('?asOf='+asOf);
      if(!opened.current?.open)return;
      const rows=fresh.groups.filter(item=>item.due===group.due);
      if(fresh.asOf!==asOf||fresh.asOf!==desk.asOf||fresh.through!==desk.through||rows.length!==1||handoffWitness(rows[0])!==handoffWitness(group))
        throw new Error('The displayed deadlines or their review changed.');
      const url=URL.createObjectURL(new Blob([handoffText(rows[0])],{type:'text/plain;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download='permit-deadline-handoff-'+group.due+'.txt';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      setNotice('Internal handoff downloaded. No deadline changed and nobody was notified.');
    }catch{
      setDesk(undefined);setSelection('');
      setError('The current deadline handoff could not be verified. No file was downloaded. Reload mixed deadlines to review the current records.');
    }finally{busy.current=false;setWorking(false);}
  }
  async function save(event:FormEvent<HTMLFormElement>,group:Group){
    event.preventDefault();if(!canWrite||busy.current||!desk)return;
    const f=new FormData(event.currentTarget);
    const input={expectedSha256:group.sha256,previousReviewId:group.history[0]?.id??null,
      decision:String(f.get('decision')??''),note:String(f.get('note')??'').trim()};
    const key=JSON.stringify([group.due,input]);
    const requestId=reviewRequests.current.get(key)??crypto.randomUUID();
    reviewRequests.current.set(key,requestId);
    busy.current=true;setWorking(true);setError('');setNotice('');
    try{
      const receipt=await api<unknown>('/'+encodeURIComponent(group.due)+'/review',{method:'POST',body:JSON.stringify({...input,requestId})});
      if(!matchesDeadlineReviewReceipt(receipt,{...input,due:group.due,deadlines:group.deadlines}))
        throw new Error('The saved review did not match this date, decision, and source records. Retry the same details to verify without creating a second review.');
      reviewRequests.current.delete(key);setSelection('');setNotice('Internal review saved. No deadline changed and nobody was notified.');setSeq(n=>n+1);
    }catch(e){setError(e instanceof Error?e.message:'Reload or retry the same review.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function handoff(e:FormEvent<HTMLFormElement>,g:Group){
    e.preventDefault();if(!g.current||!canWrite||busy.current)return;
    const f=new FormData(e.currentTarget),id=String(f.get('correction')??'');
    const d=g.deadlines.find(x=>x.id===id&&x.kind==='inspection_correction');if(!d)return;
    const input={reviewId:g.current.id,expectedSha256:g.sha256,correctionId:id,expectedCorrectionVersion:d.version,instruction:String(f.get('instruction')??'').trim()};
    const key=JSON.stringify(input);if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    busy.current=true;setWorking(true);setError('');setNotice('');
    try{
      const requestId=pending.current.id;
      const receipt=await api<unknown>('/'+g.due+'/follow-through',{method:'POST',body:JSON.stringify({...input,requestId})});
      if(!matchesDeadlineHandoffReceipt(receipt,{...input,requestId,due:g.due,projectId:d.projectId}))
        throw new Error('The saved handoff did not match this review and correction. Retry the same details to check the original request.');
      pending.current=undefined;setNotice('Internal follow-through recorded for this exact correction. No notification was sent.');setSeq(n=>n+1);
    }catch(e){setError(e instanceof Error?e.message:'The exact handoff could not be recorded.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function resolve(e:FormEvent<HTMLFormElement>,group:Group,task:Task){
    e.preventDefault();
    if(!canWrite||busy.current||!desk||!group.current||!task.current||
      !['acknowledged','returned'].includes(task.status)||uncertainResolutions.has(task.id))return;
    const note=String(new FormData(e.currentTarget).get('resolution')??'').trim();
    const witness={asOf:desk.asOf,through:desk.through,sha256:group.sha256,reviewId:group.current.id};
    busy.current=true;setWorking(true);setError('');setNotice('');
    try{
      let confirmed:Task|undefined;
      try{
        const reply=await api<{task?:unknown}>('/follow-through/'+encodeURIComponent(task.id),{
          method:'PATCH',body:JSON.stringify({action:'resolve',expectedVersion:task.version,note}),
        });
        if(matchesDeadlineResolutionReceipt(reply?.task,task,note))confirmed=reply.task;
      }catch{
        // A lost response is not proof that the change failed. Never repeat the write here.
      }
      if(!confirmed&&opened.current?.open){
        const fresh=await api<unknown>('?asOf='+encodeURIComponent(witness.asOf));
        confirmed=findDeadlineResolutionReceipt(fresh,witness,task,note);
      }
      if(!confirmed||!opened.current?.open)throw new Error('No exact resolution');
      const receipt=confirmed;
      setDesk(before=>before&&({...before,groups:before.groups.map(row=>row===group?{
        ...row,followThrough:row.followThrough?.map(item=>item.id===task.id&&item.version===task.version?receipt:item),
      }:row)}));
      setNotice('Coordination follow-through resolved. No deadline or inspection result changed.');
    }catch{
      setUncertainResolutions(before=>new Set([...before,task.id]));
      setError('No exact resolution could be confirmed. Copy your disposition if needed, then reload mixed deadlines before trying again.');
    }finally{busy.current=false;setWorking(false);}
  }
  const terms=normalize(search).split(/\s+/).filter(Boolean);
  const filtersActive=terms.length>0||reviewState!=='all';
  const visibleGroups=new Set((desk?.groups??[]).filter(group=>{
    if(reviewState!=='all'&&(group.current?.decision??'needs-review')!==reviewState)return false;
    const labels=normalize([group.due,...group.deadlines.flatMap(row=>[row.jobTitle,row.title])].join(' '));
    return terms.every(term=>labels.includes(term));
  }));
  return <details ref={opened} style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}} onToggle={e=>setVisible(e.currentTarget.open)}>
    <summary>Inspection and warranty deadlines on the same date</summary>
    <p>Compare exact dates already recorded for open inspection corrections and warranty follow-up. A shared date does not prove a scheduling conflict, change a deadline, or indicate an authority result.</p>
    <button type="button" style={buttonStyles.secondary} disabled={loading||working} onClick={()=>{setUncertainResolutions(new Set());setSeq(n=>n+1);}}>Reload mixed deadlines</button>
    {loading&&<p>Checking open dates…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {desk&&<>
      <p>Includes overdue dates and deadlines through {desk.through}.</p>
      {!desk.groups.length&&<p>No open inspection and warranty deadlines share a date in this view.</p>}
      {desk.groups.length>0&&<div style={{display:'grid',gap:space.sm,maxWidth:'38rem'}}>
        <label style={{display:'grid'}}>Find deadline dates or jobs <input ref={searchBox} type="search" maxLength={120} value={search}
          disabled={working} onChange={event=>setSearch(event.currentTarget.value)} style={{minHeight:44,minWidth:0}}/></label>
        <label style={{display:'grid'}}>Deadline review state <select value={reviewState} disabled={working}
          onChange={event=>setReviewState(event.currentTarget.value as typeof reviewState)} style={{minHeight:44,minWidth:0}}>
          <option value="all">All loaded groups</option><option value="needs-review">Needs manager review</option>
          <option value="exception_open">Needs further follow-up</option><option value="triage_plan_recorded">Internal triage plan recorded</option>
        </select></label>
        {filtersActive&&<button type="button" style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}} disabled={working}
          onClick={()=>{setSearch('');setReviewState('all');searchBox.current?.focus();}}>Clear deadline filters</button>}
        {filtersActive&&<p role="status">{visibleGroups.size
          ?visibleGroups.size+' of '+desk.groups.length+' loaded deadline groups match.'
          :'No loaded deadline groups match these filters.'}</p>}
      </div>}
      {desk.groups.map(g=><article key={g.due} hidden={!visibleGroups.has(g)} style={{paddingTop:space.md}}>
        <h4>{g.due} · {g.deadlines.length} open deadlines across {g.jobCount} {g.jobCount===1?'job':'jobs'}</h4>
        <p><strong>{g.current?status[g.current.decision]:g.history.length?'Source changed · review again':'Needs manager review'}</strong></p>
        {canWrite&&<button type="button" style={buttonStyles.secondary} disabled={loading||working}
          onClick={()=>void downloadHandoff(g)}>Download current internal deadline handoff</button>}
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
        {canWrite&&g.current&&g.deadlines.some(d=>d.kind==='inspection_correction'&&!g.followThrough?.some(t=>t.current&&t.correctionId===d.id))&&
          <details><summary>Assign correction follow-through</summary><form style={formStyle} onSubmit={e=>void handoff(e,g)}>
            <p>Uses the worker already assigned to that exact correction. Do not include details about other jobs.</p>
            <label>Exact correction <select name="correction" required defaultValue=""><option value="">Choose a correction</option>
              {g.deadlines.filter(d=>d.kind==='inspection_correction'&&!g.followThrough?.some(t=>t.current&&t.correctionId===d.id))
                .map(d=><option value={d.id} key={d.id}>{d.title} · v{d.version}</option>)}</select></label>
            <label>Follow-through instruction <textarea name="instruction" required minLength={6} maxLength={300}/></label>
            <button type="submit" style={buttonStyles.secondary} disabled={working}>Assign internal follow-through</button>
          </form></details>}
        {!!g.followThrough?.length&&<ul>{g.followThrough.map(task=><li key={task.id}>
          <p><strong>{task.current?'Current':'Historical'} follow-through · {task.status}</strong> · {task.instruction}</p>
          {task.workerNote&&<p>Worker response: {task.workerNote}</p>}
          {task.managerNote&&<p>Manager disposition: {task.managerNote}</p>}
          {canWrite&&task.current&&['acknowledged','returned'].includes(task.status)&&<form style={formStyle} onSubmit={e=>void resolve(e,g,task)}>
            <label>Manager disposition <textarea name="resolution" required minLength={6} maxLength={300}/></label>
            <button type="submit" style={buttonStyles.secondary} disabled={working||uncertainResolutions.has(task.id)}>Resolve reviewed coordination</button>
          </form>}
        </li>)}</ul>}
        {!!g.history.length&&<details><summary>Mixed deadline review history</summary><History reviews={g.history} currentId={g.current?.id}/></details>}
      </article>)}
      {!!desk.historical.length&&<details><summary>Dates that no longer have a mixed group</summary>
        {desk.historical.map(item=><section key={item.due}><h4>{item.due}</h4><History reviews={item.reviews}/></section>)}
      </details>}
    </>}
  </details>;
}

export function ConstructionDeadlineFollowThroughInbox({tenantId,canWrite}:{tenantId:string;canWrite:boolean}){
  const [opened,setOpened]=useState(false),[items,setItems]=useState<Task[]>(),[error,setError]=useState(''),[statusText,setStatusText]=useState('');
  const [epoch,bump]=useState(0),[working,setWorking]=useState(false),[needsReload,setNeedsReload]=useState(false);
  const pending=useRef(false),aborter=useRef<AbortController>();
  const base='/api/modules/permit-warranty/deadline-collisions/follow-through/';
  async function api<T>(suffix:string,opts:RequestInit={}){
    const check=()=>{if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the inbox.');};
    check();const r=await fetch(base+suffix,{...opts,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await r.json();check();
    if(!r.ok)throw new Error(typeof body.error==='string'?body.error:'The exact response could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const c=new AbortController();aborter.current=c;setItems(undefined);setError('');pending.current=false;setWorking(false);setNeedsReload(false);
    void api<{tasks:Task[]}>('inbox',{signal:c.signal}).then(v=>{if(!c.signal.aborted)setItems(v.tasks);})
      .catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not load assigned follow-through.');});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[opened,tenantId,epoch]);
  async function answer(e:FormEvent<HTMLFormElement>,task:Task){
    e.preventDefault();if(!canWrite||pending.current||needsReload||!aborter.current)return;
    const f=new FormData(e.currentTarget),{signal}=aborter.current;
    const action=f.get('action'),note=String(f.get('note')??'').trim();
    if(action!=='acknowledge'&&action!=='return')return;
    const status=action==='acknowledge'?'acknowledged':'returned';
    const matches=(row:Task|undefined):row is Task=>!!row&&row.current===true&&row.id===task.id&&
      row.version===task.version+1&&row.due===task.due&&row.projectId===task.projectId&&
      row.correctionId===task.correctionId&&row.correctionVersion===task.correctionVersion&&
      row.status===status&&row.workerNote===note;
    pending.current=true;setWorking(true);setError('');setStatusText('');
    try{
      let confirmed:Task|undefined;
      try{
        const result=await api<{task:Task}>(encodeURIComponent(task.id),{
          method:'PATCH',signal,body:JSON.stringify({expectedVersion:task.version,action,note}),
        });
        if(matches(result?.task))confirmed=result.task;
      }catch{
        // A response may have been lost after the server committed. Never replay the write.
      }
      if(signal.aborted)return;
      if(!confirmed){
        const fresh=await api<{tasks:Task[]}>('inbox',{signal});
        const rows=fresh.tasks.filter(row=>row.id===task.id);
        if(rows.length===1&&matches(rows[0]))confirmed=rows[0];
      }
      if(signal.aborted)return;
      if(!confirmed)throw new Error('No exact response');
      const receipt=confirmed;
      setItems(before=>before?.map(row=>row.id===task.id&&row.version===task.version?receipt:row));
      setStatusText('Response recorded. No deadline changed and nobody was notified.');
    }catch{
      if(!signal.aborted){
        setNeedsReload(true);
        setError('No response could be confirmed. Copy your note if needed, then reload your assignments before trying again.');
      }
    }finally{if(!signal.aborted){pending.current=false;setWorking(false);}}
  }
  return <details style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}} onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>My assigned deadline follow-through</summary>
    <p>Respond to an internal coordination request on your assigned correction. This does not change an official deadline or record an inspection result.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>bump(n=>n+1)}>Reload my assignments</button>
    {error&&<p role="alert">{error}</p>}{statusText&&<p role="status">{statusText}</p>}
    {items?.length===0&&<p>No deadline follow-through assigned to you.</p>}
    {items?.map(t=><article key={t.id}><h4>{t.due} · {t.current?t.status:'Historical'}</h4><p>{t.instruction}</p>
      {t.workerNote&&<p>Your response: {t.workerNote}</p>}{t.managerNote&&<p>Manager disposition: {t.managerNote}</p>}
      {canWrite&&t.current&&t.status==='assigned'&&<form style={formStyle} onSubmit={e=>void answer(e,t)}>
        <label>Your action <select name="action" required defaultValue=""><option value="">Choose response</option>
          <option value="acknowledge">Acknowledge assigned coordination</option><option value="return">Return to manager</option></select></label>
        <label>Response note <textarea name="note" required minLength={6} maxLength={300}/></label>
        <button type="submit" style={buttonStyles.secondary} disabled={working||needsReload}>Record my follow-through response</button>
      </form>}
    </article>)}
  </details>;
}
