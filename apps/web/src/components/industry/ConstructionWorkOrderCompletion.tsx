'use client';
import {ConstructionWorkOrderBlocker} from './ConstructionWorkOrderBlocker';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Basis={orderId:string;orderVersion:number;editionSha256:string;assigneeId:string;startsAt:string;endsAt:string};
type Receipt={id:string;recordedAt:string;action:'report'|'verify'|'return';basis:Basis;basisSha256:string;previousReceiptId:string|null;requestId:string;workOn?:string;reference?:string;summary?:string;note?:string};
type State={orderId:string;basis:Basis|null;basisSha256:string|null;history:Receipt[];canReport:boolean;canReview:boolean;current:boolean;hasBlocker?:boolean;needsFreshScope?:boolean};
type Command={requestId:string;expectedBasisSha256:string;previousReceiptId:string|null;action:'report'|'verify'|'return';workOn?:string;reference?:string;summary?:string;note?:string};
const layout={display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const field={display:'block',width:'100%',maxWidth:'100%',minWidth:0,boxSizing:'border-box' as const};
const safeText=(value:unknown)=>typeof value==='string'&&value.trim().length>0;
const esc=(value:unknown)=>String(value??'').replace(/[&<>"']/g,c=>(({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'} as Record<string,string>)[c]??c));
function currentReviewPair(s:State){
 const decision=s.history.at(-1),report=s.history.at(-2),basis=s.basis;
 if(!s.current||!basis||!decision||!report||report.action!=='report'||!['verify','return'].includes(decision.action)||
  decision.previousReceiptId!==report.id||!s.basisSha256||!/^([a-f0-9]{64})$/.test(s.basisSha256)||
  report.basisSha256!==s.basisSha256||decision.basisSha256!==s.basisSha256||
  ![report,decision].every(r=>r.basis.orderId===basis.orderId&&r.basis.orderVersion===basis.orderVersion&&r.basis.editionSha256===basis.editionSha256&&r.basis.assigneeId===basis.assigneeId&&r.basis.startsAt===basis.startsAt&&r.basis.endsAt===basis.endsAt&&safeText(r.id)&&Number.isFinite(Date.parse(r.recordedAt)))||
  !safeText(report.workOn)||!safeText(report.reference)||!safeText(report.summary)||!safeText(decision.note)||Date.parse(report.recordedAt)>Date.parse(decision.recordedAt))return;
 return {report,decision,basis,basisSha256:s.basisSha256};
}
function reviewPacket(pair:NonNullable<ReturnType<typeof currentReviewPair>>){
 const {report,decision,basis,basisSha256}=pair,accepted=decision.action==='verify';
 const entry=(title:string,value:unknown)=>'<div><strong>'+esc(title)+'</strong><p>'+esc(value)+'</p></div>';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private scope completion review</title><style>body{font:16px system-ui,sans-serif;color:#17212b;max-width:850px;margin:auto;padding:24px;overflow-wrap:anywhere}header{border-bottom:4px solid #17465b}section{border:1px solid #b3bbc2;border-radius:8px;margin:16px 0;padding:14px;break-inside:avoid}p{white-space:pre-wrap;margin:4px 0 12px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.tag{font-weight:700;padding:8px;background:#eef3f5}small{color:#425161}@media(max-width:450px){.grid{grid-template-columns:1fr}body{padding:12px}}@media print{body{padding:0}}</style></head><body><header><small>PERMIT &amp; WARRANTY / PRIVATE INTERNAL REVIEW</small><h1>Assigned scope completion record</h1><p class="tag">'+(accepted?'Independently verified internal scope':'Returned for corrected evidence')+'</p><p>Verified current source at local export time '+esc(new Date().toISOString())+'.</p></header><section><h2>1. Actual worker submission</h2><div class="grid">'+entry('Actual work date',report.workOn)+entry('Recorded UTC',report.recordedAt)+entry('Proof reference',report.reference)+entry('Receipt',report.id)+'</div>'+entry('Recorded completed scope',report.summary)+'</section><section><h2>2. Independent manager review</h2><div class="grid">'+entry('Recorded UTC',decision.recordedAt)+entry('Review receipt',decision.id)+'</div>'+entry('Review observation',decision.note)+'</section><section><h2>Exact source</h2><div class="grid">'+entry('Native order revision',basis.orderVersion)+entry('Assigned UTC window',basis.startsAt+' / '+basis.endsAt)+'</div>'+entry('Direction edition SHA-256',basis.editionSha256)+entry('Completion basis SHA-256',basisSha256)+'</section><small>Private reference record only. No original attachment, external signature, official result, contract acceptance, milestone completion, or notice. Later changes or revocations are not reflected. Check the current native record before reuse.</small></body></html>';
}
export function ConstructionWorkOrderCompletion({tenantId,projectId,orderId,orderVersion,editionSha256,canWrite,disabled=false,onWorkPending}:{tenantId:string;projectId:string;orderId:string;orderVersion:number;editionSha256:string;canWrite:boolean;disabled?:boolean;onWorkPending?:(pending:boolean)=>void}){
 const [state,setState]=useState<State>(),[working,setWorking]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[waiting,setWaiting]=useState(false),[blockerPending,setBlockerPending]=useState(false);
 const controller=useRef<AbortController|null>(null),pending=useRef<Command>();
 useEffect(()=>{onWorkPending?.(working||waiting||blockerPending);},[working,waiting,blockerPending,onWorkPending]);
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
 async function downloadReview(){
  const prior=state&&currentReviewPair(state);if(!prior||controller.current||disabled||waiting||getActiveTenantId()!==tenantId)return;
  const c=new AbortController();controller.current=c;setWorking(true);setError('');setNotice('');
  try{
   const next=await read(c.signal),current=currentReviewPair(next);
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!current||JSON.stringify(current)!==JSON.stringify(prior))throw Error('The exact independent scope review changed or access is no longer current. Reload before preparing a private copy.');
   const url=URL.createObjectURL(new Blob([reviewPacket(current)],{type:'text/html;charset=utf-8'})),link=document.createElement('a');
   link.href=url;link.download='private-scope-completion-review.html';try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setNotice('Exact current independent review downloaded as a private printable record. No native record changed.');
  }catch(e){if(!c.signal.aborted&&getActiveTenantId()===tenantId){setState(undefined);setError(e instanceof Error?e.message:'The private review could not be verified.');}}
  finally{if(controller.current===c){controller.current=null;setWorking(false);}}
 }
 const pair=state&&currentReviewPair(state);
 function submit(e:FormEvent<HTMLFormElement>,action:Command['action']){e.preventDefault();if(!state?.basisSha256||!canWrite||pending.current||controller.current)return;const f=new FormData(e.currentTarget),value=(k:string)=>String(f.get(k)??'').trim();if(!f.get('confirm'))return;
  const command:Command={requestId:crypto.randomUUID(),expectedBasisSha256:state.basisSha256,previousReceiptId:state.history.at(-1)?.id??null,action,...(action==='report'?{workOn:value('workOn'),reference:value('reference'),summary:value('summary')}:{note:value('note')})};pending.current=command;setWaiting(true);void run(command);
 }
 return <details style={layout}><summary>Assigned scope completion and independent review</summary><p>Record actual completed work under this acknowledged scope. An independent manager may verify the internal reference or return it. This does not complete the native milestone, approve a contract or send a message.</p>
  <ConstructionWorkOrderBlocker tenantId={tenantId} projectId={projectId} orderId={orderId} canWrite={canWrite} disabled={disabled||working||waiting} onChanged={()=>setState(undefined)} onPending={setBlockerPending}/>
  <button type="button" disabled={working||disabled||blockerPending} onClick={()=>void run()}>{waiting?'Recheck original scope completion receipt':'Load exact scope completion'}</button>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {state&&<>{state.hasBlocker&&<p role="status">Actual scope obstruction is open. Completion and independent verification remain blocked until a manager records the real resolution.</p>}{state.needsFreshScope&&<p role="status">The prior report preceded the actual obstruction resolution. A fresh worker scope report is required before review.</p>}{!state.current&&<p>Current native assignment or milestone changed. Retained completion evidence is historical.</p>}
   {state.history.map(r=><section key={r.id} style={layout}><strong>{r.action==='report'?'Worker reported actual scope':r.action==='verify'?'Independently verified internal scope':'Returned for corrected evidence'}</strong><p>{r.recordedAt} - receipt {r.id}</p>{r.action==='report'?<p>{r.workOn} - {r.reference} - {r.summary}</p>:<p>{r.note}</p>}</section>)}
   {pair&&<section aria-label="Current independent scope record" style={{...layout,border:'1px solid currentColor',borderRadius:8,padding:12}}><strong>{pair.decision.action==='verify'?'Internal scope independently verified':'Corrected scope evidence still required'}</strong><p>Matched actual worker report and independent review. The private printable record includes both recorded observations and exact source fingerprints.</p><button type="button" disabled={working||disabled||waiting} onClick={()=>void downloadReview()}>Download current private scope review record</button></section>}
   {canWrite&&!waiting&&!blockerPending&&state.canReport&&<form style={layout} onSubmit={e=>submit(e,'report')}><label>Actual completed work date <input style={field} name="workOn" type="date" max={new Date().toISOString().slice(0,10)} required/></label><label>Opaque proof reference <input style={field} name="reference" required minLength={3} maxLength={80} pattern="[A-Za-z0-9][A-Za-z0-9_.-]{2,79}"/></label><label>Actual completed scope summary <textarea style={field} name="summary" minLength={6} maxLength={750} required/></label><label><input name="confirm" type="checkbox" required/> I performed this scope and checked the exact reference.</label><button disabled={working||disabled}>Report actual scope completion</button></form>}
   {canWrite&&!waiting&&!blockerPending&&state.canReview&&<form style={layout} onSubmit={e=>submit(e,String((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value'))==='return'?'return':'verify')}><label>Independent review observation <textarea style={field} name="note" minLength={6} maxLength={550} required/></label><label><input name="confirm" type="checkbox" required/> I independently checked the actual reported scope and reference.</label><button value="verify" disabled={working||disabled}>Verify internal completed scope</button><button value="return" disabled={working||disabled}>Return for corrected scope evidence</button></form>}
  </>}
 </details>;
}
