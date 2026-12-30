'use client';

import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {exactPunchChange} from './permit-punch-mutation-receipt';
import {ConstructionPunchDiscoveryGroup} from './ConstructionPunchDiscoveryGroup';
import {ConstructionPunchDiscovery} from './ConstructionPunchDiscovery';
import {ConstructionPunchSchedule} from './ConstructionPunchSchedule';
import {ConstructionPunchWalkthrough} from './ConstructionPunchWalkthrough';
import {ConstructionPunchBatch} from './ConstructionPunchBatch';
import {punchRoomOptions,punchRoomMatches,nextPunchRoom} from './permit-punch-room-worklist';

type Fields=Record<string,string|number|boolean|null>;
type Evidence={id:string;title:string;data:Fields};
type Review={id:string;status:'returned'|'accepted'|'reopened';attempt:number;reviewNote:string;afterReference:string;reviewedAt:string};
type Handoff={id:string;recordedAt:string;oldAssigneeId:string;newAssigneeId:string;reason:string};
type Punch={id:string;title:string;status:'open'|'ready'|'rework'|'accepted';version:number;data:Fields;canSubmit:boolean;canAccept:boolean;canReportBlocker?:boolean;canResolveBlocker?:boolean;canReassign?:boolean;needsFreshProof?:boolean;reopenAcceptanceId?:string|null;reviewHistory?:Review[];handoffs?:Handoff[]};
type Team={id:string;name:string};
type Intake={title:string;location:string;trade:string;assigneeId:string;beforeEvidenceId:string;instructions:string;requestId:string};
const trades=['Electrical','Plumbing','HVAC','Drywall','Paint','Trim','Flooring','General'];
type PunchFilter='all'|'active'|'ready'|'accepted';
const matches=(row:Punch,filter:PunchFilter)=>filter==='all'||
  (filter==='active'?(row.status==='open'||row.status==='rework'):row.status===filter);
const stages={open:'Assigned',ready:'Ready for acceptance',rework:'Returned for rework',accepted:'Accepted'};
const desk={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const form={display:'grid',gap:space.sm,maxWidth:'38rem'};
const val=(f:FormData,key:string)=>String(f.get(key)??'').trim();

export function ConstructionPunchList({tenantId,projectId,canManage,canWrite,evidence,focusId,inspections=[]}:{
  tenantId:string;projectId:string;canManage:boolean;canWrite:boolean;evidence:Evidence[];focusId?:string;inspections?:{id:string;title:string;version:number;permitVersion:number}[];
}){
  const [records,setRecords]=useState<Punch[]>();
  const [filter,setFilter]=useState<PunchFilter>('all');
  const [roomFilter,setRoomFilter]=useState('all');
  const roomInput=useRef<HTMLSelectElement>(null);
  const [search,setSearch]=useState('');
  const searchInput=useRef<HTMLInputElement>(null);
  const searchScopeId=useId();
  const [team,setTeam]=useState<Team[]>([]);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const [batchWorking,setBatchWorking]=useState(false);
  const [walkWorking,setWalkWorking]=useState(false),[discoveryWorking,setDiscoveryWorking]=useState(false),[discoveryGroupWorking,setDiscoveryGroupWorking]=useState(false);
  const request=useRef<AbortController>();
  const inFlight=useRef(false);
  const intake=useRef<{payload:Intake;keep:boolean;reference:string;observed:string}>();
  const [intakePending,setIntakePending]=useState(false);
  const pendingChange=useRef<{before:Punch;payload:Record<string,string|number>;success:string;form:HTMLFormElement}>();
  const [changePending,setChangePending]=useState(false);
  const [beforeSearch,setBeforeSearch]=useState(''),[beforeId,setBeforeId]=useState('');
  const tradeInput=useRef<HTMLInputElement>(null);
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  const access=(options:RequestInit={})=>({...options,cache:'no-store' as const,credentials:'include' as const,
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
  const sources=evidence.filter(e=>typeof e.data.reference==='string'&&!!e.data.reference.trim()&&
    ['photo_reference','report_reference','correction'].includes(String(e.data.category)));

  const workerLabel=(m:Team)=>team.filter(person=>person.name===m.name).length>1?m.name+' · '+m.id:m.name;
  const normalizedEvidenceQuery=beforeSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const beforeSources=sources.filter(src=>src.id===beforeId||normalizedEvidenceQuery.every(term=>
    [src.title,src.data.reference,src.data.observed,src.data.category].join(' ').toLowerCase().includes(term)));

  useEffect(()=>{
    const ctrl=new AbortController();request.current=ctrl;inFlight.current=false;intake.current=undefined;setIntakePending(false);pendingChange.current=undefined;setChangePending(false);setBeforeSearch('');setBeforeId('');
    setRecords(undefined);setFilter('all');setRoomFilter('all');setSearch('');setTeam([]);setError('');setMessage('');setWorking(false);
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

  async function readCurrent(signal:AbortSignal):Promise<Punch[]>{
    if(signal.aborted||getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
    const response=await fetch(base+'/punch-list',access({signal})),packet=await response.json();
    if(signal.aborted||getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
    if(!response.ok||!Array.isArray(packet.records))throw new Error('The current punch list could not be refreshed.');
    return packet.records;
  }
  async function checkChange(signal:AbortSignal,writeError:string){
    const pending=pendingChange.current;
    if(!pending)return;
    const latest=await readCurrent(signal);
    if(signal.aborted)return;
    setRecords(latest);
    pendingChange.current=undefined;setChangePending(false);
    if(exactPunchChange(pending.before,pending.payload,latest,projectId)){
      pending.form.reset();setMessage(pending.success);setError('');
    }else{
      setError(writeError||'The exact punch update was not confirmed. The current list was refreshed. Review the item before submitting again.');
    }
  }
  async function reloadChange(){
    if(inFlight.current||!request.current||!pendingChange.current)return;
    const {signal}=request.current;
    inFlight.current=true;setWorking(true);setError('');setMessage('');
    try{await checkChange(signal,'');}
    catch{if(!signal.aborted)setError('The update is still unconfirmed. Reload the current punch list before another change.');}
    finally{if(!signal.aborted){inFlight.current=false;setWorking(false);}}
  }
  async function save(e:FormEvent<HTMLFormElement>,before:Punch,data:(f:FormData)=>Record<string,string|number>,ok:string){
    e.preventDefault();
    if(!canWrite||batchWorking||walkWorking||discoveryWorking||discoveryGroupWorking||inFlight.current||intake.current||pendingChange.current||!request.current||getActiveTenantId()!==tenantId)return;
    const {signal}=request.current,target=e.currentTarget,fields=new FormData(target);
    const current=records?.find(row=>row.id===before.id);
    if(!current||current.version!==before.version||current.status!==before.status||current.data.projectId!==projectId)return;
    const payload=data(fields);
    pendingChange.current={before,payload,success:ok,form:target};setChangePending(true);
    inFlight.current=true;setWorking(true);setError('');setMessage('');
    let writeError='';
    try{
      try{
        const response=await fetch(base+'/punch-list/'+encodeURIComponent(before.id),access({signal,method:'PATCH',body:JSON.stringify(payload)}));
        if(!response.ok){
          const packet=await response.json();
          writeError=typeof packet.error==='string'?packet.error:'The punch update was rejected. Review the current item.';
        }
      }catch{/* A lost response does not prove failure; read the actual current job. */}
      if(!signal.aborted)await checkChange(signal,writeError);
    }catch{
      if(!signal.aborted)setError('The update is unconfirmed. Reload the current punch list before another change. No update will be sent again automatically.');
    }finally{if(!signal.aborted){inFlight.current=false;setWorking(false);}}
  }
  async function assign(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!canManage||!canWrite||batchWorking||walkWorking||discoveryWorking||discoveryGroupWorking||inFlight.current||pendingChange.current||!request.current||getActiveTenantId()!==tenantId)return;
    const target=e.currentTarget,{signal}=request.current;
    const isRetry=!!intake.current;
    if(!intake.current){
      const fields=new FormData(target),source=sources.find(src=>src.id===beforeId);
      const assigneeId=val(fields,'assignee');
      if(!source||!team.some(m=>m.id===assigneeId))return;
      intake.current={payload:{title:val(fields,'title'),location:val(fields,'location'),trade:val(fields,'trade'),
        assigneeId,beforeEvidenceId:source.id,instructions:val(fields,'instructions'),requestId:crypto.randomUUID()},
        keep:fields.has('keepContext'),reference:String(source.data.reference),observed:String(source.data.observed)};
    }
    const pending=intake.current, payload=pending.payload;
    const matches=(record:Punch|undefined)=>!!record&&typeof record.id==='string'&&!!record.id&&
      Number.isSafeInteger(record.version)&&record.version>0&&record.status==='open'&&record.title===payload.title&&
      record.data?.projectId===projectId&&record.data.location===payload.location&&record.data.trade===payload.trade&&
      record.data.assigneeId===payload.assigneeId&&record.data.beforeEvidenceId===payload.beforeEvidenceId&&
      record.data.beforeReference===pending.reference&&record.data.beforeObserved===pending.observed&&record.data.instructions===payload.instructions;
    const check=()=>{if(signal.aborted||getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');};
    inFlight.current=true;setWorking(true);setIntakePending(true);setError('');setMessage('');
    try{
      check();
      const response=await fetch(base+'/punch-list',access({signal,method:'POST',body:JSON.stringify(payload)}));
      const packet=await response.json();check();
      if(!response.ok){
        // An initial explicit validation rejection did not accept an assignment.
        // Prior uncertain attempts remain pinned to the original request.
        if(!isRetry&&[400,403,404,409].includes(response.status)){
          intake.current=undefined;setIntakePending(false);
        }
        throw new Error(typeof packet.error==='string'?packet.error:'The punch assignment did not complete.');
      }
      const returned=packet.record as Punch|undefined;
      if(!matches(returned))throw new Error('The assignment receipt did not match this item.');
      const reply=await fetch(base+'/punch-list',access({signal})),index=await reply.json();check();
      if(!reply.ok||!Array.isArray(index.records))throw new Error('The saved punch list could not be refreshed.');
      const exact=index.records.filter((row:Punch)=>row.id===returned!.id);
      setRecords(index.records);
      if(exact.length!==1||!matches(exact[0])||exact[0].version!==returned!.version)
        throw new Error('The exact assignment is not current in the punch list.');
      intake.current=undefined;setIntakePending(false);target.reset();setBeforeSearch('');setBeforeId('');
      if(pending.keep){
        for(const [name,value] of Object.entries({location:payload.location,trade:payload.trade,assignee:payload.assigneeId})){
          const field=target.elements.namedItem(name);
          if(field instanceof HTMLInputElement||field instanceof HTMLSelectElement)field.value=value;
        }
        const keep=target.elements.namedItem('keepContext');if(keep instanceof HTMLInputElement)keep.checked=true;
      }
      setMessage('Punch item assigned.');
    }catch(err){
      if(!signal.aborted)setError(intake.current?'Assignment not yet confirmed. Retry this exact item before starting another.':
        err instanceof Error?err.message:'The punch assignment did not complete.');
    }finally{if(!signal.aborted){inFlight.current=false;setWorking(false);}}
  }
  if(!canManage&&records?.length===0&&!error)return null;
  const terms=search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const searched=(records??[]).filter(row=>{
    if(row.data.projectId!==projectId)return false;
    if(!terms.length)return true;
    const assignee=team.find(person=>person.id===row.data.assigneeId);
    const visibleFields=[row.title,row.data.location,row.data.trade,assignee?.name]
      .filter(value=>typeof value==='string').join(' ').toLowerCase();
    return terms.every(term=>visibleFields.includes(term));
  });
  const rooms=punchRoomOptions(searched,projectId);
  const selectedRoom=rooms.find(room=>room.key===roomFilter);
  const nextRoom=nextPunchRoom(rooms,roomFilter,filter);
  const matchIds=new Set(searched.filter(row=>matches(row,filter)&&punchRoomMatches(row.data.location,roomFilter)).map(row=>row.id));
  const pinned=records?.some(row=>row.id===focusId&&!matchIds.has(row.id))??false;
  return <section aria-label="Field punch list" style={desk}>
    <h3>Field punch list</h3>
    <small>Attach references already recorded in this job’s inspection evidence register. The original photos or PDFs are not uploaded here.</small>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {changePending&&<button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void reloadChange()}>Reload current punch list to confirm</button>}
    {records?.length===0&&<p>No punch items yet.</p>}
    {!!records?.length&&<div style={form}>
      <label>Filter loaded punch items <select value={filter} onChange={e=>setFilter(e.target.value as PunchFilter)}
        disabled={working||intakePending||changePending} style={{minHeight:44,maxWidth:'100%'}}>
        <option value="all">All loaded items</option>
        <option value="active">Assigned or returned for rework</option>
        <option value="ready">Ready for acceptance</option>
        <option value="accepted">Accepted</option>
      </select></label>
      <label>Walkthrough location
        <select ref={roomInput} value={roomFilter} disabled={working||intakePending||changePending}
          onChange={e=>setRoomFilter(e.currentTarget.value)} style={{display:'block',width:'100%',minHeight:44}}>
          <option value="all">All recorded locations</option>
          {roomFilter!=='all'&&!selectedRoom&&<option value={roomFilter}>Previously selected location (no search matches)</option>}
          {rooms.map(room=><option key={room.key} value={room.key}>{room.name} · {room.active} assigned/rework · {room.ready} awaiting review · {room.accepted} accepted</option>)}
        </select>
      </label>
      <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!nextRoom||working||intakePending||changePending}
          onClick={()=>{if(nextRoom){setRoomFilter(nextRoom);roomInput.current?.focus();}}}>Next matching location</button>
        {roomFilter!=='all'&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||intakePending||changePending}
          onClick={()=>{setRoomFilter('all');roomInput.current?.focus();}}>All locations</button>}
      </div>
      {selectedRoom&&<small aria-live="polite">{selectedRoom.name}: {selectedRoom.active} assigned/rework, {selectedRoom.ready} awaiting independent review, {selectedRoom.accepted} accepted. Counts reflect loaded search results.</small>}
      <label>Find loaded punch items
        <input ref={searchInput} type="search" value={search} maxLength={120}
          aria-describedby={searchScopeId} placeholder="Issue, room, or trade"
          disabled={working||changePending} onChange={e=>setSearch(e.target.value)}
          style={{display:'block',width:'100%',boxSizing:'border-box',minHeight:44}}/>
      </label>
      <small id={searchScopeId}>Search this job’s loaded items by issue, location, trade, or a visible worker name.</small>
      {search&&<div><button type="button" style={buttonStyles.secondary} disabled={working||changePending}
        onClick={()=>{setSearch('');searchInput.current?.focus();}}>Clear punch search</button></div>}
      <small aria-live="polite">{matchIds.size} of {records.length} loaded items match.{pinned?' The linked item also stays visible.':''}</small>
      {!matchIds.size&&<p>{terms.length?'No loaded punch items match this search and stage.':'No loaded punch items match this filter.'}</p>}
    </div>}
    {canManage&&canWrite&&team.length>0&&inspections.length>0&&<ConstructionPunchDiscovery key={'discovery:'+tenantId+':'+projectId} tenantId={tenantId} projectId={projectId} inspections={inspections} team={team} disabled={working||intakePending||changePending||batchWorking||walkWorking||discoveryGroupWorking} onBusy={setDiscoveryWorking} onRefresh={async()=>{if(!request.current)throw Error('Job changed.');setRecords(await readCurrent(request.current.signal));}}/>}
    {canManage&&canWrite&&team.length>0&&inspections.length>0&&<ConstructionPunchDiscoveryGroup key={'discovery-group:'+tenantId+':'+projectId} tenantId={tenantId} projectId={projectId} inspections={inspections} team={team} disabled={working||intakePending||changePending||batchWorking||walkWorking||discoveryWorking} onBusy={setDiscoveryGroupWorking} onRefresh={async()=>{if(!request.current)throw Error('Job changed.');setRecords(await readCurrent(request.current.signal));}}/>}
    {canManage&&canWrite&&records&&<ConstructionPunchBatch key={'batch:'+tenantId+':'+projectId} tenantId={tenantId} projectId={projectId} records={records.filter(r=>matchIds.has(r.id))} team={team} disabled={working||intakePending||changePending||walkWorking||discoveryWorking||discoveryGroupWorking} onBusy={setBatchWorking} onRefresh={async()=>{if(!request.current)throw Error('Job changed.');const latest=await readCurrent(request.current.signal);setRecords(latest);}}/>}
    {canManage&&canWrite&&team.length>0&&sources.length>=2&&<ConstructionPunchWalkthrough key={'walk:'+tenantId+':'+projectId} tenantId={tenantId} projectId={projectId} team={team} evidence={sources} disabled={working||intakePending||changePending||batchWorking||discoveryWorking||discoveryGroupWorking} onBusy={setWalkWorking} onRefresh={async()=>{if(!request.current)throw Error('Job changed.');setRecords(await readCurrent(request.current.signal));}}/>}
    {canManage&&canWrite&&team.length>0&&(sources.length?<details>
      <summary>Add a punch item</summary>
      <form style={form} onSubmit={e=>void assign(e)}>
        <fieldset disabled={working||intakePending||changePending} style={{...form,minWidth:0,border:0,padding:0,margin:0}}>
          <label>Issue to correct <input name="title" required minLength={2} maxLength={160}/></label>
          <label>Job location or room <input name="location" required maxLength={180}/></label>
          <label>Trade <input ref={tradeInput} name="trade" required maxLength={120}/></label>
          <div role="group" aria-label="Quick trade choices" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
            {trades.map(trade=><button key={trade} type="button" style={{...buttonStyles.secondary,minHeight:44}}
              onClick={()=>{if(tradeInput.current){tradeInput.current.value=trade;tradeInput.current.focus();}}}>{trade}</button>)}
          </div>
          <label>Named worker <select name="assignee" disabled={working||changePending} required defaultValue=""><option value="" disabled>Select a worker</option>
            {team.map(m=><option key={m.id} value={m.id}>{workerLabel(m)}</option>)}</select></label>
          <label>Find before-work reference <input type="search" value={beforeSearch} maxLength={120} placeholder="Photo, report, date or reference"
            onChange={e=>setBeforeSearch(e.target.value)} style={{minHeight:44,width:'100%',boxSizing:'border-box'}}/></label>
          <label>Before-work reference <select aria-label="Before-work reference" name="before" required value={beforeId} onChange={e=>setBeforeId(e.target.value)} style={{maxWidth:'100%'}}>
            <option value="" disabled>Select existing proof</option>
            {beforeSources.map(src=><option key={src.id} value={src.id}>{src.title} · {String(src.data.reference)}</option>)}</select></label>
          <small>{beforeSources.length} matching or selected references. The selected reference stays visible while searching.</small>
          <label>Work instructions <textarea name="instructions" required maxLength={750}/></label>
          <label><input type="checkbox" name="keepContext"/> Keep room, trade and worker for the next item</label>
          <small>Each new item needs its own issue, proof and instructions.</small>
        </fieldset>
        {intakePending&&<p>The original assignment is held for confirmation. Retrying submits the same request, not a new item.</p>}
        <button type="submit" style={buttonStyles.secondary} disabled={working||changePending}>{intakePending?'Retry exact assignment':'Assign punch item'}</button>
      </form>
    </details>:<p>Add a photo, report, or correction reference to this job’s inspection register before assigning punch work.</p>)}
    {records?.map(row=>{
      const m=team.find(person=>person.id===row.data.assigneeId);
      const after=sources.filter(src=>src.id!==row.data.beforeEvidenceId&&src.id!==row.data.lastReturnedEvidenceId&&String(src.data.observed)>=String(row.data.beforeObserved));
      const visible=row.id===focusId||matchIds.has(row.id);
      return <article key={row.id} hidden={!visible} style={{...form,display:visible?'grid':'none',paddingBlock:space.sm,borderTop:'1px solid currentColor'}}>
        <h4 id={'construction-record-'+row.id} tabIndex={-1}>{row.title} · {stages[row.status]}</h4>
        <p>{String(row.data.location)} · {String(row.data.trade)}{m?' · Assigned to '+workerLabel(m):''}</p>
        <p>{String(row.data.instructions)}</p>
        {row.data.workDueOn&&<p><strong>Internal due {String(row.data.workDueOn)} · {String(row.data.workPriority)}</strong>{row.data.workPlanResponse==='needs_coordination'?' · Worker needs coordination':row.data.workPlanResponse==='can_meet'?' · Worker can meet date':''}</p>}
        {['open','rework'].includes(row.status)&&<ConstructionPunchSchedule tenantId={tenantId} projectId={projectId} punchId={row.id} canWrite={canWrite} disabled={working||intakePending||changePending||batchWorking||walkWorking||discoveryWorking||discoveryGroupWorking} onSaved={()=>{const ctrl=request.current;if(ctrl)void readCurrent(ctrl.signal).then(next=>{if(request.current===ctrl&&!ctrl.signal.aborted&&getActiveTenantId()===tenantId)setRecords(next);}).catch(()=>{if(request.current===ctrl&&!ctrl.signal.aborted)setError('Schedule saved; refresh the punch list before another change.');});}}/>}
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
          <form key={row.version} style={form} onSubmit={e=>void save(e,row,f=>({action:'reassign',expectedVersion:row.version,
            expectedAssigneeId:String(row.data.assigneeId),assigneeId:val(f,'assignee'),reason:val(f,'reason')}),
            'Punch work reassigned. The new worker must record fresh after-work proof.')}>
            <label>Replacement worker <select name="assignee" disabled={working||intakePending||changePending} required defaultValue=""><option value="" disabled>Select a different worker</option>
              {team.filter(person=>person.id!==row.data.assigneeId).map(person=><option key={person.id} value={person.id}>{workerLabel(person)}</option>)}</select></label>
            <label>Why this assignment is changing <textarea name="reason" minLength={4} maxLength={750} disabled={working||intakePending||changePending} required/></label>
            <button style={buttonStyles.secondary} disabled={working||intakePending||changePending} type="submit">Confirm exact new assignment</button>
          </form>
        </details>}
        {row.data.openBlockerId&&<div style={{...desk,overflowWrap:'anywhere'}}><strong>Work blocked - manager action needed</strong><p>{String(row.data.blockerReason)}</p>
          <small>Work stays assigned and cannot be submitted as complete until the exact blocker is resolved.</small></div>}
        {!row.data.openBlockerId&&row.data.lastBlockerResolutionId&&<p>Last blocker resolved: {String(row.data.blockerResolution)}</p>}
        {canWrite&&row.canReportBlocker&&<details><summary>Report work blocked</summary>
          <form key={row.version} style={form} onSubmit={e=>void save(e,row,f=>({action:'report_blocker',expectedVersion:row.version,reason:val(f,'blocker')}),'Punch work blocked. A manager must resolve it before submission.')}>
            <label>What is preventing this work? <textarea name="blocker" minLength={4} maxLength={750} required disabled={working||intakePending||changePending}/></label>
            <button style={buttonStyles.secondary} type="submit" disabled={working||intakePending||changePending}>Report exact work blocker</button>
          </form>
        </details>}
        {canWrite&&row.canResolveBlocker&&<details><summary>Resolve reported work blocker</summary>
          <form key={row.version} style={form} onSubmit={e=>void save(e,row,f=>({action:'resolve_blocker',expectedVersion:row.version,expectedBlockerId:String(row.data.openBlockerId),reason:val(f,'resolution')}),'Work blocker resolved. The worker must still submit separate after-work evidence.')}>
            <label>How was the blocker actually resolved? <textarea name="resolution" minLength={4} maxLength={750} required disabled={working||intakePending||changePending}/></label>
            <button style={buttonStyles.primary} type="submit" disabled={working||intakePending||changePending}>Resolve exact work blocker</button>
          </form>
        </details>}
        {row.status==='accepted'&&<p>Accepted notes: {String(row.data.acceptance)}</p>}
        {canManage&&canWrite&&row.status==='accepted'&&row.reopenAcceptanceId&&<details><summary>Reopen recurring defect</summary>
          <form key={row.version} style={form} onSubmit={e=>void save(e,row,f=>({action:'reopen',expectedVersion:row.version,
            expectedAcceptanceId:String(row.reopenAcceptanceId),reason:val(f,'recurrence')}),
            'Recurring defect reopened. Prior acceptance remains in history. Fresh after-work proof is required.')}>
            <p>Keep the original location, trade and owner. This returns the work to rework and blocks a new closeout until independently accepted again.</p>
            <label>What recurred <textarea name="recurrence" minLength={4} maxLength={750} disabled={working||intakePending||changePending} required/></label>
            <button type="submit" style={buttonStyles.secondary} disabled={working||intakePending||changePending}>Reopen exact accepted punch item</button>
          </form>
        </details>}
        {canWrite&&row.canSubmit&&row.data.lastReopenId&&<p>Record new after-work evidence after this defect was reopened.</p>}
        {row.canSubmit&&row.needsFreshProof&&<small>For this handoff, record your own new after-work reference before submitting.</small>}
        {canWrite&&row.canSubmit&&(after.length?<form style={form}
          onSubmit={e=>void save(e,row,f=>({action:'submit',expectedVersion:row.version,afterEvidenceId:val(f,'after')}),'After-work proof recorded.')}>
          <label>Your after-work reference <select name="after" disabled={working||intakePending||changePending} required defaultValue=""><option value="" disabled>Select your recorded proof</option>
            {after.map(src=><option key={src.id} value={src.id}>{src.title} · {String(src.data.reference)}</option>)}</select></label>
          <button style={buttonStyles.secondary} disabled={working||intakePending||changePending} type="submit">Submit punch work</button>
        </form>:<p>Record your own after-work photo, report, or correction reference in the inspection register first.</p>)}
        {canWrite&&row.canAccept&&<form style={form}
          onSubmit={e=>void save(e,row,f=>({action:'accept',expectedVersion:row.version,acceptance:val(f,'acceptance')}),'Punch work accepted.')}>
          <label>Independent acceptance notes <textarea name="acceptance" disabled={working||intakePending||changePending} required maxLength={750}/></label>
          <button style={buttonStyles.secondary} disabled={working||intakePending||changePending} type="submit">Accept punch work</button>
        </form>}
        {canWrite&&row.canAccept&&<details><summary>Return for rework</summary>
          <form style={form}
            onSubmit={e=>void save(e,row,f=>({action:'return',expectedVersion:row.version,reason:val(f,'reason')}),'Punch work returned. Prior proof and review were kept.')}>
            <label>What needs to change <textarea name="reason" disabled={working||intakePending||changePending} required maxLength={750}/></label>
            <button style={buttonStyles.secondary} disabled={working||intakePending||changePending} type="submit">Return punch work to the worker</button>
          </form>
        </details>}
        {row.status==='ready'&&canManage&&!row.canAccept&&<p>A different manager must review this work.</p>}
      </article>;
    })}
  </section>;
}
