'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Receipt={id:string;zone:string;version:number;priorHash:string|null;eventHash:string;recordedAt:string};
type Desk={current:Receipt|null;history:Receipt[]};
type Props={tenantId:string;unitId:string};
export default function PropertyUnitTimeZone(props:Props){
 return <DeskBody key={props.tenantId+'/'+props.unitId} {...props}/>;
}
function DeskBody({tenantId,unitId}:Props){
 const base='/api/modules/hoa-property-management/managed-unit-time-zones/'+encodeURIComponent(unitId);
 const pending=useRef<{id:string;zone:string;previous:string|null}|null>(null);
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
  setError(status===409?'The zone version changed. Refresh before declaring a new value.':
   status===401||status===403?'Current HOA manager access is required.':'Could not confirm the zone. Enter a valid IANA zone such as America/New_York.');
 }
 async function refresh(){
  const c=begin();
  try{const data=await request<Desk>(c.signal);if(!c.signal.aborted)setDesk(data);}
  catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }

 useEffect(()=>{void refresh();return()=>current.current?.abort();},[tenantId,unitId]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!desk||busy)return;
  const form=new FormData(event.currentTarget);
  const zone=String(form.get('zone')??'').trim(),previous=desk.current?.eventHash??null;
  if(!pending.current||pending.current.zone!==zone||pending.current.previous!==previous){
    pending.current={id:crypto.randomUUID(),zone,previous};
  }
  const submitted=pending.current;
  const c=begin();
  try{
   const saved=await request<Receipt>(c.signal,'/declarations/'+submitted.id,{
    zone,expectedPreviousHash:previous,locationZoneConfirmed:true});
   if(c.signal.aborted)return;
   pending.current=null;
   setRecorded(saved);
   // Reload from the server: an exact lost-response retry can return an older historical receipt.
   await refresh();
  }catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Managed unit scheduling time zone" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Managed unit scheduling time zone</h2>
  <p>Declare the time zone for this unit only. Nothing is booked and older records do not change.</p>
  <div><button type="button" onClick={()=>void refresh()} disabled={busy}>Refresh zone history</button></div>
  {error&&<p role="alert">{error}</p>}
  {recorded&&<p role="status">Zone declaration recorded: {recorded.zone}, version {recorded.version}.</p>}
  {desk&&<p>{desk.current?'Current zone: '+desk.current.zone+' (version '+desk.current.version+')':'No scheduling time zone declared.'}</p>}
  {desk&&<form onSubmit={event=>void submit(event)} style={{display:'grid',gap:10}}>
   <label>Property IANA time zone<input required name="zone" maxLength={80} placeholder="America/New_York" style={{display:'block',maxWidth:'100%'}}/></label>
   <label><input required type="checkbox"/> I confirmed this exact unit uses this time zone.</label>
   <div><button type="submit" disabled={busy}>Record time zone declaration</button></div>
  </form>}
  {desk&&desk.history.length>0&&<details><summary>Declaration history</summary><ul>
   {desk.history.map(item=><li key={item.id}>Version {item.version}: {item.zone}</li>)}
  </ul></details>}
 </section>;
}
