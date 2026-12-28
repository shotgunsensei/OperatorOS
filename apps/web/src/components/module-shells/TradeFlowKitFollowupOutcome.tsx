'use client';
import {useRef,useState,useEffect} from 'react';
import {getActiveTenantId,type TradeFlowKitTask} from '@/lib/auth';
type Review={taskId:string;taskVersion:number;taskStatus:string;taskDueOn:string|null;quoteId:string;quoteNumber:number|null;quoteVersion:number;quoteStatus:string;totalCents:number;jobId:string;customerId:string;canReschedule:boolean;canComplete:boolean;dependenciesReady:boolean;digest:string};
type Command={requestId:string;digest:string;action:'reschedule'|'complete';dueOn:string|null;observation:string;reviewed:true};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export default function TradeFlowKitFollowupOutcome({tenantKey,task,current,canWrite,pending,routePrefix,onSaved}:{tenantKey:string;task:TradeFlowKitTask;current:()=>boolean;canWrite:boolean;pending:boolean;routePrefix:string;onSaved:()=>void}){
 const [review,setReview]=useState<Review|null>(null),[action,setAction]=useState<'reschedule'|'complete'>('reschedule'),[date,setDate]=useState(''),[observation,setObservation]=useState(''),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState<Command|null>(null),[notice,setNotice]=useState('');
 const alive=useRef(true),running=useRef(false),active=()=>alive.current&&current()&&getActiveTenantId()===tenantKey,path='/api/modules/tradeflowkit/tasks/'+encodeURIComponent(task.id)+'/quote-followup-outcome';
 useEffect(()=>{alive.current=true;const ctl=new AbortController();if(canWrite&&active())fetch(path,{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey}}).then(async res=>{if(!res.ok)return;const r=await res.json();if(!ctl.signal.aborted&&active()&&r.taskId===task.id&&r.taskVersion===task.version&&r.taskStatus===task.status&&r.jobId===task.jobId&&uuid.test(r.quoteId)&&Number.isSafeInteger(r.quoteVersion)&&typeof r.canReschedule==='boolean'&&typeof r.canComplete==='boolean'&&/^[a-f0-9]{64}$/.test(r.digest)){setReview(r);setAction(r.canComplete?'complete':'reschedule');}}).catch(()=>{});return()=>{alive.current=false;ctl.abort();};},[tenantKey,task.id,task.version,task.status,task.jobId,canWrite,current,path]);
 const today=new Date().toISOString().slice(0,10),latest=new Date(Date.parse(today)+365*86400000).toISOString().slice(0,10);
 const valid=!!review&&canWrite&&!pending&&!busy&&!uncertain&&active(),ready=!!review&&valid&&ack&&observation.trim().length>=10&&(action==='complete'?review.canComplete:review.canReschedule&&date>=today&&date<=latest&&date!==review.taskDueOn);
 function changed(){setAck(false);setError('');setNotice('');}
 async function save(recover=false){if(!review||running.current||!active()||!canWrite||(recover?!uncertain:!ready))return;
  const command:Command=uncertain??{requestId:crypto.randomUUID(),digest:review.digest,action,dueOn:action==='reschedule'?date:null,observation:observation.trim(),reviewed:true};
  running.current=true;setBusy(true);setError('');if(!recover)setUncertain(command);
  try{const r=await fetch(path+(recover?'?requestId='+encodeURIComponent(command.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(command)}:{})}),d=await r.json();if(!active())return;
   if(!recover&&r.status===409&&d.code==='FOLLOWUP_REVIEW_CHANGED'){setUncertain(null);setAck(false);throw Error(String(d.error));}
   if(!r.ok||!uuid.test(d.receiptId)||d.taskId!==task.id||d.requestId!==command.requestId||d.quoteId!==review.quoteId||d.quoteVersion!==review.quoteVersion||d.quoteStatus!==review.quoteStatus||d.priorVersion!==review.taskVersion||d.newVersion!==review.taskVersion+1||d.action!==command.action||d.observation!==command.observation||(command.action==='complete'?d.status!=='completed':d.status!==task.status||d.dueOn!==command.dueOn))throw Error('Original task outcome not confirmed. Recover the same reference before another action.');
   setUncertain(null);setNotice(command.action==='complete'?'Internal follow-up completed from the recorded quote outcome.':'Internal follow-up rescheduled.');onSaved();
  }catch(e){if(active())setError(e instanceof Error?e.message:'Original task outcome could not be confirmed.');}finally{running.current=false;if(active())setBusy(false);}
 }
 if(!review)return null;
 return <section aria-label="Review exact quote follow-up outcome" style={{display:'grid',gap:10,minWidth:0,border:'1px solid var(--tfk-border,#8795a8)',padding:12,borderRadius:8}}>
  <h4>Review this quote follow-up</h4><p>Quote {review.quoteNumber?'#'+review.quoteNumber:review.quoteId} · revision {review.quoteVersion} · {review.quoteStatus}. This changes only the internal task, not the quote or any customer communication.</p><a href={routePrefix+'/quotes/'+review.quoteId}>Open exact current quote</a>
  {!review.canReschedule&&!review.canComplete?<p role="status">Current quote, task or dependent work does not permit a reviewed outcome here. Review original records.</p>:<>
   <label>Review outcome<select value={action} disabled={!valid} onChange={e=>{changed();setAction(e.target.value as 'reschedule'|'complete');}}>{review.canReschedule&&<option value="reschedule">Still awaiting a recorded decision; schedule another review</option>}{review.canComplete&&<option value="complete">Complete follow-up using recorded quote outcome</option>}</select></label>
   {action==='reschedule'&&<label>Next review date (UTC)<input type="date" value={date} min={today} max={latest} disabled={!valid} onChange={e=>{changed();setDate(e.target.value);}}/></label>}
   <label>Internal review observation<textarea value={observation} maxLength={160} disabled={!valid} onChange={e=>{changed();setObservation(e.target.value);}}/></label>
   <label><input type="checkbox" checked={ack} disabled={!valid} onChange={e=>setAck(e.target.checked)}/> I reviewed the exact current quote and internal task outcome.</label><button type="button" disabled={!ready} onClick={()=>void save()}>Record reviewed follow-up outcome</button>
  </>}
  {uncertain&&<button type="button" disabled={busy} onClick={()=>void save(true)}>Recover original follow-up outcome</button>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
