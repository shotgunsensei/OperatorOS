'use client';
import Link from 'next/link';
import ChurchProducerCueMonitor from './ChurchProducerCueMonitor';
import ChurchProducerPlan from './ChurchProducerPlan';
import {ChurchProducerResourceCheck} from './ChurchProducerResources';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';

const base='/api/modules/church-ops/industry-operations/producer-control';
type HoldReason='technical-check'|'crew-not-ready'|'safety-check';
type ResumeReason='checks-complete'|'crew-ready';
type ReopenReason='accidental-completion'|'cue-still-in-progress';
type SkipReason='program-item-cancelled'|'planned-segment-omitted'|'duplicate-program-item';
type ClearReason='manager-verified-safe'|'operator-unavailable';
type Hold={cueId:string;cueVersion:number;reason:HoldReason};
const holdLabels:Record<HoldReason,string>={'technical-check':'Technical check','crew-not-ready':'Crew not ready','safety-check':'Safety check'};
type Control={version:number;status:'offered'|'active'|'released';operatorUserId:string|null;hold?:Hold|null;serviceVersion?:number;mayClearHold?:boolean};
type Event={id:string;action:string;actorId:string;operatorUserId?:string;previousOperatorUserId?:string;cueTitle?:string;reason?:string|null;controlVersion:number;at:string;planChanges?:{title:string;priorTime:string;priorDurationMinutes:number|null;time:string;durationMinutes:number;resultVersion:number}[]};
type Service={id:string;title:string;date:string;time:string};
type Cue={id:string;title:string;version:number;time:string;lead:string;instruction:string;durationMinutes?:number};
type View={syncToken?:string;service:Service&{version:number};control:Pick<Control,'status'|'version'|'hold'>&{holdReceipt?:{id:string;recordedAt:string}|null};total:number;complete:number;skipped?:number;canSkip?:boolean;current:Cue|null;next:Cue|null;reopen?:{cueId:string;cueVersion:number;title:string;completionReceiptId:string}};
type Step={serviceVersion:number;controlVersion:number;requestKey:string}&(
  {action:'acknowledge'}|{action:'advance';cueId:string;cueVersion:number}|
  {action:'skip';cueId:string;cueVersion:number;reason:SkipReason;confirmed:true}|
  {action:'reopen';cueId:string;cueVersion:number;completionReceiptId:string;reason:ReopenReason;confirmed:true}|
  {action:'hold';cueId:string;cueVersion:number;reason:HoldReason}|{action:'resume';cueId:string;cueVersion:number;reason:ResumeReason}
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
    {action:'release';expectedVersion:number}|{action:'clear-hold';expectedVersion:number;serviceVersion:number;cueId:string;cueVersion:number;
      reason:ClearReason;confirmed:true}|null>(null);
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
      {record.control?.hold&&<section aria-label="Exact producer hold oversight">
        <p>Current cue held: {holdLabels[record.control.hold.reason]}. Clearing does not complete or skip it.</p>
        {record.control.mayClearHold&&record.control.serviceVersion?<form aria-label="Review producer hold clearance" onSubmit={event=>{
          event.preventDefault();
          const exact=record.control,fields=new FormData(event.currentTarget),reason=fields.get('reason');
          if(!exact?.hold||!exact.serviceVersion||(reason!=='manager-verified-safe'&&reason!=='operator-unavailable'))return;
          if(exact.hold.reason==='safety-check'&&reason!=='manager-verified-safe')return;
          setCommand({action:'clear-hold',expectedVersion:exact.version,serviceVersion:exact.serviceVersion,
            cueId:exact.hold.cueId,cueVersion:exact.hold.cueVersion,reason,confirmed:true});
        }}>
          <label>Recorded clearance reason <select required name="reason" defaultValue=""><option value="">Choose verified reason</option>
            <option value="manager-verified-safe">Independently verified the cue may proceed</option>
            {record.control.hold.reason!=='safety-check'&&<option value="operator-unavailable">Operator unavailable; clear for desk recovery</option>}
          </select></label>
          <button type="submit" disabled={disabled||working||!!command}>Review exact hold clearance</button>
        </form>:<p>A different authorized manager must clear a hold they did not place.</p>}
      </section>}
      {service.status==='planned'&&<>
        <form aria-label="Assign or transfer producer" onSubmit={review}>
          <label>Verified organization operator account ID <input name="operatorId" required maxLength={36}/></label>
          <label><input type="checkbox" name="verified" required/> I verified this account belongs to the intended adult producer.</label>
          <button type="submit" disabled={disabled||working||!!command}>Review producer handoff</button>
        </form>
        {record.control&&record.control.status!=='released'&&!record.control.hold&&<button type="button" disabled={disabled||working||!!command}
          onClick={()=>setCommand({action:'release',expectedVersion:record.control!.version})}>Review release to normal cue editing</button>}
      </>}
      {record.history.length>0&&<ol aria-label="Saved producer actions">{record.history.map(row=><li key={row.id}>
        {row.action} · version {row.controlVersion} · {row.cueTitle??'Control handoff'}{row.reason?' · '+row.reason:''} · {new Date(row.at).toLocaleString()}
        {row.planChanges&&<details><summary>Recorded timing changes</summary><ul>{row.planChanges.map((cue,i)=><li key={i}>{cue.title}: {cue.priorTime} ({cue.priorDurationMinutes??'unrecorded'} min) to {cue.time} ({cue.durationMinutes} planned min), cue v{cue.resultVersion}</li>)}</ul></details>}
      </li>)}</ol>}
    </>}
    {command&&<section aria-label="Confirm producer assignment change">
      <p>{command.action==='assign'?'Offer control to '+command.operatorUserId+' and revoke the previous operator immediately.':command.action==='release'?'Release the named account and restore the normal cue editor.':'Record independent clearance of this exact hold. The cue remains uncompleted.'}</p>
      <button type="button" disabled={working||disabled} onClick={()=>void run(async()=>{
        await api(tenantId,key,command);setNotice(command.action==='assign'?'Handoff offered. The operator must acknowledge it.':command.action==='release'?'Producer control released.':'Exact cue hold cleared without completing it.');
        setCommand(null);await refresh();reload();
      })}>Confirm {command.action}</button>
      <button type="button" disabled={working} onClick={()=>setCommand(null)}>Go back</button>
    </section>}
  </details>;
}
const syncHash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const syncVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
type ControllerSync={serviceId:string;serviceRevision:number;controlRevision:number;syncToken:string;verifiedAt:string;unchanged:boolean;view?:View};
function validSyncView(next:View,prior:View,signal:ControllerSync){
 const validCue=(c:Cue|null)=>c===null||!!c&&typeof c.id==='string'&&syncVersion(c.version)&&typeof c.title==='string';
 return !!next&&next.service?.id===prior.service.id&&next.service.version===signal.serviceRevision&&next.control?.status==='active'&&
  next.control.version===signal.controlRevision&&next.syncToken===signal.syncToken&&validCue(next.current)&&validCue(next.next)&&
  (!next.next||!!next.current&&next.current.id!==next.next.id)&&Number.isSafeInteger(next.total)&&next.total>=0&&
  Number.isSafeInteger(next.complete)&&next.complete>=0&&Number.isSafeInteger(next.skipped??0)&&(next.skipped??0)>=0&&next.complete+(next.skipped??0)<=next.total&&
  [prior.current,prior.next].every(old=>!old||[next.current,next.next].every(c=>!c||old.id!==c.id||c.version>=old.version));
}
export default function ChurchProducer(){
  const {working,error,setError,notice,setNotice,run}=useProducerWork();
  const [tenant,setTenant]=useState(''),[services,setServices]=useState<Service[]|null>(null),[view,setView]=useState<View|null>(null);
  const [pending,setPending]=useState<{serviceId:string;step:Step}|null>(null);
  const serviceButtons=useRef(new Map<string,HTMLButtonElement>());
  const [monitorService,setMonitorService]=useState<string|null>(null);
  const [holdReason,setHoldReason]=useState<HoldReason|' '>(' ');
  const [resumeReason,setResumeReason]=useState<ResumeReason|' '>(' ');
  const [reopenReason,setReopenReason]=useState<ReopenReason|''>('');
  const [skipReason,setSkipReason]=useState<SkipReason|''>('');
  const [following,setFollowing]=useState(false),[syncNotice,setSyncNotice]=useState('');
  const syncController=useRef<AbortController|null>(null),syncActive=useRef(false),latestView=useRef<View|null>(view);
  latestView.current=view;
  function pauseSync(message='Live sync paused while you review or edit.'){
    if(!syncActive.current)return;
    syncActive.current=false;syncController.current?.abort();syncController.current=null;setFollowing(false);setSyncNotice(message);
  }
  useEffect(()=>{
    if(!following||!tenant||!syncActive.current)return;
    let cancelled=false,lastStamp=0;
    const serviceId=latestView.current?.service.id;
    const stop=(message:string)=>{if(cancelled||!syncActive.current)return;syncActive.current=false;setFollowing(false);setSyncNotice(message);setView(null);};
    const tick=async()=>{
      if(cancelled||!syncActive.current||syncController.current)return;
      if(!navigator.onLine||document.visibilityState!=='visible'||getActiveTenantId()!==tenant){stop('Live control unavailable. Reload producer services.');return;}
      const prior=latestView.current;if(!prior||prior.service.id!==serviceId||!syncHash(prior.syncToken)){stop('Live control could not be verified. Reload.');return;}
      const c=new AbortController();syncController.current=c;
      const current=()=>!cancelled&&!c.signal.aborted&&syncActive.current&&getActiveTenantId()===tenant;
      try{
        const response=await fetch(base+'/mine/'+serviceId+'/control-sync?'+new URLSearchParams({syncToken:prior.syncToken}),
          {credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant}});
        if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error();
        const signal:ControllerSync=await response.json(),stamp=Date.parse(signal.verifiedAt);
        if(!current())return;
        if(signal.serviceId!==serviceId||!syncHash(signal.syncToken)||!syncVersion(signal.serviceRevision)||!syncVersion(signal.controlRevision)||
          signal.serviceRevision<prior.service.version||signal.controlRevision<prior.control.version||!Number.isFinite(stamp)||stamp<lastStamp||
          typeof signal.unchanged!=='boolean')throw Error();
        if(signal.unchanged){
          if(signal.view||signal.syncToken!==prior.syncToken||signal.serviceRevision!==prior.service.version||signal.controlRevision!==prior.control.version)throw Error();
        }else{
          if(signal.syncToken===prior.syncToken||!signal.view||!validSyncView(signal.view,prior,signal))throw Error();
          latestView.current=signal.view;setView(signal.view);setSyncNotice('Live control refreshed from latest signed producer state.');
        }
        lastStamp=stamp;
      }catch{if(current())stop('Live control changed or could not be verified. Reload producer services before acting.');}
      finally{if(syncController.current===c)syncController.current=null;}
    };
    const unavailable=()=>{if(document.visibilityState!=='visible'||!navigator.onLine){syncController.current?.abort();stop('Live control paused because the device is offline or hidden. Reload producer services.');}};
    void tick();const timer=setInterval(()=>void tick(),4000);
    window.addEventListener('offline',unavailable);document.addEventListener('visibilitychange',unavailable);
    return()=>{cancelled=true;clearInterval(timer);syncController.current?.abort();syncController.current=null;
      window.removeEventListener('offline',unavailable);document.removeEventListener('visibilitychange',unavailable);};
  },[following,tenant]);

  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      syncActive.current=false;syncController.current?.abort();setFollowing(false);setSyncNotice('');setTenant('');setServices(null);setView(null);setPending(null);setMonitorService(null);setNotice('');
      setError('Organization changed. Load producer services again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[setError,setNotice]);
  async function load(){
    pauseSync('');setSyncNotice('');
    const active=getActiveTenantId();setServices(null);setView(null);setMonitorService(null);
    if(!active)throw new Error('Sign in and select an organization first.');
    const result=await api<{services:Service[]}>(active,'/mine');setTenant(active);setServices(result.services);
  }
  async function open(id:string){
    pauseSync('');setView(null);setMonitorService(null);setHoldReason(' ');setResumeReason(' ');setReopenReason('');setSkipReason('');setView(await api<View>(tenant,'/mine/'+id));
  }
  function choose(action:'acknowledge'|'advance'|'hold'|'resume'){
    if(!view||(action!=='acknowledge'&&!view.current))return;
    const common={controlVersion:view.control.version,serviceVersion:view.service.version,requestKey:crypto.randomUUID()};
    if(action==='acknowledge'){setPending({serviceId:view.service.id,step:{...common,action}});return;}
    const cue={...common,cueId:view.current!.id,cueVersion:view.current!.version};
    let step:Step;
    if(action==='hold'){
      if(holdReason===' ')return;
      step={...cue,action,reason:holdReason};
    }else if(action==='resume'){
      if(resumeReason===' ')return;
      step={...cue,action,reason:resumeReason};
    }else step={...cue,action};
    setPending({serviceId:view.service.id,step});
  }
  async function send(){
    if(!pending)return;
    const receipt=await api<{receiptId:string;action:string}>(tenant,'/mine/'+pending.serviceId,pending.step).catch(e=>{
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setView(null);}
      throw e;
    });
    if(!receipt.receiptId||['reopen','skip'].includes(pending.step.action)&&receipt.action!==pending.step.action)throw new Error('The receipt could not be verified. Retry the same action.');
    setNotice('Producer '+receipt.action+' recorded. Receipt '+receipt.receiptId+'.');setPending(null);await open(pending.serviceId);
  }
  return <main style={{maxWidth:'42rem',margin:'auto',padding:'1rem'}}>
    <h1>My producer services</h1>
    <p>Only the current assigned producer can control this run sheet. This does not send notices or publish a display.</p>
    <button type="button" disabled={working||!!pending} onClick={()=>void run(load)}>Load producer services</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {services?.length===0&&<p>No planned producer services are assigned to this account.</p>}
    {services?.map(service=><p key={service.id}><button type="button" disabled={working||!!pending} ref={node=>{
      if(node)serviceButtons.current.set(service.id,node);else serviceButtons.current.delete(service.id);
    }}
      onClick={()=>void run(()=>open(service.id))}>{service.title} · {service.date} at {service.time}</button></p>)}
    {monitorService&&<ChurchProducerCueMonitor key={tenant+':'+monitorService} tenantId={tenant} serviceId={monitorService}
      exit={()=>{serviceButtons.current.get(monitorService)?.focus();setMonitorService(null);setView(null);}}/>}
    {view?.control.status==='active'&&syncHash(view.syncToken)&&<div aria-label="Live controller synchronization">
      <button type="button" disabled={working||!!pending} onClick={()=>{if(following)pauseSync('Live sync stopped.');else{syncActive.current=true;setFollowing(true);setSyncNotice('Following current signed control. Interaction pauses sync to preserve your review.');}}}>
        {following?'Stop live controller sync':'Follow live controller updates'}</button>
    </div>}
    {syncNotice&&<p role="status">{syncNotice}</p>}
    {view&&<section aria-label="Assigned run sheet" onPointerDownCapture={()=>pauseSync()} onKeyDownCapture={()=>pauseSync()}>

      <h2>{view.service.title}</h2><p>{view.complete} of {view.total} cues completed{view.skipped?'; '+view.skipped+' skipped (not completed)':''} · Control v{view.control.version}</p>
      {view.control.status==='active'&&view.current&&<button type="button" disabled={working||!!pending} onClick={()=>{
        setMonitorService(view.service.id);setView(null);setNotice('');
      }}>Open private Now/Next monitor</button>}
      {view.control.status==='active'&&view.current&&!view.control.hold&&<ChurchProducerPlan key={tenant+':'+view.service.id+':'+view.service.version+':'+view.control.version} tenantId={tenant} serviceId={view.service.id} serviceVersion={view.service.version} controlVersion={view.control.version} disabled={working||!!pending} onSaved={r=>{setNotice('Exact remaining plan recorded. Receipt '+r.id+'. No cue was completed.');void run(()=>open(view.service.id));}}/>}
      {view.control.status==='active'&&view.reopen&&!view.control.hold&&<details>
        <summary>Correct last cue completion</summary>
        <p>{view.reopen.title} was just marked complete. Restore this exact cue as unfinished if the mark was mistaken. No playback or equipment command is sent.</p>
        <label>Recorded correction reason <select value={reopenReason} disabled={working||!!pending} onChange={e=>setReopenReason(e.target.value as ReopenReason|'')}>
          <option value="">Choose reason</option><option value="accidental-completion">Marked complete accidentally</option>
          <option value="cue-still-in-progress">Cue is still in progress</option>
        </select></label>
        <button type="button" style={{minHeight:44}} disabled={!reopenReason||working||!!pending} onClick={()=>{
          if(!view.reopen||!reopenReason)return;
          const {cueId,cueVersion,completionReceiptId}=view.reopen;
          setPending({serviceId:view.service.id,step:{action:'reopen',cueId,cueVersion,completionReceiptId,reason:reopenReason,
            confirmed:true,controlVersion:view.control.version,serviceVersion:view.service.version,requestKey:crypto.randomUUID()}});
        }}>Review correction to unfinished cue</button>
      </details>}
      {view.control.status==='offered'?<button type="button" disabled={working||!!pending} onClick={()=>choose('acknowledge')}>Review handoff acknowledgement</button>:<>
        {view.current?<article aria-label="Current cue">
          <h3>Now: {view.current.title}</h3><p>{view.current.time} · {view.current.lead}</p><p>{view.current.instruction}</p>{view.current.durationMinutes&&<p>{view.current.durationMinutes} planned minutes (not actual playback).</p>}
          <ChurchProducerResourceCheck key={tenant+':'+view.service.id+':'+view.control.version+':'+view.current.id+':'+view.current.version+':'+(view.syncToken??'')} tenantId={tenant} serviceId={view.service.id} serviceVersion={view.service.version} controlVersion={view.control.version} cue={view.current} disabled={working||!!pending}/>
          {view.control.hold?<div>
            <p role="status">Held: {holdLabels[view.control.hold.reason]}. This cue has not been completed.</p>
            {view.control.holdReceipt?<p>Original pause receipt {view.control.holdReceipt.id} · Recorded <time dateTime={view.control.holdReceipt.recordedAt}>{view.control.holdReceipt.recordedAt}</time></p>:
              <p>Original pause receipt could not be verified. The hold remains in effect.</p>}
            {view.control.hold.reason==='safety-check'?<p>Wait for independent manager clearance before proceeding.</p>:<>
              <label>Recorded resume reason <select value={resumeReason} onChange={e=>setResumeReason(e.target.value as ResumeReason|' ')}>
                <option value=" ">Choose a verified reason</option><option value="checks-complete">Checks complete</option>
                <option value="crew-ready">Crew ready</option>
              </select></label>
              <button type="button" disabled={working||!!pending||resumeReason===' '} onClick={()=>choose('resume')}>Review resume current cue</button>
            </>}
          </div>:<>
            <button type="button" disabled={working||!!pending} onClick={()=>choose('advance')}>Review completion of current cue</button>
            {view.canSkip&&<details>
              <summary>Omit this program item</summary>
              <p>Only omit a program item deliberately not taking place. Do not use this to clear any safety hold or resource requirement.</p>
              <label>Recorded omission reason <select value={skipReason} disabled={working||!!pending} onChange={e=>setSkipReason(e.target.value as SkipReason|'')}>
                <option value="">Choose reason</option><option value="program-item-cancelled">Program item cancelled</option>
                <option value="planned-segment-omitted">Planned segment intentionally omitted</option><option value="duplicate-program-item">Duplicate program item</option>
              </select></label>
              <button type="button" style={{minHeight:44}} disabled={!skipReason||working||!!pending} onClick={()=>{
                if(!view.current||!skipReason)return;
                setPending({serviceId:view.service.id,step:{action:'skip',cueId:view.current.id,cueVersion:view.current.version,reason:skipReason,
                  confirmed:true,controlVersion:view.control.version,serviceVersion:view.service.version,requestKey:crypto.randomUUID()}});
              }}>Review omission of current cue</button>
            </details>}

            <label>Recorded hold reason <select value={holdReason} onChange={e=>setHoldReason(e.target.value as HoldReason|' ')}>
              <option value=" ">Choose a reason</option><option value="technical-check">Technical check</option>
              <option value="crew-not-ready">Crew not ready</option><option value="safety-check">Safety check</option>
            </select></label>
            <button type="button" disabled={working||!!pending||holdReason===' '} onClick={()=>choose('hold')}>Review hold current cue</button>
          </>}
        </article>:<p>No unfinished cues.</p>}
        {view.next&&<p>Next: {view.next.title} · {view.next.time}{view.next.durationMinutes?` (${view.next.durationMinutes} planned minutes)`:''}</p>}
      </>}
    </section>}
    {pending&&<section aria-label="Confirm producer action">
      <p>{pending.step.action==='acknowledge'?'Acknowledge named control before moving the first cue.':pending.step.action==='advance'?'Only the current exact cue is completed. Earlier evidence remains unchanged.':
        pending.step.action==='skip'?'Record this exact item as skipped, not completed, and move to the next unfinished cue. No playback or device operation.':
        pending.step.action==='reopen'?'Restore only the incorrectly completed cue to the current unfinished position; keep original completion history. This does not replay anything.':
        pending.step.action==='hold'?'Pause this exact cue without completing or skipping it.':'Resume this exact held cue without changing its completion.'}</p>
      <button type="button" disabled={working} onClick={()=>void run(send)}>{error?'Retry exact action':'Confirm '+pending.step.action}</button>
      <button type="button" disabled={working} onClick={()=>setPending(null)}>Go back</button>
    </section>}
  </main>;
}
