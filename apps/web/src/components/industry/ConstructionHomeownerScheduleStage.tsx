'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Milestone={id:string;title:string;version:number;status:string;data:Record<string,unknown>};
type Display={label:string;selectionPrompt:string|null;plannedStart:string;plannedThrough:string};
type Report={current:{id:string;display:Display[];stagedAt:string}|null;history:{id:string}[];status:string};
export function ConstructionHomeownerScheduleStage({tenantId,projectId,projectVersion,canWrite,milestones}:{
  tenantId:string;projectId:string;projectVersion:number;canWrite:boolean;milestones:Milestone[];
}){
  const [open,setOpen]=useState(false),[report,setReport]=useState<Report>(),[selected,setSelected]=useState<string[]>([]);
  const [refresh,rerun]=useState(0),[error,setError]=useState(''),[notice,setNotice]=useState(''),[saving,setSaving]=useState(false);
  const pending=useRef<{key:string;id:string}>(),playing=useRef(false),session=useRef<AbortController>();
  const endpoint='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/homeowner-schedule-stage';
  const revision=milestones.map(m=>m.id+':'+m.version).join(',');
  const usable=milestones.filter(m=>['scheduled','in_progress','complete'].includes(m.status));
  async function api<T>(o:RequestInit={}){
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this project.');
    const response=await fetch(endpoint,{...o,credentials:'include',cache:'no-store',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this project.');
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The internal preview could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!open)return;
    const c=new AbortController();session.current=c;playing.current=false;setSaving(false);setError('');setReport(undefined);
    void api<Report>({signal:c.signal}).then(v=>{if(!c.signal.aborted)setReport(v);}).catch(e=>{
      if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not load this project preview.');
    });
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[open,endpoint,tenantId,projectVersion,revision,refresh]);
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!report||!canWrite||!session.current||playing.current)return;
    const form=e.currentTarget,data=new FormData(form),signal=session.current.signal;
    const entries=usable.filter(m=>selected.includes(m.id)).map(m=>({milestoneId:m.id,expectedVersion:m.version,
      label:String(data.get('label:'+m.id)??'').trim(),selectionPrompt:String(data.get('selection:'+m.id)??'').trim()||null}));
    if(!entries.length)return;
    const command={expectedProjectVersion:projectVersion,previousDraftId:report.history[0]?.id??null,confirmed:data.has('confirmed'),entries};
    const key=JSON.stringify(command);if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    playing.current=true;setSaving(true);setError('');setNotice('');
    try{
      await api({method:'POST',body:JSON.stringify({...command,requestId:pending.current.id}),signal});
      if(signal.aborted)return;
      pending.current=undefined;setNotice('Internal schedule and selection preview staged. No homeowner access or message was created.');
      setSelected([]);form.reset();rerun(x=>x+1);
    }catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'Staging failed.');}
    finally{if(!signal.aborted){setSaving(false);playing.current=false;}}
  }
  return <details style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Stage a homeowner schedule and selections</summary>
    <p>Internal preview only. This does not give anyone access, send a notice, or confirm an official appointment. Enter homeowner-safe wording, not names, contacts, internal costs or crew notes.</p>
    <button type="button" style={buttonStyles.secondary} disabled={saving} onClick={()=>rerun(n=>n+1)}>Refresh staged preview</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {report?.status==='historical'&&<p>The previous preview is historical. Dates or selected records changed; review before staging a new edition.</p>}
    {report?.current&&<section aria-label="Staged internal schedule preview">
      <p>Staged {report.current.stagedAt}. Nothing was shared.</p>
      <ol>{report.current.display.map((d,i)=><li key={i}><strong>{d.label}</strong> · {d.plannedStart} through {d.plannedThrough} (planned)
        {d.selectionPrompt&&<p>Selection to discuss: {d.selectionPrompt}</p>}</li>)}</ol>
    </section>}
    {canWrite&&report&&usable.length>0&&<form onSubmit={e=>void save(e)} style={{display:'grid',gap:space.sm,maxWidth:'40rem'}}>
      <p>Choose up to 12 exact milestone records and provide the wording to stage. Internal source titles below are not copied to the preview.</p>
      {usable.map(m=><fieldset key={m.id} style={{minWidth:0}}>
        <legend>{m.title} · v{m.version}</legend>
        <label><input type="checkbox" checked={selected.includes(m.id)} disabled={!selected.includes(m.id)&&selected.length>=12}
          onChange={e=>{const active=e.currentTarget.checked;setSelected(prev=>active?[...prev,m.id]:prev.filter(x=>x!==m.id));}}/> Include {m.title}</label>
        {selected.includes(m.id)&&<>
          <label>Public-facing wording for {m.title} <input name={'label:'+m.id} minLength={3} maxLength={80} required/></label>
          <label>Optional selection prompt for {m.title} <input name={'selection:'+m.id} minLength={3} maxLength={80}/></label>
        </>}
      </fieldset>)}
      <label><input type="checkbox" name="confirmed" required/> I reviewed the planned dates and wording for this internal-only preview.</label>
      <button type="submit" style={buttonStyles.primary} disabled={saving||!selected.length}>Stage internal preview</button>
    </form>}
  </details>;
}
