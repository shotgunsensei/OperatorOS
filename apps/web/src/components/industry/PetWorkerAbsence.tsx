'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/worker-absence';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:9,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const field={width:'100%',minHeight:44,maxWidth:'100%',boxSizing:'border-box'} as const;
type Request={id:string;version:number;commandId:string;workerId:string;from:string;through:string;fromTime:string|null;throughTime:string|null;status:string;nativeStatus:string|null;nativeDraftId:string|null;nativeVersion:number|null;acknowledgedAt:string|null;acknowledgedNativeVersion:number|null;canAcknowledge:boolean;canAmend?:boolean;supersedesRequestId?:string;supersedesRequestVersion?:number;canReview:boolean;canWithdraw:boolean;release?:{id:string;status:'pending'|'approved'|'declined';nativeVersion:number;recordedAt:string;decidedAt:string|null}|null;canRequestRelease?:boolean;canReviewRelease?:boolean;canApproveRelease?:boolean};
type Listing={tenantId:string;canSubmit:boolean;today:string|null;requests:Request[];more:boolean};
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const date=(x:string)=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const hours=(x:string|null)=>x!==null&&/^([01]\d|2[0-3]):[0-5]\d$/.test(x);
function checkRow(r:Request,manager:boolean,actor:string){
 if(!r||!uuid(r.id)||!uuid(r.commandId)||!uuid(r.workerId)||(!manager&&r.workerId!==actor)||!['pending','withdrawn','declined','prepared'].includes(r.status)||
 r.version!==(r.status==='pending'?1:2)||!date(r.from)||!date(r.through)||r.from>r.through||
 !((r.fromTime===null&&r.throughTime===null)||(hours(r.fromTime)&&hours(r.throughTime)&&r.from===r.through&&r.fromTime!==null&&r.throughTime!==null&&r.fromTime<r.throughTime))||
 (r.status==='prepared'?!['draft','active','withdrawn'].includes(r.nativeStatus??''):r.nativeStatus!==null)||
 (!manager&&r.nativeDraftId!==null)||typeof r.canReview!=='boolean'||typeof r.canWithdraw!=='boolean'||typeof r.canAcknowledge!=='boolean'||
 [r.canRequestRelease,r.canReviewRelease,r.canApproveRelease].some(flag=>flag!==undefined&&typeof flag!=='boolean')||
 (r.canAmend!==undefined&&typeof r.canAmend!=='boolean')||(r.canAmend&&(r.workerId!==actor||r.status!=='pending'||r.supersedesRequestId!==undefined))||
 (r.supersedesRequestId!==undefined&&(!uuid(r.supersedesRequestId)||r.supersedesRequestId===r.id||!Number.isSafeInteger(r.supersedesRequestVersion)||Number(r.supersedesRequestVersion)<1))||
 (r.supersedesRequestId===undefined&&r.supersedesRequestVersion!==undefined)||
 (r.nativeStatus===null?r.nativeVersion!==null:!Number.isSafeInteger(r.nativeVersion)||Number(r.nativeVersion)<1)||
 (r.acknowledgedAt===null?r.acknowledgedNativeVersion!==null:!Number.isFinite(Date.parse(r.acknowledgedAt))||!Number.isSafeInteger(r.acknowledgedNativeVersion)||Number(r.acknowledgedNativeVersion)<1)||
 (r.canAcknowledge&&(r.workerId!==actor||r.nativeStatus!=='active'||r.acknowledgedAt!==null))||
 (r.release!=null&&(!uuid(r.release.id)||!['pending','approved','declined'].includes(r.release.status)||!Number.isSafeInteger(r.release.nativeVersion)||!Number.isFinite(Date.parse(r.release.recordedAt))))||
 (r.canRequestRelease&&(!['draft','active'].includes(r.nativeStatus??'')||r.workerId!==actor||!!r.release))||(r.canReviewRelease&&(!manager||r.workerId===actor||r.release?.status!=='pending'))||(r.canApproveRelease&&(!r.canReviewRelease||r.nativeVersion!==r.release?.nativeVersion))||
 r.canReview!==(manager&&r.workerId!==actor&&r.status==='pending')||r.canWithdraw!==(r.workerId===actor&&r.status==='pending'))throw Error('Scheduling request evidence did not match the current account.');
 return r;
}
export function PetWorkerAbsence({tenantId,manager,ready,reload,workers}:{tenantId:string;manager:boolean;ready:boolean;reload:()=>void;workers:{id:string;label:string}[]}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,manager]),latest=useRef(scope);latest.current=scope;
 const ctlRef=useRef<AbortController|null>(null),[listing,setListing]=useState<{v:Listing;valid:()=>boolean;expires:number}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [from,setFrom]=useState(''),[through,setThrough]=useState(''),[partial,setPartial]=useState(false),[fromTime,setFromTime]=useState(''),[throughTime,setThroughTime]=useState(''),[confirm,setConfirm]=useState(false);
 const [decision,setDecision]=useState<{id:string;version:number;action:'withdraw'|'decline'|'prepare'|'acknowledge'|'request_release'|'approve_release'|'decline_release'}|null>(null);
 const [amendment,setAmendment]=useState<{id:string;version:number}|null>(null);
 const intent=useRef<{commandId:string;from:string;through:string;fromTime:string|null;throughTime:string|null;requestId?:string;expectedVersion?:number}|null>(null);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const current=visible&&listing?.valid()&&listing.expires>Date.now()?listing.v:null;
 useEffect(()=>{const clear=()=>{ctlRef.current?.abort();ctlRef.current=null;setBusy(false);setListing(null);setMessage('');setFrom('');setThrough('');setFromTime('');setThroughTime('');setPartial(false);setConfirm(false);setDecision(null);setAmendment(null);intent.current=null;};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>setListing(old=>old&&old.expires>Date.now()?old:null),1000);
  return()=>{ctlRef.current?.abort();ctlRef.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(query:string,body?:object)=>Promise<unknown>,publish:(v:Listing)=>void)=>Promise<void>){
  if(!visible||!user||!ready||ctlRef.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),valid=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  ctlRef.current=ctl;setBusy(true);setMessage('');setListing(null);setDecision(null);
  const call=async(query:string,body?:object)=>{if(!valid())throw Error('Account changed.');const response=await fetch(endpoint+query,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await response.json() as {error?:unknown};
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!valid())throw Error(typeof raw.error==='string'&&raw.error.length<300?raw.error:'Scheduling request unavailable. Reopen before retrying.');return raw;};
  const publish=(v:Listing)=>{if(v.tenantId!==tenantId||typeof v.canSubmit!=='boolean'||typeof v.more!=='boolean'||!Array.isArray(v.requests)||v.requests.length>50||new Set(v.requests.map(r=>r.id)).size!==v.requests.length)throw Error('Review did not match this organization.');
   v.requests.forEach(r=>checkRow(r,manager,user.id));if(valid())setListing({v,valid,expires:Date.now()+60_000});};
  try{await fn(call,publish);}catch(e){if(valid())setMessage(e instanceof Error?e.message:'Review unavailable.');}finally{if(ctlRef.current===ctl){ctlRef.current=null;setBusy(false);}}
 }
 const open=(queue:'pending'|'history')=>{setAmendment(null);setConfirm(false);void run(async(call,publish)=>publish(await call('?queue='+queue) as Listing));};
 function send(event:FormEvent){event.preventDefault();if(!confirm||!current?.canSubmit)return;
  const fields={from,through:partial?from:through,fromTime:partial?fromTime:null,throughTime:partial?throughTime:null};
  if(!date(fields.from)||!date(fields.through)||fields.from>fields.through||fields.from<=(current.today??'')||
   (partial&&(!hours(fields.fromTime)||!hours(fields.throughTime)||fromTime>=throughTime))){setMessage('Choose a future, ordered local date/time interval.');return;}
  const original=amendment?current.requests.find(r=>r.id===amendment.id&&r.version===amendment.version&&r.canAmend):undefined;if(amendment&&!original)return;
  const link=original?{requestId:original.id,expectedVersion:original.version}:{};
  const old=intent.current,p=old&&JSON.stringify([old.from,old.through,old.fromTime,old.throughTime,old.requestId,old.expectedVersion])===JSON.stringify([fields.from,fields.through,fields.fromTime,fields.throughTime,original?.id,original?.version])?old:{...fields,...link,commandId:crypto.randomUUID()};
  intent.current=p;setConfirm(false);
  void run(async(call,publish)=>{try{await call('',{action:original?'amend':'submit',...p,confirmed:true});}catch{/* Recover exact command without writing again. */}
   const v=await call('?commandId='+p.commandId) as Listing,r=v.requests?.[0];if(v.requests.length!==1||r.commandId!==p.commandId||r.from!==p.from||r.through!==p.through||r.fromTime!==p.fromTime||r.throughTime!==p.throughTime||r.supersedesRequestId!==p.requestId||r.supersedesRequestVersion!==p.expectedVersion)throw Error('Request not confirmed. Reopen before retrying.');
   publish(v);intent.current=null;setAmendment(null);setFrom('');setThrough('');setFromTime('');setThroughTime('');setMessage(original?'Exact old request withdrawn and replacement awaits manager review. No scheduling changes.':'Exact request recorded. Assignments have not been blocked.');});
 }
 function apply(){const d=decision;if(!d||!current)return;const r=current.requests.find(x=>x.id===d.id&&x.version===d.version);if(!r||!(d.action==='withdraw'?r.canWithdraw:d.action==='acknowledge'?r.canAcknowledge:d.action==='request_release'?r.canRequestRelease:d.action==='approve_release'?r.canApproveRelease:d.action==='decline_release'?r.canReviewRelease:r.canReview))return;
  void run(async(call,publish)=>{try{await call('',{action:d.action,requestId:d.id,expectedVersion:d.version,...(d.action==='acknowledge'||d.action==='request_release'?{nativeVersion:r.nativeVersion}:d.action==='approve_release'||d.action==='decline_release'?{nativeVersion:r.release?.nativeVersion,releaseId:r.release?.id}:{}),confirmed:true});}catch{/* Read exact disposition. */}
   const v=await call('?requestId='+d.id) as Listing,s=v.requests?.[0],expected=d.action==='prepare'?'prepared':d.action==='decline'?'declined':'withdrawn';
   if(v.requests.length!==1||s.id!==r.id)throw Error('Decision not confirmed; reopen the exact request.');
   if(d.action==='request_release'||d.action==='approve_release'||d.action==='decline_release'){
    const releaseStatus=d.action==='request_release'?'pending':d.action==='approve_release'?'approved':'declined';
    if(s.version!==r.version||s.release?.status!==releaseStatus||s.release.nativeVersion!==(d.action==='request_release'?r.nativeVersion:r.release?.nativeVersion)||(d.action!=='request_release'&&s.release.id!==r.release?.id)||(d.action==='approve_release'&&s.nativeStatus!=='withdrawn'))throw Error('Release decision not confirmed; reopen exact request.');
    publish(v);setMessage(d.action==='request_release'?'Release requested. Time off and assignments remain unchanged.':d.action==='approve_release'?'Exact native time off withdrawn. Existing visits and classes were not rebooked.':'Release request declined; time off not changed.');if(d.action==='approve_release')reload();return;
   }
   if(d.action==='acknowledge'){if(s.version!==r.version||s.nativeStatus!=='active'||s.acknowledgedNativeVersion!==r.nativeVersion||!s.acknowledgedAt)throw Error('Acknowledgment not confirmed; reopen the exact request.');publish(v);setMessage('Active time off acknowledged; no assignments or payroll changed.');return;}
   if(s.version!==r.version+1||s.status!==expected)throw Error('Decision not confirmed; reopen the exact request.');
   publish(v);setMessage(expected==='prepared'?'Native draft prepared. Review conflicts and activate in Worker time off; no schedule has changed.':'Exact decision recorded.');if(expected==='prepared')reload();});
 }
 if(!visible)return null;
 const label=(id:string)=>workers.find(w=>w.id===id)?.label??'Worker account ending '+id.slice(-8);
 return <details aria-label="Worker time-off requests" style={panel}><summary>Worker time-off requests</summary>
  <p>Qualified workers can request future time away without changing the schedule. A different manager prepares a native time-off draft, resolves affected visits and classes, and activates it in Worker time off.</p>
  <div style={{display:'flex',flexWrap:'wrap',gap:8}}><button type="button" style={button} disabled={!ready||busy} onClick={()=>open('pending')}>Open pending time-off requests</button><button type="button" style={button} disabled={!ready||busy} onClick={()=>open('history')}>Review recent request history</button></div>
  {current?.canSubmit&&<form aria-label="Request time off" onSubmit={send} style={panel}>
   {amendment&&<section style={panel}><strong>Replace exact pending request</strong><p>The prior request is retained in history. One changed pending request replaces it atomically, but requires fresh manager review.</p><button type="button" style={button} disabled={busy} onClick={()=>{setAmendment(null);setFrom('');setThrough('');setFromTime('');setThroughTime('');setPartial(false);setConfirm(false);}}>Cancel replacement draft</button></section>}
   <label>First day off<input type="date" style={field} required min={current.today??undefined} value={from} onChange={e=>{setFrom(e.target.value);setConfirm(false);}}/></label>
   <label><input type="checkbox" checked={partial} onChange={e=>{setPartial(e.target.checked);setConfirm(false);}}/> Part of one local day</label>
   {partial?<><label>From time<input type="time" required style={field} value={fromTime} onChange={e=>{setFromTime(e.target.value);setConfirm(false);}}/></label><label>Available again<input type="time" required style={field} value={throughTime} onChange={e=>{setThroughTime(e.target.value);setConfirm(false);}}/></label></>:<label>Last day off<input type="date" required style={field} min={from} value={through} onChange={e=>{setThrough(e.target.value);setConfirm(false);}}/></label>}
   <small>No personal or medical justification is needed. A request is not approved leave.</small>
   <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I confirm these local dates and times.</label><button type="submit" style={button} disabled={!confirm||busy||!ready}>{amendment?'Submit corrected pending time-off request':'Submit exact time-off request'}</button>
  </form>}
  {current?.more&&<p>Showing the most recent 50 matching requests; additional records exist.</p>}
  {current&&!current.requests.length&&<p>No matching requests.</p>}
  {current?.requests.map(r=><article key={r.id} style={panel} aria-label={'Time-off request '+r.from}><strong>{manager?label(r.workerId)+' | ':''}{r.from} {r.fromTime?r.fromTime+' to '+r.throughTime+' local':r.from===r.through?'all day':'through '+r.through}</strong>
   <p>{r.status==='prepared'?'Native time-off '+r.nativeStatus:r.status==='pending'?'Awaiting manager review':r.status}</p>
   {r.acknowledgedAt&&<p>Worker acknowledged approved time off on {new Date(r.acknowledgedAt).toLocaleString()}.</p>}
   {r.release&&<p>Time-off release request: {r.release.status}. {r.release.status==='pending'?'Existing native time off remains in force until manager approval.':''}</p>}
   {r.canRequestRelease&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>setDecision({id:r.id,version:r.version,action:'request_release'})}>Request release of this time off</button>}
   {r.canReviewRelease&&<div style={{display:'flex',flexWrap:'wrap',gap:8}}>{r.canApproveRelease&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>setDecision({id:r.id,version:r.version,action:'approve_release'})}>Approve release of exact time off</button>}<button type="button" style={button} disabled={busy||!ready} onClick={()=>setDecision({id:r.id,version:r.version,action:'decline_release'})}>Decline release request</button></div>}
   {r.canAcknowledge&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>setDecision({id:r.id,version:r.version,action:'acknowledge'})}>Acknowledge active time off</button>}
   {r.supersedesRequestId&&<p>Corrected pending scheduling request; original request retained in history.</p>}
   {r.canAmend&&<button type="button" style={button} disabled={busy||!ready||!!amendment} onClick={()=>{setAmendment({id:r.id,version:r.version});setFrom(r.from);setThrough(r.through);setPartial(r.fromTime!==null);setFromTime(r.fromTime??'');setThroughTime(r.throughTime??'');setConfirm(false);setDecision(null);}}>Correct my pending request</button>}
   {r.canWithdraw&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>setDecision({id:r.id,version:r.version,action:'withdraw'})}>Withdraw my pending request</button>}
   {r.canReview&&<div style={{display:'flex',flexWrap:'wrap',gap:8}}><button type="button" style={button} disabled={busy||!ready} onClick={()=>setDecision({id:r.id,version:r.version,action:'prepare'})}>Prepare native time-off draft</button><button type="button" style={button} disabled={busy||!ready} onClick={()=>setDecision({id:r.id,version:r.version,action:'decline'})}>Decline request</button></div>}
   {decision?.id===r.id&&decision.version===r.version&&<div role="group" aria-label="Confirm exact request decision"><p>{decision.action==='prepare'?'Create one native manager scheduling draft only. Existing assignments remain unchanged.':decision.action==='withdraw'?'Withdraw this pending request; no schedule changes.':decision.action==='acknowledge'?'Confirm that you saw the exact active approved time-off period. This does not change assignments or payroll.':decision.action==='request_release'?'Ask a manager to withdraw this exact future time off. Nothing changes until approval.':decision.action==='approve_release'?'Withdraw this exact native time-off period. Existing visits and classes are not restored or reassigned.':decision.action==='decline_release'?'Decline this release request. Do not change time off.':'Decline this exact request; no schedule changes.'}</p><button type="button" style={button} disabled={busy||!ready} onClick={apply}>Confirm {decision.action}</button> <button type="button" style={button} onClick={()=>setDecision(null)}>Cancel</button></div>}
  </article>)}
  {message&&<p role="status">{message}</p>}
 </details>;
}
