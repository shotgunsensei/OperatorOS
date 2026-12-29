'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {PetHouseholdRenewal} from './PetHouseholdRenewal';
const endpoint='/api/modules/pet-service-manager/industry-operations/proactive-renewal';
const panel={...cardStyle,padding:10,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,boxSizing:'border-box'} as const,button={...buttonStyles.secondary,minHeight:44};
type Pin={petId:string;petVersion:number;validThrough:string;source:string};
type View=Pin&{tenantId:string;petLabel:string;priorReviewId:string;priorReviewVersion:number;previousExpiry:string;effectiveFrom:string;reviewDate:string;reviewDigest:string};
type Receipt=Pin&{receiptId:string;commandId:string;reviewDigest:string;priorReviewId:string;priorReviewVersion:number;previousExpiry:string;effectiveFrom:string;newReviewId:string;currentState:string};
const uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const day=(x:unknown)=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const pos=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const exact=(a:Pin,b:Pin)=>a.petId===b.petId&&a.petVersion===b.petVersion&&a.validThrough===b.validThrough&&a.source===b.source;
export function PetProactiveRenewal({tenantId,records,ready,reload}:{tenantId:string;records:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope);latest.current=scope;
 const [petId,setPetId]=useState(''),[expiry,setExpiry]=useState(''),[source,setSource]=useState('written_record_reviewed'),[saved,setSaved]=useState<{v:View;live:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;live:()=>boolean;expires:number}|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),intent=useRef<{p:Pin;v:View;commandId:string}|null>(null);
 const visible=!!user&&getActiveTenantId()===tenantId,current=visible&&saved?.live()&&saved.expires>Date.now()?saved.v:null,result=visible&&receipt?.live()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;intent.current=null;setSaved(null);setReceipt(null);setBusy(false);setConfirmed(false);setMessage('');setPetId('');setExpiry('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const t=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();window.clearInterval(t);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const today=new Date().toISOString().slice(0,10),through=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
 const options=records.filter(r=>r.tenantId===tenantId&&r.kind==='pet_profile'&&r.status==='active').flatMap(p=>{
  const prior=records.filter(r=>r.tenantId===tenantId&&r.kind==='eligibility_review'&&r.status==='recorded'&&r.data.petId===p.id&&day(r.data.effectiveFrom)&&String(r.data.effectiveFrom)<=today)
   .sort((a,b)=>String(b.data.effectiveFrom).localeCompare(String(a.data.effectiveFrom))||(a.data.decision==='hold'?-1:1))[0];
  const home=records.find(r=>r.tenantId===tenantId&&r.kind==='household'&&r.id===p.data.householdId&&r.status==='active');
  return prior?.data.decision==='cleared'&&day(prior.data.validThrough)&&String(prior.data.validThrough)<=through&&home?[{p,home,expiry:String(prior.data.validThrough)}]:[];
 }).sort((a,b)=>a.expiry.localeCompare(b.expiry)||a.p.title.localeCompare(b.p.title));
 const reset=()=>{setSaved(null);setConfirmed(false);setMessage('');};
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!ready||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setConfirmed(false);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const v=await r.json() as {error?:unknown};
   if(!r.ok||!live()||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'&&v.error.length<300?v.error:'Exact eligibility renewal unavailable.');return v;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Exact eligibility renewal unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function preview(e:FormEvent){e.preventDefault();const row=options.find(x=>x.p.id===petId);if(!row||intent.current||!day(expiry))return;
  const p={petId,petVersion:row.p.version,validThrough:expiry,source};
  void run(async(call,live)=>{const v=await call('/preview',p) as View;if(!v||v.tenantId!==tenantId||!exact(p,v)||v.petLabel!==row.p.title||!uuid(v.priorReviewId)||!pos(v.priorReviewVersion)||!day(v.previousExpiry)||!day(v.effectiveFrom)||!day(v.reviewDate)||v.effectiveFrom<v.reviewDate||v.effectiveFrom<=v.previousExpiry||v.validThrough<v.effectiveFrom||!(/^[a-f0-9]{64}$/.test(v.reviewDigest)))throw Error('The renewal does not match the exact current clearance.');
   if(live())setSaved({v,live,expires:Date.now()+120000});});
 }
 function submit(){if(!current||!confirmed||intent.current)return;
  const p={petId:current.petId,petVersion:current.petVersion,validThrough:current.validThrough,source:current.source};intent.current={p,v:current,commandId:crypto.randomUUID()};void recover(true);}
 async function recover(write=false){const p=intent.current;if(!p)return;
  await run(async(call,live)=>{if(write){try{await call('',{...p.p,reviewDigest:p.v.reviewDigest,commandId:p.commandId,confirmed:true});}catch{/* Exact original read only. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact renewal receipt found. Review current eligibility again.');}return;}
   if(v.tenantId!==tenantId||!r||!exact(r,p.p)||r.commandId!==p.commandId||r.reviewDigest!==p.v.reviewDigest||r.priorReviewId!==p.v.priorReviewId||r.priorReviewVersion!==p.v.priorReviewVersion||r.previousExpiry!==p.v.previousExpiry||r.effectiveFrom!==p.v.effectiveFrom||!uuid(r.receiptId)||!uuid(r.newReviewId)||!['renewal_current','current_evidence_changed'].includes(r.currentState))throw Error('Exact renewal not confirmed; recover original receipt.');
   if(live()){setReceipt({v:r,live,expires:Date.now()+120000});intent.current=null;setMessage(r.currentState==='renewal_current'?'Dated native eligibility renewal recorded. No visits, waiver approvals or contact permissions changed.':'Renewal recorded, but current eligibility evidence changed. Review before booking.');reload();}
  });
 }
 if(!visible)return null;
 return <details aria-label="Renew eligibility before booking" style={panel}><summary>Renew eligibility before booking</summary>
  <p>Loaded profiles with existing clearance due within 30 days: {options.length}. Review the actual current documents first. This records a new dated native clearance only for an existing clearance; no hold, missing intake, or future decision is overridden.</p>
  <form style={panel} onSubmit={preview}><fieldset disabled={busy||!!intent.current} style={{display:'grid',gap:8,minWidth:0,padding:0,border:0}}>
   <label>Pet with clearance due<select required style={field} value={petId} onChange={e=>{setPetId(e.target.value);reset();}}><option value="">Choose exact pet</option>{options.map(x=><option key={x.p.id} value={x.p.id}>{x.p.title} · {x.home.title} · expires {x.expiry}</option>)}</select></label>
   <label>New verified expiry<input type="date" required style={field} value={expiry} onChange={e=>{setExpiry(e.target.value);reset();}}/></label>
   <label>Evidence actually reviewed<select style={field} value={source} onChange={e=>{setSource(e.target.value);reset();}}><option value="written_record_reviewed">Written record reviewed</option><option value="in_person_reviewed">In-person review</option></select></label>
   <button type="submit" style={button} disabled={!ready||!petId}>Review proactive renewal</button>
  </fieldset></form>
  {current&&<section aria-label="Reviewed proactive renewal" style={panel}><strong>{current.petLabel}</strong><p>Previous expiry {current.previousExpiry}; new native clearance {current.effectiveFrom} through {current.validThrough}.</p><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the actual evidence and explicitly approve these exact dates.</label><button type="button" style={button} disabled={!ready||busy||!confirmed} onClick={submit}>Record proactive eligibility renewal</button></section>}
  <PetHouseholdRenewal tenantId={tenantId} options={options} ready={ready&&!busy&&!intent.current} reload={reload}/>
  {result&&<section aria-label="Recorded proactive renewal" style={panel}><p>Receipt {result.receiptId}; coverage {result.effectiveFrom} through {result.validThrough}; {result.currentState==='renewal_current'?'renewal recorded in current evidence':'current evidence changed'}.</p></section>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original eligibility renewal receipt</button>}{message&&<p role="status">{message}</p>}
 </details>;
}
