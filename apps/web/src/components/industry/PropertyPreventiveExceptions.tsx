'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type FollowupDraft={originalDue:string;reviewDue:string;reason:string};
type Receipt={originalDue:string;reviewDue:string;reason:string;recordedAt:string};
type Desk={currentDue:string;today:string;exceptions:Receipt[];inspectionInstructions?:string};
type InspectionDraft={unitId:string;asOf:string;reviewDue:string|null;inspectionPerformed:true;observation:string};
type Inspected={check:{dueOn:string;completedAt:string;observation:string};plan:{id:string;unitId:string;nextDue:string}};
type ReviewBasis={unitId:string;dueOn:string;asOf:string;reviewDue:string|null};
type QueueItem=Omit<ReviewBasis,'asOf'>&{planId:string;unitLabel:string;assetLabel:string};
type QueueSnapshot={asOf:string;hasMore:boolean;items:QueueItem[]};
type QueueFilter='all'|'unset'|'scheduled';
type Props={tenantId:string;planId:string;expected?:ReviewBasis;onRecorded?:()=>void;onReceiptPending?:(pending:boolean)=>void};
function exactFollowup(receipt:Receipt|null,draft:FollowupDraft):receipt is Receipt{
 return receipt?.originalDue===draft.originalDue&&receipt.reviewDue===draft.reviewDue&&receipt.reason===draft.reason&&
  typeof receipt.recordedAt==='string'&&Number.isFinite(Date.parse(receipt.recordedAt));
}
const root='/api/modules/hoa-property-management/preventive-maintenance';
const maxFollowup='2099-12-31';
function dateAfter(day:string,days:number){
 if(!/^20\d\d-\d\d-\d\d$/.test(day))return '';
 const millis=Date.parse(day+'T00:00:00Z');
 if(!Number.isFinite(millis)||new Date(millis).toISOString().slice(0,10)!==day)return '';
 const next=new Date(millis+days*86400000).toISOString().slice(0,10);
 return next<=maxFollowup?next:'';
}
async function request<T>(tenantId:string,signal:AbortSignal,path:string,body?:unknown,method:'PUT'|'POST'='PUT'):Promise<T>{
 if(getActiveTenantId()!==tenantId)throw 403;
 const response=await fetch(root+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
  method:body===undefined?'GET':method,headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(getActiveTenantId()!==tenantId)throw 403;
 if(!response.ok)throw response.status;
 return await response.json() as T;
}
type CohortRow={planId:string;unitId:string;dueOn:string};
type CohortPin=CohortRow&{sourceDigest:string};
type CohortReview=CohortPin&{assetLabel:string;unitLabel:string;intervalDays:number;checkScope:string};
type CohortDraft={asOf:string;reviewDue:string;reason:string;rows:CohortPin[];internalFollowupsConfirmed:true};
type CohortReceipt=CohortPin&Receipt;
const sameCohortRow=(a:CohortRow,b:CohortRow)=>a.planId===b.planId&&a.unitId===b.unitId&&a.dueOn===b.dueOn;
function exactCohortReceipts(rows:CohortReceipt[]|undefined,draft:CohortDraft){
 return Array.isArray(rows)&&rows.length===draft.rows.length&&new Set(rows.map(row=>row.planId)).size===draft.rows.length&&
  new Set(rows.map(row=>row.recordedAt)).size===1&&draft.rows.every(pin=>rows.some(row=>sameCohortRow(row,pin)&&row.sourceDigest===pin.sourceDigest&&
   exactFollowup(row,{originalDue:pin.dueOn,reviewDue:draft.reviewDue,reason:draft.reason})&&row.recordedAt.slice(0,10)===draft.asOf));
}
type CompletedRow=CohortReview&{reviewDue:string|null};
type CompletionDraft={asOf:string;rows:(CohortPin&{reviewDue:string|null;observation:string})[];eachPerformedConfirmed:true};
type CompletionReceipt=CompletionDraft['rows'][number]&{completedAt:string;nextDue:string};
/** Record actual separately performed overdue inspections, not simulated scheduling. */
function CompletionRoundDesk({tenantId,queue,disabled,onPending,onRecorded}:{tenantId:string;queue:QueueSnapshot;disabled:boolean;onPending:(pending:boolean)=>void;onRecorded:()=>void}){
 const [open,setOpen]=useState(false),[selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState<CompletedRow[]>([]),[pending,setPending]=useState<CompletionDraft|null>(null),[saved,setSaved]=useState<CompletionReceipt[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 if(queue.items.length<2&&!pending&&!saved.length)return null;
 const locked=disabled||busy||!!pending||!!saved.length;
 function start(){const c=new AbortController();active.current=c;setBusy(true);setError('');return c;}
 async function review(){
  if(locked||selected.length<2)return;const rows=queue.items.filter(i=>selected.includes(i.planId)).map(({planId,unitId,dueOn,reviewDue})=>({planId,unitId,dueOn,reviewDue}));
  if(rows.length!==selected.length)return;const c=start();setReviewed([]);
  try{const result=await request<{asOf:string;rows:CompletedRow[]}>(tenantId,c.signal,'/missed-exceptions/completion-round/review',{asOf:queue.asOf,rows},'POST');
   if(result.asOf!==queue.asOf||result.rows.length!==rows.length||!rows.every(row=>result.rows.some(r=>sameCohortRow(row,r)&&r.reviewDue===row.reviewDue&&/^[a-f0-9]{64}$/.test(r.sourceDigest))))throw Error('Review changed');
   if(!c.signal.aborted)setReviewed(result.rows);
  }catch{if(!c.signal.aborted)setError('Current inspection scope changed or assigned work needs separate completion. Refresh the queue.');}finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function submit(command:CompletionDraft,recover=false){
  if(busy)return;const c=start();setPending(command);onPending(true);
  try{const result=await request<{receipts:CompletionReceipt[]}>(tenantId,c.signal,'/missed-exceptions/completion-round'+(recover?'/recover':''),command,recover?'POST':'PUT');
   if(!Array.isArray(result.receipts)||result.receipts.length!==command.rows.length||new Set(result.receipts.map(r=>r.completedAt)).size!==1||
    !command.rows.every(row=>result.receipts.some(r=>sameCohortRow(row,r)&&r.reviewDue===row.reviewDue&&r.sourceDigest===row.sourceDigest&&r.observation===row.observation&&
       r.completedAt.slice(0,10)===command.asOf&&Number.isFinite(Date.parse(r.completedAt))&&r.nextDue===dateAfter(row.dueOn,reviewed.find(i=>i.planId===row.planId)?.intervalDays??0))))throw Error('Could not verify exact receipt');
   if(!c.signal.aborted){setSaved(result.receipts);setPending(null);setReviewed([]);onPending(false);onRecorded();}
  }catch(status){if(!c.signal.aborted){
    if(status===401||status===403||!recover&&[400,404,409].includes(Number(status))){setPending(null);setReviewed([]);onPending(false);setError('Current exact inspection authority or review changed. Refresh the queue.');}
    else setError('Could not confirm every original inspected occurrence. Check saved inspections before retrying.');
  }}finally{if(!c.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Complete separate overdue field inspections" style={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:8,border:'1px solid currentColor',padding:12,minWidth:0,overflowWrap:'anywhere'}}>
  <button type="button" disabled={busy||!!pending} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>Record performed overdue inspection round</button>
  {open&&<><p>Review each actual due inspection and enter a separate observed result. Cadence advances once per occurrence; scheduled follow-ups stay in retained history. Assigned work orders must be completed separately.</p>
   {error&&<p role="alert">{error}</p>}{pending&&<div style={{display:'grid',gap:8}}><button type="button" disabled={busy} onClick={()=>void submit(pending,true)}>Check saved inspection round</button><button type="button" disabled={busy} onClick={()=>void submit(pending)}>Retry exact inspection round</button></div>}
   {saved.length?<div role="status">Verified {saved.length} separately performed inspections.<ul>{saved.map(r=><li key={r.planId}>{r.dueOn} / next due {r.nextDue}</li>)}</ul></div>:<>
    {queue.items.map(row=><label key={row.planId} style={{display:'flex',gap:8,minHeight:44}}><input type="checkbox" disabled={locked||selected.length>=8&&!selected.includes(row.planId)} checked={selected.includes(row.planId)} onChange={()=>{setSelected(prev=>prev.includes(row.planId)?prev.filter(id=>id!==row.planId):[...prev,row.planId]);setReviewed([]);}}/><span>{row.assetLabel} / {row.unitLabel}<br/>Original due {row.dueOn}; {row.reviewDue?'review due '+row.reviewDue:'no follow-up set'}</span></label>)}
    <button type="button" disabled={locked||selected.length<2} onClick={()=>void review()}>Review exact inspections for completion</button>
    {reviewed.length>=2&&<form aria-label="Separate performed overdue inspections" style={{display:'grid',gap:8,minWidth:0}} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);if(locked||data.get('allPerformed')!=='on'||reviewed.some(r=>data.get('verified-'+r.planId)!=='on'))return;
      void submit({asOf:queue.asOf,eachPerformedConfirmed:true,rows:reviewed.map(r=>({planId:r.planId,unitId:r.unitId,dueOn:r.dueOn,reviewDue:r.reviewDue,sourceDigest:r.sourceDigest,observation:String(data.get('observation-'+r.planId)??'').trim()}))});}}>
      {reviewed.map(r=><fieldset key={r.planId} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',minWidth:0,gap:8,margin:0}}><legend>{r.assetLabel}</legend><p>{r.unitLabel} / {r.checkScope}</p><label style={{display:'grid',gap:4}}>Separate observed result<textarea name={'observation-'+r.planId} minLength={8} maxLength={1500} required disabled={locked} rows={3} style={{minWidth:0,maxWidth:'100%',boxSizing:'border-box'}}/></label><label><input type="checkbox" name={'verified-'+r.planId} required disabled={locked}/> I personally performed this exact inspection.</label></fieldset>)}
      <label><input type="checkbox" name="allPerformed" required disabled={locked}/> Each separate overdue inspection was actually performed.</label><button disabled={locked}>Record each performed overdue inspection</button>
    </form>}
   </>}
  </>}
 </section>;
}
/** Select and schedule multiple current native overdue occurrences in one manager-reviewed transaction. */
function CohortDesk({tenantId,queue,disabled,onPending,onRecorded}:{tenantId:string;queue:QueueSnapshot;disabled:boolean;
  onPending:(pending:boolean)=>void;onRecorded:()=>void}){
 const [open,setOpen]=useState(false),[selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState<CohortReview[]>([]);
 const [date,setDate]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<CohortDraft|null>(null);
 const [saved,setSaved]=useState<CohortReceipt[]>([]);
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 const candidates=queue.items.filter(row=>row.reviewDue===null);
 if(candidates.length<2&&!pending&&!saved.length)return null;
 const earliest=dateAfter(queue.asOf,1),locked=disabled||busy||!!pending||!!saved.length;
 function choose(id:string){
  setSelected(list=>list.includes(id)?list.filter(value=>value!==id):list.length<8?[...list,id]:list);
  setReviewed([]);setConfirmed(false);setError('');
 }
 function begin(){const c=new AbortController();controller.current=c;setBusy(true);setError('');return c;}
 async function review(){
  if(locked||selected.length<2)return;
  const rows=candidates.filter(row=>selected.includes(row.planId)).map(({planId,unitId,dueOn})=>({planId,unitId,dueOn}));
  if(rows.length!==selected.length)return;
  const c=begin();setReviewed([]);setConfirmed(false);
  try{
   const result=await request<{asOf:string;rows:CohortReview[]}>(tenantId,c.signal,'/missed-exceptions/cohorts/review',{asOf:queue.asOf,rows},'POST');
   if(result.asOf!==queue.asOf||result.rows.length!==rows.length||new Set(result.rows.map(row=>row.planId)).size!==rows.length||
     !rows.every(row=>result.rows.some(value=>sameCohortRow(value,row)&&/^[a-f0-9]{64}$/.test(value.sourceDigest))))throw 409;
   if(!c.signal.aborted)setReviewed(result.rows);
  }catch{if(!c.signal.aborted)setError('Selected inspections changed. Refresh the overdue reviews before scheduling.');}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function submit(draft:CohortDraft,readOnly=false){
  if(busy)return;
  const c=begin();onPending(true);setPending(draft);
  try{
   const result=await request<{created:boolean;receipts:CohortReceipt[]}>(tenantId,c.signal,
    '/missed-exceptions/cohorts'+(readOnly?'/recover':''),draft,readOnly?'POST':'PUT');
   if(!exactCohortReceipts(result.receipts,draft))throw Error('Unmatched cohort receipt');
   if(!c.signal.aborted){setSaved(result.receipts);setPending(null);setReviewed([]);onPending(false);onRecorded();}
  }catch(status){
   if(!c.signal.aborted){
    if(status===401||status===403){setPending(null);setReviewed([]);setConfirmed(false);onPending(false);setError('Current HOA manager access is required.');}
    else if(!readOnly&&typeof status==='number'&&[400,404,409].includes(status)){setPending(null);setReviewed([]);setConfirmed(false);onPending(false);setError('No matching cohort could be confirmed. Refresh the overdue reviews.');}
    else setError('Could not verify all selected follow-up receipts. Check saved records before retrying the same request.');
   }
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 function schedule(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(locked||!confirmed||reviewed.length<2||!earliest||date<earliest||date>maxFollowup||reason.trim().length<8)return;
  void submit({asOf:queue.asOf,reviewDue:date,reason:reason.trim(),rows:reviewed.map(({planId,unitId,dueOn,sourceDigest})=>({planId,unitId,dueOn,sourceDigest})),internalFollowupsConfirmed:true});
 }
 return <section aria-label="Schedule multiple overdue inspections" style={{display:'grid',gap:8,border:'1px solid currentColor',padding:12,minWidth:0,overflowWrap:'anywhere'}}>
  <button type="button" aria-expanded={open} disabled={busy||!!pending} onClick={()=>setOpen(value=>!value)}>Schedule a group of overdue reviews</button>
  {open&&<>
   <p>Select 2-8 overdue occurrences without a follow-up. Set one internal review date for all selected inspections. No inspection is completed, dispatched, or rescheduled in the original cadence.</p>
   {error&&<p role="alert">{error}</p>}
   {pending&&<div style={{display:'grid',gap:8}}><button type="button" disabled={busy} onClick={()=>void submit(pending,true)}>Check saved cohort follow-ups</button>
    <button type="button" disabled={busy} onClick={()=>void submit(pending)}>Retry the exact cohort</button></div>}
   {saved.length>0?<div role="status"><strong>Verified {saved.length} retained native follow-ups for {saved[0].reviewDue} UTC.</strong>
    <ul>{saved.map(row=><li key={row.planId}>Original due {row.originalDue} UTC; plan {row.planId}</li>)}</ul></div>:<>
    {candidates.map(row=><label key={row.planId} style={{display:'flex',gap:8,alignItems:'start',minHeight:44}}>
     <input type="checkbox" checked={selected.includes(row.planId)} disabled={locked||selected.length===8&&!selected.includes(row.planId)} onChange={()=>choose(row.planId)}/>
     <span>{row.assetLabel} / {row.unitLabel}<br/>Original due {row.dueOn} UTC</span></label>)}
    <p>{selected.length} inspections selected</p>
    <button type="button" disabled={locked||selected.length<2} onClick={()=>void review()}>Review selected occurrences</button>
    {reviewed.length>0&&<form onSubmit={schedule} style={{display:'grid',gap:8}}>
     <h4 style={{margin:0}}>Review exact native sources</h4>
     <ul style={{paddingInlineStart:20}}>{reviewed.map(row=><li key={row.planId}><strong>{row.assetLabel} / {row.unitLabel}</strong><br/>
      Due {row.dueOn} UTC; every {row.intervalDays} days. {row.checkScope}</li>)}</ul>
     <label style={{display:'grid'}}>Group follow-up date<input type="date" min={earliest} max={maxFollowup} required value={date} disabled={locked}
      onChange={event=>setDate(event.currentTarget.value)}/></label>
     <label style={{display:'grid'}}>Group follow-up reason<textarea value={reason} minLength={8} maxLength={500} required disabled={locked}
      onChange={event=>setReason(event.currentTarget.value)}/></label>
     <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={event=>setConfirmed(event.currentTarget.checked)}/> I reviewed these exact overdue occurrences and selected the internal follow-up date.</label>
     <button type="submit" disabled={locked||!confirmed||!date||reason.trim().length<8}>Record all selected follow-ups</button>
    </form>}
   </>}
  </>}
 </section>;
}
export default function PropertyPreventiveExceptions(props:Props){
 const expected=props.expected;
 return <DeskBody key={JSON.stringify([props.tenantId,props.planId,expected?.unitId,expected?.dueOn,expected?.asOf,expected?.reviewDue])} {...props}/>;
}
function DeskBody({tenantId,planId,expected,onRecorded,onReceiptPending}:Props){
 const base='/'+encodeURIComponent(planId)+'/missed-exceptions';
 const reviewQuery=expected?'?'+new URLSearchParams({...expected,reviewDue:expected.reviewDue??'none'}):'';
 const [desk,setDesk]=useState<Desk|null>(null);
 const [error,setError]=useState('');
 const [recorded,setRecorded]=useState<Receipt|null>(null);
 const [followUpDate,setFollowUpDate]=useState<{basis:string;date:string}>();
 const followUpBasis=desk?JSON.stringify([desk.currentDue,desk.today]):'';
 const selectedDate=followUpDate?.basis===followUpBasis?followUpDate.date:'';
 const earliest=desk?dateAfter(desk.today,1):'';
 const nextWeek=desk?dateAfter(desk.today,7):'';
 const [checkedFollowup,setCheckedFollowup]=useState(false);
 const [pendingFollowup,setPendingFollowup]=useState<FollowupDraft|null>(null);
 const [inspected,setInspected]=useState<Inspected|null>(null);
 const [checkedInspection,setCheckedInspection]=useState(false);
 const [confirmed,setConfirmed]=useState(false);
 const [retryInspection,setRetryInspection]=useState<InspectionDraft|null>(null);
 const sendingInspection=useRef(false);
 const [busy,setBusy]=useState(false);
 const current=useRef<AbortController|null>(null);
 function begin(){
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  setBusy(true);setError('');return controller;
 }
 function fail(status:unknown){
  if(expected||status===401||status===403||status===404||status===409){setDesk(null);setRecorded(null);}
  setError(status===409?'The occurrence or follow-up changed. Refresh and review current work.':
   status===401||status===403?'Current HOA manager access is required.':'Could not confirm the follow-up.');
 }
 async function refresh(){
  const c=begin();
  if(pendingFollowup){setPendingFollowup(null);onReceiptPending?.(false);}
  if(expected){setDesk(null);setConfirmed(false);}
  try{
   const data=await request<Desk>(tenantId,c.signal,base+reviewQuery);
   if(expected&&(data.currentDue!==expected.dueOn||data.today!==expected.asOf||
     (data.exceptions.find(item=>item.originalDue===expected.dueOn)?.reviewDue??null)!==expected.reviewDue))throw 409;
   if(!c.signal.aborted)setDesk(data);
  }
  catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{void refresh();return()=>current.current?.abort();},[tenantId,planId,reviewQuery]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!desk||busy)return;
  const fields=new FormData(event.currentTarget),originalDue=desk.currentDue;
  const reviewDue=String(fields.get('reviewDue')??''),reason=String(fields.get('reason')??'').trim();
  if(!earliest||!/^20\d\d-\d\d-\d\d$/.test(reviewDue)||reviewDue<earliest||reviewDue>maxFollowup){
   setError('Choose a follow-up date after the current UTC day.');return;
  }
  onReceiptPending?.(true);
  const c=begin();const draft={originalDue,reviewDue,reason};
  setCheckedFollowup(false);
  function unconfirmed(){
   setDesk(null);setRecorded(null);setPendingFollowup(draft);
   setError('Could not verify this exact follow-up receipt. Refresh this inspection before submitting again.');
  }
  try{
   const receipt=await request<Receipt>(tenantId,c.signal,base+'/'+encodeURIComponent(originalDue),{reviewDue,reason});
   if(c.signal.aborted)return;
   if(!exactFollowup(receipt,draft)){
    unconfirmed();return;
   }
   setRecorded(receipt);onReceiptPending?.(false);
   setDesk({...desk,exceptions:[receipt,...desk.exceptions.filter(item=>item.originalDue!==originalDue)]});
   onRecorded?.();
  }catch(status){
   if(!c.signal.aborted){
    if(typeof status!=='number'||status===408||status>=500)unconfirmed();
    else {onReceiptPending?.(false);fail(status);}
   }
  }
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function checkFollowup(){
  if(!pendingFollowup||busy)return;
  const draft=pendingFollowup,c=begin();
  const unitQuery=expected?'?'+new URLSearchParams({unitId:expected.unitId}):'';
  try{
   const receipt=await request<Receipt>(tenantId,c.signal,base+'/'+encodeURIComponent(draft.originalDue)+unitQuery);
   if(c.signal.aborted)return;
   if(!exactFollowup(receipt,draft))throw 409;
   setPendingFollowup(null);setCheckedFollowup(true);setRecorded(receipt);onReceiptPending?.(false);onRecorded?.();
  }catch(status){
   if(!c.signal.aborted){
    if(status===401||status===403){setPendingFollowup(null);onReceiptPending?.(false);fail(status);}
    else setError('Could not verify this exact follow-up receipt. No follow-up was resubmitted.');
   }
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 function exactInspection(result:Inspected|null,draft:InspectionDraft){
  if(!expected||!result?.check||!result.plan)return false;
  const completed=typeof result.check.completedAt==='string'?Date.parse(result.check.completedAt):NaN;
  const next=result.plan.nextDue;
  const nextDay=typeof next==='string'&&/^20\d\d-\d\d-\d\d$/.test(next)?Date.parse(next+'T00:00:00Z'):NaN;
  return result.check.dueOn===expected.dueOn&&result.check.observation===draft.observation&&
   Number.isFinite(completed)&&new Date(completed).toISOString().slice(0,10)===draft.asOf&&
   result.plan.id===planId&&result.plan.unitId===draft.unitId&&Number.isFinite(nextDay)&&
   new Date(nextDay).toISOString().slice(0,10)===next&&next>expected.dueOn;
 }
 function showInspection(result:Inspected,checked:boolean){
  setRetryInspection(null);setDesk(null);setInspected(result);setCheckedInspection(checked);
  onReceiptPending?.(false);onRecorded?.();
 }
 async function checkInspection(){
  if(!expected||!retryInspection||busy||sendingInspection.current)return;
  sendingInspection.current=true;
  const draft=retryInspection,c=begin();
  try{
   const query=new URLSearchParams({unitId:draft.unitId,asOf:draft.asOf,reviewDue:draft.reviewDue??'none'});
   const result=await request<Inspected>(tenantId,c.signal,base+'/'+encodeURIComponent(expected.dueOn)+'/inspection-completion?'+query);
   if(c.signal.aborted)return;
   if(!exactInspection(result,draft))throw 409;
   showInspection(result,true);
  }catch(status){
   if(!c.signal.aborted){
    if(status===401||status===403){setRetryInspection(null);setConfirmed(false);onReceiptPending?.(false);fail(status);}
    else setError('Could not verify this exact inspection receipt. No inspection was resubmitted.');
   }
  }finally{
   sendingInspection.current=false;if(!c.signal.aborted)setBusy(false);
  }
 }
 async function recordInspection(draft:InspectionDraft){
  if(!expected||sendingInspection.current)return;
  sendingInspection.current=true;
  onReceiptPending?.(true);
  const c=begin();
  try{
   const result=await request<Inspected>(tenantId,c.signal,base+'/'+encodeURIComponent(expected.dueOn)+'/inspection-completion',draft);
   if(c.signal.aborted)return;
   if(!exactInspection(result,draft))throw Error('Inspection receipt could not be verified');
   showInspection(result,false);
  }catch(status){
   if(!c.signal.aborted){
    if(typeof status==='number'&&[400,401,403,404,409].includes(status)){
     setRetryInspection(null);setConfirmed(false);onReceiptPending?.(false);fail(status);
    }else{
     setRetryInspection(draft);
     setError('Could not confirm whether the inspection was recorded. Check for the saved inspection before retrying.');
    }
   }
  }finally{
   sendingInspection.current=false;if(!c.signal.aborted)setBusy(false);
  }
 }
 function submitInspection(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(!expected||!desk?.inspectionInstructions||!confirmed||busy||retryInspection)return;
  const observation=String(new FormData(event.currentTarget).get('observation')??'').trim();
  if(observation.length<8||observation.length>1500)return;
  void recordInspection({unitId:expected.unitId,asOf:expected.asOf,reviewDue:expected.reviewDue,observation,inspectionPerformed:true});
 }
 const eligible=!retryInspection&&desk&&desk.currentDue<desk.today&&!desk.exceptions.some(item=>item.originalDue===desk.currentDue);
 return <section aria-label="Missed inspection review" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Missed inspection review</h2>
  <p>Set an internal follow-up date. The original inspection remains overdue until recorded as completed. The inspection cadence does not change. Nothing is dispatched.</p>
  {!inspected&&<div><button type="button" disabled={busy||Boolean(retryInspection)} onClick={()=>void refresh()}>{expected&&pendingFollowup?'Leave this receipt check and refresh review':'Refresh review'}</button></div>}
  {error&&<p role="alert">{error}</p>}
  {recorded&&<p role="status">{checkedFollowup?'Saved follow-up verified for ':'Internal review recorded for '}{recorded.reviewDue}.</p>}
  {pendingFollowup&&<div>
   {expected&&<p>This check is still attached to the open inspection. Verify it before switching reviews, or leave the check and refresh this inspection. Neither action repeats the save.</p>}
   <button type="button" disabled={busy} onClick={()=>void checkFollowup()}>Check for the saved follow-up</button>
  </div>}
  {inspected&&<p role="status">{checkedInspection?'Saved inspection for ':'Inspection for '}{inspected.check.dueOn}{checkedInspection?' verified.':' recorded.'} Current next inspection due {inspected.plan.nextDue} UTC.</p>}
  {retryInspection&&<div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
   <button type="button" disabled={busy} onClick={()=>void checkInspection()}>Check for the saved inspection</button>
   <button type="button" disabled={busy} onClick={()=>void recordInspection(retryInspection)}>Retry the same inspection observation</button>
  </div>}
  {expected&&desk?.inspectionInstructions&&!retryInspection&&<form onSubmit={submitInspection} style={{display:'grid',gap:8}}>
   <h3 style={{margin:0}}>Record an inspection you performed</h3>
   <p style={{margin:0,whiteSpace:'pre-wrap'}}>{desk.inspectionInstructions}</p>
   <label style={{display:'grid'}}>Actual inspection observation<textarea name="observation" required minLength={8} maxLength={1500} rows={3} disabled={busy}/></label>
   <label><input type="checkbox" required checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy}/> I performed this exact inspection.</label>
   <small>The observation records what you saw, not that the inspection passed. No repair is created or dispatched.</small>
   <div><button type="submit" disabled={busy||!confirmed}>Record performed inspection</button></div>
  </form>}
  {desk&&<p>Current inspection due: {desk.currentDue} (UTC)</p>}
  {eligible&&<form onSubmit={event=>void submit(event)} style={{display:'grid',gap:8}}>
   <label style={{display:'grid'}}>Internal follow-up due date<input name="reviewDue" type="date" required
    min={earliest||undefined} max={maxFollowup} value={selectedDate} disabled={busy||!earliest}
    onChange={event=>setFollowUpDate({basis:followUpBasis,date:event.currentTarget.value})}/></label>
   {earliest&&<div role="group" aria-label="Follow-up date shortcuts" style={{display:'flex',gap:8,flexWrap:'wrap'}}>
    <button type="button" disabled={busy} onClick={()=>setFollowUpDate({basis:followUpBasis,date:earliest})}>Tomorrow (UTC)</button>
    {nextWeek&&<button type="button" disabled={busy} onClick={()=>setFollowUpDate({basis:followUpBasis,date:nextWeek})}>In 7 days (UTC)</button>}
   </div>}
   <label style={{display:'grid'}}>Reason for missed inspection<textarea name="reason" required minLength={8} maxLength={500}/></label>
   <div><button type="submit" disabled={busy||!earliest}>Record internal follow-up</button></div>
  </form>}
  {desk&&desk.exceptions.length>0&&<ul>{desk.exceptions.map(item=><li key={item.originalDue}>
   Inspection {item.originalDue}; internal follow-up {item.reviewDue} (UTC). {item.reason}
  </li>)}</ul>}
 </section>;
}

/** Live read of current active-unit exceptions; never a historical inspection or dispatch. */
export function PropertyPreventiveExceptionQueue({tenantId}:{tenantId:string}){
 return <QueueDesk key={tenantId} tenantId={tenantId}/>;
}
function QueueDesk({tenantId}:{tenantId:string}){
 const [queue,setQueue]=useState<QueueSnapshot|null>(null);
 const [filter,setFilter]=useState<QueueFilter>('all');
 const [search,setSearch]=useState('');
 const searchInput=useRef<HTMLInputElement|null>(null);
 const [selection,setSelection]=useState<(QueueItem&{asOf:string})|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [needsRefresh,setNeedsRefresh]=useState(false);
 const [receiptPending,setReceiptPending]=useState(false);
 const [cohortPending,setCohortPending]=useState(false);
 const [completionPending,setCompletionPending]=useState(false);
 const active=useRef<AbortController|null>(null);
 const refresh=useCallback(async()=>{
  active.current?.abort();
  const controller=new AbortController();active.current=controller;
  setQueue(null);setSelection(null);setBusy(true);setError('');setNeedsRefresh(false);
  try{
   const snapshot=await request<QueueSnapshot>(tenantId,controller.signal,'/missed-exceptions/queue');
   if(!controller.signal.aborted)setQueue(snapshot);
  }catch(status){
   if(!controller.signal.aborted)setError(status===401||status===403?'Current HOA manager access is required.':'Could not confirm current overdue reviews.');
  }finally{
   if(!controller.signal.aborted)setBusy(false);
  }
 },[tenantId]);
 useEffect(()=>{void refresh();return()=>active.current?.abort();},[refresh]);
 const terms=search.trim().toLowerCase().split(/\s+/).filter(Boolean);
 const visibleItems=queue?.items.filter(item=>{
  const matchesFilter=filter==='all'||(filter==='unset'?item.reviewDue===null:item.reviewDue!==null);
  const label=(item.unitLabel+' '+item.assetLabel).toLowerCase();
  return matchesFilter&&terms.every(term=>label.includes(term));
 })??[];
 const openOutsideFilter=queue&&selection&&!visibleItems.some(item=>item.planId===selection.planId);
 return <section aria-label="Cross-unit missed inspection queue" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{margin:0}}>Cross-unit missed inspection queue</h3>
  <p style={{margin:0}}>Original inspections that are still overdue, with no follow-up set or a follow-up now due. Nothing is completed or dispatched automatically.</p>
  <div><button type="button" disabled={busy||receiptPending||cohortPending||completionPending} onClick={()=>void refresh()}>Refresh overdue reviews</button></div>
  {busy&&<p role="status">Checking overdue reviews…</p>}{error&&<p role="alert">{error}</p>}
  {needsRefresh&&<p role="status">The inspection review changed. Refresh to see the current queue.</p>}
  {queue&&<>
   <p>As of {queue.asOf} UTC.</p>
   <CohortDesk tenantId={tenantId} queue={queue} disabled={receiptPending||completionPending||needsRefresh||!!selection} onPending={setCohortPending}
    onRecorded={()=>{setNeedsRefresh(true);setSelection(null);}}/>
   <CompletionRoundDesk tenantId={tenantId} queue={queue} disabled={receiptPending||cohortPending||needsRefresh||!!selection} onPending={setCompletionPending} onRecorded={()=>{setNeedsRefresh(true);setSelection(null);}}/>
   {queue.items.length>0&&<div style={{display:'flex',flexWrap:'wrap',alignItems:'end',gap:8}}>
    <label style={{display:'grid',gap:4,minWidth:0}}>Search loaded reviews
     <input type="search" ref={searchInput} placeholder="Unit or asset" value={search} disabled={receiptPending||cohortPending||completionPending}
       onChange={event=>setSearch(event.target.value)} style={{minHeight:44,maxWidth:'100%',boxSizing:'border-box'}}/>
    </label>
    {search&&<button type="button" disabled={receiptPending||cohortPending||completionPending} style={{minHeight:44}}
      onClick={()=>{setSearch('');searchInput.current?.focus();}}>Clear review search</button>}
   </div>}
   {queue.items.length>0&&<label style={{display:'grid',gap:4,justifyItems:'start'}}>Show overdue reviews
    <select value={filter} disabled={receiptPending||cohortPending||completionPending} onChange={event=>setFilter(event.target.value as QueueFilter)}>
     <option value="all">All loaded reviews</option>
     <option value="unset">No follow-up set</option>
     <option value="scheduled">Scheduled follow-up due</option>
    </select>
   </label>}
   {openOutsideFilter&&<p role="status">Your open inspection is outside this filter.</p>}
   {!queue.items.length?<p>No current overdue reviews to act on.</p>:!visibleItems.length?
    <p role="status">{terms.length?'No loaded reviews match this search and filter.':'No loaded reviews match this filter.'}</p>:<ul style={{display:'grid',gap:12,paddingInlineStart:20}}>
    {visibleItems.map(item=><li key={item.planId}>
     <strong>{item.assetLabel}</strong> · {item.unitLabel}
     <div>Original inspection due {item.dueOn} UTC.</div>
     <div>{item.reviewDue?'Internal follow-up due '+item.reviewDue+' UTC.':'No internal follow-up set.'}</div>
     <button type="button" aria-label={'Open review for '+item.assetLabel+', '+item.unitLabel} aria-expanded={selection?.planId===item.planId}
       disabled={receiptPending||cohortPending||completionPending||needsRefresh} onClick={()=>setSelection({...item,asOf:queue.asOf})}>Open exact review</button>
    </li>)}
   </ul>}
   {queue.hasMore&&<p>Showing the first 50 actionable rows in date order. Refresh after acting to see the remaining rows.</p>}
  </>}
  {selection&&<PropertyPreventiveExceptions tenantId={tenantId} planId={selection.planId}
    expected={{unitId:selection.unitId,dueOn:selection.dueOn,asOf:selection.asOf,reviewDue:selection.reviewDue}}
    onReceiptPending={setReceiptPending} onRecorded={()=>{setQueue(null);setNeedsRefresh(true);}}/>}
 </section>;
}
