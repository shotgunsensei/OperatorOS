'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Source={id:string;jobId:string;kind:string;version?:number;due:string};
type Take={requestId:string;sourceId:string;jobId:string;kind:string;version:number;due:string;asOf:string;followDue:string;note:string};
type PlanHistory={id:string;previousVersion:number;version:number;previousFollowDue:string;previousNote:string;followDue:string;note:string;reason:string;recordedAt:string};
type Task={id:string;requestId:string;sourceId:string;jobId:string;sourceVersion:number;version:number;status:string;kind:string;due:string;followDue:string;note:string;jobTitle:string;sourceTitle:string;ownedByMe:boolean;outcome?:string;finishedAt?:string;planRevisions?:PlanHistory[]};
type Finish={expectedVersion:number;action:'complete'|'release';outcome:string};
type Revision={requestId:string;expectedVersion:number;expectedFollowDue:string;expectedNote:string;followDue:string;note:string;reason:string};
const path='/api/modules/permit-warranty/exception-desk/followthrough',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
class Rejected extends Error{constructor(readonly status:number,message:string){super(message);}}
const definitive=(e:unknown)=>e instanceof Rejected&&[400,401,403,404,409].includes(e.status);
const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
function useDesk(tenantId:string){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');const active=useRef<AbortController>();
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function run(action:(signal:AbortSignal)=>Promise<void>){if(active.current||getActiveTenantId()!==tenantId)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');try{await action(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Internal follow-through not verified.');}finally{if(active.current===c){active.current=undefined;if(!c.signal.aborted)setBusy(false);}}}
 async function api(signal:AbortSignal,suffix='',method='GET',body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen your organization.');
  const res=await fetch(path+suffix,{signal,method,credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const data=await res.json();
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Your organization changed.');if(!res.headers.get('cache-control')?.includes('no-store'))throw Error('Private response unconfirmed.');
  if(!res.ok)throw new Rejected(res.status,typeof data.error==='string'?data.error:'Original response unconfirmed. Retry only the same action.');return data;
 }
 return {busy,error,notice,setNotice,run,api};
}
export function ConstructionTakeExceptionFollowthrough({tenantId,row,asOf,changed}:{tenantId:string;row:Source;asOf:string;changed:()=>void}){
 const d=useDesk(tenantId),[open,setOpen]=useState(false),[due,setDue]=useState(''),[note,setNote]=useState(''),[pending,setPending]=useState<Take>();
 function save(){if(!Number.isSafeInteger(row.version)||!due||note.trim().length<6)return;
  const c=pending??{requestId:crypto.randomUUID(),sourceId:row.id,jobId:row.jobId,kind:row.kind,version:row.version!,due:row.due,asOf,followDue:due,note:note.trim()};setPending(c);
  void d.run(async signal=>{let r;try{r=await d.api(signal,'','POST',c);}catch(e){if(definitive(e))setPending(undefined);throw e;}
   if(!r?.id||r.requestId!==c.requestId||r.sourceId!==c.sourceId||r.jobId!==c.jobId||r.kind!==c.kind||r.sourceVersion!==c.version||r.followDue!==c.followDue||r.due!==c.due||r.note!==c.note||r.ownedByMe!==true||r.status!=='open'||r.version!==1)throw Error('Exact original ownership unconfirmed. Retry the same action.');
   setPending(undefined);setDue('');setNote('');d.setNotice('You own this internal follow-through. The source status is unchanged.');changed();
  });}
 return <div style={{...stack,marginBlock:space.sm}}><button style={buttonStyles.secondary} type="button" disabled={d.busy||!!pending} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Hide ownership plan':'Take responsibility for this exception'}</button>
  {open&&<><label>My internal follow-up due date<input style={field} type="date" value={due} disabled={d.busy||!!pending} onChange={e=>setDue(e.target.value)}/></label><label>My specific internal next step<textarea style={field} value={note} maxLength={750} disabled={d.busy||!!pending} onChange={e=>setNote(e.target.value)}/></label>
   <button style={buttonStyles.primary} type="button" disabled={d.busy||!due||note.trim().length<6} onClick={save}>{pending?'Recover exact original ownership':'Assign this internal follow-through to me'}</button>{d.error&&<p role="alert">{d.error}</p>}{d.notice&&<p role="status">{d.notice}</p>}</>}
 </div>;
}
export function ConstructionExceptionFollowthrough({tenantId,canWrite,revision}:{tenantId:string;canWrite:boolean;revision:number}){
 const d=useDesk(tenantId),[work,setWork]=useState<Task[]>(),[history,setHistory]=useState<Task[]>([]),[limited,setLimited]=useState(false),[chosen,setChosen]=useState<Task>(),[outcome,setOutcome]=useState(''),[pending,setPending]=useState<Finish>();
 const [revising,setRevising]=useState(false),[revisionDue,setRevisionDue]=useState(''),[revisionNote,setRevisionNote]=useState(''),[revisionReason,setRevisionReason]=useState(''),[revisionIntent,setRevisionIntent]=useState<Revision>();
 function load(){setWork(undefined);void d.run(async signal=>{const r=await d.api(signal);if(!Array.isArray(r.work)||r.work.length>100||!Array.isArray(r.history)||r.history.length>50||typeof r.truncated!=='boolean')throw Error('Exact work queue unavailable.');setWork(r.work);setHistory(r.history);setLimited(r.truncated);});}
 useEffect(()=>{if(revision&&!pending&&!revisionIntent&&!chosen)load();},[revision]);
 function finish(action:'complete'|'release'){if(!chosen?.ownedByMe||outcome.trim().length<6||!canWrite||revising||revisionIntent)return;const c=pending??{expectedVersion:chosen.version,action,outcome:outcome.trim()};setPending(c);const original=chosen;
  void d.run(async signal=>{let r;try{r=await d.api(signal,'/'+encodeURIComponent(original.id),'PATCH',c);}catch(e){if(definitive(e)){setPending(undefined);setChosen(undefined);setWork(undefined);}throw e;}const expected=c.action==='complete'?'completed':'released';
   if(r?.id!==original.id||r.sourceId!==original.sourceId||r.jobId!==original.jobId||r.sourceVersion!==original.sourceVersion||r.version!==original.version+1||r.status!==expected||r.outcome!==c.outcome||r.ownedByMe!==true)throw Error('Original follow-through outcome not confirmed. Retry the exact action.');
   setWork(old=>old?.filter(x=>x.id!==original.id));setHistory(old=>[r,...old].slice(0,50));setPending(undefined);setChosen(undefined);setOutcome('');d.setNotice('Internal follow-through '+expected+'. No underlying exception status or external decision changed.');
  });}
 function revise(recheck=false){
  if(!chosen?.ownedByMe||!canWrite||pending||d.busy||!revising||recheck&&!revisionIntent)return;
  const original=chosen,c=revisionIntent??{requestId:crypto.randomUUID(),expectedVersion:chosen.version,expectedFollowDue:chosen.followDue,expectedNote:chosen.note,followDue:revisionDue,note:revisionNote.trim(),reason:revisionReason.trim()};
  if(!c.followDue||c.note.length<6||c.reason.length<6||c.followDue===c.expectedFollowDue&&c.note===c.expectedNote)return;
  setRevisionIntent(c);
  void d.run(async signal=>{
   let r;try{const result=await d.api(signal,'/'+encodeURIComponent(original.id)+'/revisions'+(recheck?'/'+encodeURIComponent(c.requestId):''),recheck?'GET':'POST',recheck?undefined:c);r=result.receipt;}
   catch(e){if(!recheck&&definitive(e)){setRevisionIntent(undefined);setRevising(false);setChosen(undefined);setWork(undefined);}throw e;}
   if(!r?.id||r.requestId!==c.requestId||r.taskId!==original.id||r.sourceId!==original.sourceId||r.jobId!==original.jobId||r.sourceVersion!==original.sourceVersion||r.sourceDue!==original.due||r.previousVersion!==c.expectedVersion||r.version!==c.expectedVersion+1||r.status!=='open'||r.expectedFollowDue!==c.expectedFollowDue||r.expectedNote!==c.expectedNote||r.followDue!==c.followDue||r.note!==c.note||r.reason!==c.reason)throw Error('Exact original revision receipt unconfirmed. Read the original receipt or retry the same revision.');
   setRevisionIntent(undefined);setRevising(false);setChosen(undefined);setWork(undefined);setRevisionReason('');d.setNotice('Recorded exact internal plan revision. Original source date and status are unchanged. Receipt '+r.id+'. Load current work to continue.');
  });
 }
 return <section aria-label="Owned internal exception follow-through" style={{...cardStyle,...stack,padding:space.md}}><h3>Manager follow-through work</h3><p>Take responsibility from an exact open exception below. Close or release your own internal action when actually handled, even if the original job record changes. This never approves or resolves the underlying exception.</p>
  <button style={buttonStyles.secondary} disabled={d.busy||!!chosen} onClick={load} type="button">Load manager follow-through queue</button>{d.error&&<p role="alert">{d.error}</p>}{d.notice&&<p role="status">{d.notice}</p>}
  {work&&<p>{work.length} open internal actions.{limited?' First 100 shown.':''}</p>}{work?.map(r=><article key={r.id} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}><strong>{r.jobTitle} / {r.sourceTitle}</strong><span>{r.ownedByMe?'I own this action':'Another manager owns this action'}; internal due {r.followDue}</span><p>{r.note}</p>{Array.isArray(r.planRevisions)&&r.planRevisions.length>0&&<details><summary>Prior internal action plans ({r.planRevisions.length})</summary>{r.planRevisions.map(h=><article key={h.id} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}><strong>Revision {h.previousVersion} → {h.version}: {h.previousFollowDue} → {h.followDue}</strong><p>Previous action: {h.previousNote}</p><p>Revised action: {h.note}</p><p>Reason: {h.reason}</p><small>Recorded {h.recordedAt} · Receipt {h.id}</small></article>)}</details>}{canWrite&&r.ownedByMe&&<button type="button" style={buttonStyles.secondary} disabled={d.busy||!!chosen} onClick={()=>{setChosen(r);setOutcome('');setRevising(false);setRevisionIntent(undefined);}}>Work my action: {r.sourceTitle}</button>}</article>)}
  {chosen&&<><h4>{chosen.sourceTitle}</h4>{!pending&&!revising&&<button type="button" style={buttonStyles.secondary} disabled={d.busy} onClick={()=>{setRevisionDue(chosen.followDue);setRevisionNote(chosen.note);setRevisionReason('');setRevising(true);}}>Revise my internal due date or next step</button>}
  {revising?<section aria-label="Revise exact owned internal action plan" style={{...stack,border:'1px solid currentColor',padding:space.sm}}>
   <strong>Review exact current plan v{chosen.version}</strong><p>Underlying source due {chosen.due}. Internal follow-up due {chosen.followDue}. Changing your plan does not move an inspection or other source deadline, complete work, or notify anyone.</p>
   <label>Revised internal follow-up date<input type="date" style={field} value={revisionDue} disabled={d.busy||!!revisionIntent} onChange={e=>setRevisionDue(e.target.value)}/></label>
   <label>Revised specific next step<textarea style={field} value={revisionNote} maxLength={750} disabled={d.busy||!!revisionIntent} onChange={e=>setRevisionNote(e.target.value)}/></label>
   <label>Actual reason for revising the plan<textarea style={field} value={revisionReason} maxLength={400} disabled={d.busy||!!revisionIntent} onChange={e=>setRevisionReason(e.target.value)}/></label>
   <button type="button" style={buttonStyles.primary} disabled={d.busy||!revisionDue||revisionNote.trim().length<6||revisionReason.trim().length<6||revisionDue===chosen.followDue&&revisionNote.trim()===chosen.note} onClick={()=>revise()}>{revisionIntent?'Retry exact original plan revision':'Record revised internal plan'}</button>
   {revisionIntent?<button type="button" style={buttonStyles.secondary} disabled={d.busy} onClick={()=>revise(true)}>Read original plan revision receipt without writing</button>:<button type="button" style={buttonStyles.secondary} disabled={d.busy} onClick={()=>setRevising(false)}>Cancel plan revision</button>}
  </section>:<><label>Actual internal outcome or release reason<textarea style={field} maxLength={750} value={outcome} disabled={d.busy||!!pending} onChange={e=>setOutcome(e.target.value)}/></label>{pending?<button type="button" style={buttonStyles.primary} disabled={d.busy} onClick={()=>finish(pending.action)}>Recover exact original outcome</button>:<><button type="button" style={buttonStyles.primary} disabled={d.busy||outcome.trim().length<6} onClick={()=>finish('complete')}>Record completed internal action</button><button type="button" style={buttonStyles.secondary} disabled={d.busy||outcome.trim().length<6} onClick={()=>finish('release')}>Release my internal action</button><button type="button" style={buttonStyles.secondary} disabled={d.busy} onClick={()=>{setChosen(undefined);setOutcome('');}}>Cancel review</button></>}</>}</>}
  {!!history.length&&<details><summary>Recent completed or released follow-through</summary>{history.map(r=><p key={r.id}>{r.jobTitle} / {r.sourceTitle}: {r.status} - {r.outcome} ({r.finishedAt})</p>)}</details>}
 </section>;
}
