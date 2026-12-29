'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/church-ops/industry-operations/small-group-schedule-changes';
type Basis={groupId:string;groupVersion:number;meetingId:string;meetingVersion:number};
type CancelReason='leader-unavailable'|'venue-unavailable'|'schedule-withdrawn';
const cancellationText:Record<CancelReason,string>={'leader-unavailable':'Leader unavailable','venue-unavailable':'Venue unavailable','schedule-withdrawn':'Schedule withdrawn'};
type Change=Basis&{id:string;version:number;status:string;oldDate:string;oldTime:string;date:string;time:string;requestId:string;cancelReason?:CancelReason};
type Review=Change&{group:string;meeting:string;canApprove:boolean};
type Decision={changeId:string;changeVersion:number;requestId:string;action:'approve'|'reject'|'withdraw';confirmed:true};
type Receipt={id:string;changeId:string;fromVersion:number;resultVersion:number;meetingId:string;originalMeetingVersion:number;resultMeetingVersion:number|null;
 oldDate:string;oldTime:string;date:string;time:string;action:string;requestId:string;recordedAt:string;cancelReason?:CancelReason;resultMeetingStatus?:string|null};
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
  r.oldDate===row.oldDate&&r.oldTime===row.oldTime&&r.date===row.date&&r.time===row.time&&r.action===command.action&&r.requestId===command.requestId&&r.cancelReason===row.cancelReason&&(!row.cancelReason||r.resultMeetingStatus===(command.action==='approve'?'cancelled':null))&&Number.isFinite(Date.parse(r.recordedAt));
}
const when=(date:string,time:string)=>date+' at '+time+' (recorded local time)';
export function ChurchGroupScheduleChangeLeader({tenant,groupId,meeting,disabled,onRefresh}:{tenant:string;groupId:string;meeting:{id:string;version:number;date:string;time:string};disabled:boolean;onRefresh:()=>void}){
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [pending,setPending]=useState<(Basis&{requestId:string;date:string;time:string;cancelReason?:CancelReason;confirmed:true})|null>(null);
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
    change.groupVersion!==command.groupVersion||change.meetingVersion!==command.meetingVersion||change.date!==command.date||change.time!==command.time||change.cancelReason!==command.cancelReason)
    throw Error('Exact proposal not verified. Repeat only the same proposal.');
  setPending(null);setMessage(command.cancelReason?'Cancellation proposal recorded. The meeting remains planned pending independent review.':'Schedule proposal recorded. The meeting has not been changed by this request.');await load();
 }
 function propose(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!data?.canRequest||data.basis.meetingVersion!==meeting.version||disabled||pending)return;
  const values=new FormData(e.currentTarget);if(values.get('checked')!=='on')return;
  const command={...data.basis,requestId:crypto.randomUUID(),date:String(values.get('date')),time:String(values.get('time')),confirmed:true as const};
  setPending(command);void run(()=>submit(command));
 }
 function proposeCancellation(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!data?.canRequest||data.basis.meetingVersion!==meeting.version||disabled||pending)return;
  const values=new FormData(e.currentTarget),reason=String(values.get('reason')) as CancelReason;
  if(values.get('checked')!=='on'||!Object.hasOwn(cancellationText,reason))return;
  const command={...data.basis,requestId:crypto.randomUUID(),date:data.date,time:data.time,cancelReason:reason,confirmed:true as const};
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
  {data?.canRequest&&current&&!unresolved&&!pending&&<details><summary>Propose cancellation of this exact meeting instead</summary>
    <form onSubmit={proposeCancellation}><p>Only a future planned meeting without attendance may be cancelled. Independent coordinator review is required. Prior date-specific member responses become unavailable, not deleted; no notice is sent.</p>
      <label>Cancellation reason <select name="reason" required><option value="">Select reason</option>{Object.entries(cancellationText).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label><input name="checked" type="checkbox" required/> I reviewed the exact planned meeting and request cancellation.</label>
      <button type="submit" disabled={disabled||busy}>Submit cancellation proposal</button>
    </form></details>}
  {data&&!data.canRequest&&<p>This planned future meeting cannot be changed here if it is too near, closed or has attendance.</p>}
  {pending&&<button type="button" disabled={busy||disabled} onClick={()=>void run(()=>submit(pending))}>Retry same schedule proposal</button>}
  {data?.requests.map(row=><article key={row.id}><p>{row.cancelReason?'Cancel '+when(row.oldDate,row.oldTime)+' - '+cancellationText[row.cancelReason]:when(row.oldDate,row.oldTime)+' to '+when(row.date,row.time)}: {row.status}</p>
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
type CancellationCandidate={meetingId:string;meetingVersion:number;title:string;date:string;time:string};
type CancellationCandidates={groupId:string;groupVersion:number;candidates:CancellationCandidate[]};
type CancellationBatch={groupId:string;groupVersion:number;batchId:string;entries:Array<Omit<CancellationCandidate,'title'>&{requestId:string;cancelReason:CancelReason;confirmed:true}>};
export function ChurchGroupCancellationBatch({tenant,groupId,disabled}:{tenant:string;groupId:string;disabled:boolean}){
 const [data,setData]=useState<CancellationCandidates|null>(null),[choices,setChoices]=useState<Record<string,CancelReason>>({});
 const [pending,setPending]=useState<CancellationBatch|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const gate=useRef(false),selected=Object.keys(choices),blocked=disabled||busy;
 async function run(work:()=>Promise<void>){
  if(disabled||gate.current||getActiveTenantId()!==tenant)return;
  gate.current=true;setBusy(true);setMessage('');
  try{await work();}catch(e){setMessage(e instanceof Error?e.message:'Exact cancellation proposals could not be verified.');}
  finally{gate.current=false;setBusy(false);}
 }
 async function load(){
  const v=await api<CancellationCandidates>(tenant,'/leader/cancellation-candidates/'+groupId);
  if(v.groupId!==groupId||!Number.isInteger(v.groupVersion)||!Array.isArray(v.candidates)||new Set(v.candidates.map(x=>x.meetingId)).size!==v.candidates.length)throw Error('Wrong group schedule returned.');
  setData(v);setChoices({});
 }
 function submit(){
  if(!data||blocked||pending||selected.length<2||selected.length>12)return;
  const entries=data.candidates.filter(r=>choices[r.meetingId]).map(({meetingId,meetingVersion,date,time})=>({meetingId,meetingVersion,date,time,requestId:crypto.randomUUID(),cancelReason:choices[meetingId],confirmed:true as const}));
  const command={groupId,groupVersion:data.groupVersion,batchId:crypto.randomUUID(),entries};setPending(command);void run(()=>save(command));
 }
 async function save(command:CancellationBatch){
  const v=await api<{groupId:string;groupVersion:number;batchId:string;changes:Change[]}>(tenant,'/leader/cancellation-batch',command);
  if(v.groupId!==groupId||v.groupVersion!==command.groupVersion||v.batchId!==command.batchId||!Array.isArray(v.changes)||v.changes.length!==command.entries.length||
    command.entries.some(e=>!v.changes.some(c=>c.id&&c.groupId===groupId&&c.groupVersion===command.groupVersion&&c.meetingId===e.meetingId&&c.meetingVersion===e.meetingVersion&&c.requestId===e.requestId&&c.date===e.date&&c.time===e.time&&c.cancelReason===e.cancelReason)))throw Error('Original proposals unconfirmed. Retry only this exact batch.');
  setPending(null);setData(null);setChoices({});setMessage('Recorded '+v.changes.length+' separate cancellation proposals. Each still requires independent coordinator review; no meeting was cancelled and no notice was sent by this submission.');
 }
 return <details><summary>Request several meeting cancellations</summary><section aria-label="Review multiple future group cancellations" style={{display:'grid',gap:8,minWidth:0}}>
  <p>When a venue or leader is unavailable over several dates, review each eligible future meeting and select its own cancellation reason. No attendance, schedule or member response changes until independent coordinator approval.</p>
  {!pending&&<><button type="button" disabled={blocked} onClick={()=>void run(load)}>Load cancellable future meetings</button>
  {data?.candidates.length===0&&<p>No eligible future meetings without attendance or pending changes.</p>}
  {data?.candidates.map(r=><article key={r.meetingId} style={{display:'grid',gap:4,border:'1px solid currentColor',padding:8,borderRadius:8}}>
   <strong>{r.title}</strong><span>{when(r.date,r.time)}</span>
   <label>Reviewed cancellation reason <select value={choices[r.meetingId]??''} disabled={blocked||(!choices[r.meetingId]&&selected.length>=12)} style={{minHeight:44,width:'100%'}}
     onChange={e=>{const reason=e.target.value;setChoices(current=>{const next={...current};if(!reason)delete next[r.meetingId];else if(Object.hasOwn(cancellationText,reason))next[r.meetingId]=reason as CancelReason;return next;});}}>
    <option value="">Do not request cancellation</option>{Object.entries(cancellationText).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
  </article>)}
  {data&&<button type="button" disabled={blocked||selected.length<2||selected.length>12} onClick={submit}>Submit {selected.length} individually reviewed cancellation proposals</button>}</>}
  {pending&&<><p>Original batch awaiting verification. Do not submit fresh requests.</p><button type="button" disabled={blocked} onClick={()=>void run(()=>save(pending))}>Check or retry original cancellation proposals</button></>}
  {message&&<p role="status">{message}</p>}
 </section></details>;
}
export function ChurchGroupScheduleChangeManager({disabled,onChanged}:{disabled:boolean;onChanged:()=>void}){
 const [rows,setRows]=useState<Review[]|null>(null),[review,setReview]=useState<Review|null>(null),[decision,setDecision]=useState<Decision|null>(null);
 const [batchRows,setBatchRows]=useState<Review[]>([]),[batchConfirmed,setBatchConfirmed]=useState(false);
 const [batch,setBatch]=useState<{batchId:string;entries:Decision[];originals:Review[]}|null>(null),[batchNotice,setBatchNotice]=useState('');

 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null),[confirmed,setConfirmed]=useState(false);
 const gate=useRef(false),scope=useRef('');
 async function run(work:(tenant:string)=>Promise<void>){
  if(gate.current||disabled)return;
  const tenant=getActiveTenantId();if(!tenant){setError('Select an organization first.');return;}
  if(scope.current&&scope.current!==tenant){setRows(null);setReview(null);setDecision(null);setReceipt(null);setBatchRows([]);setBatchConfirmed(false);setBatch(null);setBatchNotice('');scope.current='';setError('Organization changed. Reload.');return;}
  scope.current=tenant;gate.current=true;setBusy(true);setError('');
  try{await work(tenant);}catch(e){setError(e instanceof Error?e.message:'Could not verify the schedule decision.');}
  finally{gate.current=false;setBusy(false);}
 }
 async function load(tenant:string){const result=await api<{changes:Review[]}>(tenant,'/manager');setRows(result.changes);setBatchRows([]);setBatchConfirmed(false);}
 async function saveBatch(tenant:string,command:NonNullable<typeof batch>){
  const result=await api<{batchId:string;receipts:Receipt[]}>(tenant,'/manager/approval-batch',{batchId:command.batchId,entries:command.entries});
  if(result.batchId!==command.batchId||!Array.isArray(result.receipts)||result.receipts.length!==command.entries.length||new Set(result.receipts.map(r=>r.id)).size!==command.entries.length||!command.entries.every((e,i)=>result.receipts.some(r=>exactReceipt(command.originals[i],e,r))))throw Error('The exact cancellation group is unconfirmed. Retry this same reviewed group only.');
  setBatch(null);setBatchRows([]);setBatchConfirmed(false);setBatchNotice('Cancelled '+command.entries.length+' reviewed future meetings. Original records retained; no notices sent.');onChanged();await load(tenant);
 }
 function submitBatch(){
  if(busy||disabled||decision||review||batch||!batchConfirmed||batchRows.length<2||batchRows.length>12||!rows||!batchRows.every(r=>rows.some(x=>x.id===r.id&&x.version===r.version&&x.canApprove&&x.cancelReason===r.cancelReason)))return;
  const command={batchId:crypto.randomUUID(),entries:batchRows.map(r=>({changeId:r.id,changeVersion:r.version,requestId:crypto.randomUUID(),action:'approve' as const,confirmed:true as const})),originals:batchRows};
  setBatch(command);setBatchNotice('');void run(tenant=>saveBatch(tenant,command));
 }

 async function recover(tenant:string,row:Review,command:Decision){
  const {receipt:saved}=await api<{receipt:Receipt}>(tenant,'/manager/receipt/'+command.requestId);
  if(!exactReceipt(row,command,saved))throw Error('Exact schedule decision receipt not verified.');
  setReceipt(saved);setReview(null);setDecision(null);setConfirmed(false);onChanged();await load(tenant);
 }
 return <section aria-label="Coordinator meeting schedule proposals" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h5>Meeting schedule proposals</h5>
  <button type="button" disabled={busy||disabled||!!decision||!!batch} onClick={()=>void run(load)}>Load group schedule proposals</button>
  {rows?.length===0&&<p>No pending schedule proposals.</p>}
  {rows?.map(row=><article key={row.id}><h6>{row.group}: {row.meeting}</h6><p>{row.cancelReason?'Cancel '+when(row.oldDate,row.oldTime)+' - '+cancellationText[row.cancelReason]:when(row.oldDate,row.oldTime)+' to '+when(row.date,row.time)}</p>
    <button type="button" disabled={busy||disabled||!!decision||!!batch} onClick={()=>{setReview(row);setConfirmed(false);setReceipt(null);setBatchRows([]);setBatchConfirmed(false);}}>Review schedule proposal</button>
    {row.cancelReason&&row.canApprove&&!review&&!decision&&!batch&&<label style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" checked={batchRows.some(x=>x.id===row.id&&x.version===row.version)} disabled={busy||disabled||batchRows.length>=12&&!batchRows.some(x=>x.id===row.id)} onChange={e=>{setBatchConfirmed(false);setBatchNotice('');setBatchRows(old=>e.target.checked?[...old,row]:old.filter(x=>x.id!==row.id));}}/> Include this exact cancellation in a reviewed group</label>}

  </article>)}
  {!review&&!decision&&!batch&&batchRows.length>0&&<section aria-label="Review several group cancellations">
   <h6>{batchRows.length} exact future meetings selected</h6><p>Each meeting must still have the same proposal, current independent leader, planned date and no attendance. All selected cancellations are approved together or none are.</p>
   <ul>{batchRows.map(row=><li key={row.id}>{row.group}: {row.meeting} — {when(row.oldDate,row.oldTime)} — {row.cancelReason?cancellationText[row.cancelReason]:''}</li>)}</ul>
   <label><input type="checkbox" checked={batchConfirmed} disabled={busy||disabled||batchRows.length<2} onChange={e=>setBatchConfirmed(e.target.checked)}/> I independently reviewed every selected cancellation.</label>
   <button type="button" style={{minHeight:44}} disabled={busy||disabled||!batchConfirmed||batchRows.length<2} onClick={submitBatch}>Approve {batchRows.length} reviewed cancellations together</button>
   <button type="button" disabled={busy||disabled} onClick={()=>{setBatchRows([]);setBatchConfirmed(false);}}>Clear review</button>
  </section>}
  {batch&&<section aria-label="Original cancellation group"><p>Original request {batch.batchId}. No fresh selection is allowed while the result is unconfirmed.</p><button type="button" disabled={busy||disabled} onClick={()=>void run(tenant=>saveBatch(tenant,batch))}>Check or retry exact original cancellations</button></section>}
  {batchNotice&&<p role="status">{batchNotice}</p>}
  {review&&<section aria-label="Review meeting schedule decision">
    <p>{review.group}: {review.meeting}. {review.cancelReason?'Cancel '+when(review.oldDate,review.oldTime)+' - '+cancellationText[review.cancelReason]:when(review.oldDate,review.oldTime)+' to '+when(review.date,review.time)}.</p>
    <p>{review.cancelReason?'Approval marks this exact future planned meeting cancelled, retains the historical record, invalidates date-specific member responses, and sends no notice. Existing attendance prevents approval.':'Approval changes only the exact planned meeting, invalidates prior date-specific responses, and sends no notice. Existing attendance prevents approval.'}</p>
    {!decision&&<><label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact {review.cancelReason?'cancellation':'date change'}.</label>
      {(['approve','reject'] as const).map(action=><button key={action} type="button" disabled={busy||disabled||!confirmed||(action==='approve'&&!review.canApprove)} onClick={()=>void run(async tenant=>{
       const command:Decision={changeId:review.id,changeVersion:review.version,requestId:crypto.randomUUID(),action,confirmed:true};
       setDecision(command);try{await api(tenant,'/manager/decision',command);}catch{/* verify stored receipt */}
       await recover(tenant,review,command);
      })}>{action==='approve'?(review.cancelReason?'Approve exact cancellation':'Approve exact date change'):'Reject schedule proposal'}</button>)}
      <button type="button" disabled={busy||disabled} onClick={()=>setReview(null)}>Cancel review</button></>}
    {decision&&<><button type="button" disabled={busy||disabled} onClick={()=>void run(tenant=>recover(tenant,review,decision))}>Check original schedule decision</button>
      <button type="button" disabled={busy||disabled} onClick={()=>{setDecision(null);setReview(null);setRows(null);}}>Close uncertain review and reload</button></>}
  </section>}
  {receipt&&<p role="status">Exact schedule decision {receipt.action==='approve'?(receipt.cancelReason?'approved - meeting cancelled':'approved'):'rejected'}. Receipt {receipt.id}. No notice sent.</p>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}

type NewMeeting={id:string;version:number;status:string;groupId:string;groupVersion:number;date:string;time:string;
 requestId:string;meetingId:string|null;decisionRequestId:string|null;action:string|null};
type NewMeetingReview=NewMeeting&{group:string;canApprove:boolean;canReview:boolean};
type NewMeetingInput={groupId:string;groupVersion:number;date:string;time:string;requestId:string;confirmed:true};
type NewMeetingChoice={proposalId:string;proposalVersion:number;requestId:string;action:'approve'|'reject'|'withdraw';confirmed:true};
function verifyNewMeeting(row:NewMeeting,command:NewMeetingChoice,saved:NewMeeting){
 const status=command.action==='approve'?'approved':command.action==='reject'?'rejected':'withdrawn';
 return saved.id===row.id&&saved.groupId===row.groupId&&saved.groupVersion===row.groupVersion&&
  saved.requestId===row.requestId&&saved.date===row.date&&saved.time===row.time&&saved.version===row.version+1&&
  saved.status===status&&saved.decisionRequestId===command.requestId&&saved.action===command.action&&
  (command.action==='approve'?typeof saved.meetingId==='string'&&!!saved.meetingId:saved.meetingId===null);
}
export function ChurchNewMeetingLeader({tenant,groupId,disabled,onRefresh}:{tenant:string;groupId:string;disabled:boolean;onRefresh:()=>void}){
 const [data,setData]=useState<{groupId:string;groupVersion:number;proposals:NewMeeting[]}|null>(null);
 const [pending,setPending]=useState<NewMeetingInput|null>(null),[decision,setDecision]=useState<{row:NewMeeting;command:NewMeetingChoice}|null>(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');const gate=useRef(false);
 async function run(fn:()=>Promise<void>){if(gate.current||disabled)return;gate.current=true;setBusy(true);setError('');
  try{await fn();}catch(e){setError(e instanceof Error?e.message:'Could not verify the meeting proposal.');}finally{gate.current=false;setBusy(false);}}
 async function load(){const result=await api<NonNullable<typeof data>>(tenant,'/new-meeting/leader/'+groupId);
  if(result.groupId!==groupId||!result.proposals.every(p=>p.groupId===groupId))throw Error('Wrong group returned.');setData(result);}
 async function submit(command:NewMeetingInput){
  const {proposal}=await api<{proposal:NewMeeting}>(tenant,'/new-meeting/leader/request',command);
  if(!proposal.id||proposal.groupId!==command.groupId||proposal.groupVersion!==command.groupVersion||proposal.date!==command.date||
    proposal.time!==command.time||proposal.requestId!==command.requestId)throw Error('Exact proposal not verified. Retry the same request.');
  setPending(null);setMessage('New meeting proposal recorded. A coordinator must approve before a meeting is created.');await load();
 }
 async function withdraw(row:NewMeeting,command:NewMeetingChoice){
  const {proposal}=await api<{proposal:NewMeeting}>(tenant,'/new-meeting/leader/decision',command);
  if(!verifyNewMeeting(row,command,proposal))throw Error('Exact withdrawal not verified.');setDecision(null);setMessage('Meeting proposal withdrawn.');await load();
 }
 function request(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!data||pending||decision)return;
  const values=new FormData(e.currentTarget);if(values.get('confirm')!=='on')return;
  const command:NewMeetingInput={groupId,groupVersion:data.groupVersion,date:String(values.get('date')),time:String(values.get('time')),requestId:crypto.randomUUID(),confirmed:true};
  setPending(command);void run(()=>submit(command));
 }
 return <details style={{minWidth:0,overflowWrap:'anywhere'}}><summary>Propose a new group meeting</summary>
  <p>Choose a future recorded local date and start. Independent coordinator approval creates the real planned meeting. No time zone, attendance or invitations are inferred.</p>
  <button type="button" disabled={busy||disabled||!!pending||!!decision} onClick={()=>void run(load)}>Load new meeting proposals</button>
  {data&&!pending&&!decision&&<form onSubmit={request}><label>New meeting date <input name="date" type="date" required/></label>
    <label>New meeting local start <input name="time" type="time" required/></label>
    <label><input name="confirm" type="checkbox" required/> I reviewed this requested meeting.</label>
    <button type="submit" disabled={busy||disabled}>Request new meeting</button></form>}
  {data&&!pending&&!decision&&<LeaderMeetingSeries key={groupId+':'+data.groupVersion} tenant={tenant} groupId={groupId} groupVersion={data.groupVersion} disabled={disabled||busy} onChanged={()=>void run(load)}/>}
  {pending&&<button type="button" disabled={busy||disabled} onClick={()=>void run(()=>submit(pending))}>Retry same new meeting request</button>}
  {decision&&<button type="button" disabled={busy||disabled} onClick={()=>void run(()=>withdraw(decision.row,decision.command))}>Retry same meeting withdrawal</button>}
  {data?.proposals.map(row=><article key={row.id}><p>{when(row.date,row.time)}: {row.status}</p>
    {row.status==='pending'&&<button type="button" disabled={busy||disabled||!!pending||!!decision} onClick={()=>void run(async()=>{
      const command:NewMeetingChoice={proposalId:row.id,proposalVersion:row.version,requestId:crypto.randomUUID(),action:'withdraw',confirmed:true};
      setDecision({row,command});await withdraw(row,command);
    })}>Withdraw new meeting proposal</button>}
    {row.status==='approved'&&row.meetingId&&<button type="button" disabled={busy||disabled} onClick={onRefresh}>Refresh scheduled meetings</button>}
  </article>)}
  {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
 </details>;
}
export function ChurchNewMeetingManager({disabled,onChanged}:{disabled:boolean;onChanged:()=>void}){
 const [rows,setRows]=useState<NewMeetingReview[]|null>(null),[selected,setSelected]=useState<NewMeetingReview|null>(null);
 const [decision,setDecision]=useState<NewMeetingChoice|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
 const [message,setMessage]=useState(''),[error,setError]=useState('');const gate=useRef(false),scope=useRef('');
 async function run(fn:(tenant:string)=>Promise<void>){if(gate.current||disabled)return;const tenant=getActiveTenantId();
  if(!tenant||scope.current&&scope.current!==tenant){setRows(null);setSelected(null);setDecision(null);setConfirmed(false);scope.current='';setError('Select the organization and reload.');return;}
  scope.current=tenant;gate.current=true;setBusy(true);setError('');
  try{await fn(tenant);}catch(e){setError(e instanceof Error?e.message:'Could not verify the new meeting decision.');}finally{gate.current=false;setBusy(false);}}
 async function load(tenant:string){setRows((await api<{proposals:NewMeetingReview[]}>(tenant,'/new-meeting/manager')).proposals);}
 async function decide(tenant:string,row:NewMeetingReview,command:NewMeetingChoice){
  const {proposal}=await api<{proposal:NewMeeting}>(tenant,'/new-meeting/manager/decision',command);
  if(!verifyNewMeeting(row,command,proposal))throw Error('Exact decision not verified. Retry the same decision.');
  setMessage(command.action==='approve'?'New planned group meeting created. No notice sent.':'New meeting proposal rejected.');
  setDecision(null);setSelected(null);setConfirmed(false);onChanged();await load(tenant);
 }
 return <details style={{minWidth:0,overflowWrap:'anywhere'}}><summary>New meeting proposals from group leaders</summary>
  <button type="button" disabled={busy||disabled||!!decision} onClick={()=>void run(load)}>Load new meeting approval queue</button>
  {rows?.length===0&&<p>No pending new meeting proposals.</p>}
  {rows?.map(row=><article key={row.id}><h6>{row.group}</h6><p>{when(row.date,row.time)}</p>
   <button type="button" disabled={busy||disabled||!!decision||!row.canReview} onClick={()=>{setSelected(row);setConfirmed(false);setMessage('');}}>Review new meeting proposal</button></article>)}
  {selected&&<section aria-label="Review new meeting proposal"><p>{selected.group}: {when(selected.date,selected.time)}</p><p>Approval creates one planned adult group meeting if the group and assigned leader are unchanged and no duplicate date exists.</p>
   {!decision&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact new meeting.</label>
    {(['approve','reject'] as const).map(action=><button key={action} type="button" disabled={busy||disabled||!confirmed||!selected.canReview||(action==='approve'&&!selected.canApprove)}
     onClick={()=>void run(async tenant=>{const command:NewMeetingChoice={proposalId:selected.id,proposalVersion:selected.version,requestId:crypto.randomUUID(),action,confirmed:true};
       setDecision(command);await decide(tenant,selected,command);})}>{action==='approve'?'Approve and create meeting':'Reject new meeting proposal'}</button>)}
    <button type="button" disabled={busy||disabled} onClick={()=>setSelected(null)}>Cancel meeting review</button></>}
   {decision&&<><button type="button" disabled={busy||disabled} onClick={()=>void run(tenant=>decide(tenant,selected,decision))}>Retry exact new meeting decision</button>
    <button type="button" disabled={busy||disabled} onClick={()=>{setSelected(null);setDecision(null);setRows(null);}}>Close uncertain decision and reload</button></>}
  </section>}
  {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
 </details>;
}

type LeaderSeriesPlan={groupId:string;groupVersion:number;startDate:string;time:string;count:number;interval:number};
type LeaderSeriesReview={groupId:string;groupVersion:number;occurrences:{date:string;time:string;issue:string|null}[]};
type LeaderSeriesCommand=LeaderSeriesPlan&{dates:string[];requestId:string;confirmed:true};
function LeaderMeetingSeries({tenant,groupId,groupVersion,disabled,onChanged}:{tenant:string;groupId:string;groupVersion:number;disabled:boolean;onChanged:()=>void}){
 const [plan,setPlan]=useState<LeaderSeriesPlan|null>(null),[review,setReview]=useState<LeaderSeriesReview|null>(null),[dates,setDates]=useState<string[]>([]);
 const [pending,setPending]=useState<LeaderSeriesCommand|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const gate=useRef(false);
 async function run(fn:()=>Promise<void>){if(gate.current||disabled)return;gate.current=true;setBusy(true);setMessage('');
   try{await fn();}catch(e){setMessage(e instanceof Error?e.message:'Series action unconfirmed.');}finally{gate.current=false;setBusy(false);}}
 function preview(e:FormEvent<HTMLFormElement>){e.preventDefault();if(pending)return;
   const f=new FormData(e.currentTarget),next={groupId,groupVersion,startDate:String(f.get('date')),time:String(f.get('time')),count:Number(f.get('count')),interval:Number(f.get('interval'))};
   void run(async()=>{setReview(null);setPlan(null);setDates([]);const result=await api<LeaderSeriesReview>(tenant,'/new-meeting/leader/series/review',next);
     if(result.groupId!==groupId||result.groupVersion!==groupVersion||result.occurrences?.length!==next.count||result.occurrences.some(o=>o.time!==next.time))throw Error('Exact series review unavailable.');
     setPlan(next);setReview(result);setDates(result.occurrences.filter(o=>!o.issue).map(o=>o.date));});
 }
 async function submit(command:LeaderSeriesCommand){
   const result=await api<{requestId:string;groupId:string;proposals:{id:string;date:string;time:string;requestId:string}[]}>(tenant,'/new-meeting/leader/series/confirm',command);
   if(result.groupId!==groupId||result.requestId!==command.requestId||result.proposals?.length!==command.dates.length||
     new Set(result.proposals.map(p=>p.id)).size!==command.dates.length||result.proposals.some(p=>!p.id||!p.requestId||p.time!==command.time||!command.dates.includes(p.date))||
     new Set(result.proposals.map(p=>p.date)).size!==command.dates.length)throw Error('Original series unconfirmed. Retry only the same request.');
   setPending(null);setReview(null);setPlan(null);setDates([]);setMessage(result.proposals.length+' separate proposals recorded. Each still needs independent approval.');onChanged();
 }
 return <details><summary>Request recurring group meetings</summary><p>Plan several dates at once. A coordinator still approves each meeting separately. No meetings, messages or invitations are created by this request.</p>
   {!pending&&<form onSubmit={preview} style={{display:'grid',gap:8,maxWidth:380}}>
     <label>First requested date <input required type="date" name="date"/></label>
     <label>Local start <input required type="time" name="time"/></label>
     <label>Number of meetings <input required type="number" min={2} max={12} defaultValue={4} name="count"/></label>
     <label>Repeat every (weeks) <input required type="number" min={1} max={4} defaultValue={1} name="interval"/></label>
     <button type="submit" disabled={disabled||busy}>Review recurring meeting requests</button>
   </form>}
   {review&&plan&&!pending&&<section aria-label="Review recurring meeting dates">{review.occurrences.map(o=><label key={o.date} style={{display:'block'}}>
     <input type="checkbox" checked={dates.includes(o.date)} disabled={disabled||busy||!!o.issue} onChange={e=>setDates(old=>e.target.checked?[...old,o.date]:old.filter(d=>d!==o.date))}/> {when(o.date,o.time)} {o.issue?' - '+o.issue:' - available'}
   </label>)}<button type="button" disabled={disabled||busy||dates.length<2} onClick={()=>{const command={...plan,dates:[...dates].sort(),requestId:crypto.randomUUID(),confirmed:true as const};setPending(command);void run(()=>submit(command));}}>Request selected meeting dates</button></section>}
   {pending&&<><button type="button" disabled={disabled||busy} onClick={()=>void run(()=>submit(pending))}>Retry same recurring meeting request</button>
     <button type="button" disabled={disabled||busy} onClick={()=>{setPending(null);setPlan(null);setReview(null);setDates([]);onChanged();}}>Close uncertain request and reload proposals</button></>}
   {message&&<p role="status">{message}</p>}
 </details>;
}
