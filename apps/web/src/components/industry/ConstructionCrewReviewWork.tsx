'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionCrewCompletionHandoff} from './ConstructionCrewCompletionHandoff';
type Work={id:string;projectId:string;projectTitle:string;milestoneId:string;milestoneTitle:string;appointmentVersion:number;milestoneVersion:number;stage:'review'|'complete';offerId:string;offerSha256:string;workOn:string;reference:string;submittedAt:string;workArea:string;crew:string};
type Decision='ready_for_manager_completion'|'return_for_new_reference';
type BatchItem={projectId:string;appointmentId:string;command:{action:'review';requestId:string;expectedVersion:number;expectedMilestoneVersion:number;offerId:string;offerSha256:string;decision:Decision}};
const base='/api/modules/permit-warranty';
const valid=(r:Work)=>!!r&&typeof r.id==='string'&&typeof r.projectId==='string'&&typeof r.milestoneId==='string'&&
 Number.isSafeInteger(r.appointmentVersion)&&Number.isSafeInteger(r.milestoneVersion)&&['review','complete'].includes(r.stage)&&
 typeof r.offerId==='string'&&/^[a-f0-9]{64}$/.test(r.offerSha256)&&typeof r.reference==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(r.workOn)&&Number.isFinite(Date.parse(r.submittedAt));
export function ConstructionCrewReviewWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(project:string,milestone:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[stage,setStage]=useState('all'),[selected,setSelected]=useState<string>(),[busy,setBusy]=useState(false),
 [error,setError]=useState(''),[unverified,setUnverified]=useState(0),[truncated,setTruncated]=useState(false);
 const [decisions,setDecisions]=useState<Record<string,Decision>>({}),[batch,setBatch]=useState<BatchItem[]>(),[confirmed,setConfirmed]=useState(false),[notice,setNotice]=useState('');
 const current=useRef<AbortController|null>(null);
 useEffect(()=>()=>current.current?.abort(),[]);
 async function load(){
  if(current.current||getActiveTenantId()!==tenantId)return;
  const controller=new AbortController();current.current=controller;setBusy(true);setError('');setRows(undefined);setSelected(undefined);setDecisions({});setConfirmed(false);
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
 const chosen=(rows??[]).filter(r=>r.stage==='review'&&decisions[r.id]);
 function prepareBatch(){
  if(!canWrite||chosen.length<2||chosen.length>20||!confirmed||batch)return;
  setBatch(chosen.map(r=>({projectId:r.projectId,appointmentId:r.id,command:{action:'review',requestId:crypto.randomUUID(),
   expectedVersion:r.appointmentVersion,expectedMilestoneVersion:r.milestoneVersion,offerId:r.offerId,offerSha256:r.offerSha256,decision:decisions[r.id]}})));
 }
 async function saveBatch(){
  if(!canWrite||!batch||current.current||getActiveTenantId()!==tenantId)return;
  const controller=new AbortController();current.current=controller;setBusy(true);setError('');setNotice('');
  try{
   const response=await fetch(base+'/crew-completion-review-work/batch',{signal:controller.signal,credentials:'same-origin',cache:'no-store',redirect:'error',method:'POST',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({items:batch})});
   const result=await response.json();
   if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok){
    if([400,401,403,404,409].includes(response.status)){setBatch(undefined);setConfirmed(false);setDecisions({});setRows(undefined);throw Error('The exact batch was refused. Refresh current handoffs before making another decision.');}
    throw Error('The batch receipt is unconfirmed. Retry only the original batch.');
   }
   if(!response.headers.get('cache-control')?.includes('no-store')||!Array.isArray(result.receipts)||result.receipts.length!==batch.length||
    batch.some((item,i)=>{const x=result.receipts[i],r=x?.receipt;return x?.appointmentId!==item.appointmentId||x?.projectId!==item.projectId||x?.requestId!==item.command.requestId||
     !r?.id||!/^[a-f0-9]{64}$/.test(r.sha256)||r.status!==(item.command.decision==='ready_for_manager_completion'?'ready':'returned')||r.appointmentVersion!==item.command.expectedVersion||r.milestoneVersion!==item.command.expectedMilestoneVersion;}))
    throw Error('The exact batch receipt is unconfirmed. Retry only the original batch.');
   setNotice('Confirmed '+batch.length+' native independent review receipts. No milestone was completed. Refresh current handoffs.');
   setBatch(undefined);setConfirmed(false);setDecisions({});setRows(undefined);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'The original batch is unconfirmed.');}
  finally{if(current.current===controller){current.current=null;if(!controller.signal.aborted)setBusy(false);}}
 }
 const visible=(rows??[]).filter(r=>stage==='all'||r.stage===stage);
 return <section aria-label="Crew completion review across jobs" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Crew completion review across jobs</h3><p>Independent review of actual submitted field-work references and current ready handoffs. Record a review or return to the assigned worker, then explicitly complete the native milestone. No authority approval, booking or financial action.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!batch} onClick={()=>void load()}>Refresh current crew handoffs</button>
  <label>Review desk stage<select value={stage} disabled={!!batch} onChange={e=>{setStage(e.target.value);setSelected(undefined);}} style={{width:'100%',minHeight:44}}><option value="all">All actionable handoffs</option><option value="review">Awaiting independent review</option><option value="complete">Ready for native completion</option></select></label>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 candidate appointments checked. Open the native job for other current work.</p>}{unverified>0&&<p>{unverified} candidate appointments withheld because their current source or authority could not be verified.</p>}
  {rows&&visible.length===0&&<p>No current independent handoffs match this stage.</p>}
  {visible.map(r=><article key={r.id+':'+r.appointmentVersion+':'+r.milestoneVersion} style={{display:'grid',gap:space.xs,borderTop:'1px solid currentColor',paddingBlock:space.sm,minWidth:0}}>
   <strong>{r.projectTitle} / {r.milestoneTitle}</strong><p>{r.crew} / {r.workArea} | {r.stage==='review'?'Awaiting independent review':'Ready for native completion'}</p>
   <p>Reported work date {r.workOn} (UTC); actual reference {r.reference}. Submitted {new Date(r.submittedAt).toLocaleString()}.</p>
   <button type="button" style={buttonStyles.secondary} disabled={!!batch} onClick={()=>openJob(r.projectId,r.milestoneId)}>Open native milestone</button>
   {canWrite&&r.stage==='review'&&<label>Independent decision for {r.milestoneTitle}<select style={{width:'100%',minHeight:44}} disabled={busy||!!batch||!!selected} value={decisions[r.id]??''} onChange={e=>{
    const value=e.target.value;setConfirmed(false);setDecisions(old=>{const next={...old};if(value==='ready_for_manager_completion'||value==='return_for_new_reference')next[r.id]=value;else delete next[r.id];return next;});
   }}><option value="">Not selected</option><option value="ready_for_manager_completion">Ready for manager completion</option><option value="return_for_new_reference">Return for a new reference</option></select></label>}
   {canWrite&&<button type="button" disabled={!!batch||chosen.length>0} style={buttonStyles.primary} aria-expanded={selected===r.id} onClick={()=>setSelected(v=>v===r.id?undefined:r.id)}>{selected===r.id?'Close exact handoff controls':'Open exact handoff controls'}</button>}
   {selected===r.id&&<ConstructionCrewCompletionHandoff tenantId={tenantId} path={base+'/projects/'+encodeURIComponent(r.projectId)+'/crew-dispatch/'+encodeURIComponent(r.id)+'/completion-handoff'} appointmentId={r.id} appointmentVersion={r.appointmentVersion} milestoneId={r.milestoneId} milestoneVersion={r.milestoneVersion} disabled={busy||!canWrite} onCompleted={()=>void load()}/>}
  </article>)}
  {canWrite&&chosen.length>0&&!batch&&<div style={{display:'grid',gap:space.sm}}>
   <strong>{chosen.length} independent decisions selected</strong><p>Review each exact reference and disposition individually. Two to twenty distinct handoffs may be recorded together; native completion stays separate.</p>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed every selected exact reference and its individual disposition.</label>
   <button type="button" style={buttonStyles.secondary} disabled={!confirmed||chosen.length<2||chosen.length>20||busy} onClick={prepareBatch}>Review selected independent decisions</button>
  </div>}
  {batch&&<div style={{display:'grid',gap:space.sm}}><strong>Confirm exact batch of {batch.length} independent decisions</strong>
   {batch.map(item=><p key={item.appointmentId}>{rows?.find(r=>r.id===item.appointmentId)?.milestoneTitle} / {rows?.find(r=>r.id===item.appointmentId)?.reference}: {item.command.decision==='ready_for_manager_completion'?'Ready for manager completion':'Return for a new reference'}</p>)}
   <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void saveBatch()}>Record or recover this exact batch</button>
  </div>}
 </section>;
}
