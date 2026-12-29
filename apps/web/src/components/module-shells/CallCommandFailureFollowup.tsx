'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
const root='/api/modules/callcommand-ai/product/failure-followup/';
const button={minHeight:44,border:'1px solid #39716d',background:'#102630',color:semantic.text,padding:10,borderRadius:8,cursor:'pointer'};
const labels={'ai-failure':'Recorded AI connection failure','transfer-failure':'Recorded human transfer failure','carrier-failure':'Recorded unsuccessful carrier outcome'} as const;
type FailureKind=keyof typeof labels;
const outcomes={'configuration-reviewed':'Saved configuration reviewed; no connection repair verified',
 'provider-review-needed':'Provider review still needed','operator-review-needed':'Further operator review still needed'} as const;
type Outcome=keyof typeof outcomes;
type Evidence={callId:string;sourceVersion:string;failureKind:FailureKind|null;task:{id:string;status:string;title:string;assignedToMe:boolean;updatedAt:string;outcome?:Outcome|null}|null};
const takeoverReasons={'operator-unavailable':'Prior operator unavailable','manager-escalation':'Manager escalation','responsibility-changed':'Responsibility changed'} as const;
export default function CallCommandFailureFollowup({callId,disabled,hrefFor,onRecorded,canAdmin=false}:{callId:string;disabled:boolean;hrefFor:(path:string)=>string;onRecorded?:()=>void;canAdmin?:boolean}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null);
 const [outcome,setOutcome]=useState<Outcome|''>(''),[reason,setReason]=useState<keyof typeof takeoverReasons|''>('');
 const [evidence,setEvidence]=useState<Evidence|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setEvidence(null);setConfirmed(false);setOutcome('');setReason('');setPending(false);setBusy(false);setMessage('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenant,callId]);
 async function act(mode:'load'|'create'|'start'|'complete'|'take-over'){
  const task=evidence?.task,progress=mode==='start'||mode==='complete';
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||
    mode==='take-over'&&(!canAdmin||!task||task.assignedToMe||!['open','in_progress'].includes(task.status)||!reason||!confirmed||pending)||
    mode==='create'&&(!confirmed||!evidence?.failureKind||task||pending)||
    progress&&(!task?.assignedToMe||pending||task.status!==(mode==='start'?'open':'in_progress')||mode==='complete'&&(!outcome||!confirmed)))return;
  const c=new AbortController();controller.current=c;setBusy(true);setMessage('');setConfirmed(false);
  if(mode!=='load')setPending(true);
  try{
   const body=mode==='create'?{sourceVersion:evidence!.sourceVersion,failureKind:evidence!.failureKind,confirmed:true}:
     mode==='take-over'?{taskId:task!.id,expectedUpdatedAt:task!.updatedAt,expectedSourceVersion:evidence!.sourceVersion,expectedStatus:task!.status,reason,confirmed:true}:
     progress?{action:mode,taskId:task!.id,expectedUpdatedAt:task!.updatedAt,confirmed:true,...(mode==='complete'?{outcome}:{})}:undefined;
   const response=await fetch(root+encodeURIComponent(callId)+(progress?'/progress':mode==='take-over'?'/take-over':''),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    signal:c.signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const result=await response.json() as Evidence&{error?:string};
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error(result.error??'Unable to verify the original follow-up.');
   if(result.callId!==callId||!Number.isFinite(Date.parse(result.sourceVersion))||result.failureKind!==null&&!Object.hasOwn(labels,result.failureKind)||
     result.task&&(!/^[0-9a-f-]{36}$/i.test(result.task.id)||!['open','in_progress','completed','canceled'].includes(result.task.status))||
     mode==='create'&&!result.task||mode==='take-over'&&(result.task?.id!==task!.id||result.task?.assignedToMe!==true||result.task?.status!==task!.status)||progress&&(result.task?.id!==task!.id||result.task?.status!==(mode==='start'?'in_progress':'completed')||
       mode==='complete'&&result.task?.outcome!==outcome))throw Error('The exact original follow-up could not be confirmed.');
   setEvidence(result);setPending(false);setOutcome('');setReason('');if(result.task)onRecorded?.();
   if(mode==='create')setMessage('Internal task recorded. No call, text, external ticket or repair was started.');
   if(mode==='take-over')setMessage('Existing investigation assigned to you. Previous task history and current status preserved. No provider action.');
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
    {evidence.task?<div><strong>{evidence.task.title}</strong><p>Task status: {evidence.task.status.replaceAll('_',' ')} - {evidence.task.assignedToMe?'Assigned to you':'Assigned to another operator or unassigned'}</p>
      <a href={hrefFor('/actions')}>Open CallCommand follow-up tasks</a><p>Task creation or closure is not proof that the underlying connection was fixed.</p>
      {evidence.task.outcome&&Object.hasOwn(outcomes,evidence.task.outcome)&&<p>Recorded review outcome: {outcomes[evidence.task.outcome]}</p>}
      {canAdmin&&!evidence.task.assignedToMe&&['open','in_progress'].includes(evidence.task.status)&&<section aria-label="Take over existing investigation" style={{display:'grid',gap:8}}>
       <label>Reason for takeover<select style={{maxWidth:'100%',minHeight:44}} value={reason} disabled={disabled||busy||pending} onChange={e=>{setReason(e.target.value as keyof typeof takeoverReasons|'');setConfirmed(false);}}><option value="">Choose reason</option>{Object.entries(takeoverReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
       <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||pending||!reason} onChange={e=>setConfirmed(e.target.checked)}/> I am taking responsibility for this exact existing unfinished task. Current progress and history remain unchanged.</label>
       <button type="button" style={button} disabled={disabled||busy||pending||!reason||!confirmed} onClick={()=>void act('take-over')}>Take over this investigation</button>
      </section>}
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

type WorkdayItem={taskId:string;callId:string;status:'open'|'in_progress';assignedToMe:boolean;updatedAt:string;createdAt:string;lineName:string;failureKind:FailureKind|null};
export function CallCommandInvestigationWorkday({disabled,canAdmin,hrefFor,onRecorded}:{disabled:boolean;canAdmin:boolean;hrefFor:(path:string)=>string;onRecorded?:()=>void}){
 const tenant=getActiveTenantId()??'',active=useRef<AbortController|null>(null),[list,setList]=useState<WorkdayItem[]|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[note,setNote]=useState(''),[truncated,setTruncated]=useState(false);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setList(null);setSelected('');setBusy(false);setNote('');};clear();window.addEventListener('storage',clear);window.addEventListener('offline',clear);return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);};},[tenant]);
 async function load(){if(active.current||disabled||getActiveTenantId()!==tenant)return;const c=new AbortController();active.current=c;setBusy(true);setNote('');
   try{const r=await fetch(root+'workday',{credentials:'same-origin',redirect:'error',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenant}});const v=await r.json();
    if(c.signal.aborted||getActiveTenantId()!==tenant)return;
    if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||typeof v.truncated!=='boolean'||!Array.isArray(v.work)||v.work.length>100||v.work.some((x:WorkdayItem)=>!x||!(/^[0-9a-f-]{36}$/i.test(x.taskId))||!(/^[0-9a-f-]{36}$/i.test(x.callId))||!['open','in_progress'].includes(x.status)||typeof x.assignedToMe!=='boolean'||typeof x.lineName!=='string'||!Number.isFinite(Date.parse(x.createdAt))||x.failureKind!==null&&!Object.hasOwn(labels,x.failureKind)))throw Error('Could not verify current investigation work.');
    if(new Set(v.work.map((x:WorkdayItem)=>x.callId)).size!==v.work.length)throw Error('Ambiguous investigation work requires review.');
    setList(v.work);setTruncated(v.truncated);setSelected(previous=>v.work.some((x:WorkdayItem)=>x.callId===previous)?previous:'');
   }catch(e){if(!c.signal.aborted){setList(null);setSelected('');setNote(e instanceof Error?e.message:'Current investigations unavailable.');}}
   finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Current inbound investigations" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{margin:0}}>Inbound troubleshooting workday</h3><p style={{margin:0}}>Open and continue actual unfinished investigations, including calls whose AI analysis never completed. Your tasks appear first. No calls, messages or repairs occur from this desk.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void load()}>Load current inbound investigations</button>
  {list&&<><p>{list.filter(x=>x.assignedToMe).length} assigned to you / {list.length} displayed. {truncated?'More exist; complete or review these before refreshing.':''}</p>
   {list.map(item=><article key={item.taskId} style={{padding:8,borderTop:'1px solid currentColor'}}><strong>{item.lineName} - {item.assignedToMe?'Your task':'Other operator'}</strong><p>{item.failureKind?labels[item.failureKind]:'Recorded investigation'} - {item.status.replaceAll('_',' ')} - {new Date(item.createdAt).toLocaleString()}</p>
    <button type="button" style={button} disabled={busy||disabled} onClick={()=>setSelected(item.callId)} aria-pressed={selected===item.callId}>Work on this investigation</button> <a href={hrefFor('/calls/'+encodeURIComponent(item.callId))}>Original call history</a>
   </article>)}
   {selected&&<CallCommandFailureFollowup key={tenant+':'+selected} callId={selected} disabled={disabled} canAdmin={canAdmin} hrefFor={hrefFor} onRecorded={()=>{void load();onRecorded?.();}}/>}
  </>}{note&&<p role="status">{note}</p>}
 </section>;
}
