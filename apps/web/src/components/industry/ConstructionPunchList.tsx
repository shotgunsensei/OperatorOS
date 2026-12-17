'use client';

import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Fields=Record<string,string|number|boolean|null>;
type Evidence={id:string;title:string;data:Fields};
type Review={id:string;status:'returned'|'accepted'|'reopened';attempt:number;reviewNote:string;afterReference:string;reviewedAt:string};
type Handoff={id:string;recordedAt:string;oldAssigneeId:string;newAssigneeId:string;reason:string};
type Punch={id:string;title:string;status:'open'|'ready'|'rework'|'accepted';version:number;data:Fields;canSubmit:boolean;canAccept:boolean;canReassign?:boolean;needsFreshProof?:boolean;reopenAcceptanceId?:string|null;reviewHistory?:Review[];handoffs?:Handoff[]};
type Team={id:string;name:string};
type PunchFilter='all'|'active'|'ready'|'accepted';
const matches=(row:Punch,filter:PunchFilter)=>filter==='all'||
  (filter==='active'?(row.status==='open'||row.status==='rework'):row.status===filter);
const stages={open:'Assigned',ready:'Ready for acceptance',rework:'Returned for rework',accepted:'Accepted'};
const desk={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const form={display:'grid',gap:space.sm,maxWidth:'38rem'};
const val=(f:FormData,key:string)=>String(f.get(key)??'').trim();

export function ConstructionPunchList({tenantId,projectId,canManage,canWrite,evidence,focusId}:{
  tenantId:string;projectId:string;canManage:boolean;canWrite:boolean;evidence:Evidence[];focusId?:string;
}){
  const [records,setRecords]=useState<Punch[]>();
  const [filter,setFilter]=useState<PunchFilter>('all');
  const [search,setSearch]=useState('');
  const searchInput=useRef<HTMLInputElement>(null);
  const searchScopeId=useId();
  const [team,setTeam]=useState<Team[]>([]);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const request=useRef<AbortController>();
  const inFlight=useRef(false);
  const retry=useRef<{key:string;id:string}>();
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  const access=(options:RequestInit={})=>({...options,cache:'no-store' as const,credentials:'include' as const,
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
  const sources=evidence.filter(e=>typeof e.data.reference==='string'&&!!e.data.reference.trim()&&
    ['photo_reference','report_reference','correction'].includes(String(e.data.category)));

  useEffect(()=>{
    const ctrl=new AbortController();request.current=ctrl;inFlight.current=false;retry.current=undefined;
    setRecords(undefined);setFilter('all');setSearch('');setTeam([]);setError('');setMessage('');setWorking(false);
    async function initial(){
      try{
        const get=async(path:string)=>{
          if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
          const reply=await fetch(base+path,{signal:ctrl.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
          const body=await reply.json();
          if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
          if(!reply.ok)throw new Error(typeof body.error==='string'?body.error:'The punch list did not load.');
          return body;
        };
        const index=await get('/punch-list');
        if(!ctrl.signal.aborted)setRecords(index.records);
        if(canManage&&canWrite){
          const roster=await get('/inspection-corrections/team');
          if(!ctrl.signal.aborted)setTeam(roster.team);
        }
      }catch(e){if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'The punch list did not load.');}
    }
    void initial();
    return()=>ctrl.abort();
  },[base,tenantId,canManage,canWrite]);

  useEffect(()=>{if(focusId&&records?.some(r=>r.id===focusId))document.getElementById('construction-record-'+focusId)?.focus();},[focusId,records]);

  async function save(e:FormEvent<HTMLFormElement>,path:string,data:(f:FormData)=>Record<string,string|number>,ok:string){
    e.preventDefault();
    if(inFlight.current||!request.current)return;
    const {signal}=request.current,target=e.currentTarget, fields=new FormData(target);
    const existing=path.length>0;
    const check=()=>{if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');};
    const refresh=async()=>{
      check();const response=await fetch(base+'/punch-list',access({signal})),packet=await response.json();
      check();
      if(response.ok&&!signal.aborted)setRecords(packet.records);
      else if(!signal.aborted)throw new Error('The saved view could not be refreshed.');
    };
    inFlight.current=true;setWorking(true);setError('');setMessage('');
    try{
      check();
      let payload=data(fields);
      if(!existing){
        const key=JSON.stringify(payload);
        if(retry.current?.key!==key)retry.current={key,id:crypto.randomUUID()};
        payload={...payload,requestId:retry.current.id};
      }
      const response=await fetch(base+'/punch-list'+path,access({signal,method:existing?'PATCH':'POST',body:JSON.stringify(payload)}));
      const packet=await response.json();
      check();
      if(!response.ok)throw new Error(typeof packet.error==='string'?packet.error:'The punch update did not complete.');
      if(signal.aborted)return;
      if(!existing)retry.current=undefined;
      target.reset();setMessage(ok);
      await refresh();
    }catch(e){
      if(!signal.aborted){
        setError(e instanceof Error?e.message:'The punch update could not be confirmed.');
        try{await refresh();}catch{/* Do not infer pending state. */}
      }
    }finally{if(!signal.aborted){inFlight.current=false;setWorking(false);}}
  }
  if(!canManage&&records?.length===0&&!error)return null;
  const terms=search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchIds=new Set(records?.filter(row=>{
    if(!matches(row,filter))return false;
    if(!terms.length)return true;
    const assignee=team.find(person=>person.id===row.data.assigneeId);
    const visibleFields=[row.title,row.data.location,row.data.trade,assignee?.name]
      .filter(value=>typeof value==='string').join(' ').toLowerCase();
    return terms.every(term=>visibleFields.includes(term));
  }).map(row=>row.id));
  const pinned=records?.some(row=>row.id===focusId&&!matchIds.has(row.id))??false;
  return <section aria-label="Field punch list" style={desk}>
    <h3>Field punch list</h3>
    <small>Attach references already recorded in this job’s inspection evidence register. The original photos or PDFs are not uploaded here.</small>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {records?.length===0&&<p>No punch items yet.</p>}
    {!!records?.length&&<div style={form}>
      <label>Filter loaded punch items <select value={filter} onChange={e=>setFilter(e.target.value as PunchFilter)}
        disabled={working} style={{minHeight:44,maxWidth:'100%'}}>
        <option value="all">All loaded items</option>
        <option value="active">Assigned or returned for rework</option>
        <option value="ready">Ready for acceptance</option>
        <option value="accepted">Accepted</option>
      </select></label>
      <label>Find loaded punch items
        <input ref={searchInput} type="search" value={search} maxLength={120}
          aria-describedby={searchScopeId} placeholder="Issue, room, or trade"
          disabled={working} onChange={e=>setSearch(e.target.value)}
          style={{display:'block',width:'100%',boxSizing:'border-box',minHeight:44}}/>
      </label>
      <small id={searchScopeId}>Search this job’s loaded items by issue, location, trade, or a visible worker name.</small>
      {search&&<div><button type="button" style={buttonStyles.secondary} disabled={working}
        onClick={()=>{setSearch('');searchInput.current?.focus();}}>Clear punch search</button></div>}
      <small aria-live="polite">{matchIds.size} of {records.length} loaded items match.{pinned?' The linked item also stays visible.':''}</small>
      {!matchIds.size&&<p>{terms.length?'No loaded punch items match this search and stage.':'No loaded punch items match this filter.'}</p>}
    </div>}
    {canManage&&canWrite&&team.length>0&&(sources.length?<details>
      <summary>Add a punch item</summary>
      <form style={form} onSubmit={e=>void save(e,'',f=>({title:val(f,'title'),location:val(f,'location'),trade:val(f,'trade'),
        assigneeId:val(f,'assignee'),beforeEvidenceId:val(f,'before'),instructions:val(f,'instructions')}),'Punch item assigned.')}>
        <label>Issue to correct <input name="title" required minLength={2} maxLength={160}/></label>
        <label>Job location or room <input name="location" required maxLength={180}/></label>
        <label>Trade <input name="trade" required maxLength={120}/></label>
        <label>Named worker <select name="assignee" required defaultValue=""><option value="" disabled>Select a worker</option>
          {team.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <label>Before-work reference <select name="before" required defaultValue=""><option value="" disabled>Select existing proof</option>
          {sources.map(src=><option key={src.id} value={src.id}>{src.title} · {String(src.data.reference)}</option>)}</select></label>
        <label>Work instructions <textarea name="instructions" required maxLength={750}/></label>
        <button type="submit" style={buttonStyles.secondary} disabled={working}>Assign punch item</button>
      </form>
    </details>:<p>Add a photo, report, or correction reference to this job’s inspection register before assigning punch work.</p>)}
    {records?.map(row=>{
      const m=team.find(person=>person.id===row.data.assigneeId);
      const after=sources.filter(src=>src.id!==row.data.beforeEvidenceId&&src.id!==row.data.lastReturnedEvidenceId&&String(src.data.observed)>=String(row.data.beforeObserved));
      const visible=row.id===focusId||matchIds.has(row.id);
      return <article key={row.id} hidden={!visible} style={{...form,display:visible?'grid':'none',paddingBlock:space.sm,borderTop:'1px solid currentColor'}}>
        <h4 id={'construction-record-'+row.id} tabIndex={-1}>{row.title} · {stages[row.status]}</h4>
        <p>{String(row.data.location)} · {String(row.data.trade)}{m?' · Assigned to '+m.name:''}</p>
        <p>{String(row.data.instructions)}</p>
        <small>Before-work reference: {String(row.data.beforeReference)} · {String(row.data.beforeObserved)}</small>
        {row.data.afterReference&&<small>After-work reference: {String(row.data.afterReference)} · {String(row.data.afterObserved)}</small>}
        {row.status==='rework'&&<p>Rework requested: {String(row.data.reviewNote)}</p>}
        {row.reviewHistory?.length?<details><summary>Independent review history ({row.reviewHistory.length})</summary>
          <ol>{row.reviewHistory.map(decision=><li key={decision.id}>
            <strong>Attempt {decision.attempt} · {decision.status==='returned'?'Returned for rework':decision.status==='reopened'?'Recurring defect reopened':'Accepted'}</strong>
            <p>{decision.reviewNote}</p><small>Reviewed after-work reference: {decision.afterReference}</small>
          </li>)}</ol>
        </details>:null}
        {!!row.handoffs?.length&&<details><summary>Assignment history ({row.handoffs.length})</summary>
          <ol>{row.handoffs.map(h=><li key={h.id}>
            <strong>{team.find(person=>person.id===h.oldAssigneeId)?.name??'Prior team member'} → {team.find(person=>person.id===h.newAssigneeId)?.name??'Replacement team member'}</strong>
            <p>{h.reason}</p><small>{h.recordedAt}</small>
          </li>)}</ol>
        </details>}
        {canManage&&canWrite&&row.canReassign&&team.some(person=>person.id!==row.data.assigneeId)&&<details><summary>Reassign open punch work</summary>
          <form key={row.version} style={form} onSubmit={e=>void save(e,'/'+row.id,f=>({action:'reassign',expectedVersion:row.version,
            expectedAssigneeId:String(row.data.assigneeId),assigneeId:val(f,'assignee'),reason:val(f,'reason')}),
            'Punch work reassigned. The new worker must record fresh after-work proof.')}>
            <label>Replacement worker <select name="assignee" required defaultValue=""><option value="" disabled>Select a different worker</option>
              {team.filter(person=>person.id!==row.data.assigneeId).map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
            <label>Why this assignment is changing <textarea name="reason" minLength={4} maxLength={750} required/></label>
            <button style={buttonStyles.secondary} disabled={working} type="submit">Confirm exact new assignment</button>
          </form>
        </details>}
        {row.status==='accepted'&&<p>Accepted notes: {String(row.data.acceptance)}</p>}
        {canManage&&canWrite&&row.status==='accepted'&&row.reopenAcceptanceId&&<details><summary>Reopen recurring defect</summary>
          <form key={row.version} style={form} onSubmit={e=>void save(e,'/'+row.id,f=>({action:'reopen',expectedVersion:row.version,
            expectedAcceptanceId:String(row.reopenAcceptanceId),reason:val(f,'recurrence')}),
            'Recurring defect reopened. Prior acceptance remains in history. Fresh after-work proof is required.')}>
            <p>Keep the original location, trade and owner. This returns the work to rework and blocks a new closeout until independently accepted again.</p>
            <label>What recurred <textarea name="recurrence" minLength={4} maxLength={750} required/></label>
            <button type="submit" style={buttonStyles.secondary} disabled={working}>Reopen exact accepted punch item</button>
          </form>
        </details>}
        {canWrite&&row.canSubmit&&row.data.lastReopenId&&<p>Record new after-work evidence after this defect was reopened.</p>}
        {row.canSubmit&&row.needsFreshProof&&<small>For this handoff, record your own new after-work reference before submitting.</small>}
        {canWrite&&row.canSubmit&&(after.length?<form style={form}
          onSubmit={e=>void save(e,'/'+row.id,f=>({action:'submit',expectedVersion:row.version,afterEvidenceId:val(f,'after')}),'After-work proof recorded.')}>
          <label>Your after-work reference <select name="after" required defaultValue=""><option value="" disabled>Select your recorded proof</option>
            {after.map(src=><option key={src.id} value={src.id}>{src.title} · {String(src.data.reference)}</option>)}</select></label>
          <button style={buttonStyles.secondary} disabled={working} type="submit">Submit punch work</button>
        </form>:<p>Record your own after-work photo, report, or correction reference in the inspection register first.</p>)}
        {canWrite&&row.canAccept&&<form style={form}
          onSubmit={e=>void save(e,'/'+row.id,f=>({action:'accept',expectedVersion:row.version,acceptance:val(f,'acceptance')}),'Punch work accepted.')}>
          <label>Independent acceptance notes <textarea name="acceptance" required maxLength={750}/></label>
          <button style={buttonStyles.secondary} disabled={working} type="submit">Accept punch work</button>
        </form>}
        {canWrite&&row.canAccept&&<details><summary>Return for rework</summary>
          <form style={form}
            onSubmit={e=>void save(e,'/'+row.id,f=>({action:'return',expectedVersion:row.version,reason:val(f,'reason')}),'Punch work returned. Prior proof and review were kept.')}>
            <label>What needs to change <textarea name="reason" required maxLength={750}/></label>
            <button style={buttonStyles.secondary} disabled={working} type="submit">Return punch work to the worker</button>
          </form>
        </details>}
        {row.status==='ready'&&canManage&&!row.canAccept&&<p>A different manager must review this work.</p>}
      </article>;
    })}
  </section>;
}
