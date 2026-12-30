'use client';
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {HomeownerViewedReceipt} from './HomeownerViewedReceipt';
import {HomeownerDefectPortal} from './HomeownerDefectIntake';
import {estimateDollarsToCents} from './field-service-reports';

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
 status:'pending'|Disposition;decision:{id:string;disposition:Disposition;decidedAt:string}|null;
 handoff:{id:string;recordedAt:string;state:'draft_recorded'|'historical'}|null;
 nativeDraftId?:string;recovery?:{commandId:string;commandSalt:string;commandDigest:string}};
type Estimate={id:string;version:number;estimateDigest:string;title:string;baselineCents:number};
type NativeInput={estimateId:string;estimateVersion:number;estimateDigest:string;title:string;scope:string;reason:string;costDeltaCents:string;scheduleDeltaDays:string};
type NativeCommand={recipientId:string;grantId:string;requestId:string;requestDigest:string;decisionId:string;commandId:string}&NativeInput&{confirmed:true};
type Changes={changeOptions:Option[];changeRequests:RequestRow[]};
type Grant={grantId:string;expiresAt:string;preview:Preview}&Changes;
type OwnerSubmission={grantId:string;requestId:string;itemIndex:number;itemDigest:string;kind:Kind;requestedValue:string;confirmed:true};
const dispositionText={pending:'Awaiting contractor review',refer_for_review:'Referred for internal review',not_proceeding:'Not proceeding'} as const;
type Prior={id:string;version:number;expiresAt:string;draftId:string;draftSha256:string};
type Review={tenantId:string;projectId:string;recipientId:string;state:'available'|'released'|'expired'|'revoked'|'stale';canRelease:boolean;
 grant:Prior|null;recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};preview?:Preview;
 draftId?:string;draftSha256?:string;priorGrantId?:string|null;changeOptions?:Option[];changeRequests?:RequestRow[];estimateOptions?:Estimate[]};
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
function validChanges(v:unknown,preview:Preview,manager=false):v is Changes{
 const x=v as Changes|null;
 if(!x||!Array.isArray(x.changeOptions)||x.changeOptions.length!==preview.display.length||
  !x.changeOptions.every((o,i)=>o&&Object.keys(o).length===3&&o.itemIndex===i&&digest(o.itemDigest)&&
   JSON.stringify(o.kinds)===JSON.stringify(preview.display[i].selectionPrompt===null?['date_review']:['date_review','selection_review']))||
  !Array.isArray(x.changeRequests)||x.changeRequests.length>24)return false;
 const rows=x.changeRequests;
 return rows.every(r=>{
  if(!r||Object.keys(r).length!==11+(manager&&r.nativeDraftId?1:0)+(manager&&r.recovery?1:0)||!uuid(r.id)||!uuid(r.requestId)||!digest(r.requestDigest)||!Number.isSafeInteger(r.itemIndex)||
    !digest(r.itemDigest)||!iso(r.submittedAt)||!['pending','refer_for_review','not_proceeding'].includes(r.status))return false;
  if(!manager&&(r.nativeDraftId!==undefined||r.recovery!==undefined))return false;
  if(r.handoff===null){if(r.nativeDraftId!==undefined||r.recovery!==undefined)return false;}
  else if(!r.handoff||Object.keys(r.handoff).length!==3||r.status!=='refer_for_review'||!r.decision||!uuid(r.handoff.id)||!iso(r.handoff.recordedAt)||
     r.handoff.recordedAt<r.decision.decidedAt||!['draft_recorded','historical'].includes(r.handoff.state)||manager&&!uuid(r.nativeDraftId))return false;
  if(r.recovery!==undefined&&(!r.recovery||Object.keys(r.recovery).length!==3||!uuid(r.recovery.commandId)||!digest(r.recovery.commandSalt)||!digest(r.recovery.commandDigest)))return false;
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
function validEstimates(v:unknown):v is Estimate[]{
 return Array.isArray(v)&&v.length<=50&&v.every(e=>e&&Object.keys(e).length===5&&uuid(e.id)&&Number.isSafeInteger(e.version)&&e.version>0&&
  digest(e.estimateDigest)&&text(e.title,160)&&Number.isSafeInteger(e.baselineCents)&&e.baselineCents>=1&&e.baselineCents<=999_999_999)&&new Set(v.map(e=>e.id)).size===v.length;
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
  (x.state!=='released'||validChanges(x,x.preview,true)&&validEstimates(x.estimateOptions))?x:null;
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
   <ul>{value.documents.map((d,i)=><li key={i}>{d.label} · Reference only</li>)}</ul><p>These labels do not grant file access. Separately authorized originals appear under Shared documents.</p></section>}</>;
}

function RequestStatus({request,item}:{request:RequestRow;item:Fact}){
 return <div style={{...panel,padding:10}}>
  <strong>{item.label} · {request.kind==='date_review'?'Requested start date':'Requested selection'}</strong>
  <div>{request.requestedValue}</div>
  <div role="status">{dispositionText[request.status]}</div>
  <small>Request {request.id} · {request.submittedAt}</small>
  {request.decision&&<small>Review receipt {request.decision.id} · {request.decision.decidedAt}. No change was authorized.</small>}
  {request.handoff&&<small>{request.handoff.state==='draft_recorded'?'Contractor recorded an internal proposal draft.':'Previous internal draft handoff is historical; no current exact draft is confirmed.'} Receipt {request.handoff.id} · {request.handoff.recordedAt}. No price, date or contract change was authorized by this handoff.</small>}
 </div>;
}

const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
function impact(value:string){
 const raw=value.trim();const abs=estimateDollarsToCents(raw.replace(/^-/,''));
 return raw.startsWith('-')&&abs!=='0'?'-'+abs:abs;
}
async function commandProof(salt:string,command:NativeCommand){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([salt,command])));
 return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
function NativeDraftForm({request,estimates,busy,submit}:{request:RequestRow;estimates:Estimate[];busy:boolean;submit:(r:RequestRow,i:NativeInput)=>void}){
 const [estimateId,setEstimateId]=useState(''),[cost,setCost]=useState(''),[days,setDays]=useState(''),[error,setError]=useState('');
 const choice=estimates.find(e=>e.id===estimateId);
 let delta:string|null=null;try{if(cost.trim())delta=impact(cost);}catch{}
 const total=choice&&delta!==null?choice.baselineCents+Number(delta):null;
 const valid=!!choice&&delta!==null&&total!==null&&total>=1&&total<=999_999_999&&/^(0|-?[1-9][0-9]{0,3})$/.test(days)&&Math.abs(Number(days))<=730;
 return <section aria-label="Create linked internal change-order draft" style={panel}>
  <h5>Native change-order draft</h5>
  <p>Select the exact accepted same-job estimate and explicitly review both cost and schedule impact. The homeowner's request is copied into the draft scope; no job change is approved or applied.</p>
  {!estimates.length?<p>No eligible accepted estimate is available. Record or review an accepted estimate in Job estimates first.</p>:
   <form style={{display:'grid',gap:8}} onSubmit={e=>{
    e.preventDefault();setError('');const f=new FormData(e.currentTarget);
    if(!valid||!choice||delta===null||f.get('confirmed')!=='on'){setError('Choose the accepted estimate and enter exact valid impacts.');return;}
    const title=String(f.get('title')??'').trim(),scope=String(f.get('scope')??'').trim(),reason=String(f.get('reason')??'').trim();
    if(title.length<2||scope.length<3||reason.length<3){setError('Enter reviewed draft title, scope, and reason.');return;}
    submit(request,{estimateId:choice.id,estimateVersion:choice.version,estimateDigest:choice.estimateDigest,title,scope,reason,costDeltaCents:delta,scheduleDeltaDays:days});
   }}>
    <label>Handoff accepted estimate<select style={field} value={estimateId} required disabled={busy} onChange={e=>setEstimateId(e.target.value)}>
     <option value="">Choose exact accepted estimate</option>{estimates.map(e=><option key={e.id} value={e.id}>{e.title} · {money(e.baselineCents)} · v{e.version}</option>)}
    </select></label>
    <label>Linked proposal title<input name="title" style={field} minLength={2} maxLength={160} required disabled={busy}/></label>
    <label>Contractor-reviewed scope<textarea name="scope" style={field} minLength={3} maxLength={1000} required disabled={busy}/></label>
    <label>Internal draft reason<textarea name="reason" style={field} minLength={3} maxLength={550} required disabled={busy}/></label>
    <label>Reviewed cost impact in USD<input style={field} inputMode="decimal" value={cost} required disabled={busy} onChange={e=>setCost(e.target.value)} placeholder="Enter 0.00 if explicitly no impact"/></label>
    <label>Reviewed whole-day impact<input style={field} type="number" min={-730} max={730} step={1} required value={days} disabled={busy} onChange={e=>setDays(e.target.value)}/></label>
    {valid&&choice&&total!==null&&<p>Accepted {money(choice.baselineCents)} · Proposed {money(total)} · {days} whole day(s). This is an internal comparison only.</p>}
    {error&&<p role="alert">{error}</p>}
    <label><input type="checkbox" name="confirmed" required disabled={busy}/> I reviewed this exact referral, estimate, scope and impacts, and authorize creating only an internal draft.</label>
    <button type="submit" style={btn} disabled={busy||!valid}>Create linked native draft</button>
   </form>}
 </section>;
}

function ManagerRequests({value,busy,decide,createDraft,openNative}:{value:Review;busy:boolean;decide:(row:RequestRow,d:Disposition)=>void;
 createDraft:(row:RequestRow,input:NativeInput)=>void;openNative?:()=>void}){
 if(value.state!=='released'||!value.preview||!value.changeRequests)return null;
 const preview=value.preview;
 return <section aria-label="Homeowner change request review" style={panel}>
  <h4>Homeowner change requests</h4>
  <p>Review the exact proposal against this current shared edition. Referral alone does not create a draft. A separate confirmed native draft handoff requires an accepted estimate and reviewed impacts. Existing approval remains independent.</p>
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
   {request.status==='refer_for_review'&&!request.handoff&&<NativeDraftForm request={request} estimates={value.estimateOptions??[]} busy={busy} submit={createDraft}/>}
   {request.handoff&&<p>Linked native record: {request.nativeDraftId}. {openNative&&<button type="button" style={btn} disabled={busy} onClick={openNative}>Open change-order planning</button>}</p>}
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

function RequestBatch({grant,busy,submit}:{grant:Grant;busy:boolean;submit:(v:OwnerSubmission[])=>void}){
 const [open,setOpen]=useState(false),[error,setError]=useState('');
 const eligible=grant.changeOptions.flatMap(option=>option.kinds.filter(k=>!grant.changeRequests.some(r=>r.itemIndex===option.itemIndex&&r.kind===k)).map(kind=>({option,kind,item:grant.preview.display[option.itemIndex]})));
 if(eligible.length<2)return null;
 return <section aria-label="Prepare several change requests" style={panel}>
  <button type="button" style={btn} disabled={busy} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Close grouped request form':'Prepare several changes together'}</button>
  {open&&<form style={{display:'grid',gap:8}} onSubmit={e=>{
   e.preventDefault();setError('');const data=new FormData(e.currentTarget),chosen:OwnerSubmission[]=[];
   for(const {option,kind,item} of eligible){
    const value=String(data.get(option.itemIndex+':'+kind)??'').trim();if(!value)continue;
    if(!(kind==='date_review'?day(value)&&value!==item.plannedStart:proposal(value))){setError('Check the proposed date or selection on each chosen line.');return;}
    chosen.push({grantId:grant.grantId,requestId:crypto.randomUUID(),itemIndex:option.itemIndex,itemDigest:option.itemDigest,kind,requestedValue:value,confirmed:true});
   }
   if(chosen.length<2||chosen.length>12||data.get('confirmed')!=='on'){setError('Enter two to twelve requests and confirm the exact group.');return;}
   submit(chosen);
  }}>
   <p>Fill only the dates or selections you want reviewed. All entered requests are recorded together or none are.</p>
   {eligible.map(({option,kind,item})=><label key={option.itemIndex+':'+kind}>{item.label} / {kind==='date_review'?'Proposed date':'Requested selection'}
    <input name={option.itemIndex+':'+kind} style={field} type={kind==='date_review'?'date':'text'} maxLength={kind==='selection_review'?80:undefined} disabled={busy} autoComplete="off"/>
   </label>)}
   {error&&<p role="alert">{error}</p>}
   <label><input type="checkbox" name="confirmed" required disabled={busy}/> I reviewed this group of requests; none approves a change or appointment.</label>
   <button type="submit" style={btn} disabled={busy}>Submit grouped change requests</button>
  </form>}
 </section>;
}

type FilePin={id:string;version:number;attachmentVersion:number;sha256:string};
type Candidate=FilePin&{purpose:string;mimeType:string;sizeBytes:number};
type ReleasedFile={id:string;pin:FilePin;status:'released'|'revoked'|'withheld';purpose?:string;mimeType?:string;sizeBytes?:number;commandId?:string;revokeCommandId?:string|null};
function SharedJobDocuments({tenantId,grantId,recipientId,expiresAt,managerEndpoint,current}:{tenantId:string;grantId:string;recipientId:string;expiresAt:string;managerEndpoint?:string;current:()=>boolean}){
 const {user,captureIdentity}=useAuth(),[candidates,setCandidates]=useState<Candidate[]>([]),[rows,setRows]=useState<ReleasedFile[]>([]),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[checked,setChecked]=useState(false),[selected,setSelected]=useState('');
 const active=useRef<AbortController|null>(null),live=useRef(current);live.current=current;
 const path=managerEndpoint?managerEndpoint+'/files':modulePath+'/homeowner-schedules/files';
 const query=new URLSearchParams(managerEndpoint?{grantId,recipientId}:{grantId});
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setRows([]);setCandidates([]);setChecked(false);setSelected('');setBusy(false);};const timer=window.setInterval(()=>{if(!live.current()||Date.now()>=Date.parse(expiresAt)||document.visibilityState!=='visible')clear();},1000);
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);
  return()=>{window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);active.current?.abort();};
 },[grantId,tenantId,recipientId,expiresAt]);
 function valid(r:any){return r&&r.grantId===grantId&&r.recipientId===recipientId&&Array.isArray(r.releases)&&r.releases.length<=32&&r.releases.every((x:ReleasedFile)=>uuid(x.id)&&uuid(x.pin?.id)&&digest(x.pin?.sha256)&&Number.isInteger(x.pin?.version)&&Number.isInteger(x.pin?.attachmentVersion)&&['released','revoked','withheld'].includes(x.status));}
 async function run(action?:'release'|'revoke',target?:ReleasedFile){
  if(!user||!live.current()||active.current||Date.now()>=Date.parse(expiresAt))return;
  const ctl=new AbortController(),identity=captureIdentity(user),chosen=candidates.find(c=>c.id===selected);active.current=ctl;setBusy(true);setMessage('');
  const fresh=()=>identity()&&getActiveTenantId()===tenantId&&live.current()&&navigator.onLine&&document.visibilityState==='visible'&&!ctl.signal.aborted&&Date.now()<Date.parse(expiresAt);
  try{let commandId:string|undefined;
   if(action){if(!managerEndpoint||!checked||(!target&&!chosen))throw Error();commandId=crypto.randomUUID();
    const body=action==='revoke'?{action,recipientId,grantId,releaseId:target!.id,commandId,confirmed:true}:{action,recipientId,grantId,pin:{id:chosen!.id,version:chosen!.version,attachmentVersion:chosen!.attachmentVersion,sha256:chosen!.sha256},commandId,confirmed:true};
    try{await readApi(tenantId,path,ctl.signal,body);}catch{/* exact read only */}
   }
   const r=await readApi(tenantId,path+'?'+query,ctl.signal);if(!fresh()||!valid(r))throw Error();
   setRows(r.releases);setCandidates(managerEndpoint&&Array.isArray(r.candidates)?r.candidates.filter((c:Candidate)=>uuid(c.id)&&digest(c.sha256)&&Number.isInteger(c.version)&&Number.isInteger(c.attachmentVersion)):[]);setChecked(false);setSelected('');
   if(action)setMessage(r.releases.some((x:ReleasedFile)=>action==='release'?x.commandId===commandId&&x.status==='released':x.id===target?.id&&x.status==='revoked'&&x.revokeCommandId===commandId)?'Exact authorization recorded.':'Action not confirmed; review current authorization.');
  }catch{if(fresh()){setRows([]);setCandidates([]);setMessage('Document authorization unavailable. No new action confirmed.');}}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 async function download(row:ReleasedFile){
  if(!user||managerEndpoint||!live.current()||active.current||row.status!=='released'||!row.mimeType||!row.sizeBytes)return;
  const ctl=new AbortController(),identity=captureIdentity(user);active.current=ctl;setBusy(true);setMessage('');
  const fresh=()=>identity()&&getActiveTenantId()===tenantId&&live.current()&&!ctl.signal.aborted&&navigator.onLine&&Date.now()<Date.parse(expiresAt)&&document.visibilityState==='visible';
  let bytes:Uint8Array|undefined;
  try{const q=new URLSearchParams({grantId,sha256:row.pin.sha256}),r=await fetch(path+'/'+row.id+'/download?'+q,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});
   if(!fresh()||!r.ok||r.headers.get('content-type')!==row.mimeType||!r.headers.get('cache-control')?.includes('no-store'))throw Error();bytes=new Uint8Array(await r.arrayBuffer());
   if(bytes.length!==row.sizeBytes||Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes.buffer as ArrayBuffer)),x=>x.toString(16).padStart(2,'0')).join('')!==row.pin.sha256)throw Error();
   const reread=await readApi(tenantId,path+'?'+query,ctl.signal);if(!fresh()||!valid(reread)||!reread.releases.some((x:ReleasedFile)=>x.id===row.id&&x.status==='released'&&JSON.stringify(x.pin)===JSON.stringify(row.pin)))throw Error();
   const url=URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer],{type:row.mimeType})),a=document.createElement('a');a.href=url;a.download='homeowner-document.'+(row.mimeType==='application/pdf'?'pdf':row.mimeType==='image/png'?'png':'jpg');a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch{if(fresh())setMessage('Exact authorized original unavailable. Nothing downloaded.');}finally{bytes?.fill(0);if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 return <section style={panel} aria-label="Shared job documents"><h3>Shared documents</h3><p>{managerEndpoint?'Only reviewed current certificates, manuals and issued permits may be released. Verify the recipient and file content first. No notification or public link is created.':'Download only the exact original specifically released to your account.'}</p>
 <button style={btn} disabled={busy} onClick={()=>void run()}>Check current documents</button>
 {managerEndpoint&&candidates.length>0&&<label>Reviewed original<select style={field} value={selected} onChange={e=>{setSelected(e.target.value);setChecked(false);}}><option value="">Choose document</option>{candidates.map(c=><option key={c.id} value={c.id}>{c.purpose} · {c.sha256.slice(0,12)}</option>)}</select></label>}
 {managerEndpoint&&(candidates.length>0||rows.length>0)&&<label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> Confirm the exact recipient and release or withdrawal.</label>}
 {managerEndpoint&&selected&&<button style={buttonStyles.primary} disabled={busy||!checked} onClick={()=>void run('release')}>Release selected file</button>}
 {rows.map(r=><div key={r.id}><strong>{r.purpose??'Previously authorized document'}</strong> · {r.status} · {r.pin.sha256.slice(0,12)} {managerEndpoint&&r.status!=='revoked'?<button style={btn} disabled={!checked||busy} onClick={()=>void run('revoke',r)}>Withdraw access</button>:!managerEndpoint&&r.status==='released'?<button style={btn} disabled={busy} onClick={()=>void download(r)}>Download original</button>:null}</div>)}
 {message&&<p role="status">{message}</p>}</section>;
}
export function HomeownerScheduleRelease({tenantId,projectId,revision,ready,openNative}:{tenantId:string;projectId:string;revision:string;ready:boolean;openNative?:()=>void}){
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

 async function runNative(target:RequestRow,input:NativeInput){
  if(!enabled||!ready||!user||running.current||getActiveTenantId()!==tenantId||v?.state!=='released'||!v.grant||
     target.status!=='refer_for_review'||!target.decision||target.handoff||!v.changeRequests?.some(r=>r.id===target.id&&r.requestDigest===target.requestDigest&&r.decision?.id===target.decision?.id&&!r.handoff)||
     !v.estimateOptions?.some(e=>e.id===input.estimateId&&e.version===input.estimateVersion&&e.estimateDigest===input.estimateDigest))return;
  const command:NativeCommand={recipientId,grantId:v.grant.id,requestId:target.id,requestDigest:target.requestDigest,decisionId:target.decision.id,
   commandId:crypto.randomUUID(),estimateId:input.estimateId,estimateVersion:input.estimateVersion,estimateDigest:input.estimateDigest,
   title:input.title,scope:input.scope,reason:input.reason,costDeltaCents:input.costDeltaCents,scheduleDeltaDays:input.scheduleDeltaDays,confirmed:true};
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctl;
  setBusy(true);setMessage('');setConfirmed(false);
  const current=()=>!ctl.signal.aborted&&identity()&&latest.current===original&&getActiveTenantId()===tenantId;
  let refused=false;
  try{
   try{
    const res=await fetch(endpoint+'/change-requests/native-draft',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,
     headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command)});
    refused=!res.ok&&[400,401,403,404,409,422].includes(res.status);
   }catch{/* unknown committed state: exact GET only, never resend */}
   const result=validReview(await readApi(tenantId,endpoint+'?'+new URLSearchParams({recipientId}),ctl.signal),tenantId,projectId,recipientId);
   if(!current())return;if(!result)throw Error();
   const found=result.changeRequests?.find(r=>r.id===target.id&&r.requestDigest===target.requestDigest&&r.decision?.id===target.decision?.id);
   const proof=found?.recovery;
   const verified=!refused&&result.state==='released'&&result.grant?.id===command.grantId&&found?.handoff?.state==='draft_recorded'&&
     uuid(found.nativeDraftId)&&proof?.commandId===command.commandId&&await commandProof(proof.commandSalt,command)===proof.commandDigest;
   if(!current())return;setReview(result);
   setMessage(verified?'Exact linked native draft recorded. No change was authorized.':
      refused?'Draft command refused. Review the current facts before another action.':'Native draft not confirmed. Recheck the exact authorization before trying another action.');
  }catch{if(current()){setReview(null);setMessage('Native draft not confirmed. Recheck the exact authorization before another action.');}}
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
   {v.state==='released'&&v.grant&&v.preview&&user&&<HomeownerViewedReceipt key={v.grant.id} tenantId={tenantId} grantId={v.grant.id} preview={v.preview} expiresAt={v.grant.expiresAt} current={()=>latest.current===scope&&captureIdentity(user)()} managerEndpoint={endpoint+'/viewed-receipt'} recipientId={recipientId} disabled={busy}/>}
   {v.state==='released'&&v.grant&&v.recipient&&<SharedJobDocuments key={'files:'+v.grant.id} managerEndpoint={endpoint} tenantId={tenantId} grantId={v.grant.id} recipientId={recipientId} expiresAt={v.grant.expiresAt} current={()=>latest.current===scope&&!!user&&captureIdentity(user)()}/>}
   <ManagerRequests value={v} busy={busy} decide={(row,d)=>void run('decide',row,d)} createDraft={(row,input)=>void runNative(row,input)} openNative={openNative}/>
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
 async function reload(submission?:OwnerSubmission|OwnerSubmission[]){
  if(!user||!tenant||activeRole!=='viewer'||running.current||getActiveTenantId()!==tenant)return;
  const commands=submission?(Array.isArray(submission)?submission:[submission]):[];
  if(commands.length&&!commands.every(c=>c.grantId===commands[0].grantId&&shown?.some(g=>g.grantId===c.grantId&&g.changeOptions.some(o=>o.itemIndex===c.itemIndex&&o.itemDigest===c.itemDigest&&o.kinds.includes(c.kind))&&
   !g.changeRequests.some(r=>r.itemIndex===c.itemIndex&&r.kind===c.kind))))return;
  const ctl=new AbortController(),identity=captureIdentity(user),original=scope;running.current=ctl;
  setSaved(null);setBusy(true);setMessage('');
  const current=()=>identity()&&!ctl.signal.aborted&&latest.current===original&&getActiveTenantId()===tenant;
  try{
   if(submission)try{await readApi(tenant,modulePath+'/homeowner-schedules/change-requests',ctl.signal,Array.isArray(submission)?{grantId:commands[0].grantId,confirmed:true,items:commands.map(c=>({requestId:c.requestId,itemIndex:c.itemIndex,itemDigest:c.itemDigest,kind:c.kind,requestedValue:c.requestedValue}))}:submission);}catch{/* exact read, no resend */}
   const r=await readApi(tenant,modulePath+'/homeowner-schedules',ctl.signal);
   if(!r||r.tenantId!==tenant||r.recipientId!==user.id||!Array.isArray(r.grants)||r.grants.length>200||
      !r.grants.every(validGrant)||new Set(r.grants.map((x:Grant)=>x.grantId)).size!==r.grants.length)throw Error();
   if(!current())return;setSaved({grants:r.grants,current,cutoff:Date.now()+60_000});
   if(submission)setMessage(commands.every(c=>r.grants.some((g:Grant)=>g.grantId===c.grantId&&g.changeRequests.some(x=>x.requestId===c.requestId&&x.itemIndex===c.itemIndex&&x.itemDigest===c.itemDigest&&x.kind===c.kind&&x.requestedValue===c.requestedValue)))?
    (commands.length>1?'Exact grouped change requests recorded. No change was authorized.':'Exact change request recorded. No change was authorized.'):'Request not confirmed. Recheck before another action.');
  }catch{if(current())setMessage('No current homeowner schedule could be verified. Select the correct organization or ask your contractor to review access.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 return <main style={{maxWidth:'44rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:14,minWidth:0}}>
  <h1>My homeowner schedules</h1>
  <p>Only current planned dates, reviewed selections and separately authorized document originals explicitly shared to your verified account appear here.</p>
  {user&&<label>Organization<select style={field} value={tenant} disabled={busy||loading} onChange={e=>{setSaved(null);void switchTenant(e.target.value);}}>
   <option value="">Choose organization</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  <button type="button" style={buttonStyles.primary} disabled={!user||!tenant||activeRole!=='viewer'||loading||authLoading||busy} onClick={()=>void reload()}>Load my schedules</button>
  {message&&<p role="status">{message}</p>}
  {!shown&&<p style={{color:semantic.textMuted}}>Check current access. Schedules clear after one minute, disconnect, leaving this view or organization change.</p>}
  {shown?.length===0&&<p>No current homeowner schedules are available for this account.</p>}
  {shown?.map(g=><article key={g.grantId} style={panel} aria-label="Shared homeowner schedule"><Schedule value={g.preview}/>
   <p>Authorization expires: {g.expiresAt}</p>{user&&<SharedJobDocuments key={'files:'+g.grantId} tenantId={tenant} grantId={g.grantId} recipientId={user.id} expiresAt={g.expiresAt} current={()=>!!saved&&saved.current()&&Date.now()<saved.cutoff}/>}<HomeownerViewedReceipt key={'viewed:'+g.grantId} tenantId={tenant} grantId={g.grantId} preview={g.preview} expiresAt={g.expiresAt} current={()=>!!saved&&saved.current()&&Date.now()<saved.cutoff} disabled={busy}/><section aria-label="Request a change" style={{display:'grid',gap:10}}><h3>Request review</h3>
    <p>Ask the contractor to review one planned date or selection. Submitting never changes your schedule, prices or contract.</p>
    <RequestBatch key={'batch:'+g.grantId} grant={g} busy={busy} submit={v=>void reload(v)}/>
    {g.changeOptions.map(o=><RequestItem key={o.itemDigest} grant={g} option={o} busy={busy} submit={v=>void reload(v)}/>)}</section></article>)}
  <HomeownerDefectPortal tenantId={tenant} activeRole={activeRole}/>
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
