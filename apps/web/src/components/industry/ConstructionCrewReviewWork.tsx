'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionCrewCompletionHandoff} from './ConstructionCrewCompletionHandoff';
type Work={id:string;projectId:string;projectTitle:string;milestoneId:string;milestoneTitle:string;appointmentVersion:number;milestoneVersion:number;stage:'review'|'complete';workOn:string;reference:string;submittedAt:string;workArea:string;crew:string};
const base='/api/modules/permit-warranty';
const valid=(r:Work)=>!!r&&typeof r.id==='string'&&typeof r.projectId==='string'&&typeof r.milestoneId==='string'&&
 Number.isSafeInteger(r.appointmentVersion)&&Number.isSafeInteger(r.milestoneVersion)&&['review','complete'].includes(r.stage)&&
 typeof r.reference==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(r.workOn)&&Number.isFinite(Date.parse(r.submittedAt));
export function ConstructionCrewReviewWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(project:string,milestone:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[stage,setStage]=useState('all'),[selected,setSelected]=useState<string>(),[busy,setBusy]=useState(false),
 [error,setError]=useState(''),[unverified,setUnverified]=useState(0),[truncated,setTruncated]=useState(false);
 const current=useRef<AbortController|null>(null);
 useEffect(()=>()=>current.current?.abort(),[]);
 async function load(){
  if(current.current||getActiveTenantId()!==tenantId)return;
  const controller=new AbortController();current.current=controller;setBusy(true);setError('');setRows(undefined);setSelected(undefined);
  try{
   const response=await fetch(base+'/crew-completion-review-work',{signal:controller.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
   const data=await response.json();
   if(getActiveTenantId()!==tenantId||controller.signal.aborted)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!Array.isArray(data.work)||data.work.length>100||
    data.work.some((r:Work)=>!valid(r))||!Number.isSafeInteger(data.unverified)||data.unverified<0||typeof data.truncated!=='boolean')
    throw Error('The exact current handoff queue could not be verified.');
   setRows(data.work);setUnverified(data.unverified);setTruncated(data.truncated);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Crew review unavailable.');}
  finally{if(current.current===controller){current.current=null;if(!controller.signal.aborted)setBusy(false);}}
 }
 const visible=(rows??[]).filter(r=>stage==='all'||r.stage===stage);
 return <section aria-label="Crew completion review across jobs" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Crew completion review across jobs</h3><p>Independent review of actual submitted field-work references and current ready handoffs. Record a review or return to the assigned worker, then explicitly complete the native milestone. No authority approval, booking or financial action.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void load()}>Refresh current crew handoffs</button>
  <label>Review desk stage<select value={stage} onChange={e=>{setStage(e.target.value);setSelected(undefined);}} style={{width:'100%',minHeight:44}}><option value="all">All actionable handoffs</option><option value="review">Awaiting independent review</option><option value="complete">Ready for native completion</option></select></label>
  {error&&<p role="alert">{error}</p>}{truncated&&<p>First 100 candidate appointments checked. Open the native job for other current work.</p>}{unverified>0&&<p>{unverified} candidate appointments withheld because their current source or authority could not be verified.</p>}
  {rows&&visible.length===0&&<p>No current independent handoffs match this stage.</p>}
  {visible.map(r=><article key={r.id+':'+r.appointmentVersion+':'+r.milestoneVersion} style={{display:'grid',gap:space.xs,borderTop:'1px solid currentColor',paddingBlock:space.sm,minWidth:0}}>
   <strong>{r.projectTitle} / {r.milestoneTitle}</strong><p>{r.crew} / {r.workArea} | {r.stage==='review'?'Awaiting independent review':'Ready for native completion'}</p>
   <p>Reported work date {r.workOn} (UTC); actual reference {r.reference}. Submitted {new Date(r.submittedAt).toLocaleString()}.</p>
   <button type="button" style={buttonStyles.secondary} onClick={()=>openJob(r.projectId,r.milestoneId)}>Open native milestone</button>
   {canWrite&&<button type="button" style={buttonStyles.primary} aria-expanded={selected===r.id} onClick={()=>setSelected(v=>v===r.id?undefined:r.id)}>{selected===r.id?'Close exact handoff controls':'Open exact handoff controls'}</button>}
   {selected===r.id&&<ConstructionCrewCompletionHandoff tenantId={tenantId} path={base+'/projects/'+encodeURIComponent(r.projectId)+'/crew-dispatch/'+encodeURIComponent(r.id)+'/completion-handoff'} appointmentId={r.id} appointmentVersion={r.appointmentVersion} milestoneId={r.milestoneId} milestoneVersion={r.milestoneVersion} disabled={busy||!canWrite} onCompleted={()=>void load()}/>}
  </article>)}
 </section>;
}
