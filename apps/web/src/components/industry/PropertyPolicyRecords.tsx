'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/policy-records';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Doc={id:string;title:string;revision:number;sourceRef:string;note:string;digest:string;canSupersede?:boolean};
type State='open'|'working'|'closed'|'withdrawn';
type Entry={id:string;documentId:string;requestedRevision:number;requestedDigest:string;purpose:string;state:State;version:number};
type Detail={request:Entry;document:Doc;canStart:boolean;canClose:boolean;canWithdraw:boolean;
  events:Array<{id:string;state:State;note:string;responseRef:string|null;occurredAt:string}>};
type Overview={documents:Doc[];requests:Entry[];officers:Array<{id:string;name:string}>};
type Draft={path:string;body:unknown;type:'save'|'request'|'status';id:string;target:'document'|'request'};
const statuses={open:'Open',working:'In preparation',closed:'Closed internally',withdrawn:'Withdrawn'};
const errors:Record<number,string>={400:'Check the internal record fields. References are plain IDs, not links.',
  401:'Sign in again.',403:'Current HOA manager access is required.',404:'The document or request is not available.',
  409:'This version or status changed. Reload the record before trying again.'};
class RecordError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new RecordError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':'PUT',cache:'no-store',signal,credentials:'same-origin',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new RecordError(403);
  if(!response.ok)throw new RecordError(response.status);
  return await response.json() as T;
}

/** Render only for a current, unfenced HOA manager. */
export default function PropertyPolicyRecords({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Overview|null>(null);
  const [doc,setDoc]=useState<{versions:Doc[];canSupersede:boolean}|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [selectedVersion,setSelectedVersion]=useState('');
  const [drafting,setDrafting]=useState<'new'|'supersede'|null>(null);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState<Draft|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Draft|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNote('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof RecordError&&[401,403].includes(cause.status)){
          setOverview(null);setDoc(null);setDetail(null);setDrafting(null);pending.current=null;setRetry(null);
        }
        setError(cause instanceof RecordError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const next=await request<Overview>(tenantId,'',signal);
    if(!signal.aborted)setOverview(next);
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[load,run]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function readDoc(id:string,signal:AbortSignal){
    const data=await request<{versions:Doc[];canSupersede:boolean}>(tenantId,'/documents'+ref(id),signal);
    if(!signal.aborted){setDoc(data);setSelectedVersion(String(data.versions[0]?.revision??''));}
  }
  async function readRequest(id:string,signal:AbortSignal){
    const data=await request<Detail>(tenantId,'/requests'+ref(id),signal);
    if(!signal.aborted)setDetail(data);
  }
  function chooseDoc(id:string){
    setDoc(null);setDetail(null);setDrafting(null);
    if(id)void run(signal=>readDoc(id,signal));
  }
  function chooseRequest(id:string){
    setDetail(null);setDoc(null);setDrafting(null);
    if(id)void run(signal=>readRequest(id,signal));
  }
  function save(draft:Draft){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof RecordError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status)){setDoc(null);setDetail(null);setDrafting(null);}
          }else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setDrafting(null);setDoc(null);setDetail(null);
      setNote(draft.type==='save'?'Internal document version indexed.':draft.type==='request'?'Private internal request opened.':'Request status recorded.');
      if(draft.target==='document')await readDoc(draft.id,signal);else await readRequest(draft.id,signal);
      await load(signal);
    });
  }
  const locked=busy||Boolean(retry);
  const latest=doc?.versions[0];
  const version=doc?.versions.find(item=>String(item.revision)===selectedVersion);
  function write(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!drafting||pending.current)return;
    const fields=new FormData(event.currentTarget),old=drafting==='supersede'?latest:null,id=old?.id??crypto.randomUUID();
    save({id,path:'/documents'+ref(id)+'/versions'+ref(crypto.randomUUID()),type:'save',target:'document',body:{
      title:old?.title??String(fields.get('title')??'').trim(),expectedRevision:old?.revision??null,
      sourceRef:String(fields.get('source')??'').trim(),note:String(fields.get('note')??'').trim(),
    }});
  }
  function start(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!version||pending.current)return;
    const fields=new FormData(event.currentTarget),id=crypto.randomUUID();
    save({id,path:'/requests'+ref(id),type:'request',target:'request',body:{documentId:version.id,revision:version.revision,digest:version.digest,
      officerId:String(fields.get('officer')??''),purpose:String(fields.get('purpose')??'').trim()}});
  }
  function move(event:FormEvent<HTMLFormElement>,state:Exclude<State,'open'>){
    event.preventDefault();if(!detail||pending.current)return;
    const fields=new FormData(event.currentTarget),id=detail.request.id;
    save({id,path:'/requests'+ref(id)+'/events'+ref(crypto.randomUUID()),type:'status',target:'request',body:{
      expectedVersion:detail.request.version,state,note:String(fields.get('note')??'').trim(),responseRef:state==='closed'?String(fields.get('response')??'').trim():null,
    }});
  }
  const stateForm=(state:Exclude<State,'open'>,label:string)=> <form style={field} onSubmit={e=>move(e,state)} key={state+detail?.request.version}>
    <label style={field}>{label} reason<textarea name="note" rows={3} minLength={5} maxLength={600} required disabled={locked}/></label>
    {state==='closed'&&<label style={field}>Prepared internal reference<input name="response" minLength={4} maxLength={100} required disabled={locked}/></label>}
    <button style={buttonStyles.secondary} disabled={locked}>{label}</button>
  </form>;
  return <section aria-label="Private HOA document index and records requests" style={card}>
    <h2 style={{margin:0}}>Policy index and private records requests</h2>
    <p>Internal references only. No uploads, links, records delivery, notices, or legal determination.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Refresh private index</button>
    <button type="button" style={buttonStyles.secondary} disabled={locked}
      onClick={()=>{setDoc(null);setDetail(null);setDrafting('new');}}>Index a new policy record</button>
    <label style={field}>Open policy record<select style={{width:'100%',minWidth:0}} value={latest?.id??''} disabled={locked} onChange={e=>chooseDoc(e.target.value)}>
      <option value="">Select a document</option>{overview?.documents.map(item=><option value={item.id} key={item.id}>{item.title}</option>)}
    </select></label>
    <label style={field}>Open my internal request<select style={{width:'100%',minWidth:0}} value={detail?.request.id??''} disabled={locked}
      onChange={e=>chooseRequest(e.target.value)}>
      <option value="">Select a request</option>{overview?.requests.map(item=><option value={item.id} key={item.id}>
        {overview.documents.find(d=>d.id===item.documentId)?.title??item.id} · v{item.requestedRevision} · {statuses[item.state]}
      </option>)}
    </select></label>
    {drafting&&<form style={card} key={drafting+String(latest?.revision??'')} onSubmit={write}>
      {drafting==='new'&&<label style={field}>Record title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>}
      <label style={field}>Internal source reference<input name="source" required minLength={4} maxLength={100} disabled={locked}/></label>
      <label style={field}>{drafting==='new'?'Index note':'Supersession reason'}<textarea name="note" rows={3} required
        minLength={8} maxLength={300} disabled={locked}/></label>
      <button style={buttonStyles.primary} disabled={locked}>Save immutable indexed version</button>
    </form>}
    {latest&&version&&!drafting&&<section aria-label="Selected policy version" style={card}>
      <h3 style={wrap}>{latest.title}</h3>
      <label style={field}>Policy version<select disabled={locked} value={selectedVersion} onChange={e=>setSelectedVersion(e.target.value)}>
        {doc?.versions.map(v=><option value={v.revision} key={v.revision}>Version {v.revision}{v.revision===latest.revision?' (current)':' (superseded)'}</option>)}
      </select></label>
      <p style={wrap}>Source reference: {version.sourceRef}</p><p style={wrap}>{version.note}</p><p style={wrap}>Version digest: {version.digest}</p>
      {doc?.canSupersede&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setDrafting('supersede')}>Index a superseding version</button>}
      <form style={field} key={version.revision} onSubmit={start}>
        <label style={field}>Internal records officer<select name="officer" required defaultValue="" disabled={locked}>
          <option value="">Select an eligible officer</option>{overview?.officers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label style={field}>Request purpose<textarea name="purpose" required minLength={10} maxLength={600} rows={3} disabled={locked}/></label>
        <button style={buttonStyles.primary} disabled={locked||!overview?.officers.length}>Open request for this exact version</button>
      </form>
    </section>}
    {detail&&<section aria-label="Internal request timeline" style={card}>
      <h3 style={wrap}>{detail.document.title} · Requested version {detail.request.requestedRevision}</h3>
      <p>Status: {statuses[detail.request.state]}</p>
      <p style={wrap}>Original source reference: {detail.document.sourceRef}</p><p style={wrap}>{detail.request.purpose}</p>
      {!!detail.events.length&&<ol style={{paddingInlineStart:20}}>{detail.events.map(event=><li style={wrap} key={event.id}>
        {statuses[event.state]} · {event.note}{event.responseRef&&' · Prepared reference: '+event.responseRef}
      </li>)}</ol>}
      {detail.canStart&&stateForm('working','Start preparation')}
      {detail.canClose&&stateForm('closed','Record internal closure')}
      {detail.canWithdraw&&stateForm('withdrawn','Withdraw my request')}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>chooseRequest(detail.request.id)}>Reload request status</button>
    </section>}
  </section>;
}
