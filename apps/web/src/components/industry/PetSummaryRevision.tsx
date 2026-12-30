'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const root='/api/modules/pet-service-manager/industry-operations';
const box={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,maxWidth:'100%',boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=1000;
type Content={date:string;petName:string;summary:string};
type Staff={tenantId:string;visitId:string;visitVersion:number;sourceDigest:string;original:Content;state:'none'|'pending'|'approved'|'declined';canPropose:boolean;canApprove:boolean;canDecline:boolean;
 proposal:{id:string;summary:string;digest:string;recordedAt:string}|null;decision:{id:string;recordedAt:string}|null};
type Owner={releaseId:string;reportDigest:string;state:'none'|'withdrawn'|'available'|'released';revisionDigest?:string;revisionId?:string;content?:Content;receipt?:{id:string;recordedAt:string}|null};
function validContent(c:unknown):c is Content {const r=c as Content|null;return !!r&&Object.keys(r).length===3&&typeof r.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(r.date)&&typeof r.petName==='string'&&r.petName.length<=160&&text(r.summary);}
function useExactReview<T>(tenantId:string,scopeKey:string,onClear?:()=>void){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,scopeKey]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[saved,setSaved]=useState<{value:T;identity:()=>boolean;expires:number}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const clearRef=useRef(onClear);clearRef.current=onClear;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setSaved(null);setMessage('');clearRef.current?.();};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.expires?old:null),1000);
  return()=>{active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const value=visible&&saved?.identity()&&Date.now()<saved.expires?saved.value:null;
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean,show:(r:T)=>void)=>Promise<void>){
  if(!visible||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setMessage('');setSaved(null);
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Organization changed.');const response=await fetch(root+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!live())throw Error('Exact current revision unavailable. Reopen before retrying.');return response.json() as Promise<unknown>;};
  const show=(r:T)=>{if(live())setSaved({value:r,identity:live,expires:Date.now()+60_000});};
  try{await fn(call,live,show);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Revision unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 return {visible,value,busy,message,setMessage,run};
}
export function PetStaffSummaryRevision({tenantId,visitId,visitVersion,ready}:{tenantId:string;visitId:string;visitVersion:number;ready:boolean}){
 const [summary,setSummary]=useState(''),[confirmed,setConfirmed]=useState(false);
 const state=useExactReview<Staff>(tenantId,visitId+':'+visitVersion,()=>{setSummary('');setConfirmed(false);});
 useEffect(()=>{if(!state.value&&!state.busy){setSummary('');setConfirmed(false);}},[state.value,state.busy]);
 const path='/summary-revision',key={visitId,visitVersion},query='?'+new URLSearchParams({visitId,visitVersion:String(visitVersion)});
 function verify(raw:unknown){const r=raw as Staff;
  if(!r||r.tenantId!==tenantId||r.visitId!==visitId||r.visitVersion!==visitVersion||!hex(r.sourceDigest)||!validContent(r.original)||!['none','pending','approved','declined'].includes(r.state)||
   typeof r.canPropose!=='boolean'||typeof r.canApprove!=='boolean'||typeof r.canDecline!=='boolean'||(r.state==='none'?r.proposal!==null:!r.proposal||!uuid(r.proposal.id)||!hex(r.proposal.digest)||!text(r.proposal.summary))||
   (r.state==='approved'||r.state==='declined'?(!r.decision||!uuid(r.decision.id)):r.decision!==null))throw Error('Exact visit summary revision unavailable.');return r;}
 function read(){setConfirmed(false);void state.run(async(call,_live,show)=>show(verify(await call(path+query))));}
 function propose(){
  const v=state.value,exact=summary.trim();if(!v?.canPropose||!confirmed||!ready||!exact||exact===v.original.summary)return;
  setConfirmed(false);void state.run(async(call,live,show)=>{try{await call(path,{...key,action:'propose',sourceDigest:v.sourceDigest,summary:exact,confirmed:true});}catch{/* Read only recovery. */}
   const r=verify(await call(path+query));if(r.proposal?.summary!==exact||r.sourceDigest!==v.sourceDigest)throw Error('Proposal not confirmed; no automatic retry.');show(r);if(live()){setSummary('');state.setMessage('Exact owner-safe correction is recorded for independent review, not shared.');}});
 }
 function decide(outcome:'approved'|'declined'){
  const v=state.value;if(!v?.proposal||!confirmed||!ready||!(outcome==='approved'?v.canApprove:v.canDecline))return;
  const p=v.proposal;setConfirmed(false);void state.run(async(call,live,show)=>{try{await call(path,{...key,action:'decide',proposalId:p.id,proposalDigest:p.digest,outcome,confirmed:true});}catch{/* Read only recovery. */}
   const r=verify(await call(path+query));if(r.proposal?.id!==p.id||r.proposal.digest!==p.digest||r.state!==outcome)throw Error('Decision not confirmed. Reopen current evidence.');show(r);if(live())state.setMessage('Independent '+outcome+' decision recorded. No owner release was made.');});
 }
 if(!state.visible)return null;const v=state.value;
 return <details aria-label="Owner summary revision review" style={box}><summary>Correct owner-visible visit summary</summary>
  <p>Only the completing qualified worker can propose replacement owner-safe text. An independent manager must review it; private notes never copy into this form. The original visit remains unchanged.</p>
  <button type="button" style={button} disabled={!ready||state.busy} onClick={read}>Open exact summary revision</button>
  {v&&<><strong>{v.original.petName} | {v.original.date}</strong><p>Original owner-visible summary:</p><p style={{whiteSpace:'pre-wrap'}}>{v.original.summary}</p>
   <p>Revision state: {v.state}</p>{v.proposal&&<><p>Proposed replacement summary:</p><p style={{whiteSpace:'pre-wrap'}}>{v.proposal.summary}</p></>}
   {v.canPropose&&<><label>New owner-safe summary<textarea style={field} rows={5} maxLength={1000} value={summary} onChange={e=>{setSummary(e.target.value);setConfirmed(false);}} disabled={state.busy}/></label>
    <p>Do not enter operational notes, contact information, passwords, addresses or private staff details. This draft exists only in memory and clears on disconnect or leaving this view.</p>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact replacement for owner sharing, subject to independent approval.</label>
    <button type="button" style={button} disabled={!ready||state.busy||!confirmed||!summary.trim()||summary.trim()===v.original.summary} onClick={propose}>Submit owner-safe correction proposal</button></>}
   {(v.canApprove||v.canDecline)&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I independently compared original and proposed wording and checked it contains no private details.</label>
    {v.canApprove&&<button type="button" style={button} disabled={!ready||state.busy||!confirmed} onClick={()=>decide('approved')}>Approve correction wording</button>}
    {v.canDecline&&<button type="button" style={button} disabled={!ready||state.busy||!confirmed} onClick={()=>decide('declined')}>Decline correction wording</button>}</>}
  </>}
  {state.message&&<p role="status">{state.message}</p>}
 </details>;
}
export function PetOwnerSummaryRevision({tenantId,releaseId,reportDigest,manager}:{tenantId:string;releaseId:string;reportDigest:string;manager:boolean}){
 const [confirmed,setConfirmed]=useState(false),state=useExactReview<Owner>(tenantId,releaseId+':'+reportDigest+':'+manager,()=>setConfirmed(false));
 const path='/owner-reports'+(manager?'/admin':'')+'/summary-revision',key={releaseId,reportDigest},query='?'+new URLSearchParams(key);
 function verify(raw:unknown){const r=raw as Owner;if(!r||r.releaseId!==releaseId||r.reportDigest!==reportDigest||!['none','withdrawn','available','released'].includes(r.state))throw Error('Exact corrected report unavailable.');
  if(r.state==='none'||r.state==='withdrawn'){if(Object.keys(r).length!==3||r.state==='withdrawn'&&!manager)throw Error('Unexpected revision disclosure.');return r;}
  if(!hex(r.revisionDigest)||!validContent(r.content)||(r.state==='available'?(!manager||Object.keys(r).length!==5):(!uuid(r.revisionId)||Object.keys(r).length!==7||r.receipt!==null&&(!r.receipt||!uuid(r.receipt.id)||!Number.isFinite(Date.parse(r.receipt.recordedAt))))))throw Error('Exact corrected report unavailable.');return r;}
 function run(action?:'release'|'withdraw'|'ack'){
  const v=state.value;if(action&&(!v||!confirmed||!hex(v.revisionDigest)))return;setConfirmed(false);
  void state.run(async(call,live,show)=>{if(action&&v){const body={...key,revisionDigest:v.revisionDigest,confirmed:true,...(manager?{action}:{}),...(action!=='release'?{revisionId:v.revisionId}:{})};
    try{await call(path,body);}catch{/* Read only recovery. */}}
   const r=verify(await call(path+query));show(r);
   if(live()&&action){const exact=action==='withdraw'?r.state==='withdrawn':r.state==='released'&&r.revisionDigest===v?.revisionDigest&&(action==='release'||r.revisionId===v?.revisionId&&!!r.receipt);
    state.setMessage(exact?(action==='release'?'Exact corrected summary released; original remains unchanged.':action==='withdraw'?'Corrected summary withdrawn; original remains available.':'Exact corrected summary acknowledged.'):'Action not confirmed. Reopen the current report before retrying.');}
   else if(live()&&(r.state==='none'||r.state==='withdrawn'))state.setMessage('No current separately released corrected summary.');
  });
 }
 if(!state.visible)return null;const v=state.value;
 return <section aria-label={manager?'Approved corrected owner summary':'Corrected owner summary'} style={box}>
  <h4 style={{margin:0}}>Corrected visit summary</h4><button type="button" style={button} disabled={state.busy} onClick={()=>run()}>{manager?'Check independently approved summary revision':'Check for corrected visit summary'}</button>
  {v?.content&&<><p>{v.content.petName} | {v.content.date}</p><p style={{whiteSpace:'pre-wrap'}}>{v.content.summary}</p>
   <p>This separately approved wording corrects only the narrative. The original report and its review remain unchanged.</p>
   {v.state==='released'&&<p>{v.receipt?'Corrected summary reviewed '+v.receipt.recordedAt:'Separate corrected summary acknowledgment pending.'}</p>}
   {(manager&&(v.state==='available'||v.state==='released')||!manager&&v.state==='released'&&!v.receipt)&&<>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> {manager?(v.state==='available'?'I authorize this exact corrected wording for the existing report recipient only.':'I want to withdraw this separately released wording.'):'I read this exact corrected summary in addition to the original report.'}</label>
    <button type="button" style={button} disabled={!confirmed||state.busy} onClick={()=>run(manager?(v.state==='available'?'release':'withdraw'):'ack')}>{manager?(v.state==='available'?'Release corrected summary':'Withdraw corrected summary'):'Acknowledge corrected summary'}</button></>}
  </>}
  {state.message&&<p role="status">{state.message}</p>}
 </section>;
}
