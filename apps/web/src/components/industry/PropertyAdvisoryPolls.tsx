'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyReviewedAdvisoryDrafts from './PropertyReviewedAdvisoryDrafts';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchesAdvisoryRead,matchesAdvisoryWrite,type AdvisoryProof} from './property-advisory-poll-proof';

const root='/api/modules/hoa-property-management/advisory-polls';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Choice={id:string;label:string};
type Poll={id:string;question:string;choices:Choice[];status:'open'|'closed';closedAt?:string|null;canFollowUp?:boolean;
  result:{suppressed:boolean;counts:Array<{choiceId:string;count:number}>|null;cancelled?:true;cancellationReason?:string}|null};
type Snapshot={poll:Poll;canVote:boolean;canClose:boolean;submitted:boolean};
type Directory={polls:Poll[];officers:Array<{id:string;name:string}>};
type Draft=AdvisoryProof & {path:string;body:unknown;writeVerified?:boolean};
const cancelLabels={scope_changed:'Question or scope changed',duplicate:'Duplicate poll',eligibility_concern:'Eligibility requires review',superseded:'Superseded by another advisory poll'} as const;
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
        if(cause instanceof PollError&&[404,409].includes(cause.status)&&!pending.current?.writeVerified)setSnapshot(null);
        setError(pending.current?.writeVerified?'The save was acknowledged, but the exact poll state is not confirmed. Check the saved operation without sending it again.':
          cause instanceof PollError?cause.message:'Could not confirm the operation. Retry exactly the same request.');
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
    if(data?.poll?.id!==id)throw new Error('Selected advisory poll mismatch');
    if(!signal.aborted)setSnapshot(data);
  }
  function choose(id:string){
    setSnapshot(null);setCreating(false);
    if(id)void run(signal=>read(id,signal));
  }
  function send(draft:Draft){
    pending.current=draft;
    void run(async signal=>{
      let candidate=draft;
      let updated:Snapshot;
      try{
        if(!candidate.writeVerified){
          const receipt=await request<unknown>(tenantId,draft.path,signal,draft.body);
          if(!matchesAdvisoryWrite(draft,receipt))throw new Error('Advisory receipt mismatch');
          candidate={...draft,writeVerified:true};
        }
        updated=await request<Snapshot>(tenantId,ref(draft.id),signal);
        if(!matchesAdvisoryRead(draft,updated))throw new Error('Advisory snapshot mismatch');
      }catch(cause){
        if(!signal.aborted){
          const definitive=cause instanceof PollError&&([401,403].includes(cause.status)||
            (!candidate.writeVerified&&[400,404,409].includes(cause.status)));
          if(definitive){pending.current=null;setRetry(null);}
          else{pending.current=candidate;setRetry(candidate);}
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setCreating(false);setSnapshot(updated);setSelected([]);setChoices(['','']);
      setStatus(({open:'Advisory poll opened with its eligible officer roster frozen.',respond:'Advisory response recorded.',close:'Advisory poll closed.',cancel:'Advisory poll cancelled without tallying or exposing responses.'})[draft.kind]);
      await load(signal);
    });
  }
  function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current||selected.length<5)return;
    const fields=new FormData(event.currentTarget);
    if(fields.get('advisory')!=='on')return;
    const id=crypto.randomUUID();
    const question=String(fields.get('question')??'').trim();
    const options=choices.map(label=>({id:crypto.randomUUID(),label:label.trim()}));
    send({id,path:ref(id),kind:'open',question,choices:options,
      body:{question,choices:options,officerIds:[...selected],advisoryOnlyConfirmed:true}});
  }
  function respond(event:FormEvent<HTMLFormElement>,poll:Poll){
    event.preventDefault();if(pending.current||!snapshot?.canVote)return;
    const id=poll.id,choiceId=String(new FormData(event.currentTarget).get('choice')??'');
    if(choiceId)send({id,question:poll.question,choices:poll.choices,path:ref(id)+'/ballot',kind:'respond',body:{choiceId}});
  }
  function close(event:FormEvent<HTMLFormElement>,poll:Poll){
    event.preventDefault();if(pending.current||!snapshot?.canClose||new FormData(event.currentTarget).get('close')!=='on')return;
    send({id:poll.id,question:poll.question,choices:poll.choices,path:ref(poll.id)+'/close',kind:'close',body:{advisoryOnlyConfirmed:true}});
  }

  async function cancel(event:FormEvent<HTMLFormElement>,poll:Poll){
    event.preventDefault();if(pending.current||active.current||!snapshot?.canClose||!globalThis.crypto?.subtle)return;
    const fields=new FormData(event.currentTarget),reason=String(fields.get('reason')??'');
    if(fields.get('cancel')!=='on'||!Object.prototype.hasOwnProperty.call(cancelLabels,reason))return;
    const data=new TextEncoder().encode(JSON.stringify(['hoa-advisory-cancel-v1',poll.id,poll.question,poll.choices.map(c=>[c.id,c.label])]));
    const expectedDigest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');
    if(getActiveTenantId()!==tenantId||pending.current||active.current)return;
    send({id:poll.id,question:poll.question,choices:poll.choices,path:ref(poll.id)+'/cancel',kind:'cancel',cancellationReason:reason,body:{expectedDigest,reason,advisoryOnlyConfirmed:true}});
  }
  const locked=busy||Boolean(retry),poll=snapshot?.poll;
  return <section aria-label="Internal nonbinding advisory polls" style={card}>
    <h2 style={{margin:0}}>Nonbinding board input</h2>
    <p>Internal officer views only. Not an election, proxy vote, binding decision or secret-ballot system. No messages are sent.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>send(retry)}>{retry.writeVerified?'Check the saved advisory operation':'Retry the same advisory operation'}</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Reload advisory polls</button>
    {overview&&<PropertyReviewedAdvisoryDrafts tenantId={tenantId} officers={overview.officers} closedPolls={overview.polls.filter(p=>p.canFollowUp===true&&p.status==='closed'&&!p.result?.cancelled)} disabled={locked} onFrozen={refresh}/>}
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
      {snapshot.canClose&&<form style={field} aria-label="Cancel nonbinding advisory poll" onSubmit={e=>void cancel(e,poll)}>
        <label style={field}>Cancellation reason<select name="reason" required defaultValue="" disabled={locked}><option value="">Select a reason</option>{Object.entries(cancelLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label><input type="checkbox" name="cancel" required disabled={locked}/> Cancel this exact poll without tallying or exposing responses. It cannot be reopened.</label>
        <button type="submit" style={buttonStyles.secondary} disabled={locked}>Cancel without publishing results</button>
      </form>}
      {poll.status==='closed'&&poll.result?.cancelled===true&&<section aria-label="Cancelled advisory poll" style={card}><h4>Advisory poll cancelled</h4><p>Responses were not tallied or published. Reason: {cancelLabels[poll.result.cancellationReason as keyof typeof cancelLabels]??'Internal cancellation'}</p></section>}
      {poll.status==='closed'&&poll.result?.cancelled!==true&&<section aria-label="Aggregate advisory results" style={card}>
        <h4 style={{margin:0}}>Closed advisory results</h4>
        {poll.result?.suppressed?<p>Aggregate results are withheld because too few people responded or a choice group was too small.</p>:
          <ul style={{paddingInlineStart:20}}>{poll.result?.counts?.map(row=><li key={row.choiceId} style={wrap}>
            {poll.choices.find(choice=>choice.id===row.choiceId)?.label}: {row.count}</li>)}</ul>}
      </section>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(poll.id)}>Reload selected poll</button>
    </section>}
  </section>;
}
