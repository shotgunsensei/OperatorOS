'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyPreventiveWorkOrderDesk,{PropertyPreventiveCompletedCorrection,type PreventiveNativeOrder} from './PropertyPreventiveWorkOrderDesk';
import {getActiveTenantId} from '@/lib/auth';
import PropertyPreventiveExceptions, {PropertyPreventiveExceptionQueue} from './PropertyPreventiveExceptions';
import PropertyPreventiveBatchDesk from './PropertyPreventiveBatchDesk';
import PropertyPreventiveAcceptedBatch from './PropertyPreventiveAcceptedBatch';
import PropertyPreventiveBoundPlan from './PropertyPreventiveBoundPlan';
import PropertyPreventiveScheduleCohort from './PropertyPreventiveScheduleCohort';
import PropertyPreventiveFieldCohort from './PropertyPreventiveFieldCohort';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {preventiveRoute,samePreventiveRoute,printPreventiveRoute} from './property-preventive-print-route';

const root='/api/modules/hoa-property-management/preventive-maintenance';
type Timing='blocked'|'overdue'|'due'|'upcoming';
type Plan={id:string;unitId:string|null;assetLabel:string;checkScope:string;intervalDays:number;firstDue:string;nextDue:string;timing?:Timing;superseded?:true;retired?:true};
type Check={dueOn:string;completedAt:string;observation:string};
type Queue={workOrderPilotAvailable?:true;plans:Plan[];units:Array<{id:string;name:string}>};
type Create={unitId:string;assetLabel:string;checkScope:string;intervalDays:number;firstDue:string};
type Pending={kind:'create';id:string;body:Create}|{kind:'complete';id:string;dueOn:string;observation:string};
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const timingLabels={blocked:'Unit unavailable',overdue:'Overdue',due:'Due today',upcoming:'Upcoming'};
const messages:Record<number,string>={400:'Check the schedule fields.',401:'Sign in again.',403:'This action requires current HOA manager access.',
  404:'This schedule or unit is no longer available.',409:'The schedule changed or the inspection is not due. Refresh before trying again.'};
class PreventiveError extends Error{constructor(readonly status:number){super(messages[status]??'Could not confirm the request.');}}
const reference=(id:string)=>'/'+encodeURIComponent(id);
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new PreventiveError(403);
  const result=await fetch(root+path,{method:body===undefined?'GET':'PUT',signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new PreventiveError(403);
  if(!result.ok)throw new PreventiveError(result.status);
  const payload=await result.json() as T;
  if(getActiveTenantId()!==tenantId)throw new PreventiveError(403);
  return payload;
}

/** Mount only after the server confirms an unfenced HOA routing manager. */
type Props={tenantId:string;onOpenOrder?:(order:PreventiveNativeOrder)=>void};
export default function PropertyPreventiveMaintenance(props:Props){
  return <Desk key={props.tenantId} {...props}/>;
}
function Desk({tenantId,onOpenOrder}:Props){
  const [queue,setQueue]=useState<Queue|null>(null);
  const [exceptionsEnabled,setExceptionsEnabled]=useState(false);
  const [orderPlan,setOrderPlan]=useState<string|null>(null);
  const [exceptionPlan,setExceptionPlan]=useState<string|null>(null);
  const [history,setHistory]=useState<{planId:string;checks:Check[]}|null>(null);
  const [correction,setCorrection]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [inspectionUnit,setInspectionUnit]=useState('');
  const [assetSearch,setAssetSearch]=useState('');
  const [dueOnly,setDueOnly]=useState(false);
  const [retry,setRetry]=useState<Pending|null>(null);
  const active=useRef<AbortController|null>(null);
  const unresolved=useRef<Pending|null>(null);
  const form=useRef<HTMLFormElement|null>(null);
  const run=useCallback(async(work:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();
    active.current=controller;setBusy(true);setError('');setNotice('');
    try{await work(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof PreventiveError&&[401,403,404].includes(cause.status)){setHistory(null);setQueue(null);}
        setError(cause instanceof PreventiveError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const refresh=useCallback(()=>void run(async signal=>{
    const data=await request<Queue>(tenantId,'',signal);
    if(!signal.aborted)setQueue(data);
  }),[run,tenantId]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;unresolved.current=null;};},[refresh]);

  useEffect(()=>{
    const controller=new AbortController();
    void request<{enabled:boolean}>(tenantId,'/missed-exceptions/access',controller.signal)
      .then(value=>{if(!controller.signal.aborted)setExceptionsEnabled(value.enabled===true);})
      .catch(()=>{ /* Default-off keeps the existing inspection workflow untouched. */ });
    return ()=>controller.abort();
  },[tenantId]);

  function save(draft:Pending){
    unresolved.current=draft;
    void run(async signal=>{
      try{
        if(draft.kind==='create'){
          const plan=await request<Plan>(tenantId,reference(draft.id),signal,draft.body);
          // A replay may return a newer next due date, but never a different schedule.
          const requested=draft.body,nextDue=plan?.nextDue;
          const nextDate=typeof nextDue==='string'?Date.parse(nextDue+'T00:00:00Z'):NaN;
          if(plan?.id!==draft.id||plan.unitId!==requested.unitId||
            plan.assetLabel!==requested.assetLabel.trim()||plan.checkScope!==requested.checkScope.trim()||
            plan.intervalDays!==requested.intervalDays||plan.firstDue!==requested.firstDue||
            !Number.isFinite(nextDate)||new Date(nextDate).toISOString().slice(0,10)!==nextDue||nextDue<requested.firstDue){
            throw new Error('Mismatched preventive schedule receipt.');
          }
          if(!signal.aborted){setNotice('Schedule created. First inspection due '+plan.firstDue+'.');form.current?.reset();}
        }else{
          const result=await request<{check:Check;plan:Plan}>(tenantId,reference(draft.id)+'/completions/'+encodeURIComponent(draft.dueOn),
            signal,{observation:draft.observation});
          // A successful HTTP status is not a receipt for this occurrence.
          // The current next due date may have advanced again during an exact replay.
          if(result?.plan?.id!==draft.id||result.check?.dueOn!==draft.dueOn||
            result.check.observation!==draft.observation.trim()||
            !Number.isFinite(Date.parse(result.check.completedAt))||
            !/^\d{4}-\d{2}-\d{2}$/.test(result.plan.nextDue)||result.plan.nextDue<=draft.dueOn){
            throw new Error('Mismatched preventive inspection receipt.');
          }
          if(!signal.aborted){
            setHistory(current=>current?.planId===draft.id?{planId:draft.id,checks:[result.check,...current.checks.filter(check=>check.dueOn!==result.check.dueOn)]}:current);
            setNotice('Inspection recorded. Next due '+result.plan.nextDue+'.');
          }
        }
        if(!signal.aborted){unresolved.current=null;setRetry(null);}
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof PreventiveError&&[400,401,403,404,409].includes(cause.status)){unresolved.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      // A failed read after the write is not an ambiguous mutation. The receipt above is definitive.
      try{
        const data=await request<Queue>(tenantId,'',signal);
        if(!signal.aborted)setQueue(data);
      }catch(cause){
        if(!signal.aborted)setQueue(null);
        throw cause;
      }
    });
  }
  function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(unresolved.current)return;
    const data=new FormData(event.currentTarget);
    save({kind:'create',id:crypto.randomUUID(),body:{unitId:String(data.get('unit')??''),assetLabel:String(data.get('asset')??''),
      checkScope:String(data.get('scope')??''),intervalDays:Number(data.get('interval')),firstDue:String(data.get('firstDue')??'')}});
  }
  function complete(event:FormEvent<HTMLFormElement>,plan:Plan){
    event.preventDefault();
    if(unresolved.current)return;
    const data=new FormData(event.currentTarget);
    save({kind:'complete',id:plan.id,dueOn:plan.nextDue,observation:String(data.get('observation')??'')});
  }
  function linkedInspectionRecorded(nextDue:string){
    setOrderPlan(null);setHistory(null);setCorrection(null);setQueue(null);setNotice('Inspection recorded from accepted work. Next due '+nextDue+'.');
    void run(async signal=>{
      setNotice('Inspection recorded from accepted work. Next due '+nextDue+'.');
      const data=await request<Queue>(tenantId,'',signal);if(!signal.aborted)setQueue(data);
    });
  }
  function showHistory(id:string){
    setCorrection(null);setHistory(null);
    void run(async signal=>{
      const result=await request<{checks:Check[]}>(tenantId,reference(id)+'/completions',signal);
      if(!signal.aborted)setHistory({planId:id,checks:result.checks});
    });
  }
  const unitNames=new Map(queue?.units.map(unit=>[unit.id,unit.name]));
  const filterMissing=Boolean(inspectionUnit&&!unitNames.has(inspectionUnit));
  const searchTerms=assetSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shownPlans=queue?.plans.filter(plan=>!filterMissing&&
    (!inspectionUnit||plan.unitId===inspectionUnit)&&(!dueOnly||plan.timing==='overdue'||plan.timing==='due')&&
    searchTerms.every(term=>plan.assetLabel.toLowerCase().includes(term)))??[];
  const route=preventiveRoute(queue,inspectionUnit,assetSearch);
  function downloadRoute(){
    if(!route?.length||active.current||unresolved.current)return;
    const reviewed=route,unit=inspectionUnit,search=assetSearch;
    void run(async signal=>{
      const fresh=await request<Queue>(tenantId,'',signal);
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      const latest=preventiveRoute(fresh,unit,search);
      setQueue(fresh);
      if(!samePreventiveRoute(reviewed,latest)){
        setError('The inspection route changed. Review the refreshed schedules before downloading again.');return;
      }
      const url=URL.createObjectURL(new Blob([printPreventiveRoute(reviewed)],{type:'text/html;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download='preventive-inspection-route.html';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      setNotice('Due inspection worksheet downloaded. No inspections or work orders were recorded.');
    });
  }
  return <section aria-label="Preventive maintenance" style={card}>
    <h2 style={{margin:0}}>Preventive maintenance</h2>
    <p>Set a recurring asset inspection and record the actual check. Dates are UTC. Nothing is dispatched automatically.</p>
    <button type="button" style={buttonStyles.secondary} disabled={busy||Boolean(retry)} onClick={refresh}>Refresh inspection queue</button>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>
      {retry.kind==='create'?'Retry the same schedule':'Retry the same completion'}
    </button>}
    {queue&&exceptionsEnabled&&<PropertyPreventiveExceptionQueue tenantId={tenantId}/>}
    {queue&&<form ref={form} style={card} onSubmit={create}>
      <h3>Create an asset inspection schedule</h3>
      <label style={field}>Property unit<select name="unit" defaultValue="" required disabled={busy||Boolean(retry)}>
        <option value="" disabled>Select a unit</option>
        {queue.units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select></label>
      <label style={field}>Asset name<input name="asset" minLength={2} maxLength={100} required disabled={busy||Boolean(retry)}/></label>
      <label style={field}>What to inspect<textarea name="scope" rows={3} minLength={8} maxLength={1000} required disabled={busy||Boolean(retry)}/></label>
      <label style={field}>Repeat every (days)<input type="number" name="interval" min={1} max={366} step={1} required disabled={busy||Boolean(retry)}/></label>
      <label style={field}>First due date<input type="date" name="firstDue" min="2000-01-01" max="2099-12-31" required disabled={busy||Boolean(retry)}/></label>
      <button style={buttonStyles.primary} disabled={busy||Boolean(retry)||queue.units.length===0}>Create schedule</button>
    </form>}
    {queue?.workOrderPilotAvailable===true&&<PropertyPreventiveBoundPlan tenantId={tenantId} units={queue.units} disabled={busy||Boolean(retry)} onChanged={refresh}/>}
    {queue&&<PropertyPreventiveScheduleCohort tenantId={tenantId} units={queue.units} disabled={busy||Boolean(retry)} onChanged={refresh}/>}
    {queue?.plans.length===0&&<p>No recurring inspections yet.</p>}
    {queue?.workOrderPilotAvailable===true&&<PropertyPreventiveFieldCohort tenantId={tenantId} plans={queue.plans} units={queue.units} disabled={busy||Boolean(retry)} onChanged={refresh}/>}
    {queue?.workOrderPilotAvailable===true&&<PropertyPreventiveAcceptedBatch tenantId={tenantId} disabled={busy||Boolean(retry)} onChanged={refresh} plans={queue.plans.filter(plan=>plan.timing==='overdue'||plan.timing==='due')}/>}
    {queue?.workOrderPilotAvailable===true&&<PropertyPreventiveBatchDesk units={queue.units} tenantId={tenantId} disabled={busy||Boolean(retry)} onOpenOrder={onOpenOrder}
      plans={queue.plans.filter(plan=>plan.timing==='overdue'||plan.timing==='due')}/>}
    {queue&&(queue.plans.length>0||inspectionUnit||dueOnly||assetSearch)&&<section aria-label="Inspection schedule filters" style={card}>
      <label style={field}>Find an inspection asset<input type="search" value={assetSearch} maxLength={100}
        style={{width:'100%',minWidth:0,minHeight:44}} disabled={busy||Boolean(retry)}
        onChange={event=>setAssetSearch(event.target.value)}/></label>
      <label style={field}>Filter inspection schedules by unit<select value={inspectionUnit} style={{width:'100%',minWidth:0}}
        disabled={busy||Boolean(retry)} onChange={event=>setInspectionUnit(event.target.value)}>
        <option value="">All scheduled units</option>
        {filterMissing&&<option value={inspectionUnit} disabled>Previously selected unit</option>}
        {queue.units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select></label>
      <button type="button" style={buttonStyles.secondary} aria-pressed={dueOnly} disabled={busy||Boolean(retry)}
        onClick={()=>setDueOnly(value=>!value)}>Due or overdue only</button>
      {(inspectionUnit||dueOnly||assetSearch)&&<button type="button" style={buttonStyles.secondary} disabled={busy||Boolean(retry)}
        onClick={()=>{setInspectionUnit('');setDueOnly(false);setAssetSearch('');}}>Clear schedule filters</button>}
      <button type="button" style={buttonStyles.secondary} disabled={busy||Boolean(retry)||!route?.length}
        onClick={downloadRoute}>Download due inspection route ({route?.length??0})</button>
      <small>Includes due and overdue checks matching the current unit and asset search only. Review the refreshed queue before any changed route is printed.</small>
      {filterMissing?<p role="status">The selected unit is no longer in this queue.</p>:
        shownPlans.length===0&&queue.plans.length>0?<p role="status">No schedules match these filters.</p>:null}
    </section>}
    {shownPlans.map(plan=><article key={plan.id} aria-label={plan.assetLabel} style={card}>
      <h3 style={{margin:0,overflowWrap:'anywhere'}}>{plan.assetLabel}</h3>
      <p style={{margin:0,...wrap}}>{plan.unitId&&unitNames.get(plan.unitId)||'Unit unavailable in this queue'}</p>
      <p style={wrap}>{plan.checkScope}</p>
      <p><strong>{plan.retired?'Historical retired schedule':plan.superseded?'Historical superseded schedule':timingLabels[plan.timing??'blocked']}</strong> · Next due <time dateTime={plan.nextDue}>{plan.nextDue}</time> · Every {plan.intervalDays} days</p>
      <button type="button" style={buttonStyles.secondary} disabled={busy||Boolean(retry)} onClick={()=>showHistory(plan.id)}>View completed inspections</button>
      {history?.planId===plan.id&&<section aria-label="Completed inspection archive">
        {!history.checks.length?<p>No completed inspections.</p>:<ul>{history.checks.map(check=><li key={check.dueOn} style={wrap}>
          <time dateTime={check.dueOn}>{check.dueOn}</time>: {check.observation}
          {queue?.workOrderPilotAvailable===true&&plan.timing!=='blocked'&&plan.unitId&&<div>
            <button type="button" style={buttonStyles.secondary} aria-expanded={correction===check.dueOn}
              onClick={()=>setCorrection(value=>value===check.dueOn?null:check.dueOn)}>Review corrective work for {check.dueOn}</button>
            {correction===check.dueOn&&<PropertyPreventiveCompletedCorrection key={plan.id+':'+check.dueOn+':'+check.completedAt}
              tenantId={tenantId} planId={plan.id} unitId={plan.unitId} dueOn={check.dueOn}
              completedAt={check.completedAt} observation={check.observation} onOpenOrder={onOpenOrder}/>}
          </div>}
        </li>)}</ul>}
      </section>}
      {queue?.workOrderPilotAvailable===true&&<div>
        <button type="button" style={buttonStyles.secondary} aria-expanded={orderPlan===plan.id}
          onClick={()=>setOrderPlan(orderPlan===plan.id?null:plan.id)}>Review internal work order</button>
        {orderPlan===plan.id&&<PropertyPreventiveWorkOrderDesk key={plan.id+':'+plan.nextDue} tenantId={tenantId} planId={plan.id} dueOn={plan.nextDue} unitId={plan.unitId} onOpenOrder={onOpenOrder} onInspectionRecorded={linkedInspectionRecorded} onPlanReplaced={refresh}/>}
      </div>}
      {exceptionsEnabled&&plan.timing!=='blocked'&&<div>
        <button type="button" style={buttonStyles.secondary} aria-expanded={exceptionPlan===plan.id}
          onClick={()=>setExceptionPlan(id=>id===plan.id?null:plan.id)}>Review missed inspections</button>
        {exceptionPlan===plan.id&&<PropertyPreventiveExceptions tenantId={tenantId} planId={plan.id}/>}
      </div>}
      {(plan.timing==='overdue'||plan.timing==='due')&&<form key={plan.nextDue} style={field} onSubmit={event=>complete(event,plan)}>
        <label style={field}>Inspection observation<textarea name="observation" minLength={8} maxLength={1500} rows={3}
          required disabled={busy||Boolean(retry)}/></label>
        <small>Record only an inspection that was performed. This completion cannot be edited.</small>
        <button style={buttonStyles.primary} disabled={busy||Boolean(retry)}>Record inspection for {plan.nextDue}</button>
      </form>}
    </article>)}
  </section>;
}
