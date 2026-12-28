'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
const root='/api/modules/callcommand-ai/product/failure-followup/';
const button={minHeight:44,border:'1px solid #39716d',background:'#102630',color:semantic.text,padding:10,borderRadius:8,cursor:'pointer'};
const labels={'ai-failure':'Recorded AI connection failure','transfer-failure':'Recorded human transfer failure','carrier-failure':'Recorded unsuccessful carrier outcome'} as const;
type FailureKind=keyof typeof labels;
type Evidence={callId:string;sourceVersion:string;failureKind:FailureKind|null;task:{id:string;status:string;title:string;assignedToMe:boolean;updatedAt:string}|null};
export default function CallCommandFailureFollowup({callId,disabled,hrefFor,onRecorded}:{callId:string;disabled:boolean;hrefFor:(path:string)=>string;onRecorded?:()=>void}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null);
 const [evidence,setEvidence]=useState<Evidence|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setEvidence(null);setConfirmed(false);setPending(false);setBusy(false);setMessage('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenant,callId]);
 async function act(mode:'load'|'create'){
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||mode==='create'&&(!confirmed||!evidence?.failureKind||evidence.task||pending))return;
  const c=new AbortController();controller.current=c;setBusy(true);setMessage('');setConfirmed(false);
  if(mode==='create')setPending(true);
  try{
   const response=await fetch(root+encodeURIComponent(callId),{method:mode==='create'?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    signal:c.signal,headers:{'X-Tenant-Id':tenant,...(mode==='create'?{'Content-Type':'application/json'}:{})},
    ...(mode==='create'?{body:JSON.stringify({sourceVersion:evidence!.sourceVersion,failureKind:evidence!.failureKind,confirmed:true})}:{})});
   const result=await response.json() as Evidence&{error?:string};
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error(result.error??'Unable to verify the original follow-up.');
   if(result.callId!==callId||!Number.isFinite(Date.parse(result.sourceVersion))||result.failureKind!==null&&!Object.hasOwn(labels,result.failureKind)||
     result.task&&(!/^[0-9a-f-]{36}$/i.test(result.task.id)||!['open','in_progress','completed','canceled'].includes(result.task.status))||
     mode==='create'&&!result.task)throw Error('The exact original follow-up could not be confirmed.');
   setEvidence(result);setPending(false);if(result.task)onRecorded?.();
   if(mode==='create')setMessage('Internal task recorded. No call, text, external ticket or repair was started.');
  }catch(e){if(!c.signal.aborted){setMessage(mode==='create'?'The result is unconfirmed. Check the original follow-up before taking any further action.':e instanceof Error?e.message:'Could not load follow-up.');setEvidence(null);}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <details style={{...cardStyle,padding:10,minWidth:0,overflowWrap:'anywhere'}}>
  <summary>Record internal troubleshooting follow-up</summary>
  <section aria-label="Recorded call troubleshooting follow-up" style={{display:'grid',gap:8}}>
   <p>Use a persisted unsuccessful inbound call to assign yourself a CallCommand follow-up task. A completed transcript or AI analysis is not required. No external ticket, callback or provider request is created.</p>
   <button type="button" style={button} disabled={disabled||busy} onClick={()=>void act('load')}>Check recorded failure and original task</button>
   {evidence&&<><p>{evidence.failureKind?labels[evidence.failureKind]:'No qualifying failure in the current saved call.'}</p>
    {evidence.task?<div><strong>{evidence.task.title}</strong><p>Task status: {evidence.task.status.replaceAll('_',' ')} - {evidence.task.assignedToMe?'Assigned to you':'Assigned to another operator or unassigned'}</p>
      <a href={hrefFor('/actions')}>Open CallCommand follow-up tasks</a><p>Task creation or closure is not proof that the underlying connection was fixed.</p></div>:
      evidence.failureKind&&<><label><input type="checkbox" checked={confirmed} disabled={disabled||busy||pending} onChange={e=>setConfirmed(e.target.checked)}/> Assign myself an internal investigation task for this exact saved call.</label>
      <button type="button" style={button} disabled={disabled||busy||pending||!confirmed} onClick={()=>void act('create')}>Create internal investigation task</button></>}
   </>}
   {message&&<p role="status">{message}</p>}
  </section>
 </details>;
}
