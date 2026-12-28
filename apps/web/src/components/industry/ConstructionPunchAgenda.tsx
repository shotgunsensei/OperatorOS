'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ConstructionPunchManagerBatch} from './ConstructionPunchManagerBatch';
import {ConstructionPunchWorkerBatch} from './ConstructionPunchWorkerBatch';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Task={id:string;projectId:string;jobTitle:string;title:string;version:number;status:string;location:string;trade:string;assigneeId:string;instructions:string;beforeReference:string;afterReference:string|null;reviewNote:string|null;canSubmit:boolean;canReview:boolean};
type Proof={id:string;title:string;reference:string;observed:string};
const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
const root='/api/modules/permit-warranty';
export function ConstructionPunchAgenda({tenantId,canWrite,canManage=false,openJob}:{tenantId:string;canWrite:boolean;canManage?:boolean;openJob:(job:string,id:string)=>void}){
  const [rows,setRows]=useState<Task[]>([]),[truncated,setTruncated]=useState(false),[active,setActive]=useState<Task>(),[proofs,setProofs]=useState<Proof[]>([]),[proofId,setProofId]=useState(''),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[filter,setFilter]=useState('actionable'),[proofCut,setProofCut]=useState(false);
  const ctrl=useRef(new AbortController()),running=useRef(false);
  const path=(r:Task)=>'/projects/'+encodeURIComponent(r.projectId)+'/punch-list/'+encodeURIComponent(r.id);
  async function request<T>(url:string,body?:unknown):Promise<T>{
    const signal=ctrl.current.signal;
    if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the desk.');
    const response=await fetch(root+url,{cache:'no-store',credentials:'include',signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{method:'PATCH',body:JSON.stringify(body)}:{})});
    const packet=await response.json();
    if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the desk.');
    if(!response.ok)throw Error(packet.error??'The punch desk request failed.');
    return packet;
  }
  async function refresh(){
    const data=await request<{rows:Task[];truncated:boolean}>('/punch-agenda');
    setRows(data.rows);setTruncated(data.truncated);setActive(undefined);setProofs([]);setProofId('');setNote('');
  }
  async function run(fn:()=>Promise<void>){
    if(running.current)return;
    running.current=true;setBusy(true);setError('');setNotice('');
    try{await fn();}catch(e){if(!ctrl.current.signal.aborted)setError(e instanceof Error?e.message:'Punch work was not confirmed.');}
    finally{running.current=false;if(!ctrl.current.signal.aborted)setBusy(false);}
  }
  useEffect(()=>{const c=new AbortController();ctrl.current=c;setBusy(true);
    void refresh().catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'The daily desk did not load.');}).finally(()=>{if(!c.signal.aborted)setBusy(false);});
    return()=>c.abort();
  },[tenantId]); // eslint-disable-line react-hooks/exhaustive-deps
  function select(r:Task){void run(async()=>{
    setActive(undefined);setProofs([]);setProofId('');setNote('');setProofCut(false);
    if(r.canSubmit){
      const data=await request<{id:string;version:number;proofs:Proof[];truncated:boolean}>(path(r)+'/agenda-proof?version='+r.version);
      if(data.id!==r.id||data.version!==r.version)throw Error('The assignment changed. Refresh.');
      setProofs(data.proofs);setProofCut(data.truncated);
    }
    setActive(r);
  });}
  function update(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!active)return;const r=active,form=new FormData(e.currentTarget),action=r.canSubmit?'submit':String(form.get('decision'));
    if(!canWrite||!['submit','accept','return'].includes(action)||(!r.canSubmit&&!r.canReview))return;
    const body={action,expectedVersion:r.version,...(action==='submit'?{afterEvidenceId:proofId}:action==='accept'?{acceptance:note.trim()}:{reason:note.trim()})};
    void run(async()=>{
      try{
        const result=await request<{record:{id:string;version:number;status:string;data:Record<string,unknown>}}>(path(r),body);
        const expected=action==='submit'?'ready':action==='accept'?'accepted':'rework';
        if(result.record.id!==r.id||result.record.version!==r.version+1||result.record.status!==expected||result.record.data.projectId!==r.projectId||
          (action==='submit'?result.record.data.afterEvidenceId!==proofId:action==='accept'?result.record.data.acceptance!==note.trim():result.record.data.reviewNote!==note.trim()))throw Error('The exact native update could not be confirmed.');
      }catch(e){await refresh();throw Error('Update not confirmed; current work was refreshed. Open the exact job to inspect its history before retrying. '+(e instanceof Error?e.message:''));}
      await refresh();setNotice(action==='submit'?'After-work reference submitted for independent review.':action==='accept'?'Native punch item independently accepted.':'Native punch item returned to its assigned worker.');
    });
  }
  const visible=rows.filter(r=>filter==='all'||(filter==='actionable'?(r.canSubmit||r.canReview):r.status===filter));
  return <section aria-label="Daily punch desk across jobs" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm}}>
    <h3>Daily punch desk across jobs</h3>{canWrite&&<ConstructionPunchWorkerBatch tenantId={tenantId} openJob={openJob}/>} {canWrite&&canManage&&<ConstructionPunchManagerBatch tenantId={tenantId} openJob={openJob}/>}<p>Returned work first, then independent reviews and open assignments. Work from the desk without opening every job; recorded references remain in the original job.</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(refresh)}>Refresh daily punch desk</button>
      <label>Work queue<select style={field} value={filter} onChange={e=>setFilter(e.target.value)}><option value="actionable">My actionable work</option><option value="all">All visible work</option><option value="rework">Returned for correction</option><option value="ready">Awaiting independent review</option><option value="open">Open assignments</option></select></label></div>
    {truncated&&<p>Showing the first 200 prioritized items. Refresh after completing work; this is not a complete count.</p>}
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <p>{visible.length} visible items in this queue.</p>
    {visible.map(r=><article key={r.id} style={{borderTop:'1px solid currentColor',paddingBlock:space.sm,display:'grid',gap:space.xs,overflowWrap:'anywhere'}}>
      <strong>{r.jobTitle} / {r.location}</strong><h4 style={{margin:0}}>{r.title} - {r.trade}</h4>
      <p>{r.status==='rework'?'Returned for correction':r.status==='ready'?'Awaiting independent review':'Open assignment'} / {r.instructions}</p>
      {r.reviewNote&&<p>Prior review: {r.reviewNote}</p>}<p>Before reference: {r.beforeReference}{r.afterReference&&<> / After reference: {r.afterReference}</>}</p>
      <div style={{display:'flex',gap:space.xs,flexWrap:'wrap'}}><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>openJob(r.projectId,r.id)}>Open native punch item</button>
      {canWrite&&(r.canSubmit||r.canReview)&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>select(r)}>{r.canSubmit?'Submit after-work proof':'Review completed work'}</button>}</div>
      {active?.id===r.id&&<form aria-label={'Act on '+r.title} style={{display:'grid',gap:space.xs}} onSubmit={update}>
        {r.canSubmit?<><label>My current after-work reference<select required style={field} value={proofId} onChange={e=>setProofId(e.target.value)}><option value="">Choose a recorded reference</option>{proofs.map(p=><option key={p.id} value={p.id}>{p.title} - {p.reference} ({p.observed})</option>)}</select></label>
          {!proofs.length&&<p>No eligible later proof. Open this job to record your actual evidence first.</p>}{proofCut&&<p>Showing newest 100 eligible references. Open the job if the required source is not listed.</p>}</>:
          <><label>Independent decision<select name="decision" required style={field}><option value="">Choose decision</option><option value="accept">Accept exact completed work</option><option value="return">Return for correction</option></select></label>
          <label>Review findings<textarea required maxLength={750} style={field} value={note} onChange={e=>setNote(e.target.value)}/></label></>}
        <button type="submit" style={buttonStyles.primary} disabled={busy||(r.canSubmit?!proofId:!note.trim())}>Save native punch action</button>
      </form>}
    </article>)}
  </section>;
}
