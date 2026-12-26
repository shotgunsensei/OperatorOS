'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Basis={planId:string;unitId:string;dueOn:string;workOrderId:string;workVersion:number;sourceDigest:string;workDigest:string;
 resolution:string;reviewNote:string;nextDueIfRecorded:string};
type Command={workOrderId:string;workVersion:number;sourceDigest:string;workDigest:string;observation:string;inspectionPerformedConfirmed:true};
type Receipt=Pick<Basis,'planId'|'unitId'|'dueOn'|'workOrderId'|'workVersion'|'sourceDigest'|'workDigest'>&
 {observationDigest:string;completedAt:string;nextDue:string};
const digest=/^[a-f0-9]{64}$/;
const day=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.sm,overflowWrap:'anywhere'} as const;
async function observationSeal(observation:string){
 const data=new TextEncoder().encode(JSON.stringify(['hoa-preventive-accepted-inspection-observation-v1',observation]));
 const bytes=await crypto.subtle.digest('SHA-256',data);
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
/** Explicit manager action only; acceptance alone is not a performed inspection. */
export default function PropertyPreventiveAcceptedInspection({tenantId,planId,unitId,dueOn,workOrderId,sourceDigest,onRecorded}:{
 tenantId:string;planId:string;unitId:string;dueOn:string;workOrderId:string;sourceDigest:string;onRecorded?:(nextDue:string)=>void;
}){
 const path='/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId)+'/occurrences/'+encodeURIComponent(dueOn)+'/accepted-inspection';
 const [basis,setBasis]=useState<Basis|null>(null),[pending,setPending]=useState<Command|null>(null);
 const [receipt,setReceipt]=useState<Receipt|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function request(method:'GET'|'PUT'|'POST',signal:AbortSignal,command?:Command){
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(path+(method==='POST'?'/recover':''),{signal,method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenantId,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  const result=await response.json();
  if(getActiveTenantId()!==tenantId)throw 403;
  return result;
 }
 async function run(method:'GET'|'PUT'|'POST',command?:Command){
  if(active.current)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');
  if(method==='GET'){setBasis(null);setConfirmed(false);setReceipt(null);}
  try{
   const body=await request(method,AbortSignal.any([c.signal,AbortSignal.timeout(8000)]),command);
   if(c.signal.aborted)return;
   if(method==='GET'){
    const b=body?.basis as Basis|null;
    if(body?.status!=='reviewable'||!b||b.planId!==planId||b.unitId!==unitId||b.dueOn!==dueOn||
      b.workOrderId!==workOrderId||b.sourceDigest!==sourceDigest||!digest.test(b.workDigest)||
      !Number.isSafeInteger(b.workVersion)||b.workVersion<1||typeof b.resolution!=='string'||!b.resolution.trim()||
      typeof b.reviewNote!=='string'||!b.reviewNote.trim()||!day(b.nextDueIfRecorded)||b.nextDueIfRecorded<=dueOn)throw 409;
    setBasis(b);return;
   }
   const r=body as Receipt;
   if(!command||!basis||r?.planId!==planId||r.unitId!==unitId||r.dueOn!==dueOn||r.workOrderId!==command.workOrderId||
     r.workVersion!==command.workVersion||r.sourceDigest!==command.sourceDigest||r.workDigest!==command.workDigest||
     !Number.isFinite(Date.parse(r.completedAt))||r.nextDue!==basis.nextDueIfRecorded||r.observationDigest!==await observationSeal(command.observation))
     throw Error('Unconfirmed inspection evidence');
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   setPending(null);setBasis(null);setReceipt(r);setConfirmed(false);
   onRecorded?.(r.nextDue);
  }catch(cause){
   if(c.signal.aborted)return;
   if(method==='GET'){setBasis(null);setError('No exact, independently accepted original due inspection can be verified. Record a separately performed inspection in the ordinary schedule only if appropriate.');}
   else if([400,401,403,404,409].includes(Number(cause))&&method==='PUT'){
    setPending(null);setBasis(null);setError('This exact inspection or access changed. Refresh the schedule before acting.');
   }else if([401,403].includes(Number(cause))){
    setPending(null);setBasis(null);setError('Current access is unavailable. No completion confirmed.');
   }else{
    // The original request might have committed. Keep exact intent until the
    // manager explicitly reads the receipt; never initiate another write here.
    setError(method==='POST'?'The exact previously recorded inspection was not confirmed. No write was repeated.':
     'The inspection result is unconfirmed. Check the exact original recorded inspection before trying again.');
   }
  }finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(active.current||pending||!basis||!confirmed)return;
  if(!globalThis.crypto?.subtle){setError('A secure connection is required to confirm the exact recorded observation. Nothing was submitted.');return;}
  const observation=String(new FormData(event.currentTarget).get('observation')??'').trim();
  if(observation.length<8||observation.length>1500)return;
  const command:Command={workOrderId:basis.workOrderId,workVersion:basis.workVersion,sourceDigest:basis.sourceDigest,workDigest:basis.workDigest,observation,inspectionPerformedConfirmed:true};
  setPending(command);void run('PUT',command);
 }
 return <section aria-label="Accepted preventive inspection" style={card}>
  <h3 style={{margin:0}}>Record a performed inspection from accepted work</h3>
  <p>The accepted linked work remains unchanged. Review its exact evidence, then record only the inspection you verified was actually performed.</p>
  {!basis&&!receipt&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||!!pending} onClick={()=>void run('GET')}>Review accepted inspection</button>}
  {busy&&<p role="status">Checking exact inspection evidence…</p>}{error&&<p role="alert">{error}</p>}
  {receipt&&<p role="status">Inspection recorded. Next due {receipt.nextDue}.</p>}
  {basis&&<form style={{display:'grid',gap:8,minWidth:0}} onSubmit={submit}>
   <p>Original due {basis.dueOn} · Next due after recording {basis.nextDueIfRecorded}</p>
   <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>Accepted work resolution: {basis.resolution}</p>
   <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>Manager acceptance note: {basis.reviewNote}</p>
   <label style={{display:'grid',gap:4,minWidth:0}}>Actual inspection observation<textarea name="observation" rows={3} minLength={8} maxLength={1500} required disabled={busy||!!pending}/></label>
   <label><input type="checkbox" checked={confirmed} required disabled={busy||!!pending} onChange={e=>setConfirmed(e.target.checked)}/>
     {' '}I verified this actual performed inspection against the accepted work.</label>
   <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!!pending||!confirmed}>Record verified performed inspection</button>
  </form>}
  {pending&&<div style={{display:'grid',gap:8}}>
   <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void run('POST',pending)}>Check recorded inspection without resubmitting</button>
   <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void run('PUT',pending)}>Retry the same inspection request</button>
  </div>}
 </section>;
}
