'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyArcConditionPlan from './PropertyArcConditionPlan';
import {getActiveTenantId} from '@/lib/auth';
import {filterAssignedArcInspections,inspectionWindows,type InspectionWindow} from './property-arc-due-filter';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/architectural-conditions';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Source={caseId:string;title:string;unitId:string;revision:number;decisionHash:string;decidedOn:string};
type Condition={id:string;caseId:string;title:string;unitId:string;sourceRevision:number;nextDue:string|null;
  state:'pending'|'reinspection_due'|'satisfied';count:number;directive?:string;sourceHash?:string;digest?:string};
type Attempt={id:string;attempt:number;scheduledDue:string;inspectedOn:string;outcome:'satisfied_internally'|'needs_reinspection';
  nextDue:string|null;referenceCode:string;finding:string;receiptHash:string};
type Detail={condition:Condition;canInspect:boolean;attempts:Attempt[]};
type Due={id:string;title:string;unitId:string;sourceRevision:number;sourceHash:string;count:number;dueOn:string;window:InspectionWindow};
type Overview={dueQueue?:Due[];moreConditions?:boolean;sources:Source[];conditions:Condition[];officers:Array<{id:string;name:string}>};
type Pending={id:string;path:string;body:unknown;kind:'open'|'inspect'};
const labels={pending:'Pending internal inspection',reinspection_due:'Reinspection due',satisfied:'Satisfied internally',
  satisfied_internally:'Satisfied internally',needs_reinspection:'Reinspection needed'};
const errors:Record<number,string>={400:'Check the condition or finding fields.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'The recommendation or condition is unavailable.',409:'The source, inspector, version, or date changed. Reload before trying again.'};
class ConditionError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new ConditionError(403);
  const res=await fetch(root+path,{method:body===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new ConditionError(403);
  if(!res.ok)throw new ConditionError(res.status);
  const data=await res.json() as T;
  if(getActiveTenantId()!==tenantId)throw new ConditionError(403);
  return data;
}

/** Current unfenced HOA manager lane only. */
export default function PropertyArcConditionDesk({tenantId}:{tenantId:string}){
  return <Desk key={tenantId} tenantId={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Overview|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [sourceId,setSourceId]=useState('');
  const [queueSearch,setQueueSearch]=useState('');
  const [queueWindow,setQueueWindow]=useState<InspectionWindow|'all'>('all');
  const queueSearchRef=useRef<HTMLInputElement>(null);
  const [outcome,setOutcome]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const detailAnchor=useRef<HTMLElement|null>(null);
  const focusQueued=useRef(false);
  useEffect(()=>{if(detail&&focusQueued.current){focusQueued.current=false;detailAnchor.current?.focus();}},[detail]);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNote('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof ConditionError&&[401,403].includes(cause.status)){
          setOverview(null);setDetail(null);setSourceId('');setRetry(null);pending.current=null;
          setQueueSearch('');setQueueWindow('all');
        }
        if(cause instanceof ConditionError&&[404,409].includes(cause.status))setDetail(null);
        setError(cause instanceof ConditionError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const snapshot=await request<Overview>(tenantId,'',signal);
    if(!signal.aborted){setOverview(snapshot);setSourceId(current=>snapshot.sources.some(row=>row.caseId===current)?current:'');}
  },[tenantId]);
  const refresh=useCallback(()=>{setDetail(null);void run(load);},[load,run]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const state=await request<Detail>(tenantId,ref(id),signal);
    if(!signal.aborted){setDetail(state);setOutcome('');}
  }
  function choose(id:string){focusQueued.current=false;setDetail(null);if(id)void run(signal=>read(id,signal));}
  function openDue(row:Due){
    if(busy||pending.current)return;
    focusQueued.current=false;setDetail(null);
    void run(async signal=>{
      let exact:Detail;
      try{exact=await request<Detail>(tenantId,ref(row.id),signal);}
      catch(cause){
        if(cause instanceof ConditionError&&[404,409].includes(cause.status)&&!signal.aborted)await load(signal);
        throw cause;
      }
      if(signal.aborted)return;
      const c=exact.condition;
      if(!exact.canInspect||c.id!==row.id||c.unitId!==row.unitId||c.sourceRevision!==row.sourceRevision||
        c.sourceHash!==row.sourceHash||c.nextDue!==row.dueOn||c.count!==row.count||!c.digest){
        await load(signal);
        if(!signal.aborted)setError('This exact inspection changed or is no longer assigned to you. Review the refreshed queue.');
        return;
      }
      focusQueued.current=true;setDetail(exact);setOutcome('');
    });
  }
  function save(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof ConditionError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setDetail(null);
      setNote(draft.kind==='open'?'Internal condition recorded against the exact ARC recommendation.':'Immutable internal inspection receipt recorded.');
      await read(draft.id,signal);await load(signal);
    });
  }
  const locked=busy||Boolean(retry),source=overview?.sources.find(row=>row.caseId===sourceId),current=detail?.condition;
  const assigned=overview?.dueQueue??[];
  const filtered=filterAssignedArcInspections(assigned,queueSearch,queueWindow);
  const queueFiltered=Boolean(queueSearch.trim())||queueWindow!=='all';
  function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!source||pending.current)return;
    const data=new FormData(event.currentTarget),value=(name:string)=>String(data.get(name)??'').trim();
    if(data.get('internal')!=='on')return;
    const id=crypto.randomUUID();
    save({id,path:ref(id),kind:'open',body:{caseId:source.caseId,revision:source.revision,decisionHash:source.decisionHash,
      title:value('title'),directive:value('directive'),inspectorId:value('inspector'),dueOn:value('due'),internalOnlyConfirmed:true}});
  }
  function inspect(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.digest||!detail?.canInspect||pending.current)return;
    const data=new FormData(event.currentTarget),value=(name:string)=>String(data.get(name)??'').trim();
    if(data.get('internal')!=='on')return;
    save({id:current.id,path:ref(current.id)+'/inspections'+ref(crypto.randomUUID()),kind:'inspect',body:{
      expectedCount:current.count,snapshotDigest:current.digest,inspectedOn:value('inspected'),outcome,
      nextDue:outcome==='needs_reinspection'?value('nextDue'):null,referenceCode:value('source'),finding:value('finding'),internalOnlyConfirmed:true,
    }});
  }
  return <section aria-label="Private ARC condition follow-through" style={card}>
    <h2 style={{margin:0}}>Architectural condition follow-through</h2>
    <p>Internal observations tied to an exact recommendation and unit. No permit, notice, legal approval, or enforcement action.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same condition operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Reload conditions and recommendations</button>
    {overview&&<section aria-label="My due architectural inspections" style={card}>
      <h3>My due architectural inspections</h3>
      <p>Recorded due dates use UTC. Open the exact assigned inspection to record a finding.</p>
      {!assigned.length&&<p>No current inspections assigned to you in this queue.</p>}
      {(assigned.length>0||queueFiltered)&&<div style={field}>
        <label style={field}>Find assigned inspections by unit or title
          <input ref={queueSearchRef} type="search" maxLength={120} value={queueSearch}
            style={{minHeight:44,minWidth:0}} onChange={event=>setQueueSearch(event.currentTarget.value)}/>
        </label>
        <label style={field}>Assigned inspection urgency
          <select value={queueWindow} style={{minHeight:44,minWidth:0}}
            onChange={event=>setQueueWindow(event.currentTarget.value as InspectionWindow|'all')}>
            <option value="all">All due windows</option><option value="overdue">Overdue only</option>
            <option value="today">Due today only</option><option value="upcoming">Upcoming only</option>
          </select>
        </label>
        {queueFiltered&&<>
          <p role="status">{filtered.length?filtered.length+' of '+assigned.length+' loaded assignments match.':'No loaded assignments match these filters.'}</p>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}}
            onClick={()=>{setQueueSearch('');setQueueWindow('all');queueSearchRef.current?.focus();}}>Clear assigned inspection filters</button>
        </>}
      </div>}
      {inspectionWindows.map(window=>{
        const rows=filtered.filter(row=>row.window===window);
        return rows.length>0&&<div key={window}><h4>{{overdue:'Overdue',today:'Due today',upcoming:'Upcoming'}[window]}</h4>
          <ul>{rows.map(row=><li key={row.id} style={wrap}>{row.title} · {row.dueOn} · Unit {row.unitId}
            <div><button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>openDue(row)}>Open exact inspection: {row.title}</button></div>
          </li>)}</ul>
        </div>;
      })}
      {overview.moreConditions&&<p>Showing the first 100 accessible conditions, with assigned inspections first.</p>}
    </section>}
    {!!overview?.sources.length&&<details><summary>Build a multi-condition inspection plan</summary>
      <PropertyArcConditionPlan tenantId={tenantId} sources={overview.sources} officers={overview.officers} disabled={locked} onSaved={refresh}/>
    </details>}
    {!!overview?.sources.length&&<form style={card} onSubmit={open}>
      <label style={field}>Exact recommended ARC version<select style={{minWidth:0,width:'100%'}} value={sourceId} required disabled={locked}
        onChange={e=>setSourceId(e.target.value)}>
        <option value="">Select a recommended packet</option>{overview.sources.map(row=><option value={row.caseId} key={row.caseId}>{row.title} · v{row.revision}</option>)}
      </select></label>
      {source&&<p style={wrap}>Unit reference: {source.unitId} · Decision receipt: {source.decisionHash}</p>}
      <label style={field}>Condition title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>
      <label style={field}>What to inspect<textarea name="directive" rows={3} minLength={8} maxLength={600} required disabled={locked}/></label>
      <label style={field}>Independent inspector<select name="inspector" required defaultValue="" disabled={locked}>
        <option value="">Select an eligible officer</option>{overview.officers.map(person=><option value={person.id} key={person.id}>{person.name}</option>)}</select></label>
      <label style={field}>Inspection due date<input name="due" type="date" min={source?.decidedOn} required disabled={locked}/></label>
      <label><input name="internal" type="checkbox" required disabled={locked}/> I checked this exact source and unit. This condition is internal only.</label>
      <button style={buttonStyles.primary} disabled={locked||!source}>Record internal condition</button>
    </form>}
    <label style={field}>Open saved condition<select style={{minWidth:0,width:'100%'}} value={current?.id??''} disabled={locked} onChange={e=>choose(e.target.value)}>
      <option value="">Select a condition</option>{overview?.conditions.map(row=><option key={row.id} value={row.id}>{row.title} · {labels[row.state]}</option>)}</select></label>
    {current&&detail&&<section aria-label="Condition and retained inspections" tabIndex={-1} ref={detailAnchor} style={card}>
      <h3 style={wrap}>{current.title}</h3>
      <p>{labels[current.state]}{current.nextDue&&' · Next due '+current.nextDue}</p>
      <p style={wrap}>{current.directive}</p><p style={wrap}>ARC v{current.sourceRevision}: {current.sourceHash}</p>
      {detail.canInspect&&<form key={current.count} style={field} onSubmit={inspect}>
        <label style={field}>Actual inspection date<input name="inspected" type="date" required max={new Date().toISOString().slice(0,10)} disabled={locked}/></label>
        <label style={field}>Internal finding outcome<select value={outcome} required disabled={locked} onChange={e=>setOutcome(e.target.value)}>
          <option value="">Select an internal finding</option><option value="needs_reinspection">Needs reinspection</option>
          <option value="satisfied_internally">Satisfied internally</option></select></label>
        {outcome==='needs_reinspection'&&<label style={field}>Next reinspection due date<input name="nextDue" type="date" required disabled={locked}/></label>}
        <label style={field}>Internal evidence reference<input name="source" required minLength={4} maxLength={100} disabled={locked}/></label>
        <label style={field}>Inspection findings<textarea name="finding" rows={4} minLength={8} maxLength={600} required disabled={locked}/></label>
        <label><input name="internal" type="checkbox" required disabled={locked}/> I inspected this exact version. This evidence is internal only.</label>
        <button style={buttonStyles.primary} disabled={locked}>Record immutable inspection</button>
      </form>}
      <ol style={{paddingInlineStart:18}}>{detail.attempts.map(attempt=><li key={attempt.id} style={wrap}>
        Attempt {attempt.attempt} · {attempt.inspectedOn} · {labels[attempt.outcome]} · {attempt.referenceCode}
        <p>{attempt.finding}</p><p>Inspection receipt: {attempt.receiptHash}</p></li>)}</ol>
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(current.id)}>Reload selected condition</button>
    </section>}
  </section>;
}
