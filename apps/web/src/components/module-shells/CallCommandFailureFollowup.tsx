'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
const root='/api/modules/callcommand-ai/product/failure-followup/';
const button={minHeight:44,border:'1px solid #39716d',background:'#102630',color:semantic.text,padding:10,borderRadius:8,cursor:'pointer'};
const labels={'ai-failure':'Recorded AI connection failure','transfer-failure':'Recorded human transfer failure','carrier-failure':'Recorded unsuccessful carrier outcome','local-admission-refused':'Recorded local assistant capacity refusal','local-configuration-blocked':'Recorded local configuration or security policy refusal'} as const;
type FailureKind=keyof typeof labels;
const outcomes={'configuration-reviewed':'Saved configuration reviewed; no connection repair verified',
 'provider-review-needed':'Provider review still needed','operator-review-needed':'Further operator review still needed'} as const;
type Outcome=keyof typeof outcomes;
const reopenReasons={'additional-evidence':'Additional evidence received','review-incomplete':'Investigation needs more work','provider-response-received':'Provider response received'} as const;
type PreviousReview={priorOutcome:'provider-review-needed'|'operator-review-needed';priorTaskVersion:string;reopenedAt:string;reason:keyof typeof reopenReasons};
type Evidence={callId:string;sourceVersion:string;failureKind:FailureKind|null;task:{id:string;status:string;title:string;assignedToMe:boolean;updatedAt:string;priority?:CallerPriority;dueAt?:string|null;outcome?:Outcome|null;previousReviews?:PreviousReview[];canReopen?:boolean}|null};
const takeoverReasons={'operator-unavailable':'Prior operator unavailable','manager-escalation':'Manager escalation','responsibility-changed':'Responsibility changed'} as const;
export default function CallCommandFailureFollowup({callId,disabled,hrefFor,onRecorded,canAdmin=false}:{callId:string;disabled:boolean;hrefFor:(path:string)=>string;onRecorded?:()=>void;canAdmin?:boolean}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null);
 const [outcome,setOutcome]=useState<Outcome|''>(''),[reason,setReason]=useState<keyof typeof takeoverReasons|''>(''),[reopenReason,setReopenReason]=useState<keyof typeof reopenReasons|''>('');
 const [evidence,setEvidence]=useState<Evidence|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setEvidence(null);setConfirmed(false);setOutcome('');setReason('');setReopenReason('');setPending(false);setBusy(false);setMessage('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenant,callId]);
 async function act(mode:'load'|'create'|'start'|'complete'|'take-over'|'reopen'){
  const task=evidence?.task,progress=mode==='start'||mode==='complete';
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||
    mode==='reopen'&&(!evidence||!task?.canReopen||!task.assignedToMe||task.status!=='completed'||!reopenReason||!confirmed||pending)||
    mode==='take-over'&&(!canAdmin||!task||task.assignedToMe||!['open','in_progress'].includes(task.status)||!reason||!confirmed||pending)||
    mode==='create'&&(!confirmed||!evidence?.failureKind||task||pending)||
    progress&&(!task?.assignedToMe||pending||task.status!==(mode==='start'?'open':'in_progress')||mode==='complete'&&(!outcome||!confirmed)))return;
  const c=new AbortController();controller.current=c;setBusy(true);setMessage('');setConfirmed(false);
  if(mode!=='load')setPending(true);
  try{
   const body=mode==='create'?{sourceVersion:evidence!.sourceVersion,failureKind:evidence!.failureKind,confirmed:true}:
     mode==='reopen'?{taskId:task!.id,expectedUpdatedAt:task!.updatedAt,expectedSourceVersion:evidence!.sourceVersion,priorOutcome:task!.outcome,reason:reopenReason,confirmed:true}:
     mode==='take-over'?{taskId:task!.id,expectedUpdatedAt:task!.updatedAt,expectedSourceVersion:evidence!.sourceVersion,expectedStatus:task!.status,reason,confirmed:true}:
     progress?{action:mode,taskId:task!.id,expectedUpdatedAt:task!.updatedAt,confirmed:true,...(mode==='complete'?{outcome}:{})}:undefined;
   const response=await fetch(root+encodeURIComponent(callId)+(progress?'/progress':mode==='take-over'?'/take-over':mode==='reopen'?'/reopen':''),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    signal:c.signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const result=await response.json() as Evidence&{error?:string};
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error(result.error??'Unable to verify the original follow-up.');
   if(result.callId!==callId||!Number.isFinite(Date.parse(result.sourceVersion))||result.failureKind!==null&&!Object.hasOwn(labels,result.failureKind)||
     result.task&&(!/^[0-9a-f-]{36}$/i.test(result.task.id)||!['open','in_progress','completed','canceled'].includes(result.task.status)||!validSchedule(result.task)||result.task.previousReviews!==undefined&&(!Array.isArray(result.task.previousReviews)||result.task.previousReviews.length>12||result.task.previousReviews.some(x=>!x||!['provider-review-needed','operator-review-needed'].includes(x.priorOutcome)||!Object.hasOwn(reopenReasons,x.reason)||!Number.isFinite(Date.parse(x.reopenedAt))||!Number.isFinite(Date.parse(x.priorTaskVersion)))))||
     mode==='create'&&!result.task||mode==='reopen'&&(result.task?.id!==task!.id||result.task?.assignedToMe!==true||result.task?.status!=='in_progress'||result.task?.outcome!==null||result.task?.previousReviews?.length!==(task!.previousReviews?.length??0)+1||result.task?.previousReviews?.at(-1)?.priorOutcome!==task!.outcome||result.task?.previousReviews?.at(-1)?.reason!==reopenReason)||mode==='take-over'&&(result.task?.id!==task!.id||result.task?.assignedToMe!==true||result.task?.status!==task!.status)||progress&&(result.task?.id!==task!.id||result.task?.status!==(mode==='start'?'in_progress':'completed')||
       mode==='complete'&&result.task?.outcome!==outcome))throw Error('The exact original follow-up could not be confirmed.');
   setEvidence(result);setPending(false);setOutcome('');setReason('');setReopenReason('');if(result.task)onRecorded?.();
   if(mode==='create')setMessage('Internal task recorded. No call, text, external ticket or repair was started.');
   if(mode==='take-over')setMessage('Existing investigation assigned to you. Previous task history and current status preserved. No provider action.');
   if(mode==='reopen')setMessage('Resumed the original investigation. Prior review retained; no provider request or verified repair.');
   if(mode==='start')setMessage('Investigation is in progress.');
   if(mode==='complete')setMessage('Investigation outcome recorded. Connection recovery is not confirmed.');
  }catch(e){if(!c.signal.aborted){setMessage(mode!=='load'?'The result is unconfirmed. Check the original follow-up before taking any further action.':e instanceof Error?e.message:'Could not load follow-up.');setEvidence(null);}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <details style={{...cardStyle,padding:10,minWidth:0,overflowWrap:'anywhere'}}>
  <summary>Record internal troubleshooting follow-up</summary>
  <section aria-label="Recorded call troubleshooting follow-up" style={{display:'grid',gap:8}}>
   <p>Use a persisted unsuccessful inbound call to assign yourself a CallCommand follow-up task. A completed transcript or AI analysis is not required. No external ticket, callback or provider request is created.</p>
   <button type="button" style={button} disabled={disabled||busy} onClick={()=>void act('load')}>Check recorded failure and original task</button>
   {evidence&&<><p>{evidence.failureKind?labels[evidence.failureKind]:'No qualifying failure in the current saved call.'}</p>
    {evidence.failureKind==='local-admission-refused'&&<p>CallCommand recorded a local assistant admission refusal. This does not imply a carrier failure, a provider outage, or an actual connected AI conversation. Review current capacity in the original number's setup.</p>}
    {evidence.failureKind==='local-configuration-blocked'&&<p>CallCommand refused this inbound call because a saved local policy could not safely be applied. Review the original business number's settings rather than disabling caller verification or recording consent.</p>}
    {evidence.task?<div><strong>{evidence.task.title}</strong><p>Task status: {evidence.task.status.replaceAll('_',' ')} - {evidence.task.assignedToMe?'Assigned to you':'Assigned to another operator or unassigned'}</p>
      <a href={hrefFor('/actions')}>Open CallCommand follow-up tasks</a><p>Task creation or closure is not proof that the underlying connection was fixed.</p>
      {evidence.task.outcome&&Object.hasOwn(outcomes,evidence.task.outcome)&&<p>Recorded review outcome: {outcomes[evidence.task.outcome]}</p>}
      {evidence.task.previousReviews?.length?<details><summary>Preserved earlier investigation reviews ({evidence.task.previousReviews.length})</summary><ul>{evidence.task.previousReviews.map(review=><li key={review.priorTaskVersion}>{outcomes[review.priorOutcome]} - resumed {new Date(review.reopenedAt).toLocaleString()} ({reopenReasons[review.reason]})</li>)}</ul></details>:null}
      {evidence.task.canReopen&&evidence.task.assignedToMe&&evidence.task.status==='completed'&&<section aria-label="Resume unresolved investigation" style={{display:'grid',gap:8}}>
       <label>Reason to resume<select style={{maxWidth:'100%',minHeight:44}} value={reopenReason} disabled={disabled||busy||pending} onChange={e=>{setReopenReason(e.target.value as keyof typeof reopenReasons|'');setConfirmed(false);}}><option value="">Choose reason</option>{Object.entries(reopenReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
       <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||pending||!reopenReason} onChange={e=>setConfirmed(e.target.checked)}/> Resume this exact existing investigation. Earlier review, assignment, priority and deadline stay in history.</label>
       <button type="button" style={button} disabled={disabled||busy||pending||!reopenReason||!confirmed} onClick={()=>void act('reopen')}>Resume unresolved investigation</button>
      </section>}
      {canAdmin&&!evidence.task.assignedToMe&&['open','in_progress'].includes(evidence.task.status)&&<section aria-label="Take over existing investigation" style={{display:'grid',gap:8}}>
       <label>Reason for takeover<select style={{maxWidth:'100%',minHeight:44}} value={reason} disabled={disabled||busy||pending} onChange={e=>{setReason(e.target.value as keyof typeof takeoverReasons|'');setConfirmed(false);}}><option value="">Choose reason</option>{Object.entries(takeoverReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
       <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||pending||!reason} onChange={e=>setConfirmed(e.target.checked)}/> I am taking responsibility for this exact existing unfinished task. Current progress and history remain unchanged.</label>
       <button type="button" style={button} disabled={disabled||busy||pending||!reason||!confirmed} onClick={()=>void act('take-over')}>Take over this investigation</button>
      </section>}
      <p>Investigation priority: {evidence.task.priority??'not recorded'}{evidence.task.dueAt?' - internal deadline '+new Date(evidence.task.dueAt).toLocaleString(): ' - No internal deadline set'}</p>
      {(canAdmin||evidence.task.assignedToMe)&&['open','in_progress'].includes(evidence.task.status)&&<CallerSchedule key={'investigation-schedule:'+evidence.task.id+':'+evidence.task.updatedAt} callId={callId} task={evidence.task} investigation disabled={disabled||busy||pending} onSaved={()=>{void act('load');onRecorded?.();}}/>}
      {canAdmin&&['open','in_progress'].includes(evidence.task.status)&&<CallerDispatch key={'investigation:'+evidence.task.id+':'+evidence.task.updatedAt} callId={callId} task={{id:evidence.task.id,updatedAt:evidence.task.updatedAt,status:evidence.task.status,unassigned:false}} investigation disabled={disabled||busy||pending} onSaved={()=>{void act('load');onRecorded?.();}}/>}
      {evidence.task.assignedToMe&&evidence.task.status==='open'&&<button type="button" style={button} disabled={disabled||busy||pending}
        onClick={()=>void act('start')}>Start internal investigation</button>}
      {evidence.task.assignedToMe&&evidence.task.status==='in_progress'&&<section aria-label="Record investigation outcome" style={{display:'grid',gap:8}}>
        <label>Observed review outcome<select value={outcome} style={{maxWidth:'100%',minHeight:44}} disabled={disabled||busy||pending}
          onChange={e=>{setOutcome(e.target.value as Outcome|'');setConfirmed(false);}}><option value="">Choose current review outcome</option>
          {Object.entries(outcomes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||pending||!outcome} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact internal task; this does not confirm restored service or notify anyone.</label>
        <button type="button" style={button} disabled={disabled||busy||pending||!outcome||!confirmed} onClick={()=>void act('complete')}>Record investigation outcome</button>
      </section>}
      </div>:
      evidence.failureKind&&<><label><input type="checkbox" checked={confirmed} disabled={disabled||busy||pending} onChange={e=>setConfirmed(e.target.checked)}/> Assign myself an internal investigation task for this exact saved call.</label>
      <button type="button" style={button} disabled={disabled||busy||pending||!confirmed} onClick={()=>void act('create')}>Create internal investigation task</button></>}
   </>}
   {message&&<p role="status">{message}</p>}
  </section>
 </details>;
}

type WorkdayItem={taskId:string;callId:string;status:'open'|'in_progress';assignedToMe:boolean;unassigned?:boolean;updatedAt:string;createdAt:string;priority?:CallerPriority;dueAt?:string|null;lineName:string;failureKind:FailureKind|null};
export function CallCommandInvestigationWorkday({disabled,canAdmin,hrefFor,onRecorded}:{disabled:boolean;canAdmin:boolean;hrefFor:(path:string)=>string;onRecorded?:()=>void}){
 const tenant=getActiveTenantId()??'',active=useRef<AbortController|null>(null),[list,setList]=useState<WorkdayItem[]|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[note,setNote]=useState(''),[truncated,setTruncated]=useState(false);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setList(null);setSelected('');setBusy(false);setNote('');};clear();window.addEventListener('storage',clear);window.addEventListener('offline',clear);return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);};},[tenant]);
 async function load(){if(active.current||disabled||getActiveTenantId()!==tenant)return;const c=new AbortController();active.current=c;setBusy(true);setNote('');
   try{const r=await fetch(root+'workday',{credentials:'same-origin',redirect:'error',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenant}});const v=await r.json();
    if(c.signal.aborted||getActiveTenantId()!==tenant)return;
    if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||typeof v.truncated!=='boolean'||!Array.isArray(v.work)||v.work.length>100||v.work.some((x:WorkdayItem)=>!x||!(/^[0-9a-f-]{36}$/i.test(x.taskId))||!(/^[0-9a-f-]{36}$/i.test(x.callId))||!['open','in_progress'].includes(x.status)||typeof x.assignedToMe!=='boolean'||typeof x.lineName!=='string'||!Number.isFinite(Date.parse(x.createdAt))||!validSchedule(x)||x.failureKind!==null&&!Object.hasOwn(labels,x.failureKind)))throw Error('Could not verify current investigation work.');
    if(new Set(v.work.map((x:WorkdayItem)=>x.callId)).size!==v.work.length)throw Error('Ambiguous investigation work requires review.');
    setList(v.work);setTruncated(v.truncated);setSelected(previous=>v.work.some((x:WorkdayItem)=>x.callId===previous)?previous:'');
   }catch(e){if(!c.signal.aborted){setList(null);setSelected('');setNote(e instanceof Error?e.message:'Current investigations unavailable.');}}
   finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Current inbound investigations" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{margin:0}}>Inbound troubleshooting workday</h3><p style={{margin:0}}>Open and continue actual unfinished investigations, including calls whose AI analysis never completed. Your tasks appear first, with overdue and higher priority work ahead of other items. No calls, messages or repairs occur from this desk.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void load()}>Load current inbound investigations</button>
  {list&&<><p>{list.filter(x=>x.assignedToMe).length} assigned to you / {list.length} displayed. {truncated?'More exist; complete or review these before refreshing.':''}</p>
   {list.map(item=><article key={item.taskId} style={{padding:8,borderTop:'1px solid currentColor'}}><strong>{item.lineName} - {item.assignedToMe?'Your task':'Other operator'}</strong><p>{item.failureKind?labels[item.failureKind]:'Recorded investigation'} - {item.status.replaceAll('_',' ')} - {new Date(item.createdAt).toLocaleString()}</p>
    <p>{item.priority?'Priority: '+item.priority:'Priority not recorded'}{item.dueAt?' - Due '+new Date(item.dueAt).toLocaleString():' - No internal deadline'}{item.dueAt&&Date.parse(item.dueAt)<=Date.now()&&' - Overdue'}</p>
    <button type="button" style={button} disabled={busy||disabled} onClick={()=>setSelected(item.callId)} aria-pressed={selected===item.callId}>Work on this investigation</button> <a href={hrefFor('/calls/'+encodeURIComponent(item.callId))}>Original call history</a>
   </article>)}
   {selected&&<CallCommandFailureFollowup key={tenant+':'+selected} callId={selected} disabled={disabled} canAdmin={canAdmin} hrefFor={hrefFor} onRecorded={()=>{void load();onRecorded?.();}}/>}
  </>}{note&&<p role="status">{note}</p>}
 </section>;
}


type CallerDestination='techdeck'|'tradeflowkit'|'pulsedesk';
const destinationLabels:Record<CallerDestination,string>={techdeck:'TechDeck support ticket',tradeflowkit:'TradeFlowKit prospect lead',pulsedesk:'PulseDesk operations request'};
type CallerMatchedIdentity={name:string;company:string;email:string;digest:string};
type CallerRoute={destination:CallerDestination;digest:string;matchedIdentity?:CallerMatchedIdentity|null};
const validMatchedIdentity=(v:CallerMatchedIdentity|null|undefined)=>v==null||typeof v.name==='string'&&v.name.trim().length>0&&typeof v.company==='string'&&v.company.trim().length>0&&typeof v.email==='string'&&v.email.includes('@')&&/^[a-f0-9]{64}$/.test(v.digest);
type NativeReceipt={destination:CallerDestination;path:string|null;currentStatus:string|null;recordVersion:number|null;terminal:boolean;reviewed:boolean;reviewDigest:string|null;lastReview:{status:string;recordVersion:number;reviewedAt:string}|null};
type CallerPriority='low'|'medium'|'high'|'urgent';
const callerPriorities:CallerPriority[]=['low','medium','high','urgent'];
const validSchedule=(x:{priority?:CallerPriority;dueAt?:string|null})=>(x.priority===undefined||callerPriorities.includes(x.priority))&&(x.dueAt==null||Number.isFinite(Date.parse(x.dueAt)));
const dueLabel=(v:string|null|undefined)=>v?(Date.parse(v)<=Date.now()?'Overdue: ':'Review by: ')+new Date(v).toLocaleString():'No review deadline';
type CallerReviewTask={id:string;status:string;assignedToMe:boolean;unassigned:boolean;updatedAt:string;priority?:CallerPriority;dueAt?:string|null;requestSource?:'capacity-busy'|'sip-failure'|'transfer-failure';outcome:'no-further-action'|'operator-reported-handled'|'native-request-created'|null;nativeReceipt?:NativeReceipt|null};
function isNativeReceipt(x:NativeReceipt):boolean {
 return !!x&&Object.hasOwn(destinationLabels,x.destination)&&(x.path===null||new RegExp('^/modules/'+x.destination+'/'+(x.destination==='tradeflowkit'?'leads':'tickets')+'/[a-f0-9-]{36}$','i').test(x.path))&&
  (x.currentStatus===null||typeof x.currentStatus==='string')&&(x.recordVersion===null||Number.isSafeInteger(x.recordVersion)&&x.recordVersion>0)&&
  typeof x.terminal==='boolean'&&typeof x.reviewed==='boolean'&&(x.reviewDigest===null||/^[a-f0-9]{64}$/.test(x.reviewDigest))&&
  (x.lastReview===null||!!x.lastReview&&typeof x.lastReview.status==='string'&&Number.isInteger(x.lastReview.recordVersion)&&Number.isFinite(Date.parse(x.lastReview.reviewedAt)));
}
const labelStatus=(status:string|null)=>status?status.replaceAll('_',' '):'Unavailable';
type ManualIntakeDestination='techdeck'|'tradeflowkit'|'pulsedesk';
type ManualIntakeReceipt={destination:ManualIntakeDestination;recordId:string|null;path:string|null;currentStatus:string|null;runId:string;externalDelivery:false;operatorReviewedOnly:true;matchedIdentityIncluded?:boolean;internalTaskIds?:string[]};
type ManualIntakeView={callId:string;sourceVersion:string;eligible:boolean;destination:ManualIntakeDestination|null;routeDigest:string|null;receipt:ManualIntakeReceipt|null;noAction?:{receiptId:string;reason:string;reviewedAt:string;noNativeWork:true}|null;matchedIdentity?:{name:string;email:string;company:string;digest:string}|null;manualDestination?:boolean;manualSelectionAvailable?:boolean;noActionDigest?:string|null;choices?:ManualIntakeDestination[];internalTasks?:{id:string;status:string;updatedAt:string}[];reason:string|null};
const manualNoActionLabels:Record<string,string>={'information-only':'Information only','no-business-followup-needed':'No business follow-up needed','unrelated-to-business':'Unrelated to the business'};
const manualIntakeLabels:Record<ManualIntakeDestination,string>={techdeck:'TechDeck support ticket',tradeflowkit:'TradeFlowKit sales follow-up',pulsedesk:'PulseDesk operations request'};
export function CallCommandManualNativeIntake({callId,disabled,onRecorded}:{callId:string;disabled:boolean;onRecorded?:()=>void}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null),[view,setView]=useState<ManualIntakeView|null>(null),[note,setNote]=useState(''),[summary,setSummary]=useState(''),[priority,setPriority]=useState<CallerPriority>('medium'),[confirmed,setConfirmed]=useState(false),[operations,setOperations]=useState(false),[busy,setBusy]=useState(false),[noActionReason,setNoActionReason]=useState(''),[noActionConfirmed,setNoActionConfirmed]=useState(false),[includeIdentity,setIncludeIdentity]=useState(false),[picked,setPicked]=useState<ManualIntakeDestination|''>('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setView(null);setNote('');setSummary('');setConfirmed(false);setOperations(false);setNoActionReason('');setNoActionConfirmed(false);setIncludeIdentity(false);setPicked('');setBusy(false);};const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
 return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant,callId]);
 const ready=!!view?.eligible&&!!view.destination&&(!view.manualDestination||picked===view.destination)&&confirmed&&summary.trim().length>=3&&summary.trim().length<=500&&(view.destination!=='pulsedesk'||operations)&&(!includeIdentity||!!view.matchedIdentity);
 const manualNoWorkScope=view?.manualDestination===true&&view.manualSelectionAvailable===true&&!!view.noActionDigest&&/^[a-f0-9]{64}$/.test(view.noActionDigest)&&!view.receipt&&!view.noAction;
 const canReviewNoWork=manualNoWorkScope||!!view?.eligible&&!!view.destination&&(!view.manualDestination||picked===view.destination);
 const noActionReady=canReviewNoWork&&noActionConfirmed&&Object.hasOwn(manualNoActionLabels,noActionReason);
 async function act(save=false,decline=false,choice?:ManualIntakeDestination){
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&!(decline?noActionReady:ready))return;
  const c=new AbortController();controller.current=c;setBusy(true);setNote('');setConfirmed(false);setNoActionConfirmed(false);
  try{
   const r=await fetch(root+encodeURIComponent(callId)+'/manual-native-intake'+(decline?'/no-action':'')+(!save&&choice?'?destination='+encodeURIComponent(choice):''),{method:save?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({sourceVersion:view!.sourceVersion,destination:decline&&manualNoWorkScope?null:view!.destination,routeDigest:decline&&manualNoWorkScope?view!.noActionDigest:view!.routeDigest,confirmed:true,...(view!.manualDestination?{manualDestination:true}:{}),...(decline?{reason:noActionReason}:{note:summary.trim(),priority,operationsOnlyApproved:operations,...(includeIdentity&&view?.matchedIdentity?{matchedIdentityDigest:view.matchedIdentity.digest}:{})})})}:{})}),v=await r.json() as ManualIntakeView;
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error((v as {error?:string}).error??'Exact native intake review unavailable.');
   const receipt=v.receipt,dest=v.destination,known=dest===null||Object.hasOwn(manualIntakeLabels,dest),path=receipt&&receipt.recordId?'/modules/'+receipt.destination+'/'+(receipt.destination==='tradeflowkit'?'leads':'tickets')+'/'+receipt.recordId:null;
   if(v.callId!==callId||!Number.isFinite(Date.parse(v.sourceVersion))||typeof v.eligible!=='boolean'||!known||
     v.choices&&(!Array.isArray(v.choices)||v.choices.some(d=>!Object.hasOwn(manualIntakeLabels,d)))||v.internalTasks&&(!Array.isArray(v.internalTasks)||v.internalTasks.some(t=>!/^[a-f0-9-]{36}$/i.test(t.id)||typeof t.status!=='string'||!Number.isFinite(Date.parse(t.updatedAt))))||
     v.eligible&&(!dest||!v.routeDigest||!/^[a-f0-9]{64}$/.test(v.routeDigest)||!!receipt||!!v.noAction)||
     v.manualSelectionAvailable===true&&(v.manualDestination!==true||!v.choices?.length||!v.noActionDigest||!/^[a-f0-9]{64}$/.test(v.noActionDigest)||!!receipt||!!v.noAction)||
     receipt&&(receipt.destination!==dest||receipt.externalDelivery!==false||receipt.operatorReviewedOnly!==true||!/^[a-f0-9-]{36}$/i.test(receipt.runId)||receipt.recordId!==null&&!/^[a-f0-9-]{36}$/i.test(receipt.recordId)||receipt.path!==path)||
     v.matchedIdentity&&(!v.eligible||dest==='pulsedesk'||typeof v.matchedIdentity.name!=='string'||typeof v.matchedIdentity.email!=='string'||typeof v.matchedIdentity.company!=='string'||!/^[a-f0-9]{64}$/.test(v.matchedIdentity.digest))||
     v.noAction&&(!/^[a-f0-9-]{36}$/i.test(v.noAction.receiptId)||!Object.hasOwn(manualNoActionLabels,v.noAction.reason)||!Number.isFinite(Date.parse(v.noAction.reviewedAt))||v.noAction.noNativeWork!==true||!!receipt)||
     save&&(decline?!v.noAction||v.noAction.reason!==noActionReason:!receipt||receipt.destination!==view?.destination||Boolean(receipt.matchedIdentityIncluded)!==includeIdentity))throw Error('Exact saved native intake unconfirmed. Reload the original call before another request.');
   setView(v);setPicked(v.destination??'');setOperations(false);setIncludeIdentity(false);if(receipt){setSummary('');setNote('Original operator-reviewed native record saved. No caller contact or AI analysis was established.');if(save)onRecorded?.();}if(v.noAction){setSummary('');setNoActionReason('');setNote('Recorded the operator review without creating new work. No AI analysis or caller contact is asserted.');if(save)onRecorded?.();}
  }catch(e){if(!c.signal.aborted){setView(null);setIncludeIdentity(false);setNote(e instanceof Error?e.message:'Review unconfirmed. Load the original intake receipt before another request.');}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <div style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:10}}>
  <strong>Use an operator-reviewed call if AI analysis is absent</strong><p style={{margin:0}}>If the signed carrier call ended without analysis, write a redacted review for one accessible native app. An existing internal task may be used as context; existing native and explicit caller-requested work must be reviewed separately. No automatic analysis or caller contact is asserted. A current code match may be included only by separate review.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void act()}>Review this call for manual native handoff</button>
  {view?.receipt&&<p>{manualIntakeLabels[view.receipt.destination]} · {view.receipt.currentStatus??'Original destination unavailable'} {view.receipt.matchedIdentityIncluded?' · Current code-match association included at review':''} {view.receipt.path&&<a href={view.receipt.path}>Open original reviewed native work</a>}</p>}
  {view?.manualDestination&&!view.receipt&&!view.noAction&&!!view.choices?.length&&<div style={{display:'grid',gap:6}}><label>Destination for this call<select style={{minHeight:44,width:'100%'}} value={picked} disabled={disabled||busy} onChange={e=>{setPicked(e.target.value as ManualIntakeDestination|'');setConfirmed(false);}}><option value="">Choose native app</option>{view.choices.map(d=><option key={d} value={d}>{manualIntakeLabels[d]}</option>)}</select></label><button type="button" style={button} disabled={disabled||busy||!picked} onClick={()=>{if(picked)void act(false,false,picked);}}>Review selected destination</button><small>This does not change the saved routing preference or send an external message.</small></div>}
  {!!view?.internalTasks?.length&&!view.receipt&&!view.noAction&&<p>Existing internal workflow task{view.internalTasks.length===1?'':'s'}: {view.internalTasks.map(t=>labelStatus(t.status)).join(', ')}. The reviewed native handoff will link these original tasks without closing or recreating them.</p>}
  {view?.eligible&&view.destination&&(!view.manualDestination||picked===view.destination)&&<><strong>{view.manualDestination?'Reviewed destination':'Saved destination'}: {manualIntakeLabels[view.destination]}</strong><label>Redacted operator review<textarea style={{width:'100%',boxSizing:'border-box',minHeight:88}} maxLength={500} value={summary} disabled={busy||disabled} onChange={e=>{setSummary(e.target.value);setConfirmed(false);}}/></label>
   <label>Internal priority<select style={{minHeight:44,width:'100%'}} value={priority} disabled={busy||disabled} onChange={e=>{setPriority(e.target.value as CallerPriority);setConfirmed(false);}}>{['low','medium','high','urgent'].map(p=><option key={p} value={p}>{p}</option>)}</select></label>
   {view.destination==='pulsedesk'&&<label><input type="checkbox" checked={operations} disabled={busy||disabled} onChange={e=>{setOperations(e.target.checked);setConfirmed(false);}}/> Operations-only request. No clinical or patient information.</label>}
   {view.matchedIdentity&&<fieldset style={{display:'grid',gap:5,minWidth:0}}><legend>Optional current Security Confirmation match</legend><span>{view.matchedIdentity.name} · {view.matchedIdentity.company}</span><span>{view.matchedIdentity.email}</span><small>Matched code for internal support routing only; not account authentication. No PIN or caller contact is shared.</small><label><input type="checkbox" checked={includeIdentity} disabled={busy||disabled} onChange={e=>{setIncludeIdentity(e.target.checked);setConfirmed(false);}}/> Include this exact current associated name, company and email in the selected native record.</label></fieldset>}
   <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> This is my reviewed, redacted operator note, not a claimed AI summary or an independent identity assertion. No credentials, patient or private account data.</label>
   <button type="button" style={button} disabled={busy||disabled||!ready} onClick={()=>void act(true)}>Create reviewed native follow-up</button></>}
   {canReviewNoWork&&<details><summary>No new native work is needed</summary><p>This exact completed call can leave the missing-analysis queue only after you actually review it. Any future real analysis is reviewed independently. {manualNoWorkScope?'You do not need to choose a destination for a no-work decision.':''}</p>
    <label>Reason<select style={{width:'100%',minHeight:44}} value={noActionReason} disabled={disabled||busy} onChange={e=>{setNoActionReason(e.target.value);setNoActionConfirmed(false);}}><option value="">Choose reason</option>{Object.entries(manualNoActionLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label><input type="checkbox" checked={noActionConfirmed} disabled={disabled||busy} onChange={e=>setNoActionConfirmed(e.target.checked)}/> I reviewed this exact call and confirm no new native work is required for this review.</label>
    <button type="button" style={button} disabled={disabled||busy||!noActionReady} onClick={()=>void act(true,true)}>Record reviewed no-work decision</button></details>}
  {view?.noAction&&<p>Reviewed: {manualNoActionLabels[view.noAction.reason]} · {new Date(view.noAction.reviewedAt).toLocaleString()}. No native work created.</p>}
  {view?.reason&&!view.receipt&&!view.noAction&&<p>{view.reason}</p>}{note&&<p role="status">{note}</p>}
 </div>;
}
export function CallCommandCallerRequests({callId,disabled,onRecorded,focusTaskId,canAdmin=false}:{callId:string;disabled:boolean;onRecorded?:()=>void;focusTaskId?:string;canAdmin?:boolean}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null),initialReviewLoaded=useRef(false),[tasks,setTasks]=useState<CallerReviewTask[]|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),
  [review,setReview]=useState<CallerReviewTask|null>(null),[closeout,setCloseout]=useState<CallerReviewTask|null>(null),[outcome,setOutcome]=useState<CallerReviewTask['outcome']>(null),[confirmed,setConfirmed]=useState(false),[route,setRoute]=useState<CallerRoute|null>(null),[sourceVersion,setSourceVersion]=useState(''),[includeMatched,setIncludeMatched]=useState(false);
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setTasks(null);setReview(null);setCloseout(null);setOutcome(null);setConfirmed(false);setBusy(false);setNotice('');setRoute(null);setSourceVersion('');setIncludeMatched(false);};
  const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant,callId]);
 async function act(action?:'claim'|'release'|'complete'|'route-native'|'review-native',task?:CallerReviewTask){
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||action&&!task||action==='complete'&&(!confirmed||!outcome)||action==='route-native'&&(!confirmed||!route||!sourceVersion||includeMatched&&!route.matchedIdentity)||action==='review-native'&&(!confirmed||!task?.nativeReceipt?.reviewDigest))return;
  const c=new AbortController();controller.current=c;setBusy(true);setNotice('');
  try{const body=action&&task?{action,taskId:task.id,expectedUpdatedAt:task.updatedAt,confirmed:true,...(action==='complete'?{outcome}:action==='route-native'?{destination:route!.destination,routeDigest:route!.digest,expectedSourceVersion:sourceVersion,operationsOnlyApproved:route!.destination==='pulsedesk',...(includeMatched&&route!.matchedIdentity?{matchedIdentityDigest:route!.matchedIdentity.digest}:{})}:action==='review-native'?{reviewDigest:task.nativeReceipt!.reviewDigest}:{})}:undefined;
   const r=await fetch(root+encodeURIComponent(callId)+'/caller-requests',{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const v=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||v.callId!==callId||!Number.isFinite(Date.parse(v.sourceVersion))||v.nativeRoute!==null&&(!v.nativeRoute||!Object.hasOwn(destinationLabels,v.nativeRoute.destination)||!/^[a-f0-9]{64}$/.test(v.nativeRoute.digest)||!validMatchedIdentity(v.nativeRoute.matchedIdentity))||!Array.isArray(v.tasks)||v.tasks.length>10||v.tasks.some((x:CallerReviewTask)=>!x||!/^[a-f0-9-]{36}$/i.test(x.id)||!['open','in_progress','completed','canceled'].includes(x.status)||typeof x.assignedToMe!=='boolean'||typeof x.unassigned!=='boolean'||!Number.isFinite(Date.parse(x.updatedAt))||!validSchedule(x)||x.nativeReceipt!=null&&!isNativeReceipt(x.nativeReceipt)))throw Error('Exact caller request could not be verified.');
   const saved=task&&v.tasks.find((x:CallerReviewTask)=>x.id===task.id);
   if(action&&(!saved||action==='claim'&&(!saved.assignedToMe||saved.status!=='in_progress')||action==='release'&&(!saved.unassigned||saved.status!=='open')||action==='complete'&&(saved.status!=='completed'||saved.outcome!==outcome)||action==='route-native'&&(saved.status!=='completed'||saved.outcome!=='native-request-created'||saved.nativeReceipt?.destination!==route?.destination||!saved.nativeReceipt?.path)||action==='review-native'&&(!saved.nativeReceipt?.reviewed||saved.nativeReceipt.lastReview?.recordVersion!==task?.nativeReceipt?.recordVersion||saved.nativeReceipt.lastReview?.status!==task?.nativeReceipt?.currentStatus)))throw Error('Exact caller request result unconfirmed. Reload.');
   setTasks(v.tasks);setRoute(v.nativeRoute);setSourceVersion(v.sourceVersion);setIncludeMatched(false);setReview(null);setCloseout(null);setOutcome(null);setConfirmed(false);
   if(action){setNotice(action==='claim'?'Assigned to you for review.':action==='release'?'Returned to the internal queue.':action==='route-native'?'Original native request created and linked. No caller contact was sent.':action==='review-native'?'Reviewed exact destination disposition recorded. No caller contact or delivery was verified.':'Operator review outcome recorded. No contact or delivery receipt was generated.');onRecorded?.();}
  }catch(e){if(!c.signal.aborted){setTasks(null);setReview(null);setCloseout(null);setOutcome(null);setConfirmed(false);setRoute(null);setSourceVersion('');setIncludeMatched(false);setNotice(e instanceof Error?e.message:'Exact caller request unavailable. Reload before acting.');}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 // Selecting a workday request is already an explicit review action. Fetch
 // its fresh exact receipt once, never on passive call history navigation.
 useEffect(()=>{if(focusTaskId&&!disabled&&!initialReviewLoaded.current&&tenant&&getActiveTenantId()===tenant&&navigator.onLine&&document.visibilityState==='visible'){
  initialReviewLoaded.current=true;void act();
 }});
 return <details open={focusTaskId?true:undefined}><summary>Caller-requested human follow-up</summary><section aria-label="Caller-requested human follow-up" style={{...cardStyle,display:'grid',gap:8,minWidth:0}}>
  <p>Review only explicit recorded caller requests after an unsuccessful transfer, an unavailable automated assistant, or when all assistants were busy. This is separate from diagnosing the phone system. None of these actions places a call or sends a message.</p>
  <button style={button} type="button" disabled={disabled||busy} onClick={()=>void act()}>Load actual caller requests</button>
  {tasks?.length===0&&<p>No explicit caller follow-up request is recorded for this call.</p>}
  {focusTaskId&&tasks&&!tasks.some(task=>task.id===focusTaskId)&&<p role="status">The exact selected request is no longer available. Refresh the current caller workday.</p>}
  {(focusTaskId?tasks?.filter(task=>task.id===focusTaskId):tasks)?.map(task=><article key={task.id} style={{borderTop:'1px solid currentColor',paddingBlock:8}}><strong>{task.status==='open'?'Waiting for a reviewer':task.status==='in_progress'?'Review in progress':task.status==='completed'?'Review completed':task.status}</strong>
   <p>{task.unassigned?'Unassigned':task.assignedToMe?'Assigned to you':'Assigned to another operator'}{task.outcome==='operator-reported-handled'?' - operator reported handled; contact is not verified.':task.outcome==='no-further-action'?' - no further action recorded.':task.outcome==='native-request-created'?' - original native work created.':''}</p>
   {task.nativeReceipt&&<section aria-label="Original native work outcome" style={{padding:9,border:'1px solid currentColor',borderRadius:8,display:'grid',gap:6,minWidth:0}}>
    <strong>{destinationLabels[task.nativeReceipt.destination]}</strong>
    <p style={{margin:0}}>Current destination status: {labelStatus(task.nativeReceipt.currentStatus)}{task.nativeReceipt.recordVersion?' (record revision '+task.nativeReceipt.recordVersion+')':''}.</p>
    {task.nativeReceipt.path?<a href={task.nativeReceipt.path}>Open original {destinationLabels[task.nativeReceipt.destination]}</a>:<small>Original destination record is no longer available to this review.</small>}
    {task.nativeReceipt.lastReview&&<p style={{margin:0}}>Previous review: {labelStatus(task.nativeReceipt.lastReview.status)}, revision {task.nativeReceipt.lastReview.recordVersion}, {new Date(task.nativeReceipt.lastReview.reviewedAt).toLocaleString()}. {task.nativeReceipt.reviewed?'Matches current destination revision.':'Current destination revision no longer matches that review.'}</p>}
    {task.nativeReceipt.reviewDigest&&task.nativeReceipt.terminal&&task.status==='completed'&&<button style={button} type="button" disabled={disabled||busy} onClick={()=>{setCloseout(task);setReview(null);setOutcome(null);setConfirmed(false);}}>Review recorded native disposition</button>}
    {closeout?.id===task.id&&<section aria-label="Confirm exact native disposition"><p>Record review of {labelStatus(closeout.nativeReceipt?.currentStatus??null)} at destination revision {closeout.nativeReceipt?.recordVersion}. This does not change the destination, establish caller contact, or declare external delivery.</p>
     <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy||disabled}/> I reviewed the exact native record and its current recorded disposition.</label>
     <button style={button} type="button" disabled={disabled||busy||!confirmed} onClick={()=>void act('review-native',closeout)}>Record reviewed native disposition</button>
     <button style={button} type="button" disabled={busy} onClick={()=>{setCloseout(null);setConfirmed(false);}}>Cancel native disposition review</button></section>}
   </section>}
   {task.requestSource==='capacity-busy'&&<p><strong>Caller requested follow-up while all assistants were busy.</strong> No AI conversation or code match is confirmed.</p>}{task.requestSource==='sip-failure'&&<p><strong>Caller requested follow-up when the automated assistant could not connect.</strong> No AI conversation was confirmed.</p>}{task.priority&&<p><strong>{task.priority} priority</strong> / {dueLabel(task.dueAt)}</p>}
   {(canAdmin||task.assignedToMe)&&['open','in_progress'].includes(task.status)&&<CallerSchedule key={task.id+':schedule:'+task.updatedAt} callId={callId} task={task} disabled={disabled||busy} onSaved={()=>{void act();onRecorded?.();}}/>}
   {canAdmin&&['open','in_progress'].includes(task.status)&&<CallerDispatch key={task.id+':'+task.updatedAt} callId={callId} task={task} disabled={disabled||busy} onSaved={()=>{void act();onRecorded?.();}}/>}
   {task.status==='open'&&task.unassigned&&<button style={button} type="button" disabled={disabled||busy} onClick={()=>void act('claim',task)}>Take caller request for review</button>}
   {task.status==='in_progress'&&task.assignedToMe&&<><button style={button} type="button" disabled={disabled||busy} onClick={()=>void act('release',task)}>Return caller request to queue</button><button style={button} type="button" disabled={disabled||busy} onClick={()=>{setReview(task);setCloseout(null);setOutcome(null);setConfirmed(false);setIncludeMatched(false);}}>Review closing caller request</button></>}
   {review?.id===task.id&&<div><label>Recorded review outcome <select value={outcome??''} onChange={e=>{setOutcome(e.target.value as CallerReviewTask['outcome']);setConfirmed(false);setIncludeMatched(false);}}><option value="">Choose outcome</option><option value="no-further-action">No further action needed</option><option value="operator-reported-handled">Handled by operator (manual attestation)</option>{route&&<option value="native-request-created">Create {destinationLabels[route.destination]}</option>}</select></label>{outcome==='native-request-created'&&route&&<p>Current phone line destination: {destinationLabels[route.destination]}. This creates one internal record containing the fact that a caller requested help after an unsuccessful transfer, failed automated assistant connection or capacity refusal. No clinical details, AI summary, or caller contact action are copied. Matched business contact details are optional and require explicit review. {route.destination==='pulsedesk'?'Confirm that this is exclusively an operational request, not clinical or patient work.':''}</p>}
   {outcome==='native-request-created'&&route?.matchedIdentity&&<section aria-label="Matched caller business routing details" style={{display:'grid',gap:6,padding:9,border:'1px solid currentColor',borderRadius:8}}>
    <strong>Security Confirmation: code matched for support routing</strong><p>{route.matchedIdentity.name} / {route.matchedIdentity.company} / {route.matchedIdentity.email}</p>
    <label><input type="checkbox" checked={includeMatched} disabled={disabled||busy} onChange={e=>{setIncludeMatched(e.target.checked);setConfirmed(false);}}/> Include these reviewed current business contact details in the native request.</label><small>The match is not proof of account ownership or permission to reset passwords. A changed or revoked association is refused before creating work.</small>
   </section>}<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact caller request{outcome==='native-request-created'&&route?.destination==='pulsedesk'?' and confirm it is operations-only':''}. Do not claim that OperatorOS contacted the caller.</label><button style={button} type="button" disabled={disabled||busy||!outcome||!confirmed} onClick={()=>void act(outcome==='native-request-created'?'route-native':'complete',task)}>{outcome==='native-request-created'?'Create reviewed native request':'Record reviewed caller request outcome'}</button></div>}
  </article>)}
  {notice&&<p role="status">{notice}</p>}
 </section></details>;
}


function localDateInput(iso:string|null|undefined){
 if(!iso)return '';const d=new Date(iso);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
function CallerSchedule({callId,task,disabled,onSaved,investigation=false}:{callId:string;task:Pick<CallerReviewTask,'id'|'updatedAt'|'priority'|'dueAt'>;disabled:boolean;onSaved:()=>void;investigation?:boolean}){
 const tenant=getActiveTenantId()??'',active=useRef<AbortController|null>(null),[priority,setPriority]=useState<CallerPriority>(task.priority??'medium'),[date,setDate]=useState(localDateInput(task.dueAt)),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setPriority(task.priority??'medium');setDate(localDateInput(task.dueAt));setConfirmed(false);setNote('');};const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[tenant,task.id,task.updatedAt,task.priority,task.dueAt]);
 const dueAt=date&&Number.isFinite(Date.parse(date))?new Date(date).toISOString():null;
 const exactDue=date===localDateInput(task.dueAt)?task.dueAt??null:dueAt;
 const valid=confirmed&&(!date||investigation&&exactDue===task.dueAt||!!dueAt&&Date.parse(dueAt)>Date.now()&&Date.parse(dueAt)<=Date.now()+366*86400000)&&(priority!==(task.priority??'medium')||exactDue!==(task.dueAt??null));
 async function save(){
  if(!valid||active.current||disabled||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();active.current=c;setBusy(true);setNote('');
  try{const r=await fetch(root+encodeURIComponent(callId)+(investigation?'/investigation/':'/caller-requests/')+encodeURIComponent(task.id)+'/schedule',{method:'PATCH',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({expectedUpdatedAt:task.updatedAt,priority,dueAt:exactDue,confirmed:true})}),v=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||v.callId!==callId||v.taskId!==task.id||v.priority!==priority||v.dueAt!==exactDue||!Number.isFinite(Date.parse(v.updatedAt)))throw Error('Exact review deadline not confirmed. Reload current task before editing.');
   setConfirmed(false);setNote('Saved the internal review priority and deadline. No callback or message was scheduled.');onSaved();}
  catch(e){if(!c.signal.aborted){setConfirmed(false);setNote(e instanceof Error?e.message:'Review deadline unconfirmed.');}}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <details><summary>{investigation?'Set investigation priority and deadline':'Set internal review priority and deadline'}</summary><div style={{display:'grid',gap:8,padding:8}}>
  <p>{investigation?'Set when the assigned team should investigate this exact recorded failure. This does not promise a service repair or schedule any contact.':'Set when the assigned team should review this original caller request. This does not schedule or promise a callback, and does not contact the caller. Priority is carried to newly created native work using the destination’s existing priority levels.'}</p>
  <label>Review priority <select value={priority} disabled={disabled||busy} onChange={e=>{setPriority(e.target.value as CallerPriority);setConfirmed(false);}}>{callerPriorities.map(p=><option key={p} value={p}>{p}</option>)}</select></label>
  <label>Internal review deadline (your local time) <input type="datetime-local" value={date} disabled={disabled||busy} onChange={e=>{setDate(e.target.value);setConfirmed(false);}}/></label>
  <button type="button" style={button} disabled={disabled||busy||!date} onClick={()=>{setDate('');setConfirmed(false);}}>Clear review deadline</button>
  <label><input type="checkbox" checked={confirmed} disabled={disabled||busy} onChange={e=>setConfirmed(e.target.checked)}/> {investigation?'I reviewed the internal priority and deadline for this exact investigation.':'I reviewed the internal priority and deadline for this exact request.'}</label>
  <button type="button" style={button} disabled={!valid||disabled||busy} onClick={()=>void save()}>{investigation?'Save investigation deadline':'Save internal caller review deadline'}</button>
  {note&&<p role="status">{note}</p>}
 </div></details>;
}

type CallerDispatchView={callId:string;taskId:string;taskVersion:string;currentAssigneeId:string|null;status:string;nativeDestination?:CallerDestination|null;candidates:{id:string;name:string;canRouteCurrentDestination?:boolean|null}[];reviewDigest:string};
function CallerDispatch({callId,task,disabled,onSaved,investigation=false}:{callId:string;task:Pick<CallerReviewTask,'id'|'updatedAt'|'unassigned'> & {status:string};disabled:boolean;onSaved:()=>void;investigation?:boolean}){
 const tenant=getActiveTenantId()??'',active=useRef<AbortController|null>(null),[view,setView]=useState<CallerDispatchView|null>(null),[assignee,setAssignee]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setView(null);setAssignee('');setReason('');setConfirmed(false);setNote('');};
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[tenant,callId,task.id,task.updatedAt]);
 const returnToQueue=!investigation&&assignee==='__queue__';
 const valid=!!view&&confirmed&&assignee!==view.currentAssigneeId&&(returnToQueue?!!view.currentAssigneeId:view.candidates.some(m=>m.id===assignee))&&(view.currentAssigneeId===null?reason==='initial-dispatch':['operator-unavailable','responsibility-changed'].includes(reason));
 async function act(save=false){
  if(active.current||disabled||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&!valid)return;
  const c=new AbortController();active.current=c;setBusy(true);setNote('');
  try{const r=await fetch(root+encodeURIComponent(callId)+(investigation?'/investigation/':'/caller-requests/')+encodeURIComponent(task.id)+'/assignment',{method:save?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},
    ...(save?{body:JSON.stringify({reviewDigest:view!.reviewDigest,assigneeId:returnToQueue?null:assignee,reason,confirmed:true})}:{})}),data=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||data.callId!==callId||data.taskId!==task.id)throw Error('Exact caller assignment unavailable. Reload before acting.');
   if(save){if(data.assignedUserId!==(returnToQueue?null:assignee)||data.status!==(investigation?task.status:returnToQueue?'open':'in_progress')||!Number.isFinite(Date.parse(data.updatedAt)))throw Error('Exact assignment unconfirmed. Reload current task.');
    setView(null);setAssignee('');setConfirmed(false);setNote(returnToQueue?'Returned the original caller request to the shared queue without changing its deadline or priority.':investigation?'Assigned the original technical investigation without changing progress. No contact was sent.':'Assigned the original caller request. No contact was sent.');onSaved();}
   else{const v=data as CallerDispatchView;if(v.taskVersion!==task.updatedAt||v.status!==task.status||!Array.isArray(v.candidates)||v.candidates.length>100||v.candidates.some(m=>!m||!/^[a-f0-9-]{36}$/i.test(m.id)||typeof m.name!=='string'||m.canRouteCurrentDestination!=null&&typeof m.canRouteCurrentDestination!=='boolean')||v.nativeDestination!=null&&!Object.hasOwn(destinationLabels,v.nativeDestination)||
      !/^[a-f0-9]{64}$/.test(v.reviewDigest)||(v.currentAssigneeId===null)!==task.unassigned)throw Error('Current caller task changed. Reload before assigning.');
    setView(v);setAssignee('');setReason(v.currentAssigneeId===null?'initial-dispatch':'');setConfirmed(false);}
  }catch(e){if(!c.signal.aborted){setView(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Caller dispatch unconfirmed. Reload.');}}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <details style={{marginBlock:7}}><summary>{investigation?'Delegate technical investigation':'Assign caller request to a team member'}</summary>
  <p>{investigation?'Delegate this exact technical investigation to an active existing CallCommand operator without restarting it.':'Dispatch the existing caller request to an active organization member who already has CallCommand write access, or return an unavailable reviewer’s unfinished request to the shared queue.'} No access, call, text or email is created.</p>
  <button type="button" style={button} disabled={busy||disabled} onClick={()=>void act()}>{investigation?'Review technical investigation assignment':'Review current caller assignment'}</button>
  {view&&<section aria-label={investigation?"Review technical investigation dispatch":"Review caller request dispatch"} style={{display:'grid',gap:8}}>
   <strong>{view.currentAssigneeId?'Current reviewer: '+(view.candidates.find(m=>m.id===view.currentAssigneeId)?.name??'No longer eligible'):'Currently unassigned'}</strong>
   <label>{investigation?"Assign investigation to":"Assign existing caller request to"} <select style={{maxWidth:'100%'}} value={assignee} disabled={disabled||busy} onChange={e=>{setAssignee(e.target.value);setConfirmed(false);}}><option value="">Choose eligible team member</option>{!investigation&&view.currentAssigneeId&&<option value="__queue__">Return to shared queue (unassigned)</option>}{view.candidates.filter(m=>m.id!==view.currentAssigneeId).map(m=><option key={m.id} value={m.id}>{m.name}{m.canRouteCurrentDestination===true?" — can route native ticket":m.canRouteCurrentDestination===false?" — caller review only":""}</option>)}</select></label>
   {view.nativeDestination&&<p>Current preferred native destination: {destinationLabels[view.nativeDestination]}. A reviewer marked caller review only cannot create this native outcome with current access. Assignment does not grant access and the destination is rechecked when creating work.</p>}
   {view.currentAssigneeId&&<label>Reason for reassignment <select value={reason} disabled={busy||disabled} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}><option value="">Choose reason</option><option value="operator-unavailable">Current operator unavailable</option><option value="responsibility-changed">Responsibility changed</option></select></label>}
   <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> {investigation?'I reviewed this exact technical investigation and selected its responsible operator. Current progress remains unchanged.':'I reviewed this exact caller request and selected its responsible team member or confirmed returning it to the shared queue.'}</label>
   <button type="button" style={button} disabled={busy||disabled||!valid} onClick={()=>void act(true)}>{investigation?'Save investigation assignment':'Save reviewed caller assignment'}</button>
  </section>}{note&&<p role="status">{note}</p>}
 </details>;
}

type CallerWorkdayItem={taskId:string;callId:string;status:'open'|'in_progress';assignedToMe:boolean;unassigned?:boolean;updatedAt:string;createdAt:string;lineName:string;lineRetired:boolean;priority?:CallerPriority;dueAt?:string|null;requestSource?:'capacity-busy'|'sip-failure'|'transfer-failure'};
type CallerHandoffItem=Omit<CallerWorkdayItem,'status'>&{receipt:NativeReceipt};
export function CallCommandCallerWorkday({disabled,hrefFor,canAdmin=false}:{disabled:boolean;hrefFor:(path:string)=>string;canAdmin?:boolean}){
 const tenant=getActiveTenantId()??'',active=useRef<AbortController|null>(null),[work,setWork]=useState<CallerWorkdayItem[]|null>(null),
  [selected,setSelected]=useState<CallerWorkdayItem|CallerHandoffItem|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[handoffs,setHandoffs]=useState<CallerHandoffItem[]>([]),[handoffsTruncated,setHandoffsTruncated]=useState(false);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setWork(null);setHandoffs([]);setHandoffsTruncated(false);setSelected(null);setBusy(false);setNotice('');setTruncated(false);};
  const hide=()=>{if(document.visibilityState!=='visible')clear();};clear();window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant]);
 async function load(keepReview=false){
  if(active.current||disabled||!tenant||getActiveTenantId()!==tenant||!navigator.onLine)return;
  const c=new AbortController();active.current=c;setBusy(true);setNotice('');
  if(!keepReview)setSelected(null);
  try{
   const r=await fetch(root+'caller-workday',{credentials:'same-origin',redirect:'error',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenant}}),v=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||typeof v.truncated!=='boolean'||!Array.isArray(v.work)||v.work.length>100||
    new Set(v.work.map((x:CallerWorkdayItem)=>x?.taskId)).size!==v.work.length||v.work.some((x:CallerWorkdayItem)=>!x||
      !/^[a-f0-9-]{36}$/i.test(x.taskId)||!/^[a-f0-9-]{36}$/i.test(x.callId)||!['open','in_progress'].includes(x.status)||
      typeof x.assignedToMe!=='boolean'||x.status==='open'&&x.assignedToMe||x.status==='in_progress'&&!x.assignedToMe&&!canAdmin||x.unassigned!==undefined&&x.unassigned!==(x.status==='open')||typeof x.lineName!=='string'||typeof x.lineRetired!=='boolean'||!Number.isFinite(Date.parse(x.createdAt))||!Number.isFinite(Date.parse(x.updatedAt))||!validSchedule(x)))throw Error('Current caller workday could not be verified.');
   if(typeof v.handoffsTruncated!=='boolean'||!Array.isArray(v.handoffs)||v.handoffs.length>100||new Set(v.handoffs.map((x:CallerHandoffItem)=>x?.taskId)).size!==v.handoffs.length||
    v.handoffs.some((x:CallerHandoffItem)=>!x||!/^[a-f0-9-]{36}$/i.test(x.taskId)||!/^[a-f0-9-]{36}$/i.test(x.callId)||typeof x.lineName!=='string'||typeof x.lineRetired!=='boolean'||
      typeof x.assignedToMe!=='boolean'||!Number.isFinite(Date.parse(x.updatedAt))||!Number.isFinite(Date.parse(x.createdAt))||!isNativeReceipt(x.receipt)||x.receipt.reviewed))throw Error('Current routed follow-through could not be verified.');
   setWork(v.work);setTruncated(v.truncated);setHandoffs(v.handoffs);setHandoffsTruncated(v.handoffsTruncated);
  }catch(e){if(!c.signal.aborted){setWork(null);setHandoffs([]);setHandoffsTruncated(false);setSelected(null);setNotice(e instanceof Error?e.message:'Current caller workday unavailable.');}}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Caller follow-up workday" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{margin:0}}>Caller requests waiting for your team</h3><p>Claim explicit caller-requested follow-up here, then review and record the exact disposition or create the configured native work. Technical investigations are separate. No contact is sent.</p>
  <button style={button} type="button" disabled={disabled||busy} onClick={()=>void load()}>Load caller follow-up workday</button>
  {work&&<><p role="status">{work.filter(x=>x.assignedToMe).length} assigned to you; {work.filter(x=>x.status==='open').length} waiting for review{canAdmin?'; '+work.filter(x=>x.status==='in_progress'&&!x.assignedToMe).length+' assigned to other reviewers':''}. {truncated?'More are waiting; refresh after completing review.':''}</p>
   {work.map(item=><article key={item.taskId} style={{padding:8,borderTop:'1px solid currentColor'}}><strong>{item.lineName}{item.lineRetired?' (historical retired line)':''}</strong>
    <p>{item.assignedToMe?'Assigned to you':item.status==='in_progress'?'Assigned to another reviewer':'Waiting for reviewer'} - {new Date(item.createdAt).toLocaleString()}</p>{item.requestSource==='capacity-busy'&&<p>Caller requested follow-up while assistants were busy.</p>}{item.requestSource==='sip-failure'&&<p>Caller requested follow-up after an unconfirmed automated assistant connection.</p>}{item.priority&&<p><strong>{item.priority} priority</strong> / {dueLabel(item.dueAt)}</p>}
    <button style={button} type="button" disabled={disabled||busy} onClick={()=>setSelected(item)} aria-pressed={selected?.taskId===item.taskId}>Work on this caller request</button> <a href={hrefFor('/calls/'+encodeURIComponent(item.callId))}>Original call history</a></article>)}
   <section aria-label="Routed native follow-through" style={{display:'grid',gap:8,minWidth:0}}>
    <h4 style={{margin:0}}>Routed work awaiting disposition review ({handoffs.length})</h4>
    <p style={{margin:0}}>Follow the original destination's recorded status rather than assuming a routed caller request was handled.</p>
    {handoffsTruncated&&<small>More routed records may exist; the current view is bounded.</small>}
    {[...handoffs].sort((a,b)=>Number(!!b.receipt.reviewDigest)-Number(!!a.receipt.reviewDigest)).map(item=><article key={item.taskId} style={{padding:8,borderTop:'1px solid currentColor'}}>
      <strong>{item.lineName}{item.lineRetired?' (historical retired line)':''}</strong>
      <p>{destinationLabels[item.receipt.destination]} - {labelStatus(item.receipt.currentStatus)}{item.receipt.reviewDigest?' - Ready to review recorded disposition':''}</p>
      <button style={button} type="button" disabled={disabled||busy} onClick={()=>setSelected(item)} aria-pressed={selected?.taskId===item.taskId}>Review routed caller request</button> <a href={hrefFor('/calls/'+encodeURIComponent(item.callId))}>Original call history</a>
    </article>)}
   </section>
   {selected&&<section aria-label="Selected caller request"><button style={button} type="button" disabled={busy} onClick={()=>setSelected(null)}>Close selected request</button>
     <CallCommandCallerRequests key={tenant+':'+selected.taskId} callId={selected.callId} focusTaskId={selected.taskId} canAdmin={canAdmin} disabled={disabled} onRecorded={()=>void load(true)}/></section>}
  </>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
