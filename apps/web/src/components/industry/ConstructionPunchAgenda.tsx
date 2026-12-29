'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ConstructionPunchCrewHandoff} from './ConstructionPunchCrewHandoff';
import {ConstructionPunchManagerBatch} from './ConstructionPunchManagerBatch';
import {ConstructionPunchWorkerBatch} from './ConstructionPunchWorkerBatch';
import {ConstructionPunchCaptureGroup} from './ConstructionPunchCaptureGroup';
import {ConstructionPunchBlockerResolution} from './ConstructionPunchBlockerResolution';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Task={id:string;projectId:string;jobTitle:string;title:string;version:number;status:string;location:string;trade:string;assigneeId:string;instructions:string;beforeReference:string;afterReference:string|null;reviewNote:string|null;canSubmit:boolean;canReview:boolean;openBlockerId?:string|null;blockerReason?:string|null;canResolveBlocker?:boolean;workDueOn?:string|null;workPriority?:string|null;workPlanResponse?:string|null};
type Proof={id:string;title:string;reference:string;observed:string};
type Capture={requestId:string;expectedVersion:number;observed:string;category:string;title:string;reference:string;observation:string;confirmedActualReference:true};
type CaptureReceipt={id:string;requestId:string;projectId:string;punchId:string;afterEvidenceId:string;reference:string;observed:string;version:number;status:string};
const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
const root='/api/modules/permit-warranty';
export function ConstructionPunchAgenda({tenantId,canWrite,canManage=false,openJob}:{tenantId:string;canWrite:boolean;canManage?:boolean;openJob:(job:string,id:string)=>void}){
  const [rows,setRows]=useState<Task[]>([]),[truncated,setTruncated]=useState(false),[active,setActive]=useState<Task>(),[proofs,setProofs]=useState<Proof[]>([]),[proofId,setProofId]=useState(''),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[filter,setFilter]=useState('actionable'),[proofCut,setProofCut]=useState(false);
  const [captureOpen,setCaptureOpen]=useState(false),[pendingCapture,setPendingCapture]=useState<Capture>();
  const [activeBlocker,setActiveBlocker]=useState<string>(),[resolutionPending,setResolutionPending]=useState(false);
  const ctrl=useRef(new AbortController()),running=useRef(false);
  const path=(r:Task)=>'/projects/'+encodeURIComponent(r.projectId)+'/punch-list/'+encodeURIComponent(r.id);
  async function request<T>(url:string,body?:unknown,method='PATCH'):Promise<T>{
    const signal=ctrl.current.signal;
    if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the desk.');
    const response=await fetch(root+url,{cache:'no-store',credentials:'include',signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{method,body:JSON.stringify(body)}:{})});
    const packet=await response.json();
    if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the desk.');
    if(!response.ok)throw Object.assign(Error(packet.error??'The punch desk request failed.'),{httpStatus:response.status});
    return packet;
  }
  async function refresh(){
    const data=await request<{rows:Task[];truncated:boolean}>('/punch-agenda');
    setRows(data.rows);setTruncated(data.truncated);setActive(undefined);setProofs([]);setProofId('');setNote('');setCaptureOpen(false);setPendingCapture(undefined);setActiveBlocker(undefined);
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
    setActive(undefined);setProofs([]);setProofId('');setNote('');setProofCut(false);setCaptureOpen(false);setPendingCapture(undefined);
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
  function capture(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!active?.canSubmit||!canWrite)return;const r=active,f=new FormData(e.currentTarget);
    const command=pendingCapture??{requestId:crypto.randomUUID(),expectedVersion:r.version,observed:String(f.get('observed')??''),category:String(f.get('category')??''),
      title:String(f.get('title')??'').trim(),reference:String(f.get('reference')??'').trim(),observation:String(f.get('observation')??'').trim(),confirmedActualReference:true as const};
    if(!pendingCapture&&f.get('confirmed')!=='on')return;
    setPendingCapture(command);void run(async()=>{
     let result:{receipt:CaptureReceipt};
     try{result=await request(path(r)+'/capture-after-work',command,'POST');}
     catch(e){if(!pendingCapture&&[400,403,404,409].includes((e as {httpStatus?:number}).httpStatus??0)){setPendingCapture(undefined);throw e;}result=await request(path(r)+'/capture-receipts/'+command.requestId);}
     const saved=result.receipt;
     if(!saved?.id||saved.requestId!==command.requestId||saved.projectId!==r.projectId||saved.punchId!==r.id||!saved.afterEvidenceId||
       saved.reference!==command.reference||saved.observed!==command.observed||saved.version!==r.version+1||saved.status!=='ready')throw Error('The exact native after-work reference was not confirmed. Keep the original request.');
     await refresh();setNotice('Actual after-work reference recorded and submitted for independent manager review. No original files were verified.');
    });
  }
  const visible=rows.filter(r=>filter==='all'||(filter==='actionable'?(r.canSubmit||r.canReview||r.canResolveBlocker||!!r.openBlockerId):r.status===filter));
  return <section aria-label="Daily punch desk across jobs" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm}}>
    <h3>Daily punch desk across jobs</h3>{canWrite&&<><ConstructionPunchCaptureGroup key={'capture:'+tenantId} tenantId={tenantId} openJob={openJob}/><ConstructionPunchWorkerBatch tenantId={tenantId} openJob={openJob}/></>} {canWrite&&canManage&&<><ConstructionPunchCrewHandoff key={tenantId} tenantId={tenantId} openJob={openJob}/><ConstructionPunchManagerBatch tenantId={tenantId} openJob={openJob}/></>}<p>Returned work first, then independent reviews and open assignments. Work from the desk without opening every job; recorded references remain in the original job. Refresh the daily list after a separate group submission.</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}><button type="button" style={buttonStyles.secondary} disabled={busy||!!pendingCapture||resolutionPending} onClick={()=>void run(refresh)}>Refresh daily punch desk</button>
      <label>Work queue<select style={field} value={filter} onChange={e=>setFilter(e.target.value)}><option value="actionable">My actionable work</option><option value="all">All visible work</option><option value="rework">Returned for correction</option><option value="ready">Awaiting independent review</option><option value="open">Open assignments</option></select></label></div>
    {truncated&&<p>Showing the first 200 prioritized items. Refresh after completing work; this is not a complete count.</p>}
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <p>{visible.length} visible items in this queue.</p>
    {visible.map(r=><article key={r.id} style={{borderTop:'1px solid currentColor',paddingBlock:space.sm,display:'grid',gap:space.xs,overflowWrap:'anywhere'}}>
      <strong>{r.jobTitle} / {r.location}</strong><h4 style={{margin:0}}>{r.title} - {r.trade}</h4>
      {r.workDueOn&&<p><strong>Internal due {r.workDueOn} · {r.workPriority??'routine'}</strong>{r.workDueOn<new Date().toISOString().slice(0,10)?' · overdue':''}{r.workPlanResponse==='needs_coordination'?' · Worker needs coordination':r.workPlanResponse==='can_meet'?' · Worker can meet date':''}</p>}
      <p>{r.status==='rework'?'Returned for correction':r.status==='ready'?'Awaiting independent review':'Open assignment'} / {r.instructions}</p>
      {r.openBlockerId&&<p><strong>Work blocked:</strong> {r.blockerReason} {r.canResolveBlocker?"An independent manager can resolve it here.":"Waiting for independent manager resolution."}</p>}{r.reviewNote&&<p>Prior review: {r.reviewNote}</p>}<p>Before reference: {r.beforeReference}{r.afterReference&&<> / After reference: {r.afterReference}</>}</p>
      <div style={{display:'flex',gap:space.xs,flexWrap:'wrap'}}><button type="button" style={buttonStyles.secondary} disabled={busy||resolutionPending} onClick={()=>openJob(r.projectId,r.id)}>Open native punch item</button>
      {canWrite&&(r.canSubmit||r.canReview)&&<button type="button" style={buttonStyles.primary} disabled={busy||!!pendingCapture||!!activeBlocker} onClick={()=>select(r)}>{r.canSubmit?'Submit after-work proof':'Review completed work'}</button>}</div>
      {canManage&&canWrite&&r.canResolveBlocker&&r.openBlockerId&&<><button type="button" style={buttonStyles.primary} disabled={busy||!!pendingCapture||!!active||resolutionPending||!!activeBlocker&&activeBlocker!==r.id} aria-expanded={activeBlocker===r.id} onClick={()=>setActiveBlocker(old=>old===r.id?undefined:r.id)}>{activeBlocker===r.id?'Close blocker resolution':'Resolve exact reported blocker: '+r.title}</button>
      {activeBlocker===r.id&&<ConstructionPunchBlockerResolution key={r.id+':'+r.version} tenantId={tenantId} focus={r} canWrite={canWrite} onPending={setResolutionPending} onOriginal={()=>openJob(r.projectId,r.id)}/>}</>}
      {active?.id===r.id&&<form aria-label={'Act on '+r.title} style={{display:'grid',gap:space.xs}} onSubmit={update}>
        {r.canSubmit?<><label>My current after-work reference<select required style={field} value={proofId} onChange={e=>setProofId(e.target.value)}><option value="">Choose a recorded reference</option>{proofs.map(p=><option key={p.id} value={p.id}>{p.title} - {p.reference} ({p.observed})</option>)}</select></label>
          {!proofs.length&&<p>No eligible later proof. Record your actual after-work reference below or open the original job.</p>}{proofCut&&<p>Showing newest 100 eligible references. Open the job if the required source is not listed.</p>}</>:
          <><label>Independent decision<select name="decision" required style={field}><option value="">Choose decision</option><option value="accept">Accept exact completed work</option><option value="return">Return for correction</option></select></label>
          <label>Review findings<textarea required maxLength={750} style={field} value={note} onChange={e=>setNote(e.target.value)}/></label></>}
        <button type="submit" style={buttonStyles.primary} disabled={busy||!!pendingCapture||(r.canSubmit?!proofId:!note.trim())}>Save native punch action</button>
      </form>}
      {active?.id===r.id&&r.canSubmit&&canWrite&&<section aria-label="Capture actual after-work proof" style={{...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0}}>
       <button type="button" style={buttonStyles.secondary} disabled={busy||!!pendingCapture} aria-expanded={captureOpen} onClick={()=>setCaptureOpen(v=>!v)}>Record actual after-work evidence here</button>
       {captureOpen&&<form style={{display:'grid',gap:space.xs}} onSubmit={capture}>
        <p>Use the actual field observation and opaque document or photo reference for the same inspection as the original before-work proof. No file is uploaded or verified.</p>
        <fieldset disabled={busy||!!pendingCapture} style={{display:'grid',gap:space.xs,minWidth:0,border:0,padding:0,margin:0}}>
         <label>Actual after-work title<input name="title" style={field} required minLength={2} maxLength={160}/></label>
         <label>Actual observed date<input name="observed" type="date" style={field} required/></label>
         <label>After-work evidence category<select name="category" style={field} required><option value="">Choose category</option><option value="photo_reference">Photo reference</option><option value="report_reference">Report reference</option><option value="correction">Correction reference</option></select></label>
         <label>Actual after-work reference<input name="reference" style={field} required maxLength={240}/></label>
         <label>Actual after-work findings<textarea name="observation" style={field} required maxLength={750}/></label>
         <label><input name="confirmed" type="checkbox" required/> I recorded an actual later observation and reference for this assigned repair.</label>
        </fieldset>
        <button type="submit" style={buttonStyles.primary} disabled={busy}>{pendingCapture?'Recover exact capture and submission':'Record actual proof and submit for review'}</button>
       </form>}
      </section>}
    </article>)}
  </section>;
}
