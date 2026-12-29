'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Snapshot={tenantId:string;userId:string;providerContacted:false;canCancel:boolean;reviewToken:string;
 call:{id:string;status:string;scheduledAt:string;updatedAt:string;destinationMasked:string;profileId:string;canceledAt:string|null}};
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const time=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
export function OutCallExactCancellation({tenantId,userId,id,canWrite,profileName,onConfirmed}:{tenantId:string;userId:string;id:string;canWrite:boolean;
 profileName?:string;onConfirmed:(call:Snapshot['call'])=>void}){
 const [review,setReview]=useState<Snapshot>(),[uncertain,setUncertain]=useState<Snapshot>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantId,userId,id]),latest=useRef(scope);latest.current=scope;
 const sequence=useRef(0),running=useRef(false);
 useEffect(()=>{sequence.current++;running.current=false;setReview(undefined);setUncertain(undefined);setBusy(false);setError('');setNotice('');},[scope]);
 const valid=(v:Snapshot)=>v?.tenantId===tenantId&&v.userId===userId&&v.providerContacted===false&&v.call?.id===id&&
  ['scheduled','processing','completed','failed','canceled'].includes(v.call.status)&&time(v.call.scheduledAt)&&time(v.call.updatedAt)&&
  typeof v.call.destinationMasked==='string'&&typeof v.call.profileId==='string'&&typeof v.canCancel==='boolean'&&/^[a-f0-9]{64}$/.test(v.reviewToken)&&
  (!v.canCancel||v.call.status==='scheduled')&&(v.call.canceledAt===null||time(v.call.canceledAt));
 async function run(fn:(validScope:()=>boolean)=>Promise<void>){
  if(running.current||getActiveTenantId()!==tenantId)return;const attempt=++sequence.current,owner=scope;
  running.current=true;setBusy(true);setError('');setNotice('');
  const active=()=>sequence.current===attempt&&latest.current===owner&&getActiveTenantId()===tenantId;
  try{await fn(active);}catch(e){if(active())setError(e instanceof Error?e.message:'The exact request could not be verified.');}
  finally{if(active()){running.current=false;setBusy(false);}}
 }
 function inspect(){
  void run(async active=>{
   setReview(undefined);const original=uncertain;
   const next=await moduleShellApi.outcall.cancellationReview(id) as Snapshot;
   if(!active())return;if(!valid(next))throw Error('The exact owner-bound request could not be verified.');
   if(original&&(next.call.scheduledAt!==original.call.scheduledAt||next.call.destinationMasked!==original.call.destinationMasked||next.call.profileId!==original.call.profileId))
    throw Error('The original request details changed. Ask support to reconcile this exact record.');
   setUncertain(undefined);setReview(next);
   if(next.call.status==='canceled'&&time(next.call.canceledAt)){onConfirmed(next.call);setNotice('Cancellation recorded. No replacement call was requested.');}
   else if(original){onConfirmed(next.call);setNotice(next.canCancel?'The request remains scheduled. Review and confirm again only if you still want to cancel.':'The request was not canceled; it can no longer be canceled here.');}
  });
 }
 function cancel(){
  if(!canWrite||!review?.canCancel||uncertain||running.current)return;const original=review;
  setUncertain(original);setReview(undefined);void run(async active=>{
   let result:Snapshot;
   try{result=await moduleShellApi.outcall.cancelReviewed(id,original.reviewToken) as Snapshot;}
   catch{throw Error('Cancellation not confirmed. Check this same saved request before taking another action.');}
   if(!active())return;
   if(!valid(result)||result.canCancel||result.call.status!=='canceled'||!time(result.call.canceledAt)||
    result.call.scheduledAt!==original.call.scheduledAt||result.call.destinationMasked!==original.call.destinationMasked||result.call.profileId!==original.call.profileId)
     throw Error('Exact cancellation not confirmed. Check the same saved request.');
   setUncertain(undefined);setReview(result);onConfirmed(result.call);setNotice('Scheduled callback canceled. No replacement call was requested.');
  });
 }
 const current=review&&getActiveTenantId()===tenantId&&latest.current===scope?review:undefined;
 return <section aria-label="Manage this exact callback" style={panel}>
  <h3 style={{margin:0}}>Manage this exact callback</h3>
  <p style={{margin:0}}>Check the current saved request before canceling. Only a call that has not started can be canceled here.</p>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={inspect}>{uncertain?'Check uncertain cancellation':'Review exact callback cancellation'}</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {current&&<><strong>{current.call.destinationMasked} / {new Date(current.call.scheduledAt).toLocaleString()}</strong>
   {profileName&&<small>Current linked profile: {profileName}</small>}
   <p>{current.call.status==='canceled'?'Cancellation recorded':current.canCancel?'Still scheduled; you may cancel this exact request.':'No longer eligible for cancellation. Check delivery evidence separately.'}</p>
   {canWrite&&current.canCancel&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy} onClick={cancel}>Confirm cancellation of this exact callback</button>}
  </>}
 </section>;
}
