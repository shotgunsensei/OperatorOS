'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Basis={orderId:string;orderVersion:number;editionSha256:string;assigneeId:string;startsAt:string;endsAt:string};
type Receipt={id:string;recordedAt:string;action:'report'|'verify'|'return';basis:Basis;basisSha256:string;previousReceiptId:string|null;requestId:string;workOn?:string;reference?:string;summary?:string;note?:string};
type State={orderId:string;basis:Basis|null;basisSha256:string|null;history:Receipt[];canReport:boolean;canReview:boolean;current:boolean};
type Command={requestId:string;expectedBasisSha256:string;previousReceiptId:string|null;action:'report'|'verify'|'return';workOn?:string;reference?:string;summary?:string;note?:string};
const layout={display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const field={display:'block',width:'100%',maxWidth:'100%',minWidth:0,boxSizing:'border-box' as const};
export function ConstructionWorkOrderCompletion({tenantId,projectId,orderId,orderVersion,editionSha256,canWrite,disabled=false,onWorkPending}:{tenantId:string;projectId:string;orderId:string;orderVersion:number;editionSha256:string;canWrite:boolean;disabled?:boolean;onWorkPending?:(pending:boolean)=>void}){
 const [state,setState]=useState<State>(),[working,setWorking]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[waiting,setWaiting]=useState(false);
 const controller=useRef<AbortController|null>(null),pending=useRef<Command>();
 useEffect(()=>{onWorkPending?.(working||waiting);},[working,waiting,onWorkPending]);
 useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/subcontractor-work-orders/'+encodeURIComponent(orderId)+'/work-completion';
 useEffect(()=>()=>{controller.current?.abort();controller.current=null;},[]);
 async function read(signal:AbortSignal){
  const response=await fetch(path,{cache:'no-store',credentials:'include',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId}});const s=await response.json() as State;
  if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId||s.orderId!==orderId||!Array.isArray(s.history)||s.history.length>30||
    s.basis&&(s.basis.orderId!==orderId||s.basis.orderVersion!==orderVersion||s.basis.editionSha256!==editionSha256||!/^[a-f0-9]{64}$/.test(s.basisSha256??''))||
    s.history.some(r=>!r.id||r.basis.orderId!==orderId||r.basis.editionSha256!==editionSha256))throw new Error('The exact work-order completion could not be verified.');return s;
 }
 async function run(command?:Command){
  if(controller.current||disabled||getActiveTenantId()!==tenantId)return;const c=new AbortController();controller.current=c;setWorking(true);setNotice('');setError('');
  const active=()=>!c.signal.aborted&&getActiveTenantId()===tenantId;
  try{
   if(command){try{await fetch(path,{method:'POST',credentials:'include',redirect:'error',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command)});}catch{/* read only after ambiguous write */}}
   const next=await read(c.signal);if(!active())return;setState(next);
   const attempted=pending.current;
   if(attempted){const exact=next.history.find(r=>r.requestId===attempted.requestId&&r.action===attempted.action&&r.basisSha256===attempted.expectedBasisSha256&&r.previousReceiptId===attempted.previousReceiptId&&
     (attempted.action==='report'?r.workOn===attempted.workOn&&r.reference===attempted.reference&&r.summary===attempted.summary:r.note===attempted.note));
    if(exact){pending.current=undefined;setWaiting(false);setNotice('Exact scope completion receipt verified. Native milestone and contract remain unchanged.');}
    else{pending.current=undefined;setWaiting(false);setError('No matching receipt was confirmed. Review the current work order and evidence before another explicit action.');}
   }
  }catch(e){if(active()){setState(undefined);setError(e instanceof Error?e.message:'The exact scope completion could not be verified.');}}
  finally{if(controller.current===c){controller.current=null;setWorking(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>,action:Command['action']){e.preventDefault();if(!state?.basisSha256||!canWrite||pending.current||controller.current)return;const f=new FormData(e.currentTarget),value=(k:string)=>String(f.get(k)??'').trim();if(!f.get('confirm'))return;
  const command:Command={requestId:crypto.randomUUID(),expectedBasisSha256:state.basisSha256,previousReceiptId:state.history.at(-1)?.id??null,action,...(action==='report'?{workOn:value('workOn'),reference:value('reference'),summary:value('summary')}:{note:value('note')})};pending.current=command;setWaiting(true);void run(command);
 }
 return <details style={layout}><summary>Assigned scope completion and independent review</summary><p>Record actual completed work under this acknowledged scope. An independent manager may verify the internal reference or return it. This does not complete the native milestone, approve a contract or send a message.</p>
  <button type="button" disabled={working||disabled} onClick={()=>void run()}>{waiting?'Recheck original scope completion receipt':'Load exact scope completion'}</button>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {state&&<>{!state.current&&<p>Current native assignment or milestone changed. Retained completion evidence is historical.</p>}
   {state.history.map(r=><section key={r.id} style={layout}><strong>{r.action==='report'?'Worker reported actual scope':r.action==='verify'?'Independently verified internal scope':'Returned for corrected evidence'}</strong><p>{r.recordedAt} - receipt {r.id}</p>{r.action==='report'?<p>{r.workOn} - {r.reference} - {r.summary}</p>:<p>{r.note}</p>}</section>)}
   {canWrite&&!waiting&&state.canReport&&<form style={layout} onSubmit={e=>submit(e,'report')}><label>Actual completed work date <input style={field} name="workOn" type="date" max={new Date().toISOString().slice(0,10)} required/></label><label>Opaque proof reference <input style={field} name="reference" required minLength={3} maxLength={80} pattern="[A-Za-z0-9][A-Za-z0-9_.-]{2,79}"/></label><label>Actual completed scope summary <textarea style={field} name="summary" minLength={6} maxLength={750} required/></label><label><input name="confirm" type="checkbox" required/> I performed this scope and checked the exact reference.</label><button disabled={working||disabled}>Report actual scope completion</button></form>}
   {canWrite&&!waiting&&state.canReview&&<form style={layout} onSubmit={e=>submit(e,String((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value'))==='return'?'return':'verify')}><label>Independent review observation <textarea style={field} name="note" minLength={6} maxLength={550} required/></label><label><input name="confirm" type="checkbox" required/> I independently checked the actual reported scope and reference.</label><button value="verify" disabled={working||disabled}>Verify internal completed scope</button><button value="return" disabled={working||disabled}>Return for corrected scope evidence</button></form>}
  </>}
 </details>;
}
