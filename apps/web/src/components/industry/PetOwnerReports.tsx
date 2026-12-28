'use client';

import Link from 'next/link';
import PetHouseholdEntry from './PetHouseholdEntry';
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
   <CorrectionHandoff key={row.releaseId+row.reportDigest} tenantId={tenantId} releaseId={row.releaseId} reportDigest={row.reportDigest} manager={false}/>
  </article>)}
  <PetHouseholdEntry exclude="reports"/>
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
