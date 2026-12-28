'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type {DependencyMilestone} from './ConstructionCrewPredecessors';
type Move={id:string;title:string;version:number;start:string|null;due:string|null;nextStart:string|null;nextDue:string|null};
type Review={projectId:string;milestoneId:string;deltaDays:number;sha256:string;moves:Move[];blockers:string[]};
type Receipt={id:string;recordedAt:string;projectId:string;reason:string;review:Review};
type Command={milestoneId:string;deltaDays:number;requestId:string;expectedSha256:string;reason:string;confirmMove:true};
const layout={display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const control={display:'block',boxSizing:'border-box' as const,width:'100%',maxWidth:'100%',minWidth:0};
class RequestFailure extends Error{constructor(readonly status:number,message:string){super(message);}}
function validReview(v:Review|undefined,projectId:string){
 return !!v&&v.projectId===projectId&&typeof v.milestoneId==='string'&&Number.isInteger(v.deltaDays)&&/^[a-f0-9]{64}$/.test(v.sha256)&&Array.isArray(v.moves)&&v.moves.length>1&&v.moves.length<=20&&Array.isArray(v.blockers)&&v.moves.every(m=>typeof m.id==='string'&&typeof m.title==='string'&&Number.isSafeInteger(m.version));
}
function ScheduleDates({review}:{review:Review}){return <ul style={layout}>{review.moves.map(m=><li key={m.id}><strong>{m.title}</strong><div>Original: {m.start??'Unknown'} to {m.due??'Unknown'}</div><div>Proposed: {m.nextStart??'Unknown'} to {m.nextDue??'Unknown'}</div></li>)}</ul>;}
export function ConstructionCrewScheduleMove({tenantId,projectId,canWrite,milestones,onMoved}:{tenantId:string;projectId:string;canWrite:boolean;milestones:DependencyMilestone[];onMoved?:()=>void}){
 const [selected,setSelected]=useState(''),[days,setDays]=useState(''),[review,setReview]=useState<Review>(),[history,setHistory]=useState<Receipt[]>([]),[working,setWorking]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[ambiguous,setAmbiguous]=useState(false);
 const busy=useRef(false),retry=useRef<{command:Command;review:Review}>();
 const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/crew-dispatch/dependency-schedule-moves';
 async function api<T>(suffix:string,body?:object):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new Error('Reopen the original organization.');
  const res=await fetch(base+suffix,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,cache:'no-store',credentials:'include',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
  const data=await res.json();if(getActiveTenantId()!==tenantId)throw new Error('Reopen the original organization.');
  if(!res.ok)throw new RequestFailure(res.status,typeof data?.error==='string'?data.error:'The schedule movement could not be verified.');return data;
 }
 async function run(fn:()=>Promise<void>){if(busy.current)return;busy.current=true;setWorking(true);setError('');setMessage('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'The dependent schedule could not be checked.');}finally{busy.current=false;setWorking(false);}}
 async function reload(){const data=await api<{receipts:Receipt[]}>('');if(!Array.isArray(data.receipts)||data.receipts.some(r=>r.projectId!==projectId||!validReview(r.review,projectId)))throw new Error('The exact schedule receipt history could not be verified.');setHistory(data.receipts);}
 function preview(e:FormEvent<HTMLFormElement>){e.preventDefault();if(ambiguous)return;setReview(undefined);void run(async()=>{const data=await api<{review:Review}>('/preview',{milestoneId:selected,deltaDays:Number(days)});if(!validReview(data.review,projectId)||data.review.milestoneId!==selected||data.review.deltaDays!==Number(days))throw new Error('The returned review did not match this requested schedule.');setReview(data.review);});}
 async function apply(){const pending=retry.current;if(!pending||!canWrite)return;
  try{const {receipt}=await api<{receipt:Receipt}>('',pending.command);
   if(!receipt?.id||receipt.projectId!==projectId||receipt.reason!==pending.command.reason||!validReview(receipt.review,projectId)||receipt.review.sha256!==pending.review.sha256||JSON.stringify(receipt.review.moves)!==JSON.stringify(pending.review.moves)||receipt.review.blockers.length)throw new Error('The saved receipt did not match the exact review.');
   retry.current=undefined;setAmbiguous(false);setReview(undefined);setMessage('Dependent planned dates updated. Receipt: '+receipt.id+'. No crew appointment was changed.');onMoved?.();try{await reload();}catch{setError('The exact movement was saved. Reload receipt history to see it.');}
  }catch(e){if(e instanceof RequestFailure&&[400,401,403,404,409].includes(e.status)){retry.current=undefined;setAmbiguous(false);setReview(undefined);throw e;}setAmbiguous(true);setError('The movement may have committed. Confirm the same exact request; do not create another review.');}
 }
 function commit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!review||review.blockers.length||retry.current||!canWrite)return;const f=new FormData(e.currentTarget);if(!f.get('confirmMove'))return;retry.current={review,command:{milestoneId:review.milestoneId,deltaDays:review.deltaDays,requestId:crypto.randomUUID(),expectedSha256:review.sha256,reason:String(f.get('reason')??'').trim(),confirmMove:true}};setAmbiguous(true);void run(apply);}
 return <details style={layout}><summary>Move dependent planned milestone dates</summary><p>Review the selected milestone and its entire downstream dependency chain before shifting their planned calendar dates. Existing crew appointments or started work block the movement; no availability, official inspection booking, message or authority approval is implied.</p>
  {canWrite&&<form style={layout} onSubmit={preview}><label>Starting planned milestone <select style={control} value={selected} required disabled={working||ambiguous} onChange={e=>{setSelected(e.target.value);setReview(undefined);}}><option value="">Choose milestone</option>{milestones.filter(m=>m.status==='scheduled').map(m=><option value={m.id} key={m.id}>{m.title}</option>)}</select></label><label>Planned calendar day offset (negative moves earlier) <input style={control} type="number" min={-90} max={90} step={1} value={days} required disabled={working||ambiguous} onChange={e=>{setDays(e.target.value);setReview(undefined);}}/></label><button disabled={working||ambiguous||Number(days)===0}>Review entire dependent schedule</button></form>}
  {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  {review&&<section style={layout}><h4>Exact proposed planned dates</h4><ScheduleDates review={review}/>{review.blockers.length>0?<ul>{review.blockers.map(b=><li key={b}>{b}</li>)}</ul>:canWrite&&!ambiguous&&<form style={layout} onSubmit={commit}><label>Manager reason <textarea style={control} name="reason" minLength={6} maxLength={550} required/></label><label><input type="checkbox" name="confirmMove" required/> I verified the original dependencies and exact proposed planned dates.</label><button disabled={working}>Apply reviewed planned date movement</button></form>}</section>}
  {ambiguous&&canWrite&&<button type="button" disabled={working} onClick={()=>void run(apply)}>Confirm the same schedule movement</button>}
  <button type="button" disabled={working} onClick={()=>void run(reload)}>Load retained movement history</button>{history.map(r=><details key={r.id}><summary>{r.recordedAt.slice(0,10)} UTC - {r.review.deltaDays} day movement</summary><p>{r.reason} - receipt {r.id}</p><ScheduleDates review={r.review}/></details>)}
 </details>;
}
