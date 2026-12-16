'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Receipt={id:string;workVersion:number;kind:string;receiptHash:string;clearanceHash:string|null};
type Desk={workVersion:number;sourceDigest:string|null;canRecord:boolean;current:Receipt|null;canClear:boolean;history:Receipt[];more:boolean};
const kinds:Record<string,string>={'scope-confirmation':'Scope needs confirmation','site-readiness':'Site readiness not verified',
 'schedule-confirmation':'Schedule not confirmed','work-evidence':'Work evidence incomplete'};
type Props={tenantId:string;unitId:string;workId:string};
export default function PropertyOperationsBlockerDesk({tenantId,unitId,workId}:Props){
 const root='/api/modules/hoa-property-management/operations-blockers/'+encodeURIComponent(unitId)+'/orders/'+encodeURIComponent(workId);
 const [desk,setDesk]=useState<Desk|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null),pending=useRef<{id:string;key:string}|null>(null);
 async function request<T>(signal:AbortSignal,path='',body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(root+path,{signal,method:body?'PUT':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  return await response.json() as T;
 }
 async function run(path?:string,body?:unknown,message?:string){
  active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{
   if(path)await request(c.signal,path,body);
   const snapshot=await request<Desk>(c.signal);
   if(!c.signal.aborted){setDesk(snapshot);if(path){pending.current=null;setNotice(message??'Recorded.');}}
  }catch(status){
   if(c.signal.aborted)return;
   if(status===401||status===403||status===404){setDesk(null);pending.current=null;}
   else if(status===409){setError('The exact work order version changed or already has a record. Refresh evidence.');}
   else if(path)setError('Could not confirm the change. Retry the exact action or refresh.');
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{void run();return()=>active.current?.abort();},[tenantId,unitId,workId]);
 function file(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const input=new FormData(event.currentTarget);
  if(!desk?.canRecord||!desk.sourceDigest||input.get('verified')!=='on')return;
  const body={expectedVersion:desk.workVersion,sourceDigest:desk.sourceDigest,kind:String(input.get('kind')),exactWorkBlockerConfirmed:true};
  const key=JSON.stringify(body);
  if(!pending.current||pending.current.key!==key)pending.current={id:crypto.randomUUID(),key};
  void run('/events/'+pending.current.id,body,'Blocker recorded for this exact version. The work order did not change.');
 }
 function clear(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const input=new FormData(event.currentTarget);
  if(!desk?.canClear||!desk.current||input.get('verified')!=='on')return;
  void run('/events/'+desk.current.id+'/clear',{receiptHash:desk.current.receiptHash,independentEvidenceConfirmed:true},
   'Independent clearance recorded. The work order did not change.');
 }
 if(!desk)return null;
 return <section aria-label="Private work order blocker evidence" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Private work order blocker evidence</h3>
  <p>Internal evidence only. This does not alter assignments, scheduling, access, or work acceptance.</p>
  <div><button type="button" disabled={busy} onClick={()=>void run()}>Refresh blocker evidence</button></div>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {desk.canRecord&&<form onSubmit={file} style={{display:'grid',gap:7}}>
   <label>Blocker to track<select name="kind" required defaultValue="" style={{display:'block',maxWidth:'100%'}}>
    <option value="">Select one blocker type</option>
    {Object.entries(kinds).map(([value,label])=><option key={value} value={value}>{label}</option>)}
   </select></label>
   <label><input type="checkbox" required name="verified"/> I verified this blocker on the current order version.</label>
   <div><button type="submit" disabled={busy}>Record exact work order blocker</button></div>
  </form>}
  {desk.current&&<p>{kinds[desk.current.kind]} · {desk.current.clearanceHash?'Independently cleared':'Awaiting independent clearance'}.</p>}
  {desk.canClear&&<form onSubmit={clear}>
   <label><input type="checkbox" required name="verified"/> I independently verified this exact blocker is no longer present.</label>
   <div><button type="submit" disabled={busy}>Record independent blocker clearance</button></div>
  </form>}
  {!!desk.history.length&&<details><summary>Blocker history</summary><ul>
   {desk.history.map(row=><li key={row.id}>Work version {row.workVersion}: {kinds[row.kind]}. {row.clearanceHash?'Independent clearance retained':'No clearance recorded'}.</li>)}
  </ul>{desk.more&&<p>Showing the most recent 100 records.</p>}</details>}
 </section>;
}
