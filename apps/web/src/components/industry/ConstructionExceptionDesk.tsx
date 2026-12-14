'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Kind='correction'|'warranty'|'crew';
type Urgency='overdue'|'due_today'|'due_soon';
type Row={id:string;jobId:string;jobTitle:string;title:string;kind:Kind;status:string;due:string;sourceReference:string|null;
  urgency:Urgency};
type Cursor={due:string;rank:number;id:string};
type Report={asOf:string;through:string;rows:Row[];next:Cursor|null;manager:boolean};
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const categories={correction:'Inspection correction',warranty:'Warranty follow-up',crew:'Crew milestone'};
const urgency={overdue:'Overdue',due_today:'Due today',due_soon:'Due in the next 7 days'};
function plainDate(){
  const now=new Date();
  return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
}
function stage(r:Row){
  if(r.kind==='correction')return r.status==='submitted'?'Proof submitted · awaiting independent manager verification':'Assigned repair · proof not yet submitted';
  if(r.kind==='warranty')return r.status==='scheduled'?'Follow-up scheduled · still open':'Reported · follow-up needed';
  if(r.status==='blocked')return 'Crew work on hold';
  if(r.status==='in_progress')return 'Crew work in progress';
  return 'Crew milestone scheduled';
}
async function load(tenant:string,asOf:string,kind:''|Kind,deadline:''|Urgency,signal:AbortSignal,after?:Cursor){
  const check=()=>{if(getActiveTenantId()!==tenant)throw new Error('Your organization changed. Reopen exceptions.');};
  check();
  const query=new URLSearchParams({asOf});
  if(kind)query.set('kind',kind);
  if(deadline)query.set('urgency',deadline);
  if(after){query.set('afterDate',after.due);query.set('afterRank',String(after.rank));query.set('afterId',after.id);}
  const response=await fetch('/api/modules/permit-warranty/exception-desk?'+query,{cache:'no-store',credentials:'same-origin',
    signal,headers:{'X-Tenant-Id':tenant}});
  const data=await response.json();
  check();
  if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'The exception desk could not load.');
  return data as Report;
}

export function ConstructionExceptionDesk({tenantId,canManage,open}:{
  tenantId:string;canManage:boolean;open:(row:{id:string;jobId:string;kind:Kind})=>void;
}){
  const [kind,setKind]=useState<''|Kind>('');
  const [deadline,setDeadline]=useState<''|Urgency>('');
  const [report,setReport]=useState<Report>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  const request=useRef<AbortController>();
  const busy=useRef(false);
  useEffect(()=>{
    const ctrl=new AbortController();request.current=ctrl;busy.current=false;
    setReport(undefined);setError('');setLoading(true);
    void load(tenantId,plainDate(),kind,deadline,ctrl.signal).then(result=>{
      if(!ctrl.signal.aborted){setReport(result);setLoading(false);}
    },failure=>{
      if(!ctrl.signal.aborted){setError(failure instanceof Error?failure.message:'Could not load exceptions.');setLoading(false);}
    });
    return ()=>ctrl.abort();
  },[tenantId,kind,deadline,canManage,revision]);
  async function more(){
    if(!report?.next||busy.current||!request.current)return;
    const {signal}=request.current;
    busy.current=true;setLoading(true);setError('');
    try{
      const next=await load(tenantId,report.asOf,kind,deadline,signal,report.next);
      if(signal.aborted)return;
      if(next.manager!==report.manager||next.asOf!==report.asOf||next.through!==report.through)
        throw new Error('Access or the deadline view changed. Refresh before opening a job.');
      setReport(current=>current?{...next,rows:[...current.rows,...next.rows.filter(row=>!current.rows.some(old=>old.id===row.id))]}:next);
    }catch(e){
      if(!signal.aborted){setReport(undefined);setError(e instanceof Error?e.message:'Could not load further exceptions. Refresh before opening a job.');}
    }
    finally{if(!signal.aborted){busy.current=false;setLoading(false);}}
  }
  const manager=report?.manager??canManage;
  return <section aria-label="Cross-job exception desk" style={panel}>
    <h3>Cross-job exception desk</h3>
    <p>{manager?'Manager view of real correction deadlines, warranty follow-ups and crew milestones.':'Your assigned inspection corrections across jobs.'}
      {' '}An internal due date is not an authority decision or booking.</p>
    <button type="button" style={buttonStyles.secondary} disabled={loading} onClick={()=>setRevision(n=>n+1)}>Refresh exceptions</button>
    <label>Deadline window <select value={deadline} disabled={loading} onChange={e=>{setReport(undefined);setDeadline(e.target.value as ''|Urgency);}}>
      <option value="">All open deadlines</option><option value="overdue">Overdue</option><option value="due_today">Due today</option>
      <option value="due_soon">Next 7 days</option>
    </select></label>
    {manager&&<label>Show exceptions <select value={kind} disabled={loading} onChange={e=>{setReport(undefined);setKind(e.target.value as ''|Kind);}}>
      <option value="">All scheduled categories</option><option value="correction">Inspection corrections</option>
      <option value="warranty">Warranty follow-ups</option><option value="crew">Crew milestones</option>
    </select></label>}
    {error&&<p role="alert">{error}</p>}
    {loading&&<p role="status">Loading open deadlines…</p>}
    {report&&<p>As of {report.asOf} · Includes deadlines through {report.through}</p>}
    {report?.rows.length===0&&<p>No open deadlines in this view.</p>}
    {report?.rows.length?<ol style={{margin:0,paddingInlineStart:space.md,overflowWrap:'anywhere'}}>
      {report.rows.map(row=><li key={row.id} style={{marginBlock:space.sm}}>
        <strong>{urgency[row.urgency]} · {row.due}</strong>
        <h4>{row.title}</h4>
        <p>{row.jobTitle} · {categories[row.kind]} · {stage(row)}</p>
        {row.sourceReference&&<p>Recorded inspection reference: {row.sourceReference}</p>}
        <button type="button" style={buttonStyles.secondary} aria-label={'Open '+row.title+' in '+row.jobTitle} disabled={loading}
          onClick={()=>open(row)}>Open in job</button>
      </li>)}
    </ol>:null}
    {!!report?.next&&<button type="button" style={buttonStyles.secondary} disabled={loading} onClick={()=>void more()}>Load more exceptions</button>}
  </section>;
}
