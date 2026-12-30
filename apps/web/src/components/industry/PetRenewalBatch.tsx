'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/renewal-batch';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};const field={width:'100%',minHeight:44,boxSizing:'border-box'} as const;
const reasons={customer_review_pending:'Customer review pending',operational_capacity_review:'Operational capacity review',renewal_not_requested:'Renewal not requested',terms_need_revision:'Terms need revision',review_ready:'Ready to resume manager review'} as const;
type Reason=keyof typeof reasons;type Action='pause'|'resume'|'void';
type Pin={renewalId:string;renewalVersion:number;packageId:string;packageVersion:number;sourceDigest:string};
type Entry=Pin&{resumeEligible:boolean;packageExpires:string;petLabel:string;packageLabel:string;service:string;draftLabel:string;proposedCredits:number;validFrom:string;validThrough:string;renewalStatus:'draft'|'paused';petStatus:string;householdStatus:string;verifiedBalance:{issued:number;unallocated:number;reserved:number;consumed:number;released:number}|null};
type View={tenantId:string;from:string;through:string;checkedOn:string;entries:Entry[];excluded:number};
type Receipt={receiptId:string;commandId:string;from:string;through:string;action:Action;reason:Reason;recordedAt:string;entries:(Pin&{oldStatus:'draft'|'paused';newStatus:'draft'|'paused'|'voided';newVersion:number;currentVersion:number;currentStatus:string})[]};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const day=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const number=(n:unknown,min=0)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min;
const validPin=(p:Pin)=>!!p&&uuid(p.renewalId)&&uuid(p.packageId)&&number(p.renewalVersion,1)&&number(p.packageVersion,1)&&/^[a-f0-9]{64}$/.test(p.sourceDigest);
const matches=(a:Pin,b:Pin)=>a.renewalId===b.renewalId&&a.renewalVersion===b.renewalVersion&&a.packageId===b.packageId&&a.packageVersion===b.packageVersion&&a.sourceDigest===b.sourceDigest;
const targetStatus=(action:Action)=>action==='pause'?'paused':action==='resume'?'draft':'voided';
const eligible=(r:Entry,action:Action|' ')=>action==='void'||action==='pause'&&r.renewalStatus==='draft'||action==='resume'&&r.renewalStatus==='paused'&&r.resumeEligible;
export function PetRenewalBatch({tenantId,ready,defaultDay,reload}:{tenantId:string;ready:boolean;defaultDay:string;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[saved,setSaved]=useState<{v:View;valid:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;valid:()=>boolean;expires:number}|null>(null);
 const [from,setFrom]=useState(defaultDay),[through,setThrough]=useState(defaultDay),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [selected,setSelected]=useState<string[]>([]),[action,setAction]=useState<Action|' '>(' '),[reason,setReason]=useState<Reason|' '>(' '),[confirm,setConfirm]=useState(false);
 const intent=useRef<{commandId:string;from:string;through:string;action:Action;reason:Reason;selected:Pin[]}|null>(null);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId,current=visible&&saved?.valid()&&saved.expires>Date.now()?saved.v:null,recovered=visible&&receipt?.valid()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setAction(' ');setReason(' ');setConfirm(false);intent.current=null;};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setMessage('');setSelected([]);setConfirm(false);
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.json() as {error?:unknown};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=300?raw.error:'Renewal review unavailable. Reopen exact records.');return raw;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Renewal review unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function open(event:FormEvent){event.preventDefault();if(!day(from)||!day(through)||from>through||(Date.parse(through)-Date.parse(from))/86400000>59){setMessage('Choose 1-60 expiry dates.');return;}
  const p={from,through};void run(async(call,live)=>{const v=await call('?'+new URLSearchParams(p)) as View;
   if(!v||v.tenantId!==tenantId||v.from!==p.from||v.through!==p.through||!day(v.checkedOn)||!Array.isArray(v.entries)||v.entries.length>40||!number(v.excluded)||v.excluded+v.entries.length>40||
    new Set(v.entries.map(r=>r.renewalId)).size!==v.entries.length||v.entries.some(r=>!validPin(r)||!day(r.packageExpires)||r.packageExpires<p.from||r.packageExpires>p.through||!day(r.validFrom)||!day(r.validThrough)||r.validFrom<=r.packageExpires||r.validFrom>r.validThrough||
     typeof r.resumeEligible!=='boolean'||r.resumeEligible&&r.renewalStatus!=='paused'||!['draft','paused'].includes(r.renewalStatus)||!number(r.proposedCredits,1)||r.proposedCredits>1000||typeof r.petLabel!=='string'||typeof r.packageLabel!=='string'||typeof r.draftLabel!=='string'||
     (r.verifiedBalance!==null&&(!r.verifiedBalance||!number(r.verifiedBalance.issued,1)||!number(r.verifiedBalance.unallocated)||!number(r.verifiedBalance.reserved)||!number(r.verifiedBalance.consumed)||!number(r.verifiedBalance.released)))))throw Error('Renewal cohort did not match the exact selected period.');
   if(live())setSaved({v,valid:live,expires:Date.now()+120000});});
 }
 function submit(){
  if(!current||!confirm||action===' '||reason===' '||!selected.length||selected.length>12||intent.current)return;
  const chosen=current.entries.filter(r=>selected.includes(r.renewalId)&&eligible(r,action)).map(r=>({renewalId:r.renewalId,renewalVersion:r.renewalVersion,packageId:r.packageId,packageVersion:r.packageVersion,sourceDigest:r.sourceDigest}));
  if(chosen.length!==selected.length||new Set(chosen.map(x=>x.packageId)).size!==chosen.length)return;
  intent.current={commandId:crypto.randomUUID(),from:current.from,through:current.through,action,reason,selected:chosen};void recover(true);
 }
 async function recover(write=false){
  const p=intent.current;if(!p)return;
  await run(async(call,live)=>{if(write){try{await call('',{...p,confirmed:true});}catch{/* Recover exact command only. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact batch receipt found. Reopen the current renewal review before preparing another batch.');}return;}
   if(v.tenantId!==tenantId||!r||!uuid(r.receiptId)||r.commandId!==p.commandId||r.from!==p.from||r.through!==p.through||r.action!==p.action||r.reason!==p.reason||!Number.isFinite(Date.parse(r.recordedAt))||
    !Array.isArray(r.entries)||r.entries.length!==p.selected.length||r.entries.some((x,i)=>!matches(x,p.selected[i])||x.newStatus!==targetStatus(p.action)||x.newVersion!==x.renewalVersion+1||
      !number(x.currentVersion,x.newVersion)||!['draft','paused','voided','approved'].includes(x.currentStatus)))throw Error('Exact renewal decision was not confirmed. Recover the original receipt.');
   if(live()){setReceipt({v:r,valid:live,expires:Date.now()+120000});intent.current=null;setMessage(r.entries.length+' exact native renewal drafts '+(p.action==='pause'?'paused':p.action==='resume'?'resumed for review':'voided')+'. No credits were issued or changed by this batch.');reload();}
  });
 }
 if(!visible)return null;
 return <details aria-label="Recurring package renewal action desk" style={panel}><summary>Recurring package renewal action desk</summary>
  <p>Review upcoming or expired package cycles with pending renewal drafts. Pause, resume eligible paused drafts for manager review, or void unissued proposals without issuing, refunding or moving credits. Approval remains a separate native wallet action.</p>
  <form aria-label="Renewal expiry date review" style={panel} onSubmit={open}>
   <label>First package expiry date<input style={field} type="date" required value={from} onChange={e=>{setFrom(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <label>Last package expiry date<input style={field} type="date" required value={through} min={from} onChange={e=>{setThrough(e.target.value);setSaved(null);setConfirm(false);}}/></label>
   <button type="submit" style={button} disabled={!ready||busy||!!intent.current}>Review exact open renewals</button></form>
  {current&&<><p>{current.entries.length} open drafts, {current.excluded} unverified records excluded. Checked {current.checkedOn} UTC.</p>
   {current.entries.length>0&&<div role="group" aria-label="Select native renewal disposition" style={panel}><label>Batch disposition<select style={field} value={action} onChange={e=>{setAction(e.target.value as Action|' ');setReason(' ');setSelected([]);setConfirm(false);}}><option value=" ">Choose action</option><option value="pause">Pause draft reviews</option><option value="resume">Resume eligible paused reviews</option><option value="void">Void unissued proposals</option></select></label>
    <label>Reason<select style={field} value={reason} onChange={e=>{setReason(e.target.value as Reason|' ');setConfirm(false);}}><option value=" ">Choose reason</option>{Object.entries(reasons).filter(([k])=>(action==='resume')===(k==='review_ready')).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <button type="button" style={button} disabled={action===' '} onClick={()=>{setSelected(current.entries.filter(r=>eligible(r,action)).slice(0,12).map(r=>r.renewalId));setConfirm(false);}}>Select first 12 eligible drafts</button>
    <button type="button" style={button} onClick={()=>{setSelected([]);setConfirm(false);}}>Clear selected drafts</button><p>{selected.length} selected. All selected drafts must still match the review.</p>
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm only the selected unissued draft dispositions.</label>
    <button type="button" style={button} disabled={!ready||busy||!confirm||!selected.length||action===' '||reason===' '||!!intent.current} onClick={submit}>Apply exact renewal disposition</button></div>}
   {current.entries.map(r=><article key={r.renewalId} style={panel} aria-label={'Renewal '+r.draftLabel}><strong>{r.petLabel} | {r.packageLabel}</strong>
    <p>Existing package expiry {r.packageExpires}; {r.service}. Draft {r.draftLabel} ({r.renewalStatus}): proposed {r.proposedCredits} credits, {r.validFrom} through {r.validThrough}. Proposed credits are not issued.</p>
    {r.renewalStatus==='paused'&&!r.resumeEligible&&<p>Current native review cannot resume. Review this proposal individually.</p>}
    {r.verifiedBalance?<p>Verified recorded ledger: {r.verifiedBalance.unallocated} unallocated, {r.verifiedBalance.reserved} reserved, {r.verifiedBalance.consumed} consumed. Unallocated is not a promise of usable service after expiry.</p>:<p>Original balance evidence unavailable. Do not infer available credits.</p>}
    <label><input type="checkbox" checked={selected.includes(r.renewalId)} disabled={!eligible(r,action)||selected.length>=12&&!selected.includes(r.renewalId)}
      onChange={()=>{setSelected(old=>old.includes(r.renewalId)?old.filter(x=>x!==r.renewalId):[...old,r.renewalId]);setConfirm(false);}}/> Include this exact draft</label></article>)}
  </>}
  {recovered&&<section role="region" aria-label="Recorded native renewal batch" style={panel}><p>Receipt {recovered.receiptId}. {reasons[recovered.reason]}.</p>{recovered.entries.map(r=><p key={r.renewalId}>Draft ending {r.renewalId.slice(-8)}: recorded {r.newStatus}; current {r.currentStatus}.</p>)}</section>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original renewal batch receipt</button>}
  {message&&<p role="status">{message}</p>}
 </details>;
}
