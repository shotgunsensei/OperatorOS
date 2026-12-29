'use client';
import {useRef,useState,useEffect} from 'react';
import {getActiveTenantId,type TradeFlowKitJob} from '@/lib/auth';
type Task={id:string;version:number;title:string;status:string};
type Review={jobId:string;customerId:string;version:number;title:string;status:string;tasks:Task[];complete:boolean;canClose:boolean;digest:string};
export type CloseoutReceipt={receiptId:string;jobId:string;newVersion:number;completedAt:string};
type Command={commandId:string;digest:string;reviewed:true;workSummary:string};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export default function TradeFlowKitCloseoutDesk({tenantKey,job,canWrite,pending,onSaved,initiallyOpen=false,requiredTask,onPending}:{tenantKey:string;job:Pick<TradeFlowKitJob,'id'|'customerId'|'version'|'title'|'status'>;canWrite:boolean;pending:boolean;onSaved:(receipt:CloseoutReceipt)=>void;initiallyOpen?:boolean;requiredTask?:{id:string;version:number;observation?:string;receiptId?:string};onPending?:(value:boolean)=>void}){
 const [open,setOpen]=useState(initiallyOpen),[review,setReview]=useState<Review|null>(null),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState<Command|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[summary,setSummary]=useState(''),[receipt,setReceipt]=useState<CloseoutReceipt|null>(null);
 const active=useRef(true),running=useRef(false);useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 const current=()=>active.current&&getActiveTenantId()===tenantKey;
 const enabled=canWrite&&!pending&&!busy&&!receipt&&job.status==='in_progress'&&current();
 const path='/api/modules/tradeflowkit/jobs/'+encodeURIComponent(job.id)+'/closeout';
 async function inspect(){
  if(!enabled||running.current||uncertain)return;running.current=true;setBusy(true);setAck(false);setReview(null);setError('');
  try{const r=await fetch(path,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey}}),d=await r.json();if(!current())return;
   if(!r.ok||d.jobId!==job.id||d.customerId!==job.customerId||d.version!==job.version||d.title!==job.title||d.status!==job.status||typeof d.complete!=='boolean'||typeof d.canClose!=='boolean'||!Array.isArray(d.tasks)||d.tasks.length>100||new Set(d.tasks.map((t:Task)=>t.id)).size!==d.tasks.length||!d.tasks.every((t:Task)=>uuid.test(t.id)&&Number.isSafeInteger(t.version)&&typeof t.title==='string'&&typeof t.status==='string')||!/^[a-f0-9]{64}$/.test(d.digest))throw Error('Exact job and checklist changed. Refresh the job.');
   if(requiredTask&&!d.tasks.some((t:Task)=>t.id===requiredTask.id&&t.version===requiredTask.version&&t.status==='completed'))throw Error('The exact task just completed changed or is outside the current checklist. Open the current parent job before closing it.');
   setReview(d);
  }catch(e){if(current())setError(e instanceof Error?e.message:'Could not load current checklist.');}finally{running.current=false;if(current())setBusy(false);}
 }
 useEffect(()=>{if(initiallyOpen)void inspect();},[initiallyOpen]);
 async function confirm(recovery=false){
  if(!enabled||running.current||!review||(!recovery&&(!ack||summary.trim().length<10||!review.canClose||uncertain))||(recovery&&!uncertain))return;
  const body=uncertain??{commandId:crypto.randomUUID(),digest:review.digest,reviewed:true as const,workSummary:summary.trim()};running.current=true;setBusy(true);setError('');setUncertain(body);onPending?.(true);
  try{const r=await fetch(recovery?path+'?commandId='+encodeURIComponent(body.commandId):path,{method:recovery?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey,...(!recovery?{'Content-Type':'application/json'}:{})},...(!recovery?{body:JSON.stringify(body)}:{})}),d=await r.json();if(!current())return;
   if(!recovery&&r.status===409&&d.code==='CLOSEOUT_REVIEW_CHANGED'){setUncertain(null);onPending?.(false);setReview(null);setAck(false);throw Error(String(d.error));}
   const summaryDigest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.workSummary))),b=>b.toString(16).padStart(2,'0')).join('');if(!current())return;
   const expected=review.tasks.map(t=>({id:t.id,version:t.version,status:t.status}));
   if(!r.ok||!uuid.test(d.receiptId)||d.jobId!==job.id||d.customerId!==job.customerId||d.priorVersion!==review.version||d.newVersion!==review.version+1||d.status!=='done'||d.commandId!==body.commandId||d.digest!==body.digest||d.workSummaryDigest!==summaryDigest||!Number.isFinite(Date.parse(d.completedAt))||!Array.isArray(d.taskBasis)||d.taskBasis.length!==expected.length||!expected.every(t=>d.taskBasis.filter((a:Task)=>a.id===t.id&&a.version===t.version&&a.status===t.status).length===1))throw Error('Original closeout not confirmed. Check the original reference; do not submit another.');
   const verified={receiptId:d.receiptId,jobId:d.jobId,newVersion:d.newVersion,completedAt:d.completedAt};setReceipt(verified);setUncertain(null);onPending?.(false);setNotice('Job completion recorded from the reviewed checklist. Field handoff saved in internal job notes. No invoice or payment was created.');setReview(null);onSaved(verified);
  }catch(e){if(current())setError(e instanceof Error?e.message:'Original closeout not confirmed.');}finally{running.current=false;if(current())setBusy(false);}
 }
 if(!canWrite||job.status!=='in_progress')return null;
 const allowed=review?.canClose&&review.complete&&review.tasks.every(t=>['completed','canceled'].includes(t.status));
 return <section aria-label="Reviewed job closeout" style={{display:'grid',gap:10,minWidth:0,padding:12,border:'1px solid var(--tfk-border, #8795a8)',borderRadius:12}}>
  <button type="button" aria-expanded={open} disabled={busy||!!uncertain} onClick={()=>{setOpen(v=>!v);if(!open&&!review&&!uncertain)void inspect();}}>Finish field work and review checklist</button>
  {open&&<><h3 style={{margin:0}}>Close out this exact job</h3><p>Review all current work steps and confirm actual field work is finished. This records job completion only, not billing, customer acceptance or a notification.</p>
   {review?<><p>{review.tasks.length} recorded work steps. {review.complete?'Complete current list.':'Too many work steps for this desk; use the job task board.'}</p>
    <ul>{review.tasks.map(t=><li key={t.id}>{t.title} · {t.status.replaceAll('_',' ')}</li>)}</ul>
    {!allowed&&<p role="status">Resolve unfinished or blocked work steps before closeout. No tasks are completed automatically.</p>}
    {allowed&&<>{requiredTask?.observation&&requiredTask.receiptId&&<section aria-label="Verified task observation handoff" style={{display:"grid",gap:6,padding:12,border:"1px solid var(--tfk-border,#8795a8)",borderRadius:8}}><strong>Actual observation from the just-completed task</strong><span>{requiredTask.observation}</span><small>Original task receipt {requiredTask.receiptId}. This observation is not proof that every other step is complete.</small><button type="button" style={{minHeight:44}} disabled={!enabled||!!uncertain||!!summary.trim()} onClick={()=>{setSummary(requiredTask.observation!.replace(/[\x00-\x1f\x7f]+/g," ").slice(0,400));setAck(false);}}>Use verified task observation as draft handoff</button></section>}<label style={{display:'grid',gap:5}}>Field work handoff <textarea aria-label="Field work handoff" rows={4} minLength={10} maxLength={400} style={{width:'100%',boxSizing:'border-box'}} value={summary} disabled={!enabled||!!uncertain} placeholder="What was completed, actual result, and any remaining internal follow-up?" onChange={e=>{setSummary(e.target.value.replace(/[\x00-\x1f\x7f]+/g,' '));setAck(false);}}/></label><p>This factual handoff is appended to existing internal job notes for your office team. It does not certify customer acceptance or create a charge.</p><label><input type="checkbox" checked={ack} disabled={!enabled||!!uncertain} onChange={e=>setAck(e.target.checked)}/> I verified actual field work and reviewed all listed completed or canceled steps, including any canceled work.</label><button type="button" disabled={!enabled||!ack||summary.trim().length<10||!!uncertain} onClick={()=>void confirm()}>Record reviewed job completion</button></>}
   </>:<button type="button" disabled={!enabled||!!uncertain} onClick={()=>void inspect()}>Load current job checklist</button>}
   {uncertain&&<button type="button" disabled={!enabled} onClick={()=>void confirm(true)}>Recover original closeout</button>}
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{receipt&&<section aria-label="Verified original job completion" style={{display:"grid",gap:6}}><strong>Native job completion receipt {receipt.receiptId}</strong><small>Job revision {receipt.newVersion} · {new Date(receipt.completedAt).toLocaleString()}</small></section>}
  </>}
 </section>;
}
