'use client';
import Link from 'next/link';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';

const base='/api/modules/church-ops/industry-operations/producer-control';
type Control={version:number;status:'offered'|'active'|'released';operatorUserId:string|null};
type Event={id:string;action:string;actorId:string;operatorUserId?:string;previousOperatorUserId?:string;cueTitle?:string;controlVersion:number;at:string};
type Service={id:string;title:string;date:string;time:string};
type Cue={id:string;title:string;version:number;time:string;lead:string;instruction:string};
type View={service:Service&{version:number};control:Pick<Control,'status'|'version'>;total:number;complete:number;current:Cue|null;next:Cue|null};
type Step={serviceVersion:number;controlVersion:number;requestKey:string}&(
  {action:'acknowledge'}|{action:'advance';cueId:string;cueVersion:number}
);
class Failure extends Error{constructor(readonly status:number,message:string){super(message);}}
async function api<T>(tenant:string,path:string,payload?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const result=await fetch(base+path,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before continuing.');
  const value=await result.json();
  if(!result.ok)throw new Failure(result.status,typeof value.error==='string'?value.error:'Could not verify this action.');
  return value as T;
}
function useProducerWork(){
  const busy=useRef(false);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  async function run(action:()=>Promise<void>){
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify this action.');}
    finally{busy.current=false;setWorking(false);}
  }
  return {working,error,setError,notice,setNotice,run};
}
export function ChurchProducerCoordinator({tenantId,service,disabled,reload}:{
  tenantId:string;service:Service&{status:string};disabled:boolean;reload:()=>void;
}){
  const {working,error,notice,setNotice,run}=useProducerWork();
  const [record,setRecord]=useState<{control:Control|null;history:Event[]}|null>(null);
  const [command,setCommand]=useState<{action:'assign';operatorUserId:string;expectedVersion:number|null}|
    {action:'release';expectedVersion:number}|null>(null);
  const key='/manager/'+service.id;
  async function refresh(){setRecord(await api(tenantId,key));}
  function review(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!record||disabled)return;
    const data=new FormData(event.currentTarget);
    if(data.get('verified')!=='on')return;
    setCommand({action:'assign',operatorUserId:String(data.get('operatorId')).trim(),expectedVersion:record.control?.version??null});
  }
  return <details>
    <summary>Named producer control</summary>
    <p>This is a signed-in operator workspace, not a broadcast screen. A manager can hand off cue control to one verified adult member. While reserved, the regular cue plan must be released before anyone can edit it.</p>
    <Link href="/church-producer">My producer services</Link>
    <p><button type="button" disabled={disabled||working||!!command} onClick={()=>void run(refresh)}>Load producer control</button></p>
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {record&&<>
      <p>{record.control?'Status: '+record.control.status+' · v'+record.control.version+
        (record.control.operatorUserId?' · account '+record.control.operatorUserId:''):'No named producer control yet.'}</p>
      {service.status==='planned'&&<>
        <form aria-label="Assign or transfer producer" onSubmit={review}>
          <label>Verified organization operator account ID <input name="operatorId" required maxLength={36}/></label>
          <label><input type="checkbox" name="verified" required/> I verified this account belongs to the intended adult producer.</label>
          <button type="submit" disabled={disabled||working||!!command}>Review producer handoff</button>
        </form>
        {record.control&&record.control.status!=='released'&&<button type="button" disabled={disabled||working||!!command}
          onClick={()=>setCommand({action:'release',expectedVersion:record.control!.version})}>Review release to normal cue editing</button>}
      </>}
      {record.history.length>0&&<ol aria-label="Saved producer actions">{record.history.map(row=><li key={row.id}>
        {row.action} · version {row.controlVersion} · {row.cueTitle??'Control handoff'} · {new Date(row.at).toLocaleString()}
      </li>)}</ol>}
    </>}
    {command&&<section aria-label="Confirm producer assignment change">
      <p>{command.action==='assign'?'Offer control to '+command.operatorUserId+' and revoke the previous operator immediately.':'Release the named account and restore the normal cue editor.'}</p>
      <button type="button" disabled={working||disabled} onClick={()=>void run(async()=>{
        await api(tenantId,key,command);setNotice(command.action==='assign'?'Handoff offered. The operator must acknowledge it.':'Producer control released.');
        setCommand(null);await refresh();reload();
      })}>Confirm {command.action}</button>
      <button type="button" disabled={working} onClick={()=>setCommand(null)}>Go back</button>
    </section>}
  </details>;
}
export default function ChurchProducer(){
  const {working,error,setError,notice,setNotice,run}=useProducerWork();
  const [tenant,setTenant]=useState(''),[services,setServices]=useState<Service[]|null>(null),[view,setView]=useState<View|null>(null);
  const [pending,setPending]=useState<{serviceId:string;step:Step}|null>(null);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setServices(null);setView(null);setPending(null);setNotice('');
      setError('Organization changed. Load producer services again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[setError,setNotice]);
  async function load(){
    const active=getActiveTenantId();setServices(null);setView(null);
    if(!active)throw new Error('Sign in and select an organization first.');
    const result=await api<{services:Service[]}>(active,'/mine');setTenant(active);setServices(result.services);
  }
  async function open(id:string){
    setView(null);setView(await api<View>(tenant,'/mine/'+id));
  }
  function choose(action:'acknowledge'|'advance'){
    if(!view||action==='advance'&&!view.current)return;
    const common={controlVersion:view.control.version,serviceVersion:view.service.version,requestKey:crypto.randomUUID()};
    setPending({serviceId:view.service.id,step:action==='acknowledge'?{...common,action}:{...common,action,
      cueId:view.current!.id,cueVersion:view.current!.version}});
  }
  async function send(){
    if(!pending)return;
    const receipt=await api<{receiptId:string;action:string}>(tenant,'/mine/'+pending.serviceId,pending.step).catch(e=>{
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setView(null);}
      throw e;
    });
    if(!receipt.receiptId)throw new Error('The receipt could not be verified. Retry the same action.');
    setNotice('Producer '+receipt.action+' recorded. Receipt '+receipt.receiptId+'.');setPending(null);await open(pending.serviceId);
  }
  return <main style={{maxWidth:'42rem',margin:'auto',padding:'1rem'}}>
    <h1>My producer services</h1>
    <p>Only the current assigned producer can control this run sheet. This does not send notices or publish a display.</p>
    <button type="button" disabled={working||!!pending} onClick={()=>void run(load)}>Load producer services</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {services?.length===0&&<p>No planned producer services are assigned to this account.</p>}
    {services?.map(service=><p key={service.id}><button type="button" disabled={working||!!pending}
      onClick={()=>void run(()=>open(service.id))}>{service.title} · {service.date} at {service.time}</button></p>)}
    {view&&<section aria-label="Assigned run sheet">
      <h2>{view.service.title}</h2><p>{view.complete} of {view.total} cues completed · Control v{view.control.version}</p>
      {view.control.status==='offered'?<button type="button" disabled={working||!!pending} onClick={()=>choose('acknowledge')}>Review handoff acknowledgement</button>:<>
        {view.current?<article aria-label="Current cue">
          <h3>Now: {view.current.title}</h3><p>{view.current.time} · {view.current.lead}</p><p>{view.current.instruction}</p>
          <button type="button" disabled={working||!!pending} onClick={()=>choose('advance')}>Review completion of current cue</button>
        </article>:<p>No unfinished cues.</p>}
        {view.next&&<p>Next: {view.next.title} · {view.next.time}</p>}
      </>}
    </section>}
    {pending&&<section aria-label="Confirm producer action">
      <p>{pending.step.action==='acknowledge'?'Acknowledge named control before moving the first cue.':'Only the current exact cue is completed. Earlier evidence remains unchanged.'}</p>
      <button type="button" disabled={working} onClick={()=>void run(send)}>{error?'Retry exact action':'Confirm '+pending.step.action}</button>
      <button type="button" disabled={working} onClick={()=>setPending(null)}>Go back</button>
    </section>}
  </main>;
}
