'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

const root='/api/modules/hoa-property-management/advisory-polls';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Choice={id:string;label:string};
type Poll={id:string;question:string;choices:Choice[];status:'open'|'closed';closedAt?:string|null;
  result:{suppressed:boolean;counts:Array<{choiceId:string;count:number}>|null}|null};
type Snapshot={poll:Poll;canVote:boolean;canClose:boolean;submitted:boolean};
type Directory={polls:Poll[];officers:Array<{id:string;name:string}>};
type Draft={id:string;path:string;body:unknown;kind:'open'|'respond'|'close'};
const errors:Record<number,string>={400:'Check the choices and select at least five different eligible officers.',
  401:'Sign in again.',403:'Current eligible HOA officer access is required.',404:'This advisory poll is not available.',
  409:'The poll is closed, the response already exists, or eligibility changed. Reload before trying again.'};
class PollError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new PollError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new PollError(403);
  if(!response.ok)throw new PollError(response.status);
  return await response.json() as T;
}

/** Mount only for authenticated, unfenced HOA officer managers. */
export default function PropertyAdvisoryPolls({tenantId}:{tenantId:string}){
  return <Desk key={tenantId} tenantId={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Directory|null>(null);
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [creating,setCreating]=useState(false);
  const [choices,setChoices]=useState(['','']);
  const [selected,setSelected]=useState<string[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const [retry,setRetry]=useState<Draft|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Draft|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setStatus('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof PollError&&[401,403].includes(cause.status)){
          setOverview(null);setSnapshot(null);setCreating(false);setChoices(['','']);setSelected([]);setRetry(null);pending.current=null;
        }
        if(cause instanceof PollError&&[404,409].includes(cause.status))setSnapshot(null);
        setError(cause instanceof PollError?cause.message:'Could not confirm the operation. Retry exactly the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const result=await request<Directory>(tenantId,'',signal);
    if(!signal.aborted){setOverview(result);setSelected(list=>list.filter(id=>result.officers.some(o=>o.id===id)));}
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[run,load]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const data=await request<Snapshot>(tenantId,ref(id),signal);
    if(!signal.aborted)setSnapshot(data);
  }
  function choose(id:string){
    setSnapshot(null);setCreating(false);
    if(id)void run(signal=>read(id,signal));
  }
  function send(draft:Draft){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof PollError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setCreating(false);setSnapshot(null);setSelected([]);setChoices(['','']);
      setStatus(({open:'Advisory poll opened with its eligible officer roster frozen.',respond:'Advisory response recorded.',close:'Advisory poll closed.'})[draft.kind]);
      await read(draft.id,signal);await load(signal);
    });
  }
  function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current||selected.length<5)return;
    const fields=new FormData(event.currentTarget);
    if(fields.get('advisory')!=='on')return;
    const id=crypto.randomUUID();
    send({id,path:ref(id),kind:'open',body:{question:String(fields.get('question')??'').trim(),
      choices:choices.map(label=>({id:crypto.randomUUID(),label:label.trim()})),officerIds:[...selected],advisoryOnlyConfirmed:true}});
  }
  function respond(event:FormEvent<HTMLFormElement>,poll:Poll){
    event.preventDefault();if(pending.current||!snapshot?.canVote)return;
    const id=poll.id,choiceId=String(new FormData(event.currentTarget).get('choice')??'');
    if(choiceId)send({id,path:ref(id)+'/ballot',kind:'respond',body:{choiceId}});
  }
  function close(event:FormEvent<HTMLFormElement>,poll:Poll){
    event.preventDefault();if(pending.current||!snapshot?.canClose||new FormData(event.currentTarget).get('close')!=='on')return;
    send({id:poll.id,path:ref(poll.id)+'/close',kind:'close',body:{advisoryOnlyConfirmed:true}});
  }
  const locked=busy||Boolean(retry),poll=snapshot?.poll;
  return <section aria-label="Internal nonbinding advisory polls" style={card}>
    <h2 style={{margin:0}}>Nonbinding board input</h2>
    <p>Internal officer views only. Not an election, proxy vote, binding decision or secret-ballot system. No messages are sent.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>send(retry)}>Retry the same advisory operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Reload advisory polls</button>
    <button type="button" style={buttonStyles.secondary} disabled={locked||!overview}
      onClick={()=>{setSnapshot(null);setSelected([]);setChoices(['','']);setCreating(true);}}>Create advisory poll</button>
    <label style={field}>Open eligible poll<select style={{minWidth:0,width:'100%'}} value={poll?.id??''} disabled={locked} onChange={e=>choose(e.target.value)}>
      <option value="">Select a poll</option>{overview?.polls.map(p=><option key={p.id} value={p.id}>{p.question}</option>)}
    </select></label>
    {creating&&<form style={card} onSubmit={open}>
      <label style={field}>Advisory question<textarea name="question" required minLength={8} maxLength={300} rows={3} disabled={locked}/></label>
      {choices.map((label,index)=><label key={index} style={field}>Choice {index+1}<input value={label} required minLength={2} maxLength={80}
        disabled={locked} onChange={e=>{const value=e.target.value;setChoices(list=>list.map((item,i)=>i===index?value:item));}}/></label>)}
      <div style={field}>
        <button type="button" disabled={locked||choices.length>=5} style={buttonStyles.secondary}
          onClick={()=>setChoices(list=>[...list,''])}>Add another choice</button>
        <button type="button" disabled={locked||choices.length<=2} style={buttonStyles.secondary}
          onClick={()=>setChoices(list=>list.slice(0,-1))}>Remove last choice</button>
      </div>
      <fieldset style={{minWidth:0}}><legend>Freeze eligible officers ({selected.length} selected; 5 to 50)</legend>
        {overview?.officers.map(officer=><label key={officer.id} style={{display:'block',overflowWrap:'anywhere',marginBlock:6}}>
          <input type="checkbox" checked={selected.includes(officer.id)}
            disabled={locked||(selected.length>=50&&!selected.includes(officer.id))}
            onChange={e=>{const checked=e.target.checked;setSelected(list=>checked?[...list,officer.id]:list.filter(id=>id!==officer.id));}}/> {officer.name}
        </label>)}
      </fieldset>
      <label><input type="checkbox" name="advisory" required disabled={locked}/> Advisory only. Choices and officer eligibility cannot change after opening.</label>
      <button style={buttonStyles.primary} disabled={locked||selected.length<5}>Open nonbinding poll</button>
    </form>}
    {poll&&snapshot&&<section style={card} aria-label="Selected advisory poll">
      <h3 style={wrap}>{poll.question}</h3>
      {poll.status==='open'&&<p>Open. No participation totals or results are available before closure.</p>}
      {snapshot.canVote&&<form style={field} onSubmit={event=>respond(event,poll)}>
        <fieldset style={{minWidth:0}}><legend>Choose one advisory response</legend>
          {poll.choices.map(choice=><label key={choice.id} style={{display:'block',overflowWrap:'anywhere'}}>
            <input type="radio" name="choice" value={choice.id} required disabled={locked}/> {choice.label}
          </label>)}
        </fieldset>
        <p>Responses cannot be changed after submission. The desk does not expose individual choices.</p>
        <button style={buttonStyles.primary} disabled={locked}>Submit advisory response</button>
      </form>}
      {snapshot.submitted&&<p>Your response is recorded.</p>}
      {snapshot.canClose&&<form style={field} onSubmit={event=>close(event,poll)}>
        <label><input name="close" type="checkbox" required disabled={locked}/> Close this advisory poll. It cannot be reopened.</label>
        <button style={buttonStyles.secondary} disabled={locked}>Close nonbinding poll</button>
      </form>}
      {poll.status==='closed'&&<section aria-label="Aggregate advisory results" style={card}>
        <h4 style={{margin:0}}>Closed advisory results</h4>
        {poll.result?.suppressed?<p>Aggregate results are withheld because too few people responded or a choice group was too small.</p>:
          <ul style={{paddingInlineStart:20}}>{poll.result?.counts?.map(row=><li key={row.choiceId} style={wrap}>
            {poll.choices.find(choice=>choice.id===row.choiceId)?.label}: {row.count}</li>)}</ul>}
      </section>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(poll.id)}>Reload selected poll</button>
    </section>}
  </section>;
}
