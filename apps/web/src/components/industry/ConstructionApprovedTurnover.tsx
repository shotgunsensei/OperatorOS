'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Project={projectId:string;title:string;version:number;targetDate:string;status:string};
type Review={project:Project;estimate:{id:string;version:number;title:string};approval:{id:string;version:number;planId:string;planVersion:number;reference:string;comparisonSha256:string;approvedOn:string;scheduleDeltaDays:number;costDeltaCents:number;beforeAuthorizedCents:number;afterAuthorizedCents:number};newTargetDate:string;canApply:boolean;sha256:string};
type Receipt={id:string;requestId:string;recordedAt:string;reason:string;projectVersionAfter:number;facts:Review;receiptSha256:string};
type Report={current:Project;review:Review|null;receipt:Receipt|null};
type Command={requestId:string;expectedSha256:string;reason:string;confirmApply:true};
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
const hash=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const day=(s:unknown)=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
function exactReview(r:Review,projectId:string,estimateId:string,approvalId:string,approvalVersion:number){
 return r?.project?.projectId===projectId&&day(r.project.targetDate)&&Number.isSafeInteger(r.project.version)&&r.project.version>0&&r.estimate?.id===estimateId&&r.approval?.id===approvalId&&r.approval.version===approvalVersion&&
 hash(r.approval.comparisonSha256)&&hash(r.sha256)&&day(r.newTargetDate)&&Number.isSafeInteger(r.approval.scheduleDeltaDays)&&Math.abs(r.approval.scheduleDeltaDays)<=730&&
 new Date(Date.parse(r.project.targetDate+'T00:00:00Z')+r.approval.scheduleDeltaDays*86400000).toISOString().slice(0,10)===r.newTargetDate&&
 [r.approval.beforeAuthorizedCents,r.approval.afterAuthorizedCents,r.approval.costDeltaCents].every(Number.isSafeInteger)&&r.approval.beforeAuthorizedCents+r.approval.costDeltaCents===r.approval.afterAuthorizedCents&&typeof r.canApply==='boolean';
}
export function ConstructionApprovedTurnover({tenantId,projectId,estimateId,approvalId,approvalVersion,canWrite,onRefresh}:{tenantId:string;projectId:string;estimateId:string;approvalId:string;approvalVersion:number;canWrite:boolean;onRefresh?:()=>void}){
 const [opened,setOpened]=useState(false),[report,setReport]=useState<Report>(),[error,setError]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[working,setWorking]=useState(false),[pending,setPending]=useState<Command>();
 const controller=useRef<AbortController>(),busy=useRef(false);
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls/approvals/'+encodeURIComponent(approvalId)+'/turnover-target';
 const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
 async function api(init:RequestInit={}){
   if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the approved change.');
   const response=await fetch(path,{...init,credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
   const body=await response.json();if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the approved change.');
   if(!response.ok)throw Error(typeof body.error==='string'?body.error:'Could not verify the exact project target.');return body;
 }
 const validReceipt=(r:Receipt)=>r&&exactReview(r.facts,projectId,estimateId,approvalId,approvalVersion)&&r.projectVersionAfter===r.facts.project.version+1&&hash(r.receiptSha256)&&typeof r.id==='string'&&typeof r.requestId==='string'&&typeof r.reason==='string';
 async function read(signal:AbortSignal){const next=await api({signal}) as Report;
   if(next?.current?.projectId!==projectId||!day(next.current.targetDate)||!Number.isSafeInteger(next.current.version)||
     (next.review?next.receipt!==null||!exactReview(next.review,projectId,estimateId,approvalId,approvalVersion)||next.review.project.version!==next.current.version||next.review.project.targetDate!==next.current.targetDate:!next.receipt||!validReceipt(next.receipt)))throw Error('The exact project target review could not be verified.');return next;}
 async function run(action:(signal:AbortSignal)=>Promise<void>){if(busy.current)return;const c=new AbortController();controller.current=c;busy.current=true;setWorking(true);setError('');try{await action(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not confirm the change.');}finally{if(controller.current===c){controller.current=undefined;busy.current=false;setWorking(false);}}}
 function refresh(){setReport(undefined);setConfirmed(false);setPending(undefined);void run(async signal=>{const current=await read(signal);if(!signal.aborted)setReport(current);});}
 useEffect(()=>{if(!opened)return;refresh();return()=>{controller.current?.abort();controller.current=undefined;busy.current=false;};
   // eslint-disable-next-line react-hooks/exhaustive-deps
 },[opened,path,tenantId]);
 function apply(){const review=report?.review;if(!review?.canApply||!confirmed||!canWrite||reason.trim().length<6||working)return;
   const command=pending??{requestId:crypto.randomUUID(),expectedSha256:review.sha256,reason:reason.trim(),confirmApply:true as const};setPending(command);
   void run(async signal=>{let candidate:Receipt|undefined;
     const exact=(r:Receipt)=>validReceipt(r)&&r.requestId===command.requestId&&r.reason===command.reason&&JSON.stringify(r.facts)===JSON.stringify(review);
     try{const result=await api({signal,method:'POST',body:JSON.stringify(command)});if(exact(result.receipt))candidate=result.receipt;}catch{/* Recover only from an authorized readback. */}
     const latest=await read(signal);if(signal.aborted)return;
     if(!latest.receipt||!exact(latest.receipt)||(candidate&&candidate.id!==latest.receipt.id))throw Error('The target change is not confirmed. Refresh the current review or retry the exact request.');
     setReport(latest);setPending(undefined);setConfirmed(false);setReason('');
   });}
 const review=report?.review,receipt=report?.receipt;
 return <section aria-label="Approved turnover target change" style={{display:'grid',gap:space.sm,minWidth:0,marginBlock:space.sm,overflowWrap:'anywhere'}}>
   <button type="button" style={button} aria-expanded={opened} onClick={()=>{if(opened){setOpened(false);setReport(undefined);setPending(undefined);setReason('');setConfirmed(false);setWorking(false);setError('');}else setOpened(true);}}>{opened?'Close turnover target review':'Apply approved day offset to internal turnover target'}</button>
   {opened&&<><p>This changes the native project target only. The cost delta is already accounted for in the written approval. No crew visit, customer commitment, invoice or authority booking is changed.</p>
     {working&&<p role="status">Checking the exact written approval and project target.</p>}{error&&<p role="alert">{error}</p>}
     <button type="button" style={button} disabled={working} onClick={refresh}>Refresh exact turnover review</button>
     {review&&<><dl><dt>Written approval</dt><dd>{review.approval.reference}</dd><dt>Recorded cost impact</dt><dd>{money(review.approval.costDeltaCents)} · {money(review.approval.beforeAuthorizedCents)} to {money(review.approval.afterAuthorizedCents)}</dd><dt>Current internal turnover target</dt><dd>{review.project.targetDate}</dd><dt>Approved planned day offset</dt><dd>{review.approval.scheduleDeltaDays}</dd><dt>Proposed internal target</dt><dd>{review.newTargetDate}</dd></dl>
       {!review.canApply&&<p>No applicable nonzero internal day change.</p>}
       {canWrite&&review.canApply&&<><label>Reason for applying this approval to the internal project target<textarea value={reason} maxLength={550} disabled={working||!!pending} onChange={e=>setReason(e.target.value)} style={{width:'100%',boxSizing:'border-box'}}/></label>
         <label><input type="checkbox" checked={confirmed} disabled={working||!!pending} onChange={e=>setConfirmed(e.target.checked)}/> I verified this written change applies to the internal project turnover target and reviewed the original and proposed dates.</label>
         <button type="button" style={buttonStyles.primary} disabled={!confirmed||working||reason.trim().length<6} onClick={apply}>{pending?'Retry exact target change':'Apply approved internal target change'}</button></>}
     </>}
     {receipt&&<><p role="status">The written approval was applied exactly once. Saved internal target moved from {receipt.facts.project.targetDate} to {receipt.facts.newTargetDate}.</p><p>Reason: {receipt.reason}. Saved project version {receipt.projectVersionAfter}.</p>
       <p>Current project register target: {report.current.targetDate}{report.current.version!==receipt.projectVersionAfter?' (later native revision)':''}.</p>
       {onRefresh&&<button type="button" style={button} onClick={onRefresh}>Refresh project register</button>}</>}
   </>}
 </section>;
}
