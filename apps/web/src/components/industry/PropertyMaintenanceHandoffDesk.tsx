'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PropertyResidentRepairUpdate from './PropertyResidentRepairUpdate';
const root='/api/modules/hoa-property-management/maintenance-handoffs';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Source={id:string;unitId:string;unitName:string;status:'under_review'|'closed';version:number;digest:string};
type Status='routed'|'evidence_recorded'|'accepted'|'superseded';
type QueueFilter='all'|'review'|'assigned';
type Row={id:string;caseId:string;unitId:string|null;sourceVersion:number;replacesId:string|null;title:string;dueOn:string;
  state:Status;yourRole?:'author'|'assigned';timing?:'overdue'|'due'|'scheduled'|'accepted'|'superseded';scope?:string;snapshotDigest?:string;sourceDigest?:string;
  assignedOfficerId?:string|null;evidenceRef?:string|null;evidenceNote?:string|null;outcomeHash?:string|null;outcomeNote?:string|null};
type Detail={handoff:Row;sourceCurrent:boolean;canRecord:boolean;canAccept:boolean;canSupersede:boolean;canReplace:boolean;
  rebaseSource?:{version:number;digest:string;earliestDue:string};rebasedSuccessor?:{id:string;dueOn:string};
  residentUpdateAvailable?:true;canReschedule?:true;rescheduleEarliestDue?:string;rescheduledSuccessor?:{id:string;dueOn:string};
  canReturnForCorrection?:boolean;correctionEarliestDue?:string;originalOfficerAvailable?:boolean;replacementOfficers?:{id:string;name:string}[];correctedSuccessor?:{id:string;dueOn:string};
  returnedFrom?:{id:string;reason:string}};
type Overview={sources:Source[];queue:Row[];officers:Array<{id:string;name:string}>};
const forReview=(row:Row)=>row.yourRole==='author'&&row.state==='evidence_recorded';
const assignedWork=(row:Row)=>row.yourRole==='assigned'&&(row.state==='routed'||row.state==='evidence_recorded');
const earliestReview=(rows:Row[])=>rows.filter(forReview).sort((a,b)=>a.dueOn.localeCompare(b.dueOn)||a.id.localeCompare(b.id))[0];
const sameQueuedReview=(row:Row|undefined,expected:Row)=>!!row&&row.id===expected.id&&!!row.unitId&&row.unitId===expected.unitId&&
  row.caseId===expected.caseId&&row.sourceVersion===expected.sourceVersion&&row.title===expected.title&&
  row.dueOn===expected.dueOn&&row.replacesId===expected.replacesId&&row.state==='evidence_recorded';

type Pending={id:string;path:string;expectedUnitId:string|null;expectedCaseId:string;expectedSourceVersion:number}&(
  {kind:'open';body:{caseId:string;sourceVersion:number;sourceDigest:string;replacesId:string|null;title:string;scope:string;
    dueOn:string;assigneeId:string;sourceConfirmed:true}}|
  {kind:'evidence';body:{reference:string;note:string}}|
  {kind:'finish';body:{snapshotDigest:string;outcome:'accepted'|'superseded';reason:string;internalOnlyConfirmed:true}}|
  {kind:'reschedule';expectedScope:string|undefined;expectedSourceDigest:string|undefined;body:{snapshotDigest:string;reason:string;assigneeId:string;dueOn:string;internalOnlyConfirmed:true}}|
  {kind:'rebase';body:{snapshotDigest:string;sourceVersion:number;sourceDigest:string;scope:string;assigneeId:string;dueOn:string;reason:string;currentSourceConfirmed:true}}|
  {kind:'correction';body:{snapshotDigest:string;reason:string;scope:string;dueOn:string;assigneeId?:string;returnConfirmed:true}}
);
const exactScope=(row:Row|undefined,draft:Pending):row is Row=>Boolean(row&&row.unitId===draft.expectedUnitId&&
  row.caseId===draft.expectedCaseId&&row.sourceVersion===draft.expectedSourceVersion);
function confirmsWrite(row:Row,draft:Pending,detail:boolean){
  if(draft.kind==='rebase')return row.id!==draft.id&&/^[a-f0-9-]{36}$/i.test(row.id)&&row.replacesId===draft.id&&row.dueOn===draft.body.dueOn&&row.assignedOfficerId===draft.body.assigneeId&&(!detail||(row.scope===draft.body.scope&&row.sourceDigest===draft.body.sourceDigest));
  if(draft.kind==='reschedule')return row.id!==draft.id&&/^[a-f0-9-]{36}$/i.test(row.id)&&row.replacesId===draft.id&&row.dueOn===draft.body.dueOn&&row.assignedOfficerId===draft.body.assigneeId&&(!detail||(row.scope===draft.expectedScope&&row.sourceDigest===draft.expectedSourceDigest));
  if(draft.kind==='correction')return row.id!==draft.id&&/^[a-f0-9-]{36}$/i.test(row.id)&&row.replacesId===draft.id&&
    row.dueOn===draft.body.dueOn&&(!draft.body.assigneeId||row.assignedOfficerId===draft.body.assigneeId)&&(!detail||row.scope===draft.body.scope);
  if(row.id!==draft.id)return false;
  if(draft.kind==='open')return row.replacesId===draft.body.replacesId&&row.title===draft.body.title&&row.dueOn===draft.body.dueOn&&
    (!detail||(row.scope===draft.body.scope&&row.sourceDigest===draft.body.sourceDigest));
  if(draft.kind==='evidence')return row.evidenceRef===draft.body.reference&&row.evidenceNote===draft.body.note&&
    (row.state==='evidence_recorded'||row.state==='accepted'||row.state==='superseded');
  return row.state===draft.body.outcome&&row.snapshotDigest===draft.body.snapshotDigest&&row.outcomeNote===draft.body.reason&&
    typeof row.outcomeHash==='string'&&/^[a-f0-9]{64}$/.test(row.outcomeHash);
}
const labels={routed:'Assigned internally',evidence_recorded:'Evidence ready for review',accepted:'Accepted evidence',superseded:'Superseded'};
const timings={overdue:'Overdue',due:'Due today',scheduled:'Scheduled',accepted:'Accepted',superseded:'Superseded'};
const errors:Record<number,string>={400:'Check the required handoff and evidence fields.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'This private maintenance handoff is not available.',409:'The source, evidence or assignment changed. Reload before continuing.'};
class HandoffError extends Error{constructor(readonly status:number,description?:string){super(description??errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new HandoffError(403);
  const res=await fetch(root+path,{method:body===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new HandoffError(403);
  if(!res.ok)throw new HandoffError(res.status);
  return await res.json() as T;
}

/** Only a current unfenced manager; no broader resident or vendor shell. */
export default function PropertyMaintenanceHandoffDesk({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Overview|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [sourceId,setSourceId]=useState('');
  const [filter,setFilter]=useState<QueueFilter>('all');
  const [search,setSearch]=useState('');
  const [replacing,setReplacing]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const active=useRef<AbortController|null>(null);
  const focusReview=useRef<string|null>(null);
  const detailHeading=useRef<HTMLHeadingElement>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNote('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof HandoffError&&[401,403].includes(cause.status)){
          setOverview(null);setDetail(null);setSourceId('');setReplacing(null);setRetry(null);setSearch('');pending.current=null;
        }
        if(cause instanceof HandoffError&&[404,409].includes(cause.status))setDetail(null);
        setError(cause instanceof HandoffError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const newOverview=await request<Overview>(tenantId,'',signal);
    if(!signal.aborted){setOverview(newOverview);setSourceId(id=>newOverview.sources.some(row=>row.id===id)?id:'');}
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[run,load]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  useEffect(()=>{
    if(detail&&focusReview.current===detail.handoff.id){focusReview.current=null;detailHeading.current?.focus();}
  },[detail]);
  async function read(id:string,signal:AbortSignal,expected?:Row){
    const data=await request<Detail>(tenantId,ref(id),signal);
    if(signal.aborted)return;
    const row=data?.handoff;
    if(row?.id!==id||(expected&&(row.caseId!==expected.caseId||row.unitId!==expected.unitId||
      row.sourceVersion!==expected.sourceVersion))){setDetail(null);throw new HandoffError(409);}
    setDetail(data);
  }
  function choose(id:string){
    const expected=detail?.handoff.id===id?detail.handoff:overview?.queue.find(row=>row.id===id);
    focusReview.current=null;setDetail(null);setReplacing(null);
    if(id)void run(signal=>read(id,signal,expected));
  }
  function openEarliestReview(){
    if(active.current||pending.current||detail||replacing||!overview)return;
    const selected=earliestReview(overview.queue);
    if(!selected)return;
    void run(async signal=>{
      const changed=()=>new HandoffError(409,'The exact review changed. Check the refreshed queue before opening a handoff.');
      const refreshed=await request<Overview>(tenantId,'',signal);
      if(signal.aborted)return;
      if(!Array.isArray(refreshed?.queue)||!Array.isArray(refreshed.sources)||!Array.isArray(refreshed.officers))throw changed();
      setOverview(refreshed);
      setSourceId(id=>refreshed.sources.some(row=>row.id===id)?id:'');
      const next=earliestReview(refreshed.queue);
      if(!sameQueuedReview(next,selected))throw changed();
      const data=await request<Detail>(tenantId,ref(selected.id),signal);
      if(signal.aborted)return;
      if(!sameQueuedReview(data?.handoff,selected)||data.sourceCurrent!==true||data.canAccept!==true)throw changed();
      focusReview.current=selected.id;setDetail(data);
    });
  }
  function save(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      let confirmed:Detail;
      let writeResponded=false;
      try{
        const saved=await request<Row|{handoff:Row}>(tenantId,draft.path,signal,draft.body);
        writeResponded=true;
        const row=(draft.kind==='correction'||draft.kind==='reschedule'||draft.kind==='rebase')?(saved as {handoff:Row})?.handoff:saved as Row;
        if(!exactScope(row,draft)||!confirmsWrite(row,draft,false))throw Error('The handoff receipt could not be verified');
        confirmed=await request<Detail>(tenantId,ref(row.id),signal);
        const current=confirmed?.handoff;
        if(!exactScope(current,draft)||current.id!==row.id||!confirmsWrite(current,draft,true))throw Error('The current handoff could not be verified');
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof HandoffError&&([401,403].includes(cause.status)||
            (!writeResponded&&[400,404,409].includes(cause.status)))){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setDetail(confirmed);
      if(draft.kind==='open'){setReplacing(null);setSourceId('');}
      setNote(({open:'Manager-confirmed internal handoff recorded.',evidence:'Officer evidence recorded for manager review.',
        finish:'Exact handoff outcome recorded.',rebase:'Replacement work assigned from the newly reviewed source. Original assignment and evidence retained; no notice sent.',reschedule:'Internal work rescheduled. Prior assignment retained in history; no notice sent.',correction:'Corrected work assigned internally. The original evidence was not changed.'})[draft.kind]);
      await load(signal);
    });
  }
  const locked=busy||Boolean(retry),source=overview?.sources.find(item=>item.id===sourceId),current=detail?.handoff;
  const returnedFrom=detail?.returnedFrom,correctedSuccessor=detail?.correctedSuccessor;
  const queue=overview?.queue??[];
  const statusQueue=filter==='review'?queue.filter(forReview):filter==='assigned'?queue.filter(assignedWork):queue;
  const query=search.trim().toLowerCase();
  const visibleQueue=query?statusQueue.filter(row=>row.id.toLowerCase()===query||row.caseId?.toLowerCase()===query||
    row.title.toLowerCase().includes(query)):statusQueue;
  const selectedOutside=current&&!visibleQueue.some(row=>row.id===current.id)?current:null;
  const canOpenNext=!query&&filter==='review'&&!!earliestReview(queue)&&!current&&!replacing;

  function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current||!source)return;
    const form=new FormData(event.currentTarget),text=(k:string)=>String(form.get(k)??'').trim();
    if(form.get('sourceConfirmed')!=='on')return;
    const id=crypto.randomUUID();
    save({id,path:ref(id),kind:'open',expectedUnitId:source.unitId,expectedCaseId:source.id,expectedSourceVersion:source.version,body:{caseId:source.id,sourceVersion:source.version,sourceDigest:source.digest,replacesId:replacing,
      title:text('title'),scope:text('scope'),dueOn:text('due'),assigneeId:text('assignee'),sourceConfirmed:true}});
  }
  function evidence(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current||!detail?.canRecord||pending.current)return;
    const form=new FormData(event.currentTarget);
    save({id:current.id,path:ref(current.id)+'/evidence',kind:'evidence',expectedUnitId:current.unitId,expectedCaseId:current.caseId,expectedSourceVersion:current.sourceVersion,body:{
      reference:String(form.get('reference')??'').trim(),note:String(form.get('note')??'').trim(),
    }});
  }
  function finish(event:FormEvent<HTMLFormElement>,outcome:'accepted'|'superseded'){
    event.preventDefault();if(!current?.snapshotDigest||pending.current)return;
    const form=new FormData(event.currentTarget);
    if(form.get('internal')!=='on')return;
    save({id:current.id,path:ref(current.id)+'/finish',kind:'finish',expectedUnitId:current.unitId,expectedCaseId:current.caseId,expectedSourceVersion:current.sourceVersion,body:{snapshotDigest:current.snapshotDigest,outcome,
      reason:String(form.get('reason')??'').trim(),internalOnlyConfirmed:true}});
  }
  const outcomeForm=(action:'accepted'|'superseded',name:string)=><form onSubmit={event=>finish(event,action)} style={field}>
    <label style={field}>{name} reason<textarea name="reason" rows={3} minLength={8} maxLength={600} required disabled={locked}/></label>
    <label><input name="internal" type="checkbox" required disabled={locked}/> I verified this exact internal handoff and evidence.</label>
    <button style={buttonStyles.secondary} disabled={locked}>{name}</button>
  </form>;
  return <section style={card} aria-label="Private due maintenance handoffs">
    <h2 style={{margin:0}}>Maintenance complaint handoffs</h2>
    <p>Operations only. The source is a reviewed concern receipt, not the complaint text or private board evidence. No resident notice, payment, or dispatch is sent.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same handoff operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Reload my handoff queue</button>
    {!!overview?.sources.length&&<form style={card} key={replacing??'initial'} onSubmit={open}>
      <h3>{replacing?'Record a replacement handoff':'Confirm a reviewed concern for handoff'}</h3>
      {replacing&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setReplacing(null)}>Cancel replacement</button>}
      <label style={field}>Reviewed concern receipt<select style={{width:'100%',minWidth:0}} value={sourceId}
        required disabled={locked||Boolean(replacing)} onChange={e=>setSourceId(e.target.value)}>
        <option value="">Select reviewed receipt</option>{overview.sources.map(s=><option key={s.id} value={s.id}>{s.unitName} · v{s.version} · {s.id}</option>)}
      </select></label>
      {source&&<p style={wrap}>Confirmed receipt v{source.version} · {source.digest}</p>}
      <label style={field}>Handoff title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>
      <label style={field}>Sanitized operational scope<textarea name="scope" rows={3} required minLength={8} maxLength={600} disabled={locked}/></label>
      <small>Do not copy the original complaint, resident identity, contact details, or board notes.</small>
      <label style={field}>Internal officer<select name="assignee" required defaultValue="" disabled={locked}>
        <option value="">Select current officer</option>{overview.officers.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
      </select></label>
      <label style={field}>Follow-up due date<input name="due" type="date" required disabled={locked}/></label>
      <label><input name="sourceConfirmed" type="checkbox" required disabled={locked}/> I verified the exact reviewed source and sanitized scope.</label>
      <button style={buttonStyles.primary} disabled={locked||!source}>Record private handoff</button>
    </form>}
    <label style={field}>Filter my maintenance handoffs<select style={{width:'100%',minWidth:0}} value={filter} disabled={locked}
      onChange={e=>{const value=e.target.value;setFilter(value==='review'||value==='assigned'?value:'all');}}>
      <option value="all">All loaded handoffs</option><option value="review">Evidence for my review</option>
      <option value="assigned">Work assigned to me</option>
    </select></label>
    {queue.length>0&&<label style={field}>Find loaded handoffs
      <input type="search" autoComplete="off" maxLength={120} disabled={locked} value={search}
        placeholder="Title, full handoff ID, or full case receipt" onChange={event=>setSearch(event.target.value)}/>
    </label>}
    {overview&&<p style={{margin:0}} aria-live="polite">{visibleQueue.length} of {queue.length} loaded handoffs{selectedOutside?' · Current handoff stays open.':''}</p>}
    {query&&visibleQueue.length===0&&<p>No loaded handoffs match this search.</p>}
    {canOpenNext&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={openEarliestReview}>
      Open earliest evidence for my review
    </button>}
    <label style={field}>Open my handoff<select style={{width:'100%',minWidth:0}} value={current?.id??''} disabled={locked}
      onChange={e=>choose(e.target.value)}>
      <option value="">Select an assigned or recorded handoff</option>
      {selectedOutside&&<option value={selectedOutside.id}>{selectedOutside.title} · Currently open</option>}
      {visibleQueue.map(r=><option value={r.id} key={r.id}>
        {r.title} · {r.timing?timings[r.timing]:labels[r.state]} · {r.dueOn}
        {(filter!=='all'||queue.some(other=>other.id!==r.id&&other.title===r.title))&&r.caseId?' · Case '+r.caseId.slice(-6):''}</option>)}
    </select></label>
    {current&&detail&&<section aria-label="Handoff evidence timeline" style={card}>
      <h3 ref={detailHeading} tabIndex={-1} style={wrap}>{current.title}</h3><p>{labels[current.state]} · Due {current.dueOn}</p>
      <p style={wrap}>Handoff ID: {current.id}</p>
      <p style={wrap}>Reviewed receipt {current.caseId} · Version {current.sourceVersion}</p><p style={wrap}>{current.scope}</p>
      {!detail.sourceCurrent&&<p>The source changed. No further evidence or acceptance can be recorded under this source version.</p>}
      {current.replacesId&&<p style={wrap}>Replaces prior handoff: {current.replacesId}</p>}
      {returnedFrom&&<div>
        <p style={wrap}>Reason for fresh internal work: {returnedFrom.reason}</p>
        <p>A fresh internal evidence reference is required. Earlier references stay in history.</p>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(returnedFrom.id)}>Open returned evidence history</button>
      </div>}
      {detail.canRecord&&<form style={field} onSubmit={evidence}>
        <label style={field}>Internal work evidence reference<input name="reference" minLength={4} maxLength={100} required disabled={locked}/></label>
        <label style={field}>Work evidence notes<textarea name="note" rows={3} minLength={8} maxLength={600} required disabled={locked}/></label>
        <button style={buttonStyles.primary} disabled={locked}>Record immutable work evidence</button>
      </form>}
      {current.evidenceRef&&<p style={wrap}>Retained evidence {current.evidenceRef}: {current.evidenceNote}</p>}
      {detail.canAccept&&outcomeForm('accepted','Accept exact evidence')}
      {detail.rebaseSource&&current.snapshotDigest&&<form key={current.id+':source:'+detail.rebaseSource.version} style={card} aria-label="Replace stale maintenance source" onSubmit={event=>{
          event.preventDefault();const data=new FormData(event.currentTarget),source=detail.rebaseSource;
          if(locked||pending.current||!source||!current.snapshotDigest||data.get('reviewCurrent')!=='on')return;
          save({id:current.id,path:ref(current.id)+'/rebase-source',kind:'rebase',expectedUnitId:current.unitId,expectedCaseId:current.caseId,expectedSourceVersion:source.version,body:{snapshotDigest:current.snapshotDigest,sourceVersion:source.version,sourceDigest:source.digest,scope:String(data.get('currentScope')??'').trim(),assigneeId:String(data.get('currentOfficer')??''),dueOn:String(data.get('currentDue')??''),reason:String(data.get('currentReason')??'').trim(),currentSourceConfirmed:true}});
        }}><h3 style={{margin:0}}>The reviewed concern changed</h3><p>The old source was revision {current.sourceVersion}. The current reviewed receipt is revision {detail.rebaseSource.version}. Review the current source through your existing authorized case workflow before defining replacement internal work. This does not expose private complaint text or copy old evidence.</p>
          <label style={field}>Replacement internal scope<textarea name="currentScope" required minLength={8} maxLength={600} rows={3} defaultValue={current.scope??''} disabled={locked}/></label>
          <label style={field}>Replacement internal officer<select name="currentOfficer" required defaultValue={current.assignedOfficerId??''} disabled={locked}><option value="">Choose eligible officer</option>{overview?.officers.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
          <label style={field}>Replacement due date<input name="currentDue" type="date" min={detail.rebaseSource.earliestDue} max="2099-12-31" required defaultValue={current.dueOn>=detail.rebaseSource.earliestDue?current.dueOn:''} disabled={locked}/></label>
          <label style={field}>Reason for replacing stale source<textarea name="currentReason" required minLength={8} maxLength={600} disabled={locked}/></label>
          <label><input name="reviewCurrent" type="checkbox" required disabled={locked}/> I reviewed the exact current source receipt and confirmed this sanitized replacement; prior work is not accepted automatically.</label>
          <button type="submit" style={buttonStyles.primary} disabled={locked}>Replace from current reviewed concern</button>
        </form>}
        {detail.rebasedSuccessor&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(detail.rebasedSuccessor!.id)}>Open current-source replacement due {detail.rebasedSuccessor.dueOn}</button>}
        {detail.canReschedule&&detail.rescheduleEarliestDue&&current.snapshotDigest&&<form key={current.id+':reschedule'} style={field} aria-label="Reschedule unstarted internal maintenance" onSubmit={event=>{
        event.preventDefault();if(locked||pending.current||!current.snapshotDigest)return;const data=new FormData(event.currentTarget);if(data.get('rescheduleConfirmed')!=='on')return;
        save({id:current.id,path:ref(current.id)+'/reschedule',kind:'reschedule',expectedScope:current.scope,expectedSourceDigest:current.sourceDigest,expectedUnitId:current.unitId,expectedCaseId:current.caseId,expectedSourceVersion:current.sourceVersion,body:{snapshotDigest:current.snapshotDigest,assigneeId:String(data.get('nextOfficer')),dueOn:String(data.get('nextDue')),reason:String(data.get('scheduleReason')).trim(),internalOnlyConfirmed:true}});
      }}><h4>Reschedule or replace the assigned officer before evidence is recorded</h4><p>Use the same sanitized scope. The former assignment remains in history; no notice is sent.</p>
      <label style={field}>Internal officer<select name="nextOfficer" required defaultValue={current.assignedOfficerId??''} disabled={locked}><option value="">Choose eligible officer</option>{overview?.officers.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label style={field}>New work due date<input name="nextDue" type="date" min={detail.rescheduleEarliestDue} max="2099-12-31" required defaultValue={current.dueOn>=detail.rescheduleEarliestDue?current.dueOn:''} disabled={locked}/></label>
      <label style={field}>Operational reschedule reason<textarea name="scheduleReason" required minLength={8} maxLength={600} disabled={locked}/></label>
      <label><input name="rescheduleConfirmed" type="checkbox" required disabled={locked}/> I confirm this replacement for the exact unstarted internal work, without notice or dispatch.</label><button type="submit" style={buttonStyles.secondary} disabled={locked}>Save replacement maintenance assignment</button></form>}
      {detail.rescheduledSuccessor&&<button type="button" disabled={locked} onClick={()=>choose(detail.rescheduledSuccessor!.id)}>Open rescheduled internal handoff due {detail.rescheduledSuccessor.dueOn}</button>}
      {detail.canReturnForCorrection&&detail.correctionEarliestDue&&current.snapshotDigest&&
        <ReturnForm key={current.id+':'+current.snapshotDigest} earliestDue={detail.correctionEarliestDue} originalOfficerAvailable={detail.originalOfficerAvailable!==false} replacementOfficers={detail.replacementOfficers??[]} disabled={locked}
          onSave={values=>{
            if(!pending.current&&current.unitId&&current.snapshotDigest)save({id:current.id,path:ref(current.id)+'/return-for-correction',
              kind:'correction',expectedUnitId:current.unitId,expectedCaseId:current.caseId,expectedSourceVersion:current.sourceVersion,body:{snapshotDigest:current.snapshotDigest,...values,returnConfirmed:true}});
          }}/>}
      {correctedSuccessor&&<div>
        <p>Evidence returned for correction. Corrected internal work due {correctedSuccessor.dueOn} UTC.</p>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(correctedSuccessor.id)}>Open corrected internal handoff</button>
      </div>}
      {detail.canSupersede&&outcomeForm('superseded','Supersede handoff')}
      {current.outcomeHash&&<p style={wrap}>Outcome receipt: {current.outcomeHash} · {current.outcomeNote}</p>}
      {detail.residentUpdateAvailable&&current.snapshotDigest&&current.state==='accepted'&&<PropertyResidentRepairUpdate key={current.id+':'+current.snapshotDigest}
        tenantId={tenantId} source={{handoffId:current.id,caseId:current.caseId,sourceVersion:current.sourceVersion,snapshotDigest:current.snapshotDigest}} disabled={locked}/>}
      {detail.canReplace&&<button type="button" style={buttonStyles.secondary} disabled={locked||
        !overview?.sources.some(item=>item.id===current.caseId)} onClick={()=>{setReplacing(current.id);setSourceId(current.caseId);}}>Prepare explicit replacement</button>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(current.id)}>Reload exact handoff</button>
    </section>}
  </section>;
}

function ReturnForm({earliestDue,originalOfficerAvailable,replacementOfficers,disabled,onSave}:{earliestDue:string;originalOfficerAvailable:boolean;replacementOfficers:{id:string;name:string}[];disabled:boolean;
  onSave:(values:{reason:string;scope:string;dueOn:string;assigneeId?:string})=>void}){
  const [confirmed,setConfirmed]=useState(false);
  return <form aria-label="Return exact work evidence for correction" style={field} onSubmit={event=>{
    event.preventDefault();if(disabled||!confirmed)return;
    const data=new FormData(event.currentTarget),text=(key:string)=>String(data.get(key)??'').trim();
    const reason=text('returnReason'),scope=text('correctedScope'),dueOn=text('correctedDue');
    const assigneeId=text('correctedOfficer');if(reason.length<8||scope.length<8||!dueOn||!assigneeId&&!originalOfficerAvailable)return;
    onSave({reason,scope,dueOn,...(assigneeId?{assigneeId}:{})});
  }}>
    <h4 style={{margin:0}}>Return evidence for correction</h4>
    <p style={{margin:0}}>The same eligible internal officer or a deliberately selected eligible replacement gets only the corrected scope. The original proof stays in history. Do not copy the resident complaint, identity or board notes.</p>
    <label style={field}>Why the evidence needs correction<textarea name="returnReason" rows={3} required minLength={8} maxLength={600} disabled={disabled}/></label>
    <label style={field}>Corrected sanitized scope<textarea name="correctedScope" rows={3} required minLength={8} maxLength={600} disabled={disabled}/></label>
    {replacementOfficers.length>0&&<label style={field}>Officer for corrected work<select name="correctedOfficer" defaultValue="" required={!originalOfficerAvailable} disabled={disabled}><option value="" disabled={!originalOfficerAvailable}>{originalOfficerAvailable?'Keep original eligible officer':'Choose an eligible replacement'}</option>{replacementOfficers.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
    <label style={field}>Corrected work due date<input name="correctedDue" type="date" min={earliestDue} max="2099-12-31" required disabled={disabled}/></label>
    <label><input type="checkbox" required checked={confirmed} disabled={disabled} onChange={event=>setConfirmed(event.target.checked)}/>
      {' '}I am returning the exact evidence for a fresh internal check.</label>
    <button type="submit" style={buttonStyles.secondary} disabled={disabled||!confirmed}>Return proof and assign the corrected work</button>
  </form>;
}
