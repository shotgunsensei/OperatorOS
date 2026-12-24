'use client';
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const proposal=(v:unknown):v is string=>typeof v==='string'&&v.length>=3&&v.length<=80&&/^[\p{L}\p{N} .,'’()&/+-]+$/u.test(v);
type Fact={label:string;selectionPrompt:string|null;plannedStart:string;plannedThrough:string};
type Doc={label:string;availability:'reference_only'};
type Preview={display:Fact[];documents:Doc[]};
type Kind='date_review'|'selection_review';
type Disposition='refer_for_review'|'not_proceeding';
type Option={itemIndex:number;itemDigest:string;kinds:Kind[]};
type RequestRow={id:string;requestId:string;requestDigest:string;itemIndex:number;itemDigest:string;kind:Kind;requestedValue:string;submittedAt:string;
 status:'pending'|Disposition;decision:{id:string;disposition:Disposition;decidedAt:string}|null};
type Changes={changeOptions:Option[];changeRequests:RequestRow[]};
type Grant={grantId:string;expiresAt:string;preview:Preview}&Changes;
type OwnerSubmission={grantId:string;requestId:string;itemIndex:number;itemDigest:string;kind:Kind;requestedValue:string;confirmed:true};
const dispositionText={pending:'Awaiting contractor review',refer_for_review:'Referred for internal review',not_proceeding:'Not proceeding'} as const;
type Prior={id:string;version:number;expiresAt:string;draftId:string;draftSha256:string};
type Review={tenantId:string;projectId:string;recipientId:string;state:'available'|'released'|'expired'|'revoked'|'stale';canRelease:boolean;
 grant:Prior|null;recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};preview?:Preview;
 draftId?:string;draftSha256?:string;priorGrantId?:string|null;changeOptions?:Option[];changeRequests?:RequestRow[]};
const panel={...cardStyle,padding:12,display:'grid',gap:9,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7,padding:8,boxSizing:'border-box'} as const;
const btn={...buttonStyles.secondary,minHeight:44};
const ownerPath='/app/homeowner-schedules';
const modulePath='/api/modules/permit-warranty';
function validPreview(v:unknown):v is Preview{
 const x=v as Preview|null;
 return !!x&&Object.keys(x).length===2&&Array.isArray(x.display)&&x.display.length>=1&&x.display.length<=12&&x.display.every(d=>d&&Object.keys(d).length===4&&
  text(d.label,80)&&(d.selectionPrompt===null||text(d.selectionPrompt,80))&&day(d.plannedStart)&&day(d.plannedThrough)&&d.plannedStart<=d.plannedThrough)&&
  Array.isArray(x.documents)&&x.documents.length<=8&&x.documents.every(d=>d&&Object.keys(d).length===2&&text(d.label,80)&&d.availability==='reference_only');
}
function validChanges(v:unknown,preview:Preview):v is Changes{
 const x=v as Changes|null;
 if(!x||!Array.isArray(x.changeOptions)||x.changeOptions.length!==preview.display.length||
  !x.changeOptions.every((o,i)=>o&&Object.keys(o).length===3&&o.itemIndex===i&&digest(o.itemDigest)&&
   JSON.stringify(o.kinds)===JSON.stringify(preview.display[i].selectionPrompt===null?['date_review']:['date_review','selection_review']))||
  !Array.isArray(x.changeRequests)||x.changeRequests.length>24)return false;
 const rows=x.changeRequests;
 return rows.every(r=>{
  if(!r||Object.keys(r).length!==10||!uuid(r.id)||!uuid(r.requestId)||!digest(r.requestDigest)||!Number.isSafeInteger(r.itemIndex)||
    !digest(r.itemDigest)||!iso(r.submittedAt)||!['pending','refer_for_review','not_proceeding'].includes(r.status))return false;
  const option=x.changeOptions[r.itemIndex],item=preview.display[r.itemIndex];
  return !!option&&!!item&&option.itemDigest===r.itemDigest&&option.kinds.includes(r.kind)&&
    (r.kind==='date_review'?day(r.requestedValue)&&r.requestedValue!==item.plannedStart:proposal(r.requestedValue))&&
    (r.status==='pending'?r.decision===null:!!r.decision&&Object.keys(r.decision).length===3&&uuid(r.decision.id)&&
     r.decision.disposition===r.status&&iso(r.decision.decidedAt)&&r.decision.decidedAt>=r.submittedAt);
 })&&new Set(rows.map(r=>r.id)).size===rows.length&&new Set(rows.map(r=>r.requestId)).size===rows.length&&
  new Set(rows.map(r=>r.itemIndex+':'+r.kind)).size===rows.length;
}
function validGrant(v:unknown):v is Grant{
 const x=v as Grant|null;return !!x&&Object.keys(x).length===5&&uuid(x.grantId)&&iso(x.expiresAt)&&validPreview(x.preview)&&validChanges(x,x.preview);
}
function validReview(v:unknown,tenant:string,project:string,recipient:string):Review|null{
 const x=v as Review|null;
 if(!x||x.tenantId!==tenant||x.projectId!==project||x.recipientId!==recipient||!['available','released','expired','revoked','stale'].includes(x.state)||typeof x.canRelease!=='boolean')return null;
 const g=x.grant;
 if(g!==null&&(!g||!uuid(g.id)||![1,2].includes(g.version)||!iso(g.expiresAt)||!uuid(g.draftId)||!digest(g.draftSha256)))return null;
 if(x.state==='stale')return g&&!x.canRelease?x:null;
 if(x.state==='released'?(!g||g.version!==1||x.canRelease||g.draftId!==x.draftId||g.draftSha256!==x.draftSha256):!x.canRelease)return null;
 return x.recipient?.userId===recipient&&uuid(x.recipient.membershipId)&&uuid(x.recipient.accessId)&&text(x.recipient.name,200)&&text(x.recipient.email,320)&&
  uuid(x.draftId)&&digest(x.draftSha256)&&validPreview(x.preview)&&(x.priorGrantId===null||uuid(x.priorGrantId))&&
  (x.state!=='released'||validChanges(x,x.preview))?x:null;
}
async function readApi(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const res=await fetch(path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||signal.aborted||getActiveTenantId()!==tenant||!res.headers.get('cache-control')?.includes('no-store'))throw Error();
 const result=await res.json();if(signal.aborted||getActiveTenantId()!==tenant)throw Error();return result;
}
function Schedule({value}:{value:Preview}){
 return <><p style={{margin:0}}>Planned dates and selections only; these are not confirmed appointments or change approvals.</p>
  <ol style={{display:'grid',gap:10,paddingLeft:24}}>{value.display.map((d,i)=><li key={i}>
   <strong>{d.label}</strong><div>{d.plannedStart} through {d.plannedThrough}</div>{d.selectionPrompt&&<div>Selection to discuss: {d.selectionPrompt}</div>}
  </li>)}</ol>
  {value.documents.length>0&&<section aria-label="Reviewed document references"><h3>Document references</h3>
   <ul>{value.documents.map((d,i)=><li key={i}>{d.label} · Reference only</li>)}</ul><p>No files are attached or downloadable.</p></section>}</>;
}

function RequestStatus({request,item}:{request:RequestRow;item:Fact}){
 return <div style={{...panel,padding:10}}>
  <strong>{item.label} · {request.kind==='date_review'?'Requested start date':'Requested selection'}</strong>
  <div>{request.requestedValue}</div>
  <div role="status">{dispositionText[request.status]}</div>
  <small>Request {request.id} · {request.submittedAt}</small>
  {request.decision&&<small>Review receipt {request.decision.id} · {request.decision.decidedAt}. No change was authorized.</small>}
 </div>;
}
function ManagerRequests({value,busy,decide}:{value:Review;busy:boolean;decide:(row:RequestRow,d:Disposition)=>void}){
 if(value.state!=='released'||!value.preview||!value.changeRequests)return null;
 const preview=value.preview;
 return <section aria-label="Homeowner change request review" style={panel}>
  <h4>Homeowner change requests</h4>
  <p>Review the exact proposal against this current shared edition. Referral is for separate internal estimate/change-order review only. No draft, approval, price or appointment is created here.</p>
  {!value.changeRequests.length&&<p>No current requests submitted.</p>}
  {value.changeRequests.map(request=><article key={request.id} style={{display:'grid',gap:8}}>
   <RequestStatus request={request} item={preview.display[request.itemIndex]}/>
   {request.status==='pending'&&<form style={{display:'grid',gap:8}} onSubmit={e=>{
    e.preventDefault();const f=new FormData(e.currentTarget),d=f.get('decision');
    if(f.get('confirmed')==='on'&&(d==='refer_for_review'||d==='not_proceeding'))decide(request,d);
   }}>
    <label>Review outcome<select name="decision" style={field} required defaultValue="" disabled={busy}>
     <option value="">Choose an internal outcome</option><option value="refer_for_review">Refer for internal review</option><option value="not_proceeding">Not proceeding</option>
    </select></label>
    <label><input type="checkbox" name="confirmed" required disabled={busy}/> I reviewed this exact homeowner request and confirm this is not an authorization to change the job.</label>
    <button type="submit" style={btn} disabled={busy}>Record request decision</button>
   </form>}
  </article>)}
 </section>;
}
function RequestItem({grant,option,busy,submit}:{grant:Grant;option:Option;busy:boolean;submit:(v:OwnerSubmission)=>void}){
 const item=grant.preview.display[option.itemIndex];
 const rows=grant.changeRequests.filter(r=>r.itemIndex===option.itemIndex);
 const remaining=option.kinds.filter(k=>!rows.some(r=>r.kind===k));
 const [choice,setChoice]=useState<Kind>(remaining[0]??'date_review');
 const kind=remaining.includes(choice)?choice:remaining[0];
 return <div style={{...panel,padding:10}} aria-label={'Request a change for '+item.label}>
  <strong>{item.label}</strong>
  {rows.map(r=><RequestStatus key={r.id} request={r} item={item}/>)}
  {kind&&<form key={kind} style={{display:'grid',gap:8}} onSubmit={e=>{
   e.preventDefault();const f=new FormData(e.currentTarget),value=String(f.get('value')??'').trim();
   if(f.get('confirmed')!=='on'||!(kind==='date_review'?day(value)&&value!==item.plannedStart:proposal(value)))return;
   submit({grantId:grant.grantId,requestId:crypto.randomUUID(),itemIndex:option.itemIndex,itemDigest:option.itemDigest,kind,requestedValue:value,confirmed:true});
  }}>
   <label>Request type<select style={field} value={kind} disabled={busy} onChange={e=>setChoice(e.target.value as Kind)}>
    {remaining.map(k=><option key={k} value={k}>{k==='date_review'?'Ask to review the planned start date':'Ask to review a selection'}</option>)}
   </select></label>
   {kind==='date_review'?<label>Proposed start date<input type="date" name="value" style={field} required disabled={busy}/></label>:
    <label>Requested selection<input name="value" style={field} required minLength={3} maxLength={80} disabled={busy} autoComplete="off"/></label>}
   <label><input type="checkbox" name="confirmed" required disabled={busy}/> I understand this is a request for review, not an approved change or appointment.</label>
   <button type="submit" style={btn} disabled={busy}>Submit change request</button>
  </form>}
 </div>;
}

export function HomeownerScheduleRelease({tenantId,projectId,revision,ready}:{tenantId:string;projectId:string;revision:string;ready:boolean}){
 const {user,captureIdentity}=useAuth();
 const [enabled,setEnabled]=useState(false),[recipient,setRecipient]=useState(''),[review,setReview]=useState<Review|null>(null);
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null),recipientId=recipient.trim().toLowerCase();
 const endpoint=modulePath+'/projects/'+encodeURIComponent(projectId)+'/homeowner-schedule-stage/release';
 const scope=JSON.stringify([tenantId,projectId,user?.id,recipientId,revision,ready]);const latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  setEnabled(false);if(!ready||!user||getActiveTenantId()!==tenantId)return;
  const ctl=new AbortController(),current=captureIdentity(user);
  void readApi(tenantId,endpoint+'/availability',ctl.signal).then(r=>{
   if(current()&&!ctl.signal.aborted&&r.tenantId===tenantId&&r.projectId===projectId&&r.enabled===true)setEnabled(true);
  }).catch(()=>{});
  return ()=>ctl.abort();
 },[tenantId,projectId,endpoint,user,ready,captureIdentity]);
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setReview(null);setBusy(false);setConfirmed(false);setMessage('');};clear();
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  const timer=window.setInterval(()=>{if(document.visibilityState!=='visible')clear();},1000);
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);running.current?.abort();running.current=null;};
 },[scope,user]);
 const v=review&&review.recipientId===recipientId&&review.tenantId===tenantId&&review.projectId===projectId?review:null;
 async function run(action:'review'|'release'|'revoke'|'decide',target?:RequestRow,decision?:Disposition){
  if(!enabled||!ready||!uuid(recipientId)||!user||running.current||getActiveTenantId()!==tenantId)return;
  if(action==='release'&&(!confirmed||!v?.canRelease||!v.recipient||!v.draftId||!v.draftSha256))return;
  if(action==='revoke'&&(!confirmed||!v?.grant||v.grant.version!==1))return;
  if(action==='decide'&&(!v?.grant||v.state!=='released'||!target||!decision||target.status!=='pending'||!v.changeRequests?.some(r=>r.id===target.id&&r.requestDigest===target.requestDigest&&r.status==='pending')))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctl;
  setReview(null);setConfirmed(false);setBusy(true);setMessage('');
  const current=()=>!ctl.signal.aborted&&identity()&&latest.current===original&&getActiveTenantId()===tenantId;
  try{
   if(action==='release')try{await readApi(tenantId,endpoint,ctl.signal,{action,recipientId,membershipId:v!.recipient!.membershipId,accessId:v!.recipient!.accessId,
    draftId:v!.draftId,draftSha256:v!.draftSha256,priorGrantId:v!.priorGrantId,confirmed:true});}catch{/* exact authoritative read; never retry write */}
   if(action==='revoke')try{await readApi(tenantId,endpoint,ctl.signal,{action,recipientId,grantId:v!.grant!.id,expectedVersion:v!.grant!.version,confirmed:true});}catch{/* exact read */}
   if(action==='decide')try{await readApi(tenantId,endpoint+'/change-requests',ctl.signal,{recipientId,grantId:v!.grant!.id,requestId:target!.id,requestDigest:target!.requestDigest,disposition:decision,confirmed:true});}catch{/* exact read, never retry write */}
   const result=validReview(await readApi(tenantId,endpoint+'?'+new URLSearchParams({recipientId}),ctl.signal),tenantId,projectId,recipientId);
   if(!current())return;if(!result)throw Error();setReview(result);
   if(action==='release')setMessage(result.state==='released'&&result.grant?.draftId===v?.draftId&&result.grant?.draftSha256===v?.draftSha256?
    'Exact homeowner schedule access released. No message was sent.':'Release not confirmed. Recheck before another action.');
   else if(action==='revoke')setMessage(result.grant?.id===v?.grant?.id&&result.grant?.version===2?'Exact homeowner schedule access revoked.':'Revocation not confirmed. Recheck before another action.');
   else if(action==='decide')setMessage(result.state==='released'&&result.grant?.id===v?.grant?.id&&result.changeRequests?.some(r=>r.id===target?.id&&r.requestDigest===target?.requestDigest&&r.status===decision&&r.decision)?
    'Exact request decision recorded. No change was authorized.':'Decision not confirmed. Recheck before another action.');
   else if(result.state==='stale')setMessage('The prior authorization is stale. Current schedule details are withheld.');
  }catch{if(current())setMessage('The exact project, recipient and schedule could not be verified. No action confirmed.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 if(!enabled)return null;
 return <section style={panel} aria-label="Verified homeowner schedule access">
  <h3>Share exact reviewed schedule</h3>
  <p>Authorize one existing, independently verified homeowner account for this project's current staged edition. Access expires after seven days; changed source records are withheld. Use only a viewer with no ordinary Permit &amp; Warranty module access.</p>
  <label>Existing homeowner account user ID<input style={field} value={recipient} maxLength={36} autoComplete="off" disabled={busy||!ready}
   onChange={e=>{setRecipient(e.target.value);setReview(null);setConfirmed(false);}}/></label>
  <button type="button" style={btn} disabled={!uuid(recipientId)||busy||!ready} onClick={()=>void run('review')}>Check recipient and schedule</button>
  {v&&<>
   {v.recipient&&v.preview&&<><p>Verified account: {v.recipient.name} · {v.recipient.email}</p><Schedule value={v.preview}/></>}
   {v.grant&&<p>Authorization: {v.state} · Expires {v.grant.expiresAt}</p>}
   {v.canRelease&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>
    I independently confirmed this account is authorized for this exact job and approve only the displayed homeowner-safe wording.</label>
    <button type="button" style={buttonStyles.primary} disabled={!confirmed||busy||!ready} onClick={()=>void run('release')}>Release exact homeowner schedule</button></>}
   {!v.canRelease&&v.grant?.version===1&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>
    I confirm withdrawing this exact authorization.</label>
    <button type="button" style={btn} disabled={!confirmed||busy||!ready} onClick={()=>void run('revoke')}>Revoke exact homeowner schedule</button></>}
   <ManagerRequests value={v} busy={busy} decide={(row,d)=>void run('decide',row,d)}/>
   {v.state==='released'&&<p>Homeowner sign-in: <Link href={ownerPath}>Open private schedule page</Link>. The same link requires the verified account and selected organization; it grants no access by itself.</p>}
  </>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
export default function HomeownerSchedulePortal(){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading,tenants,switchTenant}=useTenant();
 const tenant=activeTenant?.id??'';
 const [saved,setSaved]=useState<{grants:Grant[];current:()=>boolean;cutoff:number}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null),scope=JSON.stringify([tenant,user?.id,activeRole]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setSaved(null);setBusy(false);setMessage('');};clear();
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.cutoff&&old.grants.every(g=>Date.parse(g.expiresAt)>Date.now())?old:null),1000);
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);running.current?.abort();running.current=null;};
 },[scope,user]);
 const shown=saved&&saved.current()&&Date.now()<saved.cutoff&&activeRole==='viewer'&&getActiveTenantId()===tenant?
  saved.grants.filter(g=>Date.parse(g.expiresAt)>Date.now()):null;
 async function reload(submission?:OwnerSubmission){
  if(!user||!tenant||activeRole!=='viewer'||running.current||getActiveTenantId()!==tenant)return;
  if(submission&&!shown?.some(g=>g.grantId===submission.grantId&&g.changeOptions.some(o=>o.itemIndex===submission.itemIndex&&o.itemDigest===submission.itemDigest&&o.kinds.includes(submission.kind))&&
   !g.changeRequests.some(r=>r.itemIndex===submission.itemIndex&&r.kind===submission.kind)))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctl;
  setSaved(null);setBusy(true);setMessage('');
  const current=()=>identity()&&!ctl.signal.aborted&&latest.current===original&&getActiveTenantId()===tenant;
  try{
   if(submission)try{await readApi(tenant,modulePath+'/homeowner-schedules/change-requests',ctl.signal,submission);}catch{/* exact read, no resend */}
   const r=await readApi(tenant,modulePath+'/homeowner-schedules',ctl.signal);
   if(!r||r.tenantId!==tenant||r.recipientId!==user.id||!Array.isArray(r.grants)||r.grants.length>200||
      !r.grants.every(validGrant)||new Set(r.grants.map((x:Grant)=>x.grantId)).size!==r.grants.length)throw Error();
   if(!current())return;setSaved({grants:r.grants,current,cutoff:Date.now()+60_000});
   if(submission)setMessage(r.grants.some((g:Grant)=>g.grantId===submission.grantId&&g.changeRequests.some(x=>x.requestId===submission.requestId&&x.itemIndex===submission.itemIndex&&x.itemDigest===submission.itemDigest&&x.kind===submission.kind&&x.requestedValue===submission.requestedValue))?
    'Exact change request recorded. No change was authorized.':'Request not confirmed. Recheck before another action.');
  }catch{if(current())setMessage('No current homeowner schedule could be verified. Select the correct organization or ask your contractor to review access.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 return <main style={{maxWidth:'44rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:14,minWidth:0}}>
  <h1>My homeowner schedules</h1>
  <p>Only current planned dates and reviewed selections and document labels explicitly shared to your verified account appear here.</p>
  {user&&<label>Organization<select style={field} value={tenant} disabled={busy||loading} onChange={e=>{setSaved(null);void switchTenant(e.target.value);}}>
   <option value="">Choose organization</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  <button type="button" style={buttonStyles.primary} disabled={!user||!tenant||activeRole!=='viewer'||loading||authLoading||busy} onClick={()=>void reload()}>Load my schedules</button>
  {message&&<p role="status">{message}</p>}
  {!shown&&<p style={{color:semantic.textMuted}}>Check current access. Schedules clear after one minute, disconnect, leaving this view or organization change.</p>}
  {shown?.length===0&&<p>No current homeowner schedules are available for this account.</p>}
  {shown?.map(g=><article key={g.grantId} style={panel} aria-label="Shared homeowner schedule"><Schedule value={g.preview}/>
   <p>Authorization expires: {g.expiresAt}</p><section aria-label="Request a change" style={{display:'grid',gap:10}}><h3>Request review</h3>
    <p>Ask the contractor to review one planned date or selection. Submitting never changes your schedule, prices or contract.</p>
    {g.changeOptions.map(o=><RequestItem key={o.itemDigest} grant={g} option={o} busy={busy} submit={v=>void reload(v)}/>)}</section></article>)}
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
