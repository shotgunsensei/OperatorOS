'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Receipt={originalDue:string;reviewDue:string;reason:string;recordedAt:string};
type Desk={currentDue:string;today:string;exceptions:Receipt[]};
type Props={tenantId:string;planId:string};
export default function PropertyPreventiveExceptions(props:Props){
 return <DeskBody key={props.tenantId+'/'+props.planId} {...props}/>;
}
function DeskBody({tenantId,planId}:Props){
 const base='/api/modules/hoa-property-management/preventive-maintenance/'+encodeURIComponent(planId)+'/missed-exceptions';
 const [desk,setDesk]=useState<Desk|null>(null);
 const [error,setError]=useState('');
 const [recorded,setRecorded]=useState<Receipt|null>(null);
 const [busy,setBusy]=useState(false);
 const current=useRef<AbortController|null>(null);
 async function request<T>(signal:AbortSignal,path='',body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(base+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
   method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  return await response.json() as T;
 }
 function begin(){
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  setBusy(true);setError('');return controller;
 }
 function fail(status:unknown){
  if(status===401||status===403||status===404){setDesk(null);setRecorded(null);}
  setError(status===409?'The occurrence or follow-up changed. Refresh and review current work.':
   status===401||status===403?'Current HOA manager access is required.':'Could not confirm the follow-up.');
 }
 async function refresh(){
  const c=begin();
  try{const data=await request<Desk>(c.signal);if(!c.signal.aborted)setDesk(data);}
  catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{void refresh();return()=>current.current?.abort();},[tenantId,planId]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!desk||busy)return;
  const fields=new FormData(event.currentTarget);
  const c=begin();
  try{
   const receipt=await request<Receipt>(c.signal,'/'+encodeURIComponent(desk.currentDue),{
    reviewDue:fields.get('reviewDue'),reason:fields.get('reason')});
   if(c.signal.aborted)return;
   setRecorded(receipt);
   setDesk({...desk,exceptions:[receipt,...desk.exceptions.filter(item=>item.originalDue!==receipt.originalDue)]});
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
