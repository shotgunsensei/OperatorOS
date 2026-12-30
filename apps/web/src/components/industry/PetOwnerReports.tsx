'use client';

import Link from 'next/link';
import PetHouseholdEntry from './PetHouseholdEntry';
import {PetOwnerReportApproval} from './PetOwnerReportApproval';
import {PetOwnerPractice} from './PetOwnerPractice';
import {PetOwnerSummaryRevision} from './PetSummaryRevision';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/owner-reports';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const labels={as_planned:'Completed as planned',adapted:'Completed with adjustments',ended_early:'Ended early'} as const;
type Report={petName:string;date:string;summary:string;outcome:keyof typeof labels;outcomeLabel:string};
type Receipt={id:string;recordedAt:string};
type OwnerReport={releaseId:string;reportDigest:string;report:Report;receipt:Receipt|null};
type Pair={householdId:string;householdVersion:number;petId:string;petVersion:number;visitId:string;visitVersion:number;recipientId:string};
type View=Pair&{tenantId:string;state:'available'|'released'|'stale';release:{id:string;version:number}|null;
 recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};reportDigest?:string;report?:Report;receipt?:Receipt|null};
const panel={...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const label={display:'grid',gap:4,minWidth:0} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:8,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
function receipt(v:unknown):v is Receipt|null{
 if(v===null)return true;
 const r=v as Receipt|null;return !!r&&uuid(r.id)&&typeof r.recordedAt==='string'&&Number.isFinite(Date.parse(r.recordedAt));
}
function report(v:unknown):v is Report{
 const r=v as Report|null;
 return !!r&&Object.keys(r).length===5&&typeof r.petName==='string'&&r.petName.trim().length>0&&r.petName.length<=160&&
  typeof r.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(r.date)&&typeof r.summary==='string'&&r.summary.trim().length>0&&r.summary.length<=1000&&
  Object.hasOwn(labels,r.outcome)&&r.outcomeLabel===labels[r.outcome];
}
function ownerResult(v:unknown):v is OwnerReport{
 const r=v as OwnerReport|null;
 return !!r&&Object.keys(r).length===4&&uuid(r.releaseId)&&hex(r.reportDigest)&&report(r.report)&&receipt(r.receipt);
}
async function request(tenantId:string,path:string,signal:AbortSignal,body?:object):Promise<unknown>{
 if(getActiveTenantId()!==tenantId||signal.aborted)throw new Error();
 const res=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||getActiveTenantId()!==tenantId||signal.aborted)throw new Error();
 const data=await res.json();
 if(getActiveTenantId()!==tenantId||signal.aborted)throw new Error();
 return data;
}
function samePair(pair:Pair,v:View){
 return (Object.keys(pair) as Array<keyof Pair>).every(k=>v?.[k]===pair[k]);
}
function exactView(v:unknown,pair:Pair,tenantId:string):View|null{
 const x=v as View;
 if(!x||x.tenantId!==tenantId||!samePair(pair,x)||!['available','released','stale'].includes(x.state))return null;
 const released=!!x.release&&uuid(x.release.id)&&x.release.version===1;
 if(x.state==='stale')return released?x:null;
 if(x.state==='released'?!released:x.release!==null)return null;
 return x.recipient?.userId===pair.recipientId&&uuid(x.recipient.membershipId)&&uuid(x.recipient.accessId)&&
  typeof x.recipient.name==='string'&&typeof x.recipient.email==='string'&&hex(x.reportDigest)&&report(x.report)&&receipt(x.receipt)?x:null;
}
function CareReport({value}:{value:Report}){
 return <><strong>{value.petName} · {value.date}</strong><p>{value.outcomeLabel}</p>
  <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{value.summary}</p></>;
}

type Correction={releaseId:string;reportDigest:string;state:'none'}|
 {releaseId:string;reportDigest:string;state:'available';correctionDigest:string;content:string}|
 {releaseId:string;reportDigest:string;state:'released';correctionDigest:string;content:string;addendumId:string;receipt:Receipt|null};
function parseCorrection(value:unknown,releaseId:string,reportDigest:string,manager:boolean):Correction|null{
 const v=value as Correction|null;
 if(!v||v.releaseId!==releaseId||v.reportDigest!==reportDigest)return null;
 if(v.state==='none')return Object.keys(v).length===3?v:null;
 if(!hex(v.correctionDigest)||typeof v.content!=='string'||v.content.length>512||!v.content.startsWith('Visit checklist correction\n'))return null;
 if(v.state==='available')return manager&&Object.keys(v).length===5?v:null;
 if(v.state!=='released'||Object.keys(v).length!==7||!uuid(v.addendumId)||!receipt(v.receipt))return null;
 return v;
}

// A correction gets its own explicit share and acknowledgment. The original
// report and its receipt remain unchanged. Never infer a release from approval.
function CorrectionHandoff({tenantId,releaseId,reportDigest,manager}:{tenantId:string;releaseId:string;reportDigest:string;manager:boolean}){
 const {user,captureIdentity}=useAuth();
 const [saved,setSaved]=useState<{value:Correction;current:()=>boolean;expires:number}|null>(null);
 const [busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState('');
 const runRef=useRef<AbortController|null>(null);
 const scope=JSON.stringify([tenantId,user?.id,releaseId,reportDigest,manager]);const latest=useRef(scope);latest.current=scope;
 useEffect(()=>{
  function clear(){runRef.current?.abort();runRef.current=null;setSaved(null);setBusy(false);setConfirmed(false);setMessage('');}
  clear();
  function hidden(){if(document.visibilityState!=='visible')clear();}
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);
  document.addEventListener('visibilitychange',hidden);
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.expires?old:null),1000);
  return ()=>{clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);
   document.removeEventListener('visibilitychange',hidden);runRef.current?.abort();runRef.current=null;};
 },[scope,user]);
 const value=saved&&saved.current()&&Date.now()<saved.expires?saved.value:null;
 const actionable=manager?value?.state==='available':value?.state==='released'&&!value.receipt;
 async function run(write=false){
  if(!user||runRef.current||getActiveTenantId()!==tenantId||write&&(!value||!actionable||!confirmed))return;
  const ctl=new AbortController(),identity=captureIdentity(user),originalScope=scope;
  runRef.current=ctl;setBusy(true);setSaved(null);setMessage('');setConfirmed(false);
  const current=()=>identity()&&!ctl.signal.aborted&&latest.current===originalScope&&getActiveTenantId()===tenantId;
  const path=manager?'/admin/correction':'/correction';
  const query='?'+new URLSearchParams({releaseId,reportDigest});
  try{
   if(write&&value&&value.state!=='none'){
    try{await request(tenantId,path,ctl.signal,{releaseId,reportDigest,correctionDigest:value.correctionDigest,confirmed:true,
     ...(!manager&&value.state==='released'?{addendumId:value.addendumId}:{})});}catch{/* recover only through exact read */}
   }
   const result=parseCorrection(await request(tenantId,path+query,ctl.signal),releaseId,reportDigest,manager);
   if(!current())return;
   if(!result)throw Error();
   setSaved({value:result,current,expires:Date.now()+60_000});
   if(write&&value&&value.state!=='none'){
    const same=result.state==='released'&&result.correctionDigest===value.correctionDigest&&
      (manager||value.state==='released'&&result.addendumId===value.addendumId&&!!result.receipt);
    setMessage(same?(manager?'Exact correction released. Original report unchanged; nothing sent.':'Exact correction acknowledgment recorded.'):
      'Correction action not confirmed. Recheck current evidence before trying again.');
   }else if(result.state==='none')setMessage(manager?'No approved and shareable correction is current.':'No separate correction is currently available.');
  }catch{if(current())setMessage('The exact correction could not be verified. No result is confirmed.');}
  finally{if(runRef.current===ctl){runRef.current=null;setBusy(false);}}
 }
 return <section aria-label={manager?'Approved owner checklist correction':'Owner checklist correction'} style={{...panel,border:'1px solid '+semantic.border}}>
  <h4 style={{margin:0}}>{manager?'Separate owner correction':'Checklist correction'}</h4>
  <button type="button" style={button} disabled={busy} onClick={()=>void run()}>{manager?'Check approved correction':'Check for a checklist correction'}</button>
  {value&&value.state!=='none'&&<>
   <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:0}}>{value.content}</p>
   <p style={{margin:0}}>Keep the original visit report. This separate correction does not change the appointment or credits.</p>
   {value.state==='released'&&<p>{value.receipt?'Correction reviewed on '+value.receipt.recordedAt+'.':'Correction available; separate acknowledgment pending.'}</p>}
   {actionable&&<>
    <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>
      {manager?' I verified the independently approved correction and explicitly release only this addendum to the same report recipient.':' I read this exact correction in addition to the original report.'}</label>
    <button type="button" style={buttonStyles.primary} disabled={!confirmed||busy} onClick={()=>void run(true)}>{manager?'Release separate correction':'Acknowledge correction'}</button>
   </>}
  </>}
  {message&&<p role="status" style={{margin:0}}>{message}</p>}
 </section>;
}

const followTopics={report_clarification:'Clarification about this report',future_scheduling_question:'Question about future scheduling',service_experience:'Service experience'} as const;
type FollowTopic=keyof typeof followTopics;
type FollowView={tenantId:string;releaseId:string;reportDigest:string;request:{id:string;topic:FollowTopic;requestedAt:string}|null;decision:{id:string;choice:'owner_withdrawn'|'manager_reviewed';recordedAt:string}|null};
export function PetReportFollowup({tenantId,releaseId,reportDigest,manager}:{tenantId:string;releaseId:string;reportDigest:string;manager:boolean}){
 const {user,captureIdentity}=useAuth(),[saved,setSaved]=useState<{v:FollowView;expires:number;current:()=>boolean}|null>(null),[topic,setTopic]=useState<FollowTopic|''>(''),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,releaseId,reportDigest,manager]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setSaved(null);setTopic('');setConfirm(false);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);const timer=setInterval(()=>setSaved(old=>old&&old.expires>Date.now()?old:null),1000);return()=>{pending.current?.abort();clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const view=saved&&saved.current()&&saved.expires>Date.now()?saved.v:null;
 async function run(action:'read'|'ask'|'withdraw'|'review'){
  if(!user||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||action!=='read'&&(!confirm||!view||view.decision)||action==='ask'&&(manager||!topic||view?.request)||action==='withdraw'&&(manager||!view?.request)||action==='review'&&(!manager||!view?.request))return;
  const pin={releaseId,reportDigest},prior=view?.request,ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  pending.current=ctl;setBusy(true);setSaved(null);setConfirm(false);setMessage('');
  const path=manager?'/admin/follow-up':'/follow-up';
  async function call(suffix:string,body?:object){if(!live())throw Error();const r=await fetch(endpoint+path+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<FollowView>;}
  try{if(action!=='read')try{await call(action==='withdraw'?'/withdraw':'',{...pin,confirmed:true,...(action==='ask'?{topic}:{requestId:prior!.id})});}catch{/* Never auto-repeat a write. */}
   const v=await call('?'+new URLSearchParams(pin));
   if(v.tenantId!==tenantId||v.releaseId!==releaseId||v.reportDigest!==reportDigest||v.request!==null&&(!uuid(v.request?.id)||!Object.hasOwn(followTopics,v.request.topic)||!Number.isFinite(Date.parse(v.request.requestedAt)))||v.decision!==null&&(!v.request||!uuid(v.decision?.id)||!['owner_withdrawn','manager_reviewed'].includes(v.decision.choice)||!Number.isFinite(Date.parse(v.decision.recordedAt))))throw Error();
   if(live()){setSaved({v,expires:Date.now()+60_000,current:live});setTopic('');if(action!=='read'){const exact=action==='ask'?v.request?.topic===topic:v.request?.id===prior?.id&&v.decision?.choice===(action==='withdraw'?'owner_withdrawn':'manager_reviewed');setMessage(exact?'Exact report follow-up action recorded. Nothing was sent externally.':'Action not confirmed; review the current report before trying again.');}}
  }catch{if(live())setMessage('Exact report follow-up unavailable. Reopen the current released report.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 const actionable=!!view&&!view.decision&&(manager?!!view.request:true);
 return <section aria-label="Household report follow-up" style={panel}><h4 style={{margin:0}}>Report follow-up</h4><p>Request human review of this exact report. This is an internal work item, not an emergency or a new appointment. Nothing is sent outside the portal. One request per report; reviewed does not mean resolved.</p>
 <button type="button" style={button} disabled={busy} onClick={()=>void run('read')}>Check report follow-up</button>
 {view&&<>{view.request?<><strong>{followTopics[view.request.topic]}</strong><p>Requested {view.request.requestedAt}</p><p>{view.decision?.choice==='owner_withdrawn'?'Withdrawn by requester':view.decision?.choice==='manager_reviewed'?'Manager reviewed; no resolution or contact confirmed':'Waiting for manager review'}</p></>:manager?<p>No follow-up has been requested for this report.</p>:<label style={label}>Follow-up topic<select style={field} value={topic} onChange={e=>{setTopic(e.target.value as FollowTopic|'');setConfirm(false);}}><option value="">Choose a topic</option>{Object.entries(followTopics).map(([key,text])=><option key={key} value={key}>{text}</option>)}</select></label>}
 {actionable&&<><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> {manager?'I personally reviewed this exact request.':view.request?'I withdraw this exact unanswered request.':'I want the business to review this report.'}</label><button type="button" style={button} disabled={busy||!confirm||!manager&&!view.request&&!topic} onClick={()=>void run(manager?'review':view.request?'withdraw':'ask')}>{manager?'Record manager review':view.request?'Withdraw pending follow-up':'Request report follow-up'}</button></>}
 </>}{message&&<p role="status">{message}</p>}</section>;
}

type QueueEntry={releaseId:string;reportDigest:string;requestId:string;topic:FollowTopic;requestedAt:string;petName:string;date:string};
export function PetReportFollowupQueue({tenantId,ready}:{tenantId:string;ready:boolean}){
 const {user,captureIdentity}=useAuth(),[enabled,setEnabled]=useState(false),[savedRows,setRows]=useState<{entries:QueueEntry[];current:()=>boolean;expires:number}|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,ready]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setRows(null);setSelected('');setBusy(false);setMessage('');};clear();setEnabled(false);const ctl=new AbortController();if(user&&ready&&getActiveTenantId()===tenantId){const identity=captureIdentity(user);void request(tenantId,'/admin/availability',ctl.signal).then(result=>{const v=result as {enabled:boolean;tenantId:string};if(identity()&&!ctl.signal.aborted&&latest.current===scope&&v.enabled&&v.tenantId===tenantId)setEnabled(true);}).catch(()=>{});}
 const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);const timer=setInterval(clear,60_000);return()=>{ctl.abort();pending.current?.abort();clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function load(){if(!enabled||!ready||!user||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;const ctl=new AbortController(),identity=captureIdentity(user),live=()=>identity()&&!ctl.signal.aborted&&latest.current===scope&&document.visibilityState==='visible'&&getActiveTenantId()===tenantId;pending.current=ctl;setBusy(true);setRows(null);setSelected('');setMessage('');
 try{const r=await fetch(endpoint+'/admin/follow-up/queue',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();const v=await r.json() as {tenantId:string;entries:QueueEntry[]};if(v.tenantId!==tenantId||!Array.isArray(v.entries)||v.entries.length>100||new Set(v.entries.map(x=>x.requestId)).size!==v.entries.length||v.entries.some(x=>!uuid(x.releaseId)||!hex(x.reportDigest)||!uuid(x.requestId)||!Object.hasOwn(followTopics,x.topic)||typeof x.petName!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x.date)||!Number.isFinite(Date.parse(x.requestedAt))))throw Error();if(live())setRows({entries:v.entries,current:live,expires:Date.now()+60_000});}catch{if(live())setMessage('Current follow-up queue unavailable. Use exact private report review.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 const rows=savedRows&&savedRows.current()&&savedRows.expires>Date.now()?savedRows.entries:null;
 if(!enabled||!user||getActiveTenantId()!==tenantId)return null;
 return <section style={panel} aria-label="Private household report follow-up queue"><h3>Household report follow-up queue</h3><p>Current unresolved requests from exact released reports. Refresh after review. Stale or revoked releases do not appear.</p><button type="button" style={button} disabled={!ready||busy} onClick={()=>void load()}>Load current household follow-ups</button>
 {rows&&<p>{rows.length} current pending requests</p>}{rows?.map(r=><article style={panel} key={r.requestId}><strong>{r.petName} - {r.date}</strong><p>{followTopics[r.topic]}</p><button type="button" style={button} disabled={!ready||busy} onClick={()=>setSelected(selected===r.requestId?'':r.requestId)}>{selected===r.requestId?'Close request':'Open exact follow-up'}</button>{selected===r.requestId&&<PetReportFollowup tenantId={tenantId} releaseId={r.releaseId} reportDigest={r.reportDigest} manager/>}</article>)}{message&&<p role="status">{message}</p>}</section>;
}

// A deliberately narrow, explicitly reviewed one-report handoff. It does not
// invite users, grant module access, send messages or change credits.
export function PetOwnerReportRelease({tenantId,household,pet,visits,ready}:{
 tenantId:string;household:IndustryRecord;pet:IndustryRecord;visits:IndustryRecord[];ready:boolean;
}){
 const {user,captureIdentity}=useAuth();
 const [enabled,setEnabled]=useState(false),[selected,setSelected]=useState(''),[recipient,setRecipient]=useState('');
 const [review,setReview]=useState<View|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const runRef=useRef<AbortController|null>(null);
 const eligible=visits.filter(v=>v.tenantId===tenantId&&v.kind==='service_booking'&&v.status==='completed'&&
  v.data.petId===pet.id&&typeof v.data.ownerSummary==='string'&&v.data.ownerSummary.trim().length>0&&Object.hasOwn(labels,String(v.data.careOutcome)));
 const hasEligible=eligible.length>0;
 const visit=eligible.find(v=>v.id===selected);
 const pair:Pair|null=visit&&uuid(recipient.trim())?{householdId:household.id,householdVersion:household.version,petId:pet.id,petVersion:pet.version,
  visitId:visit.id,visitVersion:visit.version,recipientId:recipient.trim()}:null;
 const scope=JSON.stringify([tenantId,user?.id,pair,ready]);
 const latest=useRef(scope);latest.current=scope;
 const validReview=pair&&review&&samePair(pair,review)?review:null;
 useEffect(()=>{
  setEnabled(false);
  if(!user||!ready||!hasEligible||getActiveTenantId()!==tenantId)return;
  const ctl=new AbortController(),identity=captureIdentity(user);
  void request(tenantId,'/admin/availability',ctl.signal).then(v=>{
   const data=v as {enabled?:boolean;tenantId?:string};
   if(!ctl.signal.aborted&&identity()&&data.enabled===true&&data.tenantId===tenantId)setEnabled(true);
  }).catch(()=>{});
  return ()=>ctl.abort();
 },[tenantId,user,ready,hasEligible,captureIdentity]);
 useEffect(()=>{
  setReview(null);setConfirmed(false);setBusy(false);setMessage('');
  return ()=>{runRef.current?.abort();runRef.current=null;};
 },[scope,user]);
 async function run(action:'review'|'release'|'revoke'){
  if(!enabled||!user||!ready||!pair||runRef.current||getActiveTenantId()!==tenantId)return;
  if(action==='release'&&(!confirmed||validReview?.state!=='available'||!validReview.recipient||!validReview.reportDigest))return;
  if(action==='revoke'&&(!confirmed||!validReview?.release))return;
  const controller=new AbortController(),identity=captureIdentity(user),original=scope;
  runRef.current=controller;setBusy(true);setMessage('');setConfirmed(false);setReview(null);
  const current=()=>identity()&&!controller.signal.aborted&&getActiveTenantId()===tenantId&&latest.current===original;
  const query='?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)]));
  try{
   let uncertain=false;
   if(action==='release'){
    try{await request(tenantId,'/admin',controller.signal,{action,...pair,membershipId:validReview!.recipient!.membershipId,
      accessId:validReview!.recipient!.accessId,reportDigest:validReview!.reportDigest,confirmed:true});}catch{uncertain=true;}
   }
   if(action==='revoke'){
    try{await request(tenantId,'/admin',controller.signal,{action,releaseId:validReview!.release!.id,visitId:pair.visitId,
      recipientId:pair.recipientId,expectedVersion:validReview!.release!.version});}catch{uncertain=true;}
   }
   // Read after any write (including a lost response); never auto-repeat.
   const result=exactView(await request(tenantId,'/admin'+query,controller.signal),pair,tenantId);
   if(!current())return;
   if(!result)throw new Error();
   setReview(result);
   if(action==='release')setMessage(result.state==='released'&&result.reportDigest===validReview!.reportDigest?'Exact report is available to this account. Nothing was sent.':
     'Release not confirmed. Review the exact recipient and report before another action.');
   else if(action==='revoke')setMessage(result.state==='available'?'The exact release is no longer active.':
     'Revocation not confirmed. Review the current result before retrying.');
   else setMessage(result.state==='stale'?'The earlier release is stale. Revoke it before sharing again.':result.state==='released'?'This exact report is already available to this recipient.':
     'Review the recipient and summary before making it available.');
   if(uncertain&&result.state==='stale')setMessage('The current issue is stale. No new release is confirmed.');
  }catch{if(current())setMessage('The exact result could not be verified. Check the same selection before another action.');}
  finally{if(runRef.current===controller){runRef.current=null;setBusy(false);}}
 }
 if(!enabled||!eligible.length)return null;
 return <section style={panel} aria-label="Private household report release">
  <h3 style={{margin:0}}>Private household report</h3>
  <p style={{margin:0}}>Review a completed visit and confirm its actual household member. The existing account must have tenant viewer access and explicitly no Pet workspace access. Only the pet name, date, outcome and summary will be released.</p>
  <label style={label}>Completed visit <select style={field} value={selected} disabled={busy||!ready} onChange={e=>{setSelected(e.target.value);setReview(null);setConfirmed(false);}}>
    <option value="">Select one report</option>{eligible.map(v=><option key={v.id} value={v.id}>{String(v.data.date)} · {v.title} · {v.id.slice(0,8)}</option>)}
  </select></label>
  <label style={label}>Existing household account user ID <input style={field} value={recipient} maxLength={36} autoComplete="off" disabled={busy||!ready}
    onChange={e=>{setRecipient(e.target.value);setReview(null);setConfirmed(false);}} /></label>
  <button type="button" style={button} disabled={busy||!pair||!ready} onClick={()=>void run('review')}>Check recipient and report</button>
  {validReview&&<>
   {validReview.report&&validReview.recipient&&<><p>Recipient: {validReview.recipient.name} · {validReview.recipient.email}</p><CareReport value={validReview.report}/></>}
   {validReview.receipt&&<p>Household acknowledgment recorded: {validReview.receipt.recordedAt}.</p>}
   {validReview.state==='released'&&validReview.release&&validReview.reportDigest&&ready&&!busy&&(['homework','progress'] as const).map(purpose=><PetOwnerPractice key={validReview.release!.id+validReview.reportDigest+purpose} tenantId={tenantId} releaseId={validReview.release!.id} reportDigest={validReview.reportDigest!} manager purpose={purpose}/>)}
   {validReview.state==='released'&&validReview.release&&validReview.reportDigest&&ready&&!busy&&<PetOwnerSummaryRevision key={'summary:'+validReview.release.id+validReview.reportDigest} tenantId={tenantId} releaseId={validReview.release.id} reportDigest={validReview.reportDigest} manager/>}
   {validReview.state==='released'&&validReview.release&&validReview.reportDigest&&ready&&!busy&&<PetOwnerReportApproval key={'approval:'+validReview.release.id+validReview.reportDigest} tenantId={tenantId} releaseId={validReview.release.id} reportDigest={validReview.reportDigest} manager/>}
   {validReview.state==='released'&&validReview.release&&validReview.reportDigest&&ready&&!busy&&<PetReportFollowup key={'follow:'+validReview.release.id+validReview.reportDigest} tenantId={tenantId} releaseId={validReview.release.id} reportDigest={validReview.reportDigest} manager/>}
   {validReview.state==='released'&&validReview.release&&validReview.reportDigest&&ready&&!busy&&<CorrectionHandoff key={validReview.release.id+validReview.reportDigest} tenantId={tenantId} releaseId={validReview.release.id} reportDigest={validReview.reportDigest} manager/>}
   <label><input type="checkbox" checked={confirmed} disabled={busy||!ready} onChange={e=>setConfirmed(e.target.checked)}/>
    {validReview.state==='available'?' I verified this account belongs to this exact household and approve sharing this exact summary.':' I confirm withdrawing access to this exact report release.'}</label>
   <button type="button" style={buttonStyles.primary} disabled={!confirmed||busy||!ready}
    onClick={()=>void run(validReview.state==='available'?'release':'revoke')}>{validReview.state==='available'?'Release exact report':'Revoke exact report access'}</button>
  </>}
  <p role="status" style={{margin:0}}>{message}</p>
  <Link href="/app/pet-reports">Household report portal</Link>
 </section>;
}

export default function PetOwnerReports(){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading,tenants,switchTenant}=useTenant();
 const tenantId=activeTenant?.id??'';
 const [saved,setSaved]=useState<{tenantId:string;recipientId:string;reports:OwnerReport[];current:()=>boolean;expires:number}|null>(null);
 const [checked,setChecked]=useState<string|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const requestRef=useRef<AbortController|null>(null);
 const currentScope=JSON.stringify([tenantId,user?.id,activeRole]);const latest=useRef(currentScope);latest.current=currentScope;
 useEffect(()=>{
  setSaved(null);setChecked(null);setMessage('');setBusy(false);
  function clear(){requestRef.current?.abort();requestRef.current=null;setSaved(null);setChecked(null);setBusy(false);}
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);
  document.addEventListener('visibilitychange',hidden);
  const timer=window.setInterval(()=>setSaved(old=>old&&Date.now()<old.expires?old:null),1000);
  return ()=>{clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);
   document.removeEventListener('visibilitychange',hidden);requestRef.current?.abort();requestRef.current=null;};
 },[currentScope,user]);
 const shown=saved&&saved.tenantId===tenantId&&saved.recipientId===user?.id&&saved.current()&&Date.now()<saved.expires&&
  activeRole==='viewer'&&getActiveTenantId()===tenantId?saved.reports:null;
 function parse(v:unknown){
  const r=v as {tenantId:string;recipientId:string;reports:OwnerReport[]}|null;
  if(!r||r.tenantId!==tenantId||r.recipientId!==user?.id||!Array.isArray(r.reports)||r.reports.length>200||
     !r.reports.every(ownerResult)||new Set(r.reports.map(x=>x.releaseId)).size!==r.reports.length)throw new Error();
  return r;
 }
 async function loadReport(row?:OwnerReport){
  if(!user||!tenantId||activeRole!=='viewer'||requestRef.current||getActiveTenantId()!==tenantId)return;
  if(row&&(checked!==row.releaseId||row.receipt||!shown?.some(x=>x.releaseId===row.releaseId&&x.reportDigest===row.reportDigest)))return;
  const controller=new AbortController(),identity=captureIdentity(user),scope=currentScope;
  requestRef.current=controller;setBusy(true);setMessage('');setSaved(null);setChecked(null);
  const current=()=>identity()&&!controller.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantId;
  try{
   if(row)try{await request(tenantId,'/acknowledge',controller.signal,{releaseId:row.releaseId,reportDigest:row.reportDigest,confirmed:true});}catch{/* One read-only recovery below. */}
   const result=parse(await request(tenantId,'',controller.signal));
   if(!current())return;
   setSaved({...result,current,expires:Date.now()+60_000});
   if(row)setMessage(result.reports.some(x=>x.releaseId===row.releaseId&&x.reportDigest===row.reportDigest&&x.receipt)?
    'Your review receipt is recorded.':'The acknowledgment could not be confirmed. Recheck this report before trying again.');
  }catch{if(current())setMessage('No current household reports could be verified. Check the selected organization and account or ask the business to review access.');}
  finally{if(requestRef.current===controller){requestRef.current=null;setBusy(false);}}
 }
 return <main style={{maxWidth:'42rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:16,minWidth:0}}>
  <h1 style={{margin:0}}>My pet visit reports</h1>
  <p>Sign in and choose the organization that explicitly released a report to your household account. Reviewing a report does not approve treatment, change an appointment, charge a payment or change a visit credit.</p>
  {user&&<label style={label}>Organization <select style={field} value={tenantId} disabled={loading||busy}
   onChange={e=>{setSaved(null);setChecked(null);void switchTenant(e.target.value);}}><option value="">Choose organization</option>
   {tenants.map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select></label>}
  <button type="button" style={buttonStyles.primary} disabled={authLoading||loading||!user||activeRole!=='viewer'||!tenantId||busy} onClick={()=>void loadReport()}>Load my reports</button>
  {message&&<p role="status">{message}</p>}
  {!shown&&<p style={{color:semantic.textMuted}}>Load reports to check current access. Reports clear on organization change, disconnect or after one minute.</p>}
  {shown?.length===0&&<p>No current reports are available for this account.</p>}
  {shown?.map(row=><article key={row.releaseId} style={panel} aria-label={'Report for '+row.report.petName+' on '+row.report.date}>
   <CareReport value={row.report}/>
   {row.receipt?<p role="status">Review acknowledged on {row.receipt.recordedAt}.</p>:<>
    <label><input type="checkbox" disabled={busy} checked={checked===row.releaseId} onChange={e=>setChecked(e.target.checked?row.releaseId:null)}/> I read this exact visit report.</label>
    <button type="button" style={button} disabled={busy||checked!==row.releaseId} onClick={()=>void loadReport(row)}>Acknowledge report</button>
   </>}
   {(['homework','progress'] as const).map(purpose=><PetOwnerPractice key={row.releaseId+row.reportDigest+purpose} tenantId={tenantId} releaseId={row.releaseId} reportDigest={row.reportDigest} manager={false} purpose={purpose}/>)}
   <PetOwnerSummaryRevision key={'summary:'+row.releaseId+row.reportDigest} tenantId={tenantId} releaseId={row.releaseId} reportDigest={row.reportDigest} manager={false}/>
   <PetOwnerReportApproval key={'approval:'+row.releaseId+row.reportDigest} tenantId={tenantId} releaseId={row.releaseId} reportDigest={row.reportDigest} manager={false}/>
   <PetReportFollowup key={'follow:'+row.releaseId+row.reportDigest} tenantId={tenantId} releaseId={row.releaseId} reportDigest={row.reportDigest} manager={false}/>
   <CorrectionHandoff key={row.releaseId+row.reportDigest} tenantId={tenantId} releaseId={row.releaseId} reportDigest={row.reportDigest} manager={false}/>
  </article>)}
  <PetHouseholdEntry exclude="reports"/>
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
