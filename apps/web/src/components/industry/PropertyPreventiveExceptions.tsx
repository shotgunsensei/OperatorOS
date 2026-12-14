'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Receipt={originalDue:string;reviewDue:string;reason:string;recordedAt:string};
type Desk={currentDue:string;today:string;exceptions:Receipt[]};
type ReviewBasis={unitId:string;dueOn:string;asOf:string;reviewDue:string|null};
type QueueItem=Omit<ReviewBasis,'asOf'>&{planId:string;unitLabel:string;assetLabel:string};
type QueueSnapshot={asOf:string;hasMore:boolean;items:QueueItem[]};
type Props={tenantId:string;planId:string;expected?:ReviewBasis;onRecorded?:()=>void};
const root='/api/modules/hoa-property-management/preventive-maintenance';
async function request<T>(tenantId:string,signal:AbortSignal,path:string,body?:unknown):Promise<T>{
 if(getActiveTenantId()!==tenantId)throw 403;
 const response=await fetch(root+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
  method:body===undefined?'GET':'PUT',headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(getActiveTenantId()!==tenantId)throw 403;
 if(!response.ok)throw response.status;
 return await response.json() as T;
}
export default function PropertyPreventiveExceptions(props:Props){
 const expected=props.expected;
 return <DeskBody key={JSON.stringify([props.tenantId,props.planId,expected?.unitId,expected?.dueOn,expected?.asOf,expected?.reviewDue])} {...props}/>;
}
function DeskBody({tenantId,planId,expected,onRecorded}:Props){
 const base='/'+encodeURIComponent(planId)+'/missed-exceptions';
 const reviewQuery=expected?'?'+new URLSearchParams({...expected,reviewDue:expected.reviewDue??'none'}):'';
 const [desk,setDesk]=useState<Desk|null>(null);
 const [error,setError]=useState('');
 const [recorded,setRecorded]=useState<Receipt|null>(null);
 const [busy,setBusy]=useState(false);
 const current=useRef<AbortController|null>(null);
 function begin(){
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  setBusy(true);setError('');return controller;
 }
 function fail(status:unknown){
  if(expected||status===401||status===403||status===404){setDesk(null);setRecorded(null);}
  setError(status===409?'The occurrence or follow-up changed. Refresh and review current work.':
   status===401||status===403?'Current HOA manager access is required.':'Could not confirm the follow-up.');
 }
 async function refresh(){
  const c=begin();
  if(expected)setDesk(null);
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
  const fields=new FormData(event.currentTarget);
  const c=begin();
  try{
   const receipt=await request<Receipt>(tenantId,c.signal,base+'/'+encodeURIComponent(desk.currentDue),{
    reviewDue:fields.get('reviewDue'),reason:fields.get('reason')});
   if(c.signal.aborted)return;
   setRecorded(receipt);
   setDesk({...desk,exceptions:[receipt,...desk.exceptions.filter(item=>item.originalDue!==receipt.originalDue)]});
   onRecorded?.();
  }catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 const eligible=desk&&desk.currentDue<desk.today&&!desk.exceptions.some(item=>item.originalDue===desk.currentDue);
 return <section aria-label="Missed inspection review" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Missed inspection review</h2>
  <p>Set an internal follow-up date. The original inspection remains overdue until recorded as completed. The inspection cadence does not change. Nothing is dispatched.</p>
  <div><button type="button" disabled={busy} onClick={()=>void refresh()}>Refresh review</button></div>
  {error&&<p role="alert">{error}</p>}
  {recorded&&<p role="status">Internal review recorded for {recorded.reviewDue}.</p>}
  {desk&&<p>Current inspection due: {desk.currentDue} (UTC)</p>}
  {eligible&&<form onSubmit={event=>void submit(event)} style={{display:'grid',gap:8}}>
   <label style={{display:'grid'}}>Internal follow-up due date<input name="reviewDue" type="date" required max="2099-12-31"/></label>
   <label style={{display:'grid'}}>Reason for missed inspection<textarea name="reason" required minLength={8} maxLength={500}/></label>
   <div><button type="submit" disabled={busy}>Record internal follow-up</button></div>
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
 const [selection,setSelection]=useState<(QueueItem&{asOf:string})|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [needsRefresh,setNeedsRefresh]=useState(false);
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
 return <section aria-label="Cross-unit missed inspection queue" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{margin:0}}>Cross-unit missed inspection queue</h3>
  <p style={{margin:0}}>Original inspections that are still overdue, with no follow-up set or a follow-up now due. Future follow-ups stay out of this queue. Nothing is completed or dispatched here.</p>
  <div><button type="button" disabled={busy} onClick={()=>void refresh()}>Refresh overdue reviews</button></div>
  {busy&&<p role="status">Checking overdue reviews…</p>}{error&&<p role="alert">{error}</p>}
  {needsRefresh&&<p role="status">The follow-up changed. Refresh to see the current queue.</p>}
  {queue&&<>
   <p>As of {queue.asOf} UTC.</p>
   {!queue.items.length?<p>No current overdue reviews to act on.</p>:<ul style={{display:'grid',gap:12,paddingInlineStart:20}}>
    {queue.items.map(item=><li key={item.planId}>
     <strong>{item.assetLabel}</strong> · {item.unitLabel}
     <div>Original inspection due {item.dueOn} UTC.</div>
     <div>{item.reviewDue?'Internal follow-up due '+item.reviewDue+' UTC.':'No internal follow-up set.'}</div>
     <button type="button" aria-label={'Open review for '+item.assetLabel+', '+item.unitLabel} aria-expanded={selection?.planId===item.planId}
       onClick={()=>setSelection({...item,asOf:queue.asOf})}>Open exact review</button>
    </li>)}
   </ul>}
   {queue.hasMore&&<p>Showing the first 50 actionable rows in date order. Refresh after acting to see the remaining rows.</p>}
  </>}
  {selection&&<PropertyPreventiveExceptions tenantId={tenantId} planId={selection.planId}
    expected={{unitId:selection.unitId,dueOn:selection.dueOn,asOf:selection.asOf,reviewDue:selection.reviewDue}}
    onRecorded={()=>{setQueue(null);setNeedsRefresh(true);}}/>}
 </section>;
}
