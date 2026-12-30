'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
const root='/api/modules/callcommand-ai/product/failure-followup/';
const button={minHeight:44,border:'1px solid #39716d',background:'#102630',color:semantic.text,padding:10,borderRadius:8,cursor:'pointer'};
type CallerPriority='low'|'medium'|'high'|'urgent';
type ManualIntakeDestination='techdeck'|'tradeflowkit'|'pulsedesk';
type ManualIntakeReceipt={destination:ManualIntakeDestination;recordId:string|null;path:string|null;currentStatus:string|null;runId:string;externalDelivery:false;operatorReviewedOnly:true;matchedIdentityIncluded?:boolean};
type ManualIntakeView={callId:string;sourceVersion:string;eligible:boolean;destination:ManualIntakeDestination|null;routeDigest:string|null;receipt:ManualIntakeReceipt|null;noAction?:{receiptId:string;reason:string;reviewedAt:string;noNativeWork:true}|null;matchedIdentity?:{name:string;email:string;company:string;digest:string}|null;reason:string|null};
const manualNoActionLabels:Record<string,string>={'information-only':'Information only','no-business-followup-needed':'No business follow-up needed','unrelated-to-business':'Unrelated to the business'};
const manualIntakeLabels:Record<ManualIntakeDestination,string>={techdeck:'TechDeck support ticket',tradeflowkit:'TradeFlowKit sales follow-up',pulsedesk:'PulseDesk operations request'};
export function CallCommandManualNativeIntake({callId,disabled,onRecorded}:{callId:string;disabled:boolean;onRecorded?:()=>void}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null),[view,setView]=useState<ManualIntakeView|null>(null),[note,setNote]=useState(''),[summary,setSummary]=useState(''),[priority,setPriority]=useState<CallerPriority>('medium'),[confirmed,setConfirmed]=useState(false),[operations,setOperations]=useState(false),[busy,setBusy]=useState(false),[noActionReason,setNoActionReason]=useState(''),[noActionConfirmed,setNoActionConfirmed]=useState(false),[includeIdentity,setIncludeIdentity]=useState(false);
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setView(null);setNote('');setSummary('');setConfirmed(false);setOperations(false);setNoActionReason('');setNoActionConfirmed(false);setIncludeIdentity(false);setBusy(false);};const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
 return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant,callId]);
 const ready=!!view?.eligible&&!!view.destination&&confirmed&&summary.trim().length>=3&&summary.trim().length<=500&&(view.destination!=='pulsedesk'||operations)&&(!includeIdentity||!!view.matchedIdentity);
 const noActionReady=!!view?.eligible&&!!view.destination&&noActionConfirmed&&Object.hasOwn(manualNoActionLabels,noActionReason);
 async function act(save=false,decline=false){
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&!(decline?noActionReady:ready))return;
  const c=new AbortController();controller.current=c;setBusy(true);setNote('');setConfirmed(false);setNoActionConfirmed(false);
  try{
   const r=await fetch(root+encodeURIComponent(callId)+'/manual-native-intake'+(decline?'/no-action':''),{method:save?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({sourceVersion:view!.sourceVersion,destination:view!.destination,routeDigest:view!.routeDigest,confirmed:true,...(decline?{reason:noActionReason}:{note:summary.trim(),priority,operationsOnlyApproved:operations,...(includeIdentity&&view?.matchedIdentity?{matchedIdentityDigest:view.matchedIdentity.digest}:{})})})}:{})}),v=await r.json() as ManualIntakeView;
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error((v as {error?:string}).error??'Exact native intake review unavailable.');
   const receipt=v.receipt,dest=v.destination,known=dest===null||Object.hasOwn(manualIntakeLabels,dest),path=receipt&&receipt.recordId?'/modules/'+receipt.destination+'/'+(receipt.destination==='tradeflowkit'?'leads':'tickets')+'/'+receipt.recordId:null;
   if(v.callId!==callId||!Number.isFinite(Date.parse(v.sourceVersion))||typeof v.eligible!=='boolean'||!known||
     v.eligible&&(!dest||!v.routeDigest||!/^[a-f0-9]{64}$/.test(v.routeDigest)||!!receipt||!!v.noAction)||
     receipt&&(receipt.destination!==dest||receipt.externalDelivery!==false||receipt.operatorReviewedOnly!==true||!/^[a-f0-9-]{36}$/i.test(receipt.runId)||receipt.recordId!==null&&!/^[a-f0-9-]{36}$/i.test(receipt.recordId)||receipt.path!==path)||
     v.matchedIdentity&&(!v.eligible||dest==='pulsedesk'||typeof v.matchedIdentity.name!=='string'||typeof v.matchedIdentity.email!=='string'||typeof v.matchedIdentity.company!=='string'||!/^[a-f0-9]{64}$/.test(v.matchedIdentity.digest))||
     v.noAction&&(!/^[a-f0-9-]{36}$/i.test(v.noAction.receiptId)||!Object.hasOwn(manualNoActionLabels,v.noAction.reason)||!Number.isFinite(Date.parse(v.noAction.reviewedAt))||v.noAction.noNativeWork!==true||!!receipt)||
     save&&(decline?!v.noAction||v.noAction.reason!==noActionReason:!receipt||receipt.destination!==view?.destination||Boolean(receipt.matchedIdentityIncluded)!==includeIdentity))throw Error('Exact saved native intake unconfirmed. Reload the original call before another request.');
   setView(v);setOperations(false);setIncludeIdentity(false);if(receipt){setSummary('');setNote('Original operator-reviewed native record saved. No caller contact or AI analysis was established.');if(save)onRecorded?.();}if(v.noAction){setSummary('');setNoActionReason('');setNote('Recorded the operator review without creating new work. No AI analysis or caller contact is asserted.');if(save)onRecorded?.();}
  }catch(e){if(!c.signal.aborted){setView(null);setIncludeIdentity(false);setNote(e instanceof Error?e.message:'Review unconfirmed. Load the original intake receipt before another request.');}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <div style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:10}}>
  <strong>Use an operator-reviewed call if AI analysis is absent</strong><p style={{margin:0}}>If the signed carrier call ended and no existing follow-up exists, write a redacted review and send it only to the number's saved accessible native app. No automatic analysis or caller contact is asserted. A current code match may be included only by separate review.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void act()}>Review this call for manual native handoff</button>
  {view?.receipt&&<p>{manualIntakeLabels[view.receipt.destination]} · {view.receipt.currentStatus??'Original destination unavailable'} {view.receipt.matchedIdentityIncluded?' · Current code-match association included at review':''} {view.receipt.path&&<a href={view.receipt.path}>Open original reviewed native work</a>}</p>}
  {view?.eligible&&view.destination&&<><strong>Saved destination: {manualIntakeLabels[view.destination]}</strong><label>Redacted operator review<textarea style={{width:'100%',boxSizing:'border-box',minHeight:88}} maxLength={500} value={summary} disabled={busy||disabled} onChange={e=>{setSummary(e.target.value);setConfirmed(false);}}/></label>
   <label>Internal priority<select style={{minHeight:44,width:'100%'}} value={priority} disabled={busy||disabled} onChange={e=>{setPriority(e.target.value as CallerPriority);setConfirmed(false);}}>{['low','medium','high','urgent'].map(p=><option key={p} value={p}>{p}</option>)}</select></label>
   {view.destination==='pulsedesk'&&<label><input type="checkbox" checked={operations} disabled={busy||disabled} onChange={e=>{setOperations(e.target.checked);setConfirmed(false);}}/> Operations-only request. No clinical or patient information.</label>}
   {view.matchedIdentity&&<fieldset style={{display:'grid',gap:5,minWidth:0}}><legend>Optional current Security Confirmation match</legend><span>{view.matchedIdentity.name} · {view.matchedIdentity.company}</span><span>{view.matchedIdentity.email}</span><small>Matched code for internal support routing only; not account authentication. No PIN or caller contact is shared.</small><label><input type="checkbox" checked={includeIdentity} disabled={busy||disabled} onChange={e=>{setIncludeIdentity(e.target.checked);setConfirmed(false);}}/> Include this exact current associated name, company and email in the selected native record.</label></fieldset>}
   <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> This is my reviewed, redacted operator note, not a claimed AI summary or an independent identity assertion. No credentials, patient or private account data.</label>
   <button type="button" style={button} disabled={busy||disabled||!ready} onClick={()=>void act(true)}>Create reviewed native follow-up</button>
   <details><summary>No new native work is needed</summary><p>This exact completed call can leave the missing-analysis queue only after you actually review it. Any future real analysis is reviewed independently.</p>
    <label>Reason<select style={{width:'100%',minHeight:44}} value={noActionReason} disabled={disabled||busy} onChange={e=>{setNoActionReason(e.target.value);setNoActionConfirmed(false);}}><option value="">Choose reason</option>{Object.entries(manualNoActionLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label><input type="checkbox" checked={noActionConfirmed} disabled={disabled||busy} onChange={e=>setNoActionConfirmed(e.target.checked)}/> I reviewed this exact call and confirm no new native work is required for this review.</label>
    <button type="button" style={button} disabled={disabled||busy||!noActionReady} onClick={()=>void act(true,true)}>Record reviewed no-work decision</button></details></>}
  {view?.noAction&&<p>Reviewed: {manualNoActionLabels[view.noAction.reason]} · {new Date(view.noAction.reviewedAt).toLocaleString()}. No native work created.</p>}
  {view?.reason&&!view.receipt&&!view.noAction&&<p>{view.reason}</p>}{note&&<p role="status">{note}</p>}
 </div>;
}
