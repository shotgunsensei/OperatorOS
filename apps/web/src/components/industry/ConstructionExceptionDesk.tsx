'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Kind='correction'|'warranty'|'crew'|'permit';
type Urgency='overdue'|'due_today'|'due_soon';
type Row={id:string;jobId:string;jobTitle:string;title:string;kind:Kind;status:string;due:string;sourceReference:string|null;
  urgency:Urgency;version?:number};
type Cursor={due:string;rank:number;id:string};
type Report={asOf:string;through:string;rows:Row[];next:Cursor|null;manager:boolean};
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const categories={correction:'Inspection correction',warranty:'Warranty follow-up',crew:'Crew milestone',permit:'Permit follow-up'};
const urgency={overdue:'Overdue',due_today:'Due today',due_soon:'Due in the next 7 days'};
function plainDate(){
  const now=new Date();
  return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
}
function stage(r:Row){
  if(r.kind==='correction')return r.status==='submitted'?'Proof submitted · awaiting independent manager verification':'Assigned repair · proof not yet submitted';
  if(r.kind==='warranty')return r.status==='scheduled'?'Follow-up scheduled · still open':'Reported · follow-up needed';
  if(r.kind==='permit')return r.status==='denied'?'Internal follow-up needed after recorded denial':
    r.status==='submitted'?'Submission recorded · internal follow-up only':'Pending permit · internal follow-up only';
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
  tenantId:string;canManage:boolean;open:(row:{id:string;jobId:string;kind:Kind;version?:number;due?:string})=>void;
}){
  const [kind,setKind]=useState<''|Kind>('');
  const [deadline,setDeadline]=useState<''|Urgency>('');
  const [search,setSearch]=useState('');
  const findInput=useRef<HTMLInputElement>(null);
  const [report,setReport]=useState<Report>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  const request=useRef<AbortController>();
  const sourcePages=useRef(new Map<string,Cursor>());
  const busy=useRef(false);
  useEffect(()=>{
    const ctrl=new AbortController();request.current=ctrl;busy.current=false;sourcePages.current.clear();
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
    const cursor=report.next;
    busy.current=true;setLoading(true);setError('');
    try{
      const next=await load(tenantId,report.asOf,kind,deadline,signal,cursor);
      if(signal.aborted)return;
      if(next.manager!==report.manager||next.asOf!==report.asOf||next.through!==report.through)
        throw new Error('Access or the deadline view changed. Refresh before opening a job.');
      const additional=next.rows.filter(row=>!report.rows.some(old=>old.id===row.id));
      for(const row of additional)sourcePages.current.set(row.id,cursor);
      setReport({...next,rows:[...report.rows,...additional]});
    }catch(e){
      if(!signal.aborted){setReport(undefined);setError(e instanceof Error?e.message:'Could not load further exceptions. Refresh before opening a job.');}
    }
    finally{if(!signal.aborted){busy.current=false;setLoading(false);}}
  }
  async function openRow(row:Row){
    if(busy.current||!report||!request.current)return;
    const {signal}=request.current;
    busy.current=true;setLoading(true);setError('');
    try{
      if(row.kind==='warranty'||row.kind==='crew'){
        const changed='This follow-up changed or is no longer open. Refresh the exception desk.';
        if(!report.manager||report.asOf!==plainDate()||!Number.isSafeInteger(row.version))throw new Error(changed);
        const fresh=await load(tenantId,report.asOf,kind,deadline,signal,sourcePages.current.get(row.id));
        if(signal.aborted)return;
        if(!fresh.manager||fresh.asOf!==report.asOf||fresh.through!==report.through||!Array.isArray(fresh.rows))throw new Error(changed);
        const matches=fresh.rows.filter(candidate=>candidate?.id===row.id);
        const [current]=matches;
        if(matches.length!==1||current.kind!==row.kind||current.jobId!==row.jobId||current.due!==row.due||
          current.urgency!==row.urgency||current.status!==row.status||current.title!==row.title||current.jobTitle!==row.jobTitle||
          current.version!==row.version||current.sourceReference!==row.sourceReference)
          throw new Error(changed);
        open(row);
        return;
      }
      if(row.kind==='correction'){
        const changed='The correction changed or is no longer assigned to you. Refresh the exception desk.';
        if(getActiveTenantId()!==tenantId||!Number.isSafeInteger(row.version))throw new Error(changed);
        const response=await fetch('/api/modules/permit-warranty/projects/'+encodeURIComponent(row.jobId)+'/inspection-corrections',
          {signal,cache:'no-store',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId}});
        if(signal.aborted)return;
        if(!response.ok||getActiveTenantId()!==tenantId)throw new Error(changed);
        const value=await response.json() as {capabilities?:{manager?:boolean};records?:Array<{
          id:string;version:number;status:string;data?:{projectId?:string;due?:string};
        }>};
        if(signal.aborted)return;
        if(getActiveTenantId()!==tenantId||value?.capabilities?.manager!==report.manager||!Array.isArray(value.records))throw new Error(changed);
        const exact=value.records.filter(candidate=>candidate?.id===row.id);
        if(exact.length!==1||exact[0].version!==row.version||exact[0].status!==row.status||
          exact[0].data?.projectId!==row.jobId||exact[0].data?.due!==row.due)throw new Error(changed);
        open(row);
        return;
      }
      if(!report.manager||getActiveTenantId()!==tenantId||!Number.isSafeInteger(row.version))throw new Error('Refresh before opening this permit.');
      const params=new URLSearchParams({asOf:report.asOf,due:row.due,version:String(row.version)});
      const response=await fetch('/api/modules/permit-warranty/exception-desk/permit/'+encodeURIComponent(row.jobId)+'/'+encodeURIComponent(row.id)+'?'+params,
        {signal,cache:'no-store',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId}});
      const value=await response.json();
      if(signal.aborted)return;
      if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen exceptions.');
      if(!response.ok)throw new Error(typeof value.error==='string'?value.error:'Could not verify this permit follow-up.');
      if(value.id!==row.id||value.jobId!==row.jobId||value.kind!=='permit'||value.version!==row.version||value.due!==row.due)
        throw new Error('The permit follow-up changed. Refresh the exception desk.');
      open(row);
    }catch(e){
      if(!signal.aborted){setReport(undefined);setError(e instanceof Error?e.message:'Could not verify this permit follow-up.');}
    }finally{if(!signal.aborted){busy.current=false;setLoading(false);}}
  }
  const manager=report?.manager??canManage;
  const loaded=report?.rows??[];
  const terms=search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches=terms.length?loaded.filter(row=>{
    const label=[row.title,row.jobTitle,row.sourceReference,categories[row.kind],row.due].join(' ').toLocaleLowerCase();
    return terms.every(term=>label.includes(term));
  }):loaded;
  const emptyFilter=report?.next?'No loaded exceptions match. More may be available on the next page.':
    'No loaded exceptions match in this deadline view.';
  return <section aria-label="Cross-job exception desk" style={panel}>
    <h3>Cross-job exception desk</h3>
    <p>{manager?'Manager view of real correction, warranty, crew and permit follow-up dates.':'Your assigned inspection corrections across jobs.'}
      {' '}An internal due date is not an authority decision or booking.</p>
    <button type="button" style={buttonStyles.secondary} disabled={loading} onClick={()=>setRevision(n=>n+1)}>Refresh exceptions</button>
    <label>Deadline window <select value={deadline} disabled={loading} onChange={e=>{setReport(undefined);setDeadline(e.target.value as ''|Urgency);}}>
      <option value="">All open deadlines</option><option value="overdue">Overdue</option><option value="due_today">Due today</option>
      <option value="due_soon">Next 7 days</option>
    </select></label>
    {manager&&<label>Show exceptions <select value={kind} disabled={loading} onChange={e=>{setReport(undefined);setKind(e.target.value as ''|Kind);}}>
      <option value="">All scheduled categories</option><option value="correction">Inspection corrections</option>
      <option value="warranty">Warranty follow-ups</option><option value="crew">Crew milestones</option><option value="permit">Permit follow-ups</option>
    </select></label>}
    <label style={{display:'grid',gap:space.xs,minWidth:0}}>Find in loaded exceptions
      <input ref={findInput} type="search" maxLength={120} value={search}
        placeholder="Job, exception, or reference" aria-describedby="permit-exception-search-scope"
        onChange={event=>setSearch(event.currentTarget.value)}
        style={{boxSizing:'border-box',width:'100%',minWidth:0,minHeight:44,padding:'6px 8px'}}/>
    </label>
    <p id="permit-exception-search-scope">Search only the pages already loaded in this deadline view.</p>
    {search&&<div><button type="button" style={buttonStyles.secondary} onClick={()=>{setSearch('');findInput.current?.focus();}}>
      Clear exception search</button></div>}
    {error&&<p role="alert">{error}</p>}
    {loading&&<p role="status">Loading open deadlines…</p>}
    {report&&<p>As of {report.asOf} · Includes deadlines through {report.through}</p>}
    {report&&terms.length>0&&<p role="status">{matches.length===0?emptyFilter:
      matches.length+' of '+loaded.length+' loaded exceptions match.'}</p>}
    {report&&loaded.length===0&&terms.length===0&&<p>No open deadlines in this view.</p>}
    {matches.length>0?<ol style={{margin:0,paddingInlineStart:space.md,overflowWrap:'anywhere'}}>
      {matches.map(row=><li key={row.id} style={{marginBlock:space.sm}}>
        <strong>{urgency[row.urgency]} · {row.due}</strong>
        <h4>{row.title}</h4>
        <p>{row.jobTitle} · {categories[row.kind]} · {stage(row)}</p>
        {row.sourceReference&&<p>Recorded inspection reference: {row.sourceReference}</p>}
        <button type="button" style={buttonStyles.secondary} aria-label={'Open '+row.title+' in '+row.jobTitle} disabled={loading}
          onClick={()=>void openRow(row)}>Open in job</button>
      </li>)}
    </ol>:null}
    {!!report?.next&&<button type="button" style={buttonStyles.secondary} disabled={loading} onClick={()=>void more()}>Load more exceptions</button>}
  </section>;
}
