'use client';
import PropertyGovernanceReview from './PropertyGovernanceReview';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyBoardCloseBundle from './PropertyBoardCloseBundle';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/board-minutes';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Person={id:string;name:string};
type AgendaSource={workId:string;workVersion:number;unitId:string;unitVersion:number;title:string;unitCode:string;status:string;dueDate:string;topic:string};
type AgendaPreview={tenantId:string;more:boolean;works:AgendaSource[]};
const exactAgenda=(r:AgendaPreview,tenant:string)=>r.tenantId===tenant&&typeof r.more==='boolean'&&Array.isArray(r.works)&&r.works.length<=50&&r.works.every(w=>/^[a-f0-9-]{36}$/i.test(w.workId)&&/^[a-f0-9-]{36}$/i.test(w.unitId)&&Number.isInteger(w.workVersion)&&w.workVersion>0&&Number.isInteger(w.unitVersion)&&w.unitVersion>0&&[w.title,w.unitCode,w.dueDate,w.topic].every(s=>typeof s==='string')&&w.topic===('Maintenance review: '+w.unitCode+' · reference '+w.workId+' v'+w.workVersion).slice(0,150)&&['reported','assigned','scheduled','awaiting_acceptance'].includes(w.status))&&new Set(r.works.map(w=>w.workId)).size===r.works.length;
type Meeting={id:string;meetingOn:string;title:string};
type Item={id:string;topic:string;minutes:string|null;decision:'none'|'recorded'|'deferred';
  action:{ownerId:string;description:string;dueOn:string}|null};
type Version={boardCloseBundleAvailable?:true;meetingId:string;meetingOn:string;title:string;draftId:string;revision:number;items:Item[];
  correctionReason:string|null;supersedesRevision:number|null;digest:string;signedAt:string|null};
type Status={current:Version;canSign:boolean;history:Array<{revision:number;signedAt:string|null;supersedesRevision:number|null}>};
type Draft={meetingOn:string;title:string;expectedRevision:number|null;correctionReason:string|null;items:Item[]};
type Pending={id:string;path:string}&(
  {kind:'draft';body:Draft}|
  {kind:'sign';body:{digest:string;historicalRecordConfirmed:true};revision:number;draftId:string;meetingOn:string}
);
const errors:Record<number,string>={400:'Check the agenda fields.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'This meeting is not available.',409:'This version changed, is incomplete, or requires another eligible manager. Reload the meeting before retrying.'};
class BoardError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new BoardError(403);
  const response=await fetch(root+path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal,method:body===undefined?'GET':'PUT',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new BoardError(403);
  if(!response.ok)throw new BoardError(response.status);
  return await response.json() as T;
}

/** Mount only behind authenticated and unfenced HOA manager admission. */
export default function PropertyBoardMinutes({tenantId}:{tenantId:string}){
  return <Desk key={tenantId} tenantId={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const {user,captureIdentity}=useAuth();
  const agendaEpoch=useRef(0),agendaDraft=useRef(false);
  const [directory,setDirectory]=useState<Person[]>([]);
  const [meetings,setMeetings]=useState<Meeting[]>([]);
  const [status,setStatus]=useState<Status|null>(null);
  const [historic,setHistoric]=useState<Version|null>(null);
  const [editing,setEditing]=useState(false);
  const [items,setItems]=useState<Item[]>([]);
  const [agendaSources,setAgendaSources]=useState<AgendaSource[]>([]),[agendaSelected,setAgendaSelected]=useState<string[]>([]),[agendaMore,setAgendaMore]=useState(false),[agendaLoaded,setAgendaLoaded]=useState(false);
  const [deferredSelection,setDeferredSelection]=useState<string[]>([]);
  useEffect(()=>{
    const clear=()=>{agendaEpoch.current++;setAgendaSources([]);setAgendaSelected([]);setAgendaLoaded(false);setAgendaMore(false);
      if(agendaDraft.current){agendaDraft.current=false;setEditing(false);setItems([]);}};
    clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
    return()=>{agendaEpoch.current++;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
  },[tenantId,user]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const [stale,setStale]=useState<string|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setMessage('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof BoardError&&[401,403].includes(cause.status)){
          setDirectory([]);setMeetings([]);setStatus(null);setHistoric(null);setEditing(false);setItems([]);setAgendaSources([]);setAgendaSelected([]);setAgendaLoaded(false);
        }
        setError(cause instanceof BoardError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const loadIndex=useCallback(()=>void run(async signal=>{
    const [owners,index]=await Promise.all([request<{owners:Person[]}>(tenantId,'/action-owners',signal),request<{meetings:Meeting[]}>(tenantId,'',signal)]);
    if(!signal.aborted){setDirectory(owners.owners);setMeetings(index.meetings);}
  }),[run,tenantId]);
  useEffect(()=>{loadIndex();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[loadIndex]);
  async function read(id:string,signal:AbortSignal){
    const latest=await request<Status>(tenantId,ref(id),signal);
    if(!signal.aborted){setStatus(latest);setStale(null);setDeferredSelection([]);}
  }
  function choose(id:string){
    if(pending.current)return;
    agendaDraft.current=false;
    setStatus(null);setHistoric(null);setEditing(false);setItems([]);
    void run(signal=>read(id,signal));
  }
  function begin(){
    agendaDraft.current=false;
    setHistoric(null);setStale(null);setStatus(null);setItems([]);setEditing(true);
  }
  function prepareDeferred(version:Version){
    if(pending.current||stale||!version.signedAt||!deferredSelection.length)return;
    const selected=new Set(deferredSelection);
    const reviewed=version.items.filter(item=>selected.has(item.id)&&item.decision==='deferred');
    if(reviewed.length!==selected.size)return;
    void run(async signal=>{
      const latest=await request<Status>(tenantId,ref(version.meetingId),signal);
      if(signal.aborted)return;
      const fresh=latest.current;
      if(!fresh||fresh.meetingId!==version.meetingId||fresh.revision!==version.revision||
        fresh.digest!==version.digest||fresh.signedAt!==version.signedAt||
        !reviewed.every(item=>fresh.items.some(row=>row.id===item.id&&row.topic===item.topic&&row.decision==='deferred'))){
        setDeferredSelection([]);setStale(version.meetingId);throw new BoardError(409);
      }
      // This is only a new editable agenda, not a new signed record or carried assignment.
      agendaDraft.current=false;setStatus(null);setHistoric(null);setStale(null);setDeferredSelection([]);
      setItems(reviewed.map(item=>({id:crypto.randomUUID(),topic:item.topic,minutes:null,decision:'none',action:null})));
      setEditing(true);setMessage('Selected deferred topics copied into a new unsaved agenda. Enter a new meeting date and title.');
    });
  }
  function loadMaintenanceAgenda(){
    if(pending.current||editing||!user||!navigator.onLine)return;
    const epoch=agendaEpoch.current,identity=captureIdentity(user);
    setAgendaSources([]);setAgendaSelected([]);setAgendaLoaded(false);
    void run(async signal=>{
      const r=await request<AgendaPreview>(tenantId,'/maintenance-agenda-sources',signal);
      if(!exactAgenda(r,tenantId))throw new Error('Unverified maintenance sources');
      if(!signal.aborted&&identity()&&agendaEpoch.current===epoch&&document.visibilityState==='visible'){setAgendaSources(r.works);setAgendaMore(r.more);setAgendaLoaded(true);}
    });
  }
  function prepareMaintenanceAgenda(){
    if(pending.current||editing||!agendaSelected.length||!user||!navigator.onLine)return;
    const epoch=agendaEpoch.current,identity=captureIdentity(user);
    const selected=agendaSources.filter(w=>agendaSelected.includes(w.workId));
    if(selected.length!==agendaSelected.length||selected.length>20)return;
    void run(async signal=>{
      const sources=selected.map(({workId,workVersion,unitId,unitVersion})=>({workId,workVersion,unitId,unitVersion}));
      const r=await request<AgendaPreview>(tenantId,'/maintenance-agenda-preview',signal,{works:sources});
      if(signal.aborted||!identity()||agendaEpoch.current!==epoch||document.visibilityState!=='visible')return;
      if(!exactAgenda(r,tenantId)||r.works.length!==sources.length||!sources.every(w=>r.works.some(row=>row.workId===w.workId&&row.workVersion===w.workVersion&&row.unitId===w.unitId&&row.unitVersion===w.unitVersion)))throw new BoardError(409);
      setStatus(null);setHistoric(null);setStale(null);setDeferredSelection([]);setAgendaSources([]);setAgendaSelected([]);setAgendaLoaded(false);
      agendaDraft.current=true;setItems(r.works.map(w=>({id:crypto.randomUUID(),topic:w.topic,minutes:null,decision:'none',action:null})));
      setEditing(true);setMessage('Prepared separate unsaved discussion topics from current maintenance references. Enter a meeting date/title and review before saving. No decisions or minutes copied.');
    });
  }
  function revise(version:Version){
    agendaDraft.current=false;
    setHistoric(null);setItems(version.items);setEditing(true);
  }
  function mutateItem(id:string,patch:Partial<Item>){setItems(list=>list.map(item=>item.id===id?{...item,...patch}:item));}
  function store(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      try{
        const result=await request<Version>(tenantId,draft.path,signal,draft.body);
        if(signal.aborted)return;
        // A successful status alone does not mean this reviewed revision was signed.
        if(draft.kind==='sign'&&(!result||result.meetingId!==draft.id||result.meetingOn!==draft.meetingOn||
          result.revision!==draft.revision||result.draftId!==draft.draftId||result.digest!==draft.body.digest||
          typeof result.signedAt!=='string'||!Number.isFinite(Date.parse(result.signedAt))))throw new Error('Unverified minutes signature');
        agendaDraft.current=false;pending.current=null;setRetry(null);setEditing(false);setItems([]);setHistoric(null);setStatus(null);setStale(null);
        setMeetings(list=>list.some(m=>m.id===result.meetingId)?list:[{id:result.meetingId,title:result.title,meetingOn:result.meetingOn},...list]);
        setMessage(draft.kind==='sign'?'Minutes signed. Prior versions are preserved.':'Frozen draft version '+result.revision+' saved.');
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof BoardError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([401,403,404].includes(cause.status)){setStatus(null);setHistoric(null);setEditing(false);setItems([]);}
            if(cause.status===409&&status){setStale(draft.id);setEditing(false);setItems([]);}
          }else setRetry(draft);
        }
        throw cause;
      }
      await read(draft.id,signal);
    });
  }
  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current||!items.length)return;
    const form=new FormData(event.currentTarget),current=status?.current,id=current?.meetingId??crypto.randomUUID();
    const body:Draft={title:current?.title??String(form.get('title')??'').trim(),
      meetingOn:current?.meetingOn??String(form.get('meetingOn')??''),expectedRevision:current?.revision??null,
      correctionReason:String(form.get('reason')??'').trim()||null,
      items:items.map(item=>({...item,topic:item.topic.trim(),minutes:item.minutes?.trim()||null,
        action:item.action?{...item.action,description:item.action.description.trim()}:null}))};
    store({id,path:ref(id)+'/drafts'+ref(crypto.randomUUID()),body,kind:'draft'});
  }
  function sign(event:FormEvent<HTMLFormElement>,version:Version){
    event.preventDefault();
    if(pending.current||stale||!status?.canSign||new FormData(event.currentTarget).get('historical')!=='on')return;
    store({id:version.meetingId,path:ref(version.meetingId)+'/revisions/'+version.revision+'/sign',
      body:{digest:version.digest,historicalRecordConfirmed:true},kind:'sign',revision:version.revision,
      draftId:version.draftId,meetingOn:version.meetingOn});
  }
  const locked=busy||Boolean(retry);
  const current=status?.current;
  const needsReason=Boolean(current?.signedAt||current?.supersedesRevision);
  const readItems=(version:Version)=><ol style={{paddingInlineStart:20}}>
    {version.items.map(item=><li key={item.id} style={wrap}>
      <strong>{item.topic}</strong><br/>{item.decision==='none'?'No recorded decision':item.decision==='recorded'?'Decision recorded':'Deferred'}
      {item.minutes&&<p style={wrap}>{item.minutes}</p>}
      {item.action&&<p style={wrap}>Action: {item.action.description} · {directory.find(p=>p.id===item.action?.ownerId)?.name??'Previously assigned officer'} · Due {item.action.dueOn}</p>}
    </li>)}
  </ol>;
  return <section style={card} aria-label="Private agenda and minutes">
    <h2 style={{margin:0}}>Meeting agenda and minutes</h2>
    <p>Record the meeting and its actions. No voting, quorum determination, legal certification or notices.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {retry&&<button disabled={busy} type="button" style={buttonStyles.primary} onClick={()=>store(retry)}>Retry the same {retry.kind==='draft'?'draft':'sign-off'}</button>}
    {stale&&<button disabled={locked} type="button" style={buttonStyles.secondary} onClick={()=>choose(stale)}>Reload current meeting</button>}
    <div style={field}>
      <button disabled={locked} type="button" style={buttonStyles.secondary} onClick={begin}>Create meeting draft</button>
      <label style={field}>Open a meeting<select value={current?.meetingId??''} disabled={locked}
        onChange={event=>{if(event.target.value)choose(event.target.value);}}>
        <option value="">Select a meeting</option>
        {meetings.map(m=><option key={m.id} value={m.id}>{m.meetingOn} · {m.title}</option>)}
      </select></label>
    </div>
    {!editing&&<details style={field}><summary>Prepare a meeting agenda from open maintenance work</summary>
      <p>Select exact current work references for neutral discussion topics, not decisions, assignments or recorded minutes. Work descriptions and resident information are not copied.</p>
      <button type="button" disabled={locked} style={buttonStyles.secondary} onClick={loadMaintenanceAgenda}>Load open maintenance references</button>
      {agendaLoaded&&!agendaSources.length&&<p>No current open maintenance references found.</p>}{agendaMore&&<p>First 50 open work references by due date.</p>}
      {agendaSources.map(w=><label key={w.workId} style={wrap}><input type="checkbox" checked={agendaSelected.includes(w.workId)} disabled={locked||(!agendaSelected.includes(w.workId)&&agendaSelected.length>=20)}
        onChange={e=>setAgendaSelected(prior=>e.target.checked?[...prior,w.workId]:prior.filter(id=>id!==w.workId))}/> {w.title} · {w.unitCode} · {w.status} · due {w.dueDate}</label>)}
      <button type="button" disabled={locked||!agendaSelected.length} style={buttonStyles.secondary} onClick={prepareMaintenanceAgenda}>Start separate agenda with selected work references</button>
    </details>}
    {editing&&<form key={current?.draftId??'new'} style={card} onSubmit={save}>
      <h3>{current?'Prepare a new draft version':'New meeting draft'}</h3>
      {!current&&<>
        <label style={field}>Meeting title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>
        <label style={field}>Meeting date<input name="meetingOn" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}/></label>
      </>}
      {needsReason&&<label style={field}>Reason for supersession<textarea name="reason" minLength={8} maxLength={300}
        rows={2} required defaultValue={current?.signedAt?'':current?.correctionReason??''} disabled={locked}/></label>}
      {items.map((item,index)=><fieldset key={item.id} style={{...field,minWidth:0}}>
        <legend>Agenda item {index+1}</legend>
        <label style={field}>Agenda topic<input required minLength={4} maxLength={150} value={item.topic} disabled={locked}
          onChange={e=>mutateItem(item.id,{topic:e.target.value})}/></label>
        <label style={field}>Minutes<textarea rows={3} maxLength={600} value={item.minutes??''} disabled={locked}
          onChange={e=>mutateItem(item.id,{minutes:e.target.value})}/></label>
        <label style={field}>Recorded outcome<select value={item.decision} disabled={locked}
          onChange={e=>mutateItem(item.id,{decision:e.target.value as Item['decision']})}>
          <option value="none">No recorded decision</option><option value="recorded">Decision recorded</option><option value="deferred">Deferred</option>
        </select></label>
        <label><input type="checkbox" checked={Boolean(item.action)} disabled={locked}
          onChange={e=>mutateItem(item.id,{action:e.target.checked?{ownerId:'',description:'',dueOn:''}:null})}/> Add an assigned action</label>
        {item.action&&<>
          <label style={field}>Assigned officer<select required value={item.action.ownerId} disabled={locked}
            onChange={e=>mutateItem(item.id,{action:{...item.action!,ownerId:e.target.value}})}>
            <option value="">Select an officer</option>{directory.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
          </select></label>
          <label style={field}>Action description<input required minLength={5} maxLength={300} disabled={locked} value={item.action.description}
            onChange={e=>mutateItem(item.id,{action:{...item.action!,description:e.target.value}})}/></label>
          <label style={field}>Action due date<input required type="date" min="2000-01-01" max="2099-12-31" disabled={locked} value={item.action.dueOn}
            onChange={e=>mutateItem(item.id,{action:{...item.action!,dueOn:e.target.value}})}/></label>
        </>}
        <button disabled={locked} type="button" style={buttonStyles.secondary}
          onClick={()=>setItems(currentItems=>currentItems.filter(row=>row.id!==item.id))}>Remove agenda item</button>
      </fieldset>)}
      <button disabled={locked||items.length>=20} type="button" style={buttonStyles.secondary}
        onClick={()=>setItems(list=>[...list,{id:crypto.randomUUID(),topic:'',minutes:null,decision:'none',action:null}])}>Add agenda item</button>
      <button disabled={locked||!items.length} style={buttonStyles.primary}>Save frozen draft</button>
    </form>}
    {current&&!editing&&<section style={card} aria-label="Current minutes">
      <h3 style={wrap}>{current.title}</h3>
      {current.signedAt&&<PropertyGovernanceReview tenantId={tenantId} kind="term" sourceId={current.meetingId} sourceVersion={current.revision}/>}
      <p>{current.meetingOn} · Version {current.revision} · {current.signedAt?'Signed minutes':'Draft minutes'}</p>
      <p style={wrap}>Snapshot digest: {current.digest}</p>
      {current.supersedesRevision&&<p style={wrap}>{current.signedAt?'Supersedes':'Proposes superseding'} version {current.supersedesRevision}: {current.correctionReason}</p>}
      {readItems(current)}
      {!stale&&current.signedAt&&current.items.some(item=>item.decision==='deferred')&&<fieldset style={field}>
        <legend>Prepare next meeting agenda</legend>
        <p>Select deferred topics for a separate new meeting. Prior minutes, decisions, action owners, dates and signatures are not copied.</p>
        {current.items.filter(item=>item.decision==='deferred').map(item=><label key={item.id} style={wrap}>
          <input type="checkbox" disabled={locked} checked={deferredSelection.includes(item.id)}
            onChange={event=>setDeferredSelection(list=>event.target.checked?[...list,item.id]:list.filter(id=>id!==item.id))}/> {item.topic}
        </label>)}
        <button type="button" disabled={locked||!deferredSelection.length} style={buttonStyles.secondary}
          onClick={()=>prepareDeferred(current)}>Start separate agenda with selected topics</button>
      </fieldset>}
      {current.signedAt&&current.boardCloseBundleAvailable===true&&<PropertyBoardCloseBundle key={current.digest} tenantId={tenantId} meetingId={current.meetingId} revision={current.revision} digest={current.digest}/>}
      {!stale&&<button type="button" disabled={locked} style={buttonStyles.secondary} onClick={()=>revise(current)}>
        {current.signedAt?'Draft a correction':'Create next draft'}</button>}
      {!stale&&status?.canSign&&<form style={field} onSubmit={event=>sign(event,current)}>
        <label><input name="historical" type="checkbox" required disabled={locked}/> I independently reviewed this historical record and its action assignments.</label>
        <button disabled={locked} style={buttonStyles.primary}>Sign this exact version</button>
      </form>}
      {!current.signedAt&&!status?.canSign&&<p>A different eligible manager must sign this draft.</p>}
      <section aria-label="Version history">
        <h4>Version history</h4>
        {status?.history.map(row=><button key={row.revision} type="button" style={buttonStyles.secondary} disabled={locked}
          onClick={()=>void run(async signal=>{const version=await request<Version>(tenantId,ref(current.meetingId)+'/revisions/'+row.revision,signal);
            if(!signal.aborted)setHistoric(version);})}>Open version {row.revision} ({row.signedAt?'signed':'draft'})</button>)}
      </section>
    </section>}
    {historic&&<section style={card} aria-label="Historical version">
      <h3>Version {historic.revision} ({historic.signedAt?'signed':'draft'})</h3>
      {readItems(historic)}
      {historic.signedAt&&historic.boardCloseBundleAvailable===true&&<PropertyBoardCloseBundle key={historic.digest} tenantId={tenantId} meetingId={historic.meetingId} revision={historic.revision} digest={historic.digest}/>}
    </section>}
  </section>;
}
