'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/church-ops/industry-operations/small-group-schedule-changes';
type Basis={groupId:string;groupVersion:number;meetingId:string;meetingVersion:number};
type Change=Basis&{id:string;version:number;status:string;oldDate:string;oldTime:string;date:string;time:string;requestId:string};
type Review=Change&{group:string;meeting:string;canApprove:boolean};
type Decision={changeId:string;changeVersion:number;requestId:string;action:'approve'|'reject'|'withdraw';confirmed:true};
type Receipt={id:string;changeId:string;fromVersion:number;resultVersion:number;meetingId:string;originalMeetingVersion:number;resultMeetingVersion:number|null;
 oldDate:string;oldTime:string;date:string;time:string;action:string;requestId:string;recordedAt:string};
type Snapshot={basis:Basis;date:string;time:string;canRequest:boolean;requests:Change[]};
async function api<T>(tenant:string,path:string,body?:unknown):Promise<T>{
 if(!tenant||getActiveTenantId()!==tenant)throw Error('Select your organization again.');
 const response=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const result=await response.json();
 if(getActiveTenantId()!==tenant)throw Error('Organization changed. Load the workspace again.');
 if(!response.ok)throw Error(typeof result.error==='string'?result.error:'The schedule change could not be verified.');
 return result as T;
}
function exactReceipt(row:Change,command:Decision,r:Receipt){
 return !!r?.id&&r.changeId===row.id&&r.fromVersion===row.version&&r.resultVersion===row.version+1&&r.meetingId===row.meetingId&&
  r.originalMeetingVersion===row.meetingVersion&&r.resultMeetingVersion===(command.action==='approve'?row.meetingVersion+1:null)&&
  r.oldDate===row.oldDate&&r.oldTime===row.oldTime&&r.date===row.date&&r.time===row.time&&r.action===command.action&&r.requestId===command.requestId&&Number.isFinite(Date.parse(r.recordedAt));
}
const when=(date:string,time:string)=>date+' at '+time+' (recorded local time)';
export function ChurchGroupScheduleChangeLeader({tenant,groupId,meeting,disabled,onRefresh}:{tenant:string;groupId:string;meeting:{id:string;version:number;date:string;time:string};disabled:boolean;onRefresh:()=>void}){
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [pending,setPending]=useState<(Basis&{requestId:string;date:string;time:string;confirmed:true})|null>(null);
 const gate=useRef(false);
 async function run(work:()=>Promise<void>){
  if(gate.current||disabled)return;gate.current=true;setBusy(true);setError('');
  try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not verify the schedule proposal.');}
  finally{gate.current=false;setBusy(false);}
 }
 async function load(){
  const result=await api<Snapshot>(tenant,'/leader/'+groupId+'/'+meeting.id);
  if(result.basis.groupId!==groupId||result.basis.meetingId!==meeting.id)throw Error('Wrong meeting returned.');
  setData(result);
 }
 async function submit(command:NonNullable<typeof pending>){
  const {change}=await api<{change:Change}>(tenant,'/leader/request',command);
  if(!change.id||change.requestId!==command.requestId||change.groupId!==command.groupId||change.meetingId!==command.meetingId||
    change.groupVersion!==command.groupVersion||change.meetingVersion!==command.meetingVersion||change.date!==command.date||change.time!==command.time)
    throw Error('Exact proposal not verified. Repeat only the same proposal.');
  setPending(null);setMessage('Schedule proposal recorded. The meeting has not been changed by this request.');await load();
 }
 function propose(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!data?.canRequest||data.basis.meetingVersion!==meeting.version||disabled||pending)return;
  const values=new FormData(e.currentTarget);if(values.get('checked')!=='on')return;
  const command={...data.basis,requestId:crypto.randomUUID(),date:String(values.get('date')),time:String(values.get('time')),confirmed:true as const};
  setPending(command);void run(()=>submit(command));
 }
 const current=data?.basis.meetingVersion===meeting.version;
 const unresolved=data?.requests.some(row=>row.status==='pending'&&row.meetingVersion===meeting.version);
 return <details><summary>Request a group meeting schedule change</summary>
  <p>Propose only a future date and recorded local start. An independent coordinator must approve; prior attendance is not altered and no notice is sent.</p>
  <button type="button" disabled={disabled||busy||!!pending} onClick={()=>void run(load)}>Load exact schedule review</button>
  {data&&!current&&<p role="status">The meeting schedule was revised. Refresh your meeting.</p>}
  {data&&!current&&<button type="button" disabled={busy||disabled} onClick={onRefresh}>Refresh revised meeting</button>}
  {data&&<p>Current meeting: {when(data.date,data.time)}.</p>}
  {data?.canRequest&&current&&!unresolved&&!pending&&<form onSubmit={propose}>
    <label>Proposed date <input name="date" type="date" required/></label>
    <label>Proposed local start <input name="time" type="time" required/></label>
    <p>Both recorded starts must be safely in the future even at the earliest possible UTC occurrence; no group time zone is assumed.</p>
    <label><input name="checked" type="checkbox" required/> I reviewed this exact meeting and request coordinator review.</label>
    <button type="submit" disabled={disabled||busy}>Submit schedule proposal</button>
  </form>}
  {data&&!data.canRequest&&<p>This planned future meeting cannot be changed here if it is too near, closed or has attendance.</p>}
  {pending&&<button type="button" disabled={busy||disabled} onClick={()=>void run(()=>submit(pending))}>Retry same schedule proposal</button>}
  {data?.requests.map(row=><article key={row.id}><p>{when(row.oldDate,row.oldTime)} to {when(row.date,row.time)}: {row.status}</p>
    {row.status==='pending'&&<button type="button" disabled={disabled||busy||!!pending} onClick={()=>void run(async()=>{
      const command:Decision={changeId:row.id,changeVersion:row.version,requestId:crypto.randomUUID(),action:'withdraw',confirmed:true};
      const {receipt}=await api<{receipt:Receipt}>(tenant,'/leader/decision',command);
      if(!exactReceipt(row,command,receipt))throw Error('The withdrawal could not be verified. Load the current request.');
      setMessage('Proposal withdrawn. The meeting is unchanged.');await load();
    })}>Withdraw schedule proposal</button>}
  </article>)}
  {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
 </details>;
}
export function ChurchGroupScheduleChangeManager({disabled,onChanged}:{disabled:boolean;onChanged:()=>void}){
 const [rows,setRows]=useState<Review[]|null>(null),[review,setReview]=useState<Review|null>(null),[decision,setDecision]=useState<Decision|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null),[confirmed,setConfirmed]=useState(false);
 const gate=useRef(false),scope=useRef('');
 async function run(work:(tenant:string)=>Promise<void>){
  if(gate.current||disabled)return;
  const tenant=getActiveTenantId();if(!tenant){setError('Select an organization first.');return;}
  if(scope.current&&scope.current!==tenant){setRows(null);setReview(null);setDecision(null);setReceipt(null);scope.current='';setError('Organization changed. Reload.');return;}
  scope.current=tenant;gate.current=true;setBusy(true);setError('');
  try{await work(tenant);}catch(e){setError(e instanceof Error?e.message:'Could not verify the schedule decision.');}
  finally{gate.current=false;setBusy(false);}
 }
 async function load(tenant:string){const result=await api<{changes:Review[]}>(tenant,'/manager');setRows(result.changes);}
 async function recover(tenant:string,row:Review,command:Decision){
  const {receipt:saved}=await api<{receipt:Receipt}>(tenant,'/manager/receipt/'+command.requestId);
  if(!exactReceipt(row,command,saved))throw Error('Exact schedule decision receipt not verified.');
  setReceipt(saved);setReview(null);setDecision(null);setConfirmed(false);onChanged();await load(tenant);
 }
 return <section aria-label="Coordinator meeting schedule proposals" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h5>Meeting schedule proposals</h5>
  <button type="button" disabled={busy||disabled||!!decision} onClick={()=>void run(load)}>Load group schedule proposals</button>
  {rows?.length===0&&<p>No pending schedule proposals.</p>}
  {rows?.map(row=><article key={row.id}><h6>{row.group}: {row.meeting}</h6><p>{when(row.oldDate,row.oldTime)} to {when(row.date,row.time)}</p>
    <button type="button" disabled={busy||disabled||!!decision} onClick={()=>{setReview(row);setConfirmed(false);setReceipt(null);}}>Review schedule proposal</button>
  </article>)}
  {review&&<section aria-label="Review meeting schedule decision">
    <p>{review.group}: {review.meeting}. {when(review.oldDate,review.oldTime)} to {when(review.date,review.time)}.</p>
    <p>Approval changes only the exact planned meeting, invalidates prior date-specific responses, and sends no notice. Existing attendance prevents approval.</p>
    {!decision&&<><label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact date change.</label>
      {(['approve','reject'] as const).map(action=><button key={action} type="button" disabled={busy||disabled||!confirmed||(action==='approve'&&!review.canApprove)} onClick={()=>void run(async tenant=>{
       const command:Decision={changeId:review.id,changeVersion:review.version,requestId:crypto.randomUUID(),action,confirmed:true};
       setDecision(command);try{await api(tenant,'/manager/decision',command);}catch{/* verify stored receipt */}
       await recover(tenant,review,command);
      })}>{action==='approve'?'Approve exact date change':'Reject schedule proposal'}</button>)}
      <button type="button" disabled={busy||disabled} onClick={()=>setReview(null)}>Cancel review</button></>}
    {decision&&<><button type="button" disabled={busy||disabled} onClick={()=>void run(tenant=>recover(tenant,review,decision))}>Check original schedule decision</button>
      <button type="button" disabled={busy||disabled} onClick={()=>{setDecision(null);setReview(null);setRows(null);}}>Close uncertain review and reload</button></>}
  </section>}
  {receipt&&<p role="status">Exact schedule decision {receipt.action==='approve'?'approved':'rejected'}. Receipt {receipt.id}. No notice sent.</p>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
