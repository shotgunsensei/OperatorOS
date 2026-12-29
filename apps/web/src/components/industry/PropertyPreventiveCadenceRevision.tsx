'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Candidate={id:string;version:number;title:string;assetTag:string;assetLabel:string;checkScope:string;intervalDays:number;nextDue:string};
type Command={newPlanId:string;sourceDigest:string;assetVersion:number;assetLabel:string;checkScope:string;intervalDays:number;reason:string;confirmed:true};
type Receipt=Omit<Command,'confirmed'>&{oldPlanId:string;assetId:string;unitId:string;firstDue:string;oldScope:string;oldIntervalDays:number;bindingDigest:string};
type Review={planId:string;unitId:string;sourceDigest:string|null;candidate:Candidate|null;successor:Receipt|null};
const box={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:10} as const;
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const hex=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const date=(x:unknown)=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x));
export default function PropertyPreventiveCadenceRevision({tenantId,planId,unitId,assetId,onChanged}:{tenantId:string;planId:string;unitId:string;assetId:string;onChanged:()=>void}){
 const [view,setView]=useState<Review|null>(null),[pending,setPending]=useState<{body:Command;candidate:Candidate}|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,planId,unitId,assetId]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setView(null);setPending(null);setNotice('');setBusy(false);};clear();
  const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 function checked(r:Receipt){return r&&r.oldPlanId===planId&&r.unitId===unitId&&r.assetId===assetId&&uuid(r.newPlanId)&&hex(r.sourceDigest)&&hex(r.bindingDigest)&&date(r.firstDue)&&Number.isInteger(r.assetVersion)&&r.assetVersion>0&&Number.isInteger(r.intervalDays)&&r.intervalDays>0;}
 async function run(mode:'review'|'commit'|'recover',exact?:{body:Command;candidate:Candidate}){
  if(active.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;const c=new AbortController(),live=()=>!c.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setNotice('');if(exact)setPending(exact);
  async function call(suffix:string,method:'GET'|'PUT'|'POST',body?:object){
   if(!live())throw Error();const r=await fetch('/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId)+'/cadence-successor'+suffix,{method,cache:'no-store',redirect:'error',credentials:'same-origin',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json();
  }
  try{
   if(mode==='review'){
    const v=await call('','GET') as Review;
    if(v.planId!==planId||v.unitId!==unitId)throw Error();
    if(v.successor){if(!checked(v.successor)||v.candidate!==null||v.sourceDigest!==null)throw Error();}
    else if(!v.candidate||v.candidate.id!==assetId||!Number.isInteger(v.candidate.version)||v.candidate.version<1||!date(v.candidate.nextDue)||!hex(v.sourceDigest))throw Error();
    if(live())setView(v);return;
   }
   if(!exact)throw Error();let raw;try{raw=await call(mode==='recover'?'/recover':'',mode==='recover'?'POST':'PUT',exact.body);}catch{if(mode==='recover'||!live())throw Error();raw=await call('/recover','POST',exact.body);}
   const r=raw.receipt as Receipt;if(!checked(r)||Object.keys(exact.body).some(k=>k!=='confirmed'&&exact.body[k as keyof Command]!==r[k as keyof Receipt])||
    r.firstDue!==exact.candidate.nextDue||r.oldScope!==exact.candidate.checkScope||r.oldIntervalDays!==exact.candidate.intervalDays)throw Error();
   if(live()){setPending(null);setView({planId,unitId,sourceDigest:null,candidate:null,successor:r});setNotice('Separate revised schedule saved. Original inspection history remains; no due occurrence was skipped and no automatic work was enabled.');}
  }catch{if(live())setNotice(mode==='review'?'No eligible future cadence revision. Complete due checks and unresolved work, and disable old automatic generation before review.':'Revision unconfirmed. Check the exact original command before another submission.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!view?.candidate||!view.sourceDigest||pending)return;
  const f=new FormData(e.currentTarget),value=(key:string)=>String(f.get(key)??'').trim(),intervalDays=Number(value('interval')),checkScope=value('scope');
  if(f.get('confirmed')!=='on'||checkScope===view.candidate.checkScope&&intervalDays===view.candidate.intervalDays)return;
  void run('commit',{candidate:view.candidate,body:{newPlanId:crypto.randomUUID(),sourceDigest:view.sourceDigest,assetVersion:view.candidate.version,assetLabel:value('label'),checkScope,intervalDays,reason:value('reason'),confirmed:true}});
 }
 return <details style={box}><summary>Revise inspection scope or interval for the same equipment</summary><p>Only a future inspection on current active bound equipment can be revised. The original plan remains historical and its next due date transfers unchanged into the new plan. No automatic work generation.</p>
  <button type="button" disabled={busy||!!pending} style={buttonStyles.secondary} onClick={()=>void run('review')}>Review current equipment cadence</button>
  {view?.candidate&&!pending&&<form style={box} onSubmit={submit}>
   <strong>{view.candidate.title} · {view.candidate.assetTag}</strong><p>Unchanged next due: {view.candidate.nextDue}</p>
   <label>Revised schedule label<input name="label" defaultValue={view.candidate.assetLabel} minLength={2} maxLength={100} required disabled={busy}/></label>
   <label>Revised inspection scope<textarea name="scope" defaultValue={view.candidate.checkScope} minLength={8} maxLength={1000} rows={3} required disabled={busy}/></label>
   <label>Revised inspection interval (days)<input type="number" name="interval" defaultValue={view.candidate.intervalDays} min={1} max={366} required disabled={busy}/></label>
   <label>Internal cadence revision reason<textarea name="reason" minLength={8} maxLength={500} rows={2} required disabled={busy}/></label>
   <label><input name="confirmed" type="checkbox" required disabled={busy}/> I reviewed the same active equipment, new inspection scope and interval, and retained exact next due date.</label>
   <button disabled={busy} style={buttonStyles.primary}>Record separate revised schedule</button>
  </form>}
  {pending&&<button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>void run('recover',pending)}>Check exact saved cadence revision</button>}
  {view?.successor&&<p style={{overflowWrap:'anywhere'}}>Revised schedule: {view.successor.assetLabel} · First due {view.successor.firstDue} · Plan {view.successor.newPlanId}. <button type="button" style={buttonStyles.secondary} onClick={onChanged}>Refresh inspection schedules</button></p>}
  {notice&&<p role="status">{notice}</p>}
 </details>;
}
