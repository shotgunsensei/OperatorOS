'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {HomeownerScheduleRelease} from './HomeownerSchedulePortal';

type Milestone={id:string;title:string;version:number;status:string;data:Record<string,unknown>};
type Display={label:string;selectionPrompt:string|null;plannedStart:string;plannedThrough:string};
type DocSource={id:string;kind:string;sourceVersion:number;sha256:string};
type Candidate={id:string;digest:string;entries:DocSource[]};
type DocDisplay={label:string;availability:'reference_only'};
type Report={current:{id:string;display:Display[];stagedAt:string;documents?:DocDisplay[]}|null;history:{id:string}[];status:string;documentCandidates?:Candidate|null};
export function ConstructionHomeownerScheduleStage({tenantId,projectId,projectVersion,canWrite,milestones,openNative}:{
  tenantId:string;projectId:string;projectVersion:number;canWrite:boolean;milestones:Milestone[];openNative?:()=>void;
}){
  const [open,setOpen]=useState(false),[report,setReport]=useState<Report>(),[selected,setSelected]=useState<string[]>([]);
  const [selectedDocs,setSelectedDocs]=useState<string[]>([]);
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
    const packet=report.documentCandidates,choices=packet?.entries.filter(d=>selectedDocs.includes(d.id))??[];
    const documents=packet&&choices.length?{packetId:packet.id,packetSha256:packet.digest,selections:choices.map(d=>({
      id:d.id,sourceVersion:d.sourceVersion,sha256:d.sha256,label:String(data.get('document:'+d.id)??'').trim(),
    }))}:undefined;
    const command={expectedProjectVersion:projectVersion,previousDraftId:report.history[0]?.id??null,confirmed:data.has('confirmed'),entries,...(documents?{documents}:{})};
    const key=JSON.stringify(command);if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    playing.current=true;setSaving(true);setError('');setNotice('');
    try{
      await api({method:'POST',body:JSON.stringify({...command,requestId:pending.current.id}),signal});
      if(signal.aborted)return;
      pending.current=undefined;setNotice('Internal schedule and selection preview staged. No homeowner access or message was created.');
      setSelected([]);setSelectedDocs([]);form.reset();rerun(x=>x+1);
    }catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'Staging failed.');}
    finally{if(!signal.aborted){setSaving(false);playing.current=false;}}
  }
  return <details style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Stage a homeowner schedule and selections</summary>
    <p>Staging alone does not give anyone access, send a notice, or confirm an official appointment. Enter homeowner-safe wording, not names, contacts, internal costs or crew notes.</p>
    <button type="button" style={buttonStyles.secondary} disabled={saving} onClick={()=>rerun(n=>n+1)}>Refresh staged preview</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {report?.status==='historical'&&<p>The previous preview is historical. Dates or selected records changed; review before staging a new edition.</p>}
    {report?.current&&<section aria-label="Staged internal schedule preview">
      <p>Internal edition staged {report.current.stagedAt}. Sharing, if enabled, requires a separate verified authorization below.</p>
      <ol>{report.current.display.map((d,i)=><li key={i}><strong>{d.label}</strong> · {d.plannedStart} through {d.plannedThrough} (planned)
        {d.selectionPrompt&&<p>Selection to discuss: {d.selectionPrompt}</p>}</li>)}</ol>
      {!!report.current.documents?.length&&<section aria-label="Staged document index">
        <h5>Staged document index</h5><p>References only. No files are attached or available to download.</p>
        <ul>{report.current.documents.map((d,i)=><li key={i}>{d.label} · Reference only</li>)}</ul>
      </section>}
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
      {!!report.documentCandidates?.entries.length&&<fieldset style={{minWidth:0}} key={report.documentCandidates.id}>
        <legend>Optional reviewed document index</legend>
        <p>Choose specific entries from the latest matching internal closeout packet. Only your approved labels are staged, never source text, filenames, or document bytes.</p>
        {report.documentCandidates.entries.map((d,i)=><div key={d.id}>
          <label><input type="checkbox" checked={selectedDocs.includes(d.id)} disabled={!selectedDocs.includes(d.id)&&selectedDocs.length>=8}
            onChange={e=>{const checked=e.currentTarget.checked;setSelectedDocs(x=>checked?[...x,d.id]:x.filter(id=>id!==d.id));}}/>
            {d.kind==='turnover_signoff'?'Turnover sign-off':'Inspection reference'} {i+1} · source v{d.sourceVersion}</label>
          {selectedDocs.includes(d.id)&&<label>Safe label for document {i+1} <input name={'document:'+d.id} minLength={3} maxLength={80} required/></label>}
        </div>)}
      </fieldset>}
      <label><input type="checkbox" name="confirmed" required/> I reviewed the planned dates and wording for this internal-only preview.</label>
      <button type="submit" style={buttonStyles.primary} disabled={saving||!selected.length}>Stage internal preview</button>
    </form>}
    {open&&canWrite&&<HomeownerScheduleRelease tenantId={tenantId} projectId={projectId} revision={projectVersion+':'+revision+':'+(report?.history[0]?.id??'')}
      ready={!!report&&!saving} openNative={openNative}/>}
  </details>;
}
