'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/arrival-exception';
const reasons={unable_to_access:'Unable to access the agreed service area',service_area_not_ready:'Service area not ready',assignment_clarification:'Assignment needs clarification'} as const;
const decisions={retry_when_ready:'Review complete: retry when access is available',review_scheduling:'Manager will review rescheduling or cancellation separately'} as const;
type Reason=keyof typeof reasons;type Decision=keyof typeof decisions;
type View={tenantId:string;visitId:string;visitVersion:number;issue:{id:string;reason:Reason;recordedAt:string}|null;review:{id:string;decision:Decision;recordedAt:string}|null;resolution:{id:string;recordedAt:string}|null;canReport:boolean;canReview:boolean;canResolve:boolean};
type Action='report'|'review'|'resolve';
const panel={...cardStyle,padding:10,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const,field={minHeight:44,width:'100%',boxSizing:'border-box'} as const,button={...buttonStyles.secondary,minHeight:44};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
export function PetArrivalException({tenantId,visitId,visitVersion,ready,onChange}:{tenantId:string;visitId:string;visitVersion:number;ready:boolean;onChange?:()=>void}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<View|null>(null),[reason,setReason]=useState<Reason|''>(''),[decision,setDecision]=useState<Decision|''>(''),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,visitId,visitVersion,ready]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setReason('');setDecision('');setConfirm(false);setBusy(false);setMessage('');};clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
 async function run(action?:Action){
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||action&&!confirm)return;
  const exact=view,key={visitId,visitVersion};let command:object|undefined;
  if(action==='report'&&exact?.canReport&&reason)command={...key,action,reason,confirmed:true};
  if(action==='review'&&exact?.canReview&&exact.issue&&decision)command={...key,action,issueId:exact.issue.id,decision,confirmed:true};
  if(action==='resolve'&&exact?.canResolve&&exact.issue&&exact.review)command={...key,action,issueId:exact.issue.id,reviewId:exact.review.id,confirmed:true};
  if(action&&!command)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  pending.current=ctl;setBusy(true);setView(null);setConfirm(false);setMessage('');
  const call=async(body?:object)=>{if(!live())throw Error();const r=await fetch(endpoint+(body?'':'?'+new URLSearchParams({visitId,visitVersion:String(visitVersion)})),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();const v=await r.json() as View;if(v.tenantId!==tenantId||v.visitId!==visitId||v.visitVersion!==visitVersion||[v.canReport,v.canReview,v.canResolve].some(x=>typeof x!=='boolean')||v.issue&&(!uuid(v.issue.id)||!Object.hasOwn(reasons,v.issue.reason))||v.review&&(!v.issue||!uuid(v.review.id)||!Object.hasOwn(decisions,v.review.decision))||v.resolution&&(!v.review||!uuid(v.resolution.id)||v.review.decision!=='retry_when_ready'))throw Error();return v;};
  try{if(command)try{await call(command);}catch{/* Read exact response, no automatic retry. */}finally{onChange?.();}
   const v=await call();if(!live())return;setView(v);if(action){const matched=action==='report'?v.issue?.reason===reason:action==='review'?v.issue?.id===exact!.issue!.id&&v.review?.decision===decision:v.issue?.id===exact!.issue!.id&&v.review?.id===exact!.review!.id&&!!v.resolution;setMessage(matched?'Exact pre-service exception action recorded. No appointment, credit or notice changed.':'Action unconfirmed. Reopen the exact appointment before retrying.');}
  }catch{if(live())setMessage('Could not verify the exact pre-service exception. Refresh the appointment before retrying.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <details aria-label="Pre-service access or assignment exception" style={panel}><summary>Pre-service access or assignment exception</summary><p>Report an actual access or assignment problem before check-in. The booking does not change. A reported exception blocks check-in until the manager directs retry and the assigned worker confirms access; scheduling changes remain separate.</p>
 <button type="button" style={button} disabled={!ready||busy} onClick={()=>void run()}>Check pre-service exception</button>
 {view&&!view.issue&&<p>No exception recorded for this exact appointment version.</p>}{view?.issue&&<p>Reported: {reasons[view.issue.reason]}</p>}{view?.review&&<p>Manager direction: {decisions[view.review.decision]}</p>}{view?.resolution&&<p>Assigned worker confirmed access; use the separate native check-in action when ready.</p>}
 {view?.canReport&&<><label>Pre-service problem<select value={reason} style={field} onChange={e=>{setReason(e.target.value as Reason|'');setConfirm(false);}}><option value="">Choose actual problem</option>{Object.entries(reasons).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I confirm this specific problem prevents starting the agreed service.</label><button type="button" style={button} disabled={!ready||busy||!reason||!confirm} onClick={()=>void run('report')}>Report pre-service blocker</button></>}
 {view?.canReview&&<><label>Manager exception direction<select value={decision} style={field} onChange={e=>{setDecision(e.target.value as Decision|'');setConfirm(false);}}><option value="">Choose direction</option>{Object.entries(decisions).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I independently reviewed the exact reported blocker.</label><button type="button" style={button} disabled={!ready||busy||!decision||!confirm} onClick={()=>void run('review')}>Record manager exception direction</button></>}
 {view?.canResolve&&<><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I confirm the reported access or assignment problem is resolved and I can start the agreed service.</label><button type="button" style={button} disabled={!ready||busy||!confirm} onClick={()=>void run('resolve')}>Confirm service access now available</button></>}
 {message&&<p role="status">{message}</p>}</details>;
}
