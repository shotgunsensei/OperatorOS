'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v),hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Source={offerId:string;offerSha256:string;reviewId:string;reviewSha256:string;workOn:string;reference:string};
type Receipt={id:string;projectId:string;appointmentId:string;milestoneId:string;appointmentVersion:number;milestoneVersion:number;completedMilestoneVersion:number;
 offerId:string;offerSha256:string;reviewId:string;reviewSha256:string;requestId:string;recordedAt:string;nativeStatus:'complete'};
type View={tenantId:string;projectId:string;appointmentId:string;milestoneId:string;appointmentVersion:number;milestoneVersion:number;canFinalize:boolean;source:Source|null;receipt:Receipt|null};
type Command={requestId:string;expectedVersion:number;expectedMilestoneVersion:number;offerId:string;offerSha256:string;reviewId:string;reviewSha256:string;completionNote:string;confirmed:true};
const formStyle={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const control={width:'100%',minHeight:44,boxSizing:'border-box' as const,whiteSpace:'normal' as const};
export function ConstructionCrewNativeCompletion({tenantId,projectId,appointmentId,appointmentVersion,milestoneId,milestoneVersion,disabled,onCompleted}:{
 tenantId:string;projectId:string;appointmentId:string;appointmentVersion:number;milestoneId:string;milestoneVersion:number;disabled:boolean;onCompleted?:()=>void;
}){
 const {user,captureIdentity}=useAuth(),key=JSON.stringify([tenantId,projectId,appointmentId,appointmentVersion,milestoneId,milestoneVersion,user?.id]);
 const latest=useRef(key);latest.current=key;const running=useRef<AbortController|null>(null);
 const [view,setView]=useState<View|null>(null),[note,setNote]=useState(''),[checked,setChecked]=useState(false),[cmd,setCmd]=useState<Command|null>(null);
 const [busy,setBusy]=useState(false),[sent,setSent]=useState(false),[message,setMessage]=useState('');
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/crew-dispatch/'+encodeURIComponent(appointmentId)+'/completion-finalize';
 const clear=()=>{setView(null);setNote('');setChecked(false);setCmd(null);setSent(false);};
 useEffect(()=>{
  const reset=()=>{running.current?.abort();running.current=null;setView(null);setNote('');setChecked(false);setCmd(null);setSent(false);setMessage('');setBusy(false);};
  reset();const hide=()=>{if(document.visibilityState!=='visible')reset();};window.addEventListener('offline',reset);window.addEventListener('storage',reset);document.addEventListener('visibilitychange',hide);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',reset);window.removeEventListener('storage',reset);document.removeEventListener('visibilitychange',hide);};
 },[key,user]);
 async function run(op:(api:(suffix:string,body?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&latest.current===key&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  running.current=c;setBusy(true);setMessage('');
  const api=async(suffix:string,body?:object)=>{if(!current())throw Error();const r=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',
   redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Error();return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('The exact native completion could not be confirmed. Check the original receipt before another action.');}
  finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 const validReceipt=(r:Receipt|null|undefined)=>!!r&&uuid(r.id)&&r.projectId===projectId&&r.appointmentId===appointmentId&&r.milestoneId===milestoneId&&
  Number.isInteger(r.appointmentVersion)&&Number.isInteger(r.milestoneVersion)&&r.completedMilestoneVersion===r.milestoneVersion+1&&r.nativeStatus==='complete'&&
  uuid(r.offerId)&&hex(r.offerSha256)&&uuid(r.reviewId)&&hex(r.reviewSha256)&&uuid(r.requestId)&&Number.isFinite(Date.parse(r.recordedAt));
 const scopeMatches=(v:View)=>v.tenantId===tenantId&&v.projectId===projectId&&v.appointmentId===appointmentId&&v.milestoneId===milestoneId;
 function load(){setView(null);void run(async(api,current)=>{
  const v=await api('') as View,s=v.source;
  if(!scopeMatches(v)||v.appointmentVersion!==appointmentVersion||v.milestoneVersion!==milestoneVersion||typeof v.canFinalize!=='boolean'||
   (v.receipt&&!validReceipt(v.receipt))||(v.canFinalize!==!!s)||(s&&(!uuid(s.offerId)||!hex(s.offerSha256)||!uuid(s.reviewId)||!hex(s.reviewSha256)||
    !/^\d{4}-\d{2}-\d{2}$/.test(s.workOn)||!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/.test(s.reference))))throw Error();
  if(current())setView(v);
 });}
 function prepare(){
  const s=view?.source;if(!view?.canFinalize||!s||note.trim().length<8)return;
  setCmd({requestId:crypto.randomUUID(),expectedVersion:appointmentVersion,expectedMilestoneVersion:milestoneVersion,offerId:s.offerId,offerSha256:s.offerSha256,
    reviewId:s.reviewId,reviewSha256:s.reviewSha256,completionNote:note.trim(),confirmed:true});setChecked(false);setSent(false);
 }
 function perform(write:boolean){if(!cmd||(write&&(!checked||sent)))return;const original=cmd;setView(null);void run(async(api,current)=>{
   if(write){setSent(true);try{await api('',original);}catch{/* one read of the exact original completion */}}
   const v=await api('/receipt/'+original.requestId) as View,r=v.receipt;
   if(!scopeMatches(v)||!r||!validReceipt(r)||r.requestId!==original.requestId||r.appointmentVersion!==original.expectedVersion||r.milestoneVersion!==original.expectedMilestoneVersion||
    r.offerId!==original.offerId||r.offerSha256!==original.offerSha256||r.reviewId!==original.reviewId||r.reviewSha256!==original.reviewSha256||
    v.milestoneVersion!==r.completedMilestoneVersion)throw Error();
   if(current()){clear();setMessage('Exact native milestone completed. Receipt '+r.id+'. The appointment schedule and authority records were not changed.');onCompleted?.();}
 });}
 if(!user)return null;
 return <section aria-label="Finalize exact reviewed crew milestone" style={{...cardStyle,...formStyle,padding:space.sm}}>
  <h4>Complete the native milestone from its reviewed handoff</h4>
  <p>After the independent review is ready, use the original work date and evidence reference. This records native work completion only; no authority filing, legal acceptance, dispatch, invoice, or schedule change.</p>
  <button type="button" style={{...buttonStyles.secondary,...control}} disabled={disabled||busy||!!cmd} onClick={load}>Load exact reviewed completion</button>
  {message&&<p role="status">{message}</p>}
  {view?.receipt&&<p>Verified native completion receipt {view.receipt.id} � milestone version {view.receipt.completedMilestoneVersion}. Original review retained.</p>}
  {view&&!view.canFinalize&&!view.receipt&&<p>No current ready independent handoff can finalize this milestone. Review the field-work handoff first.</p>}
  {view?.source&&!cmd&&<><p>Exact recorded work date: {view.source.workOn} (UTC). Evidence reference: {view.source.reference}.</p>
   <label>Completed work (manager's operational note, no private details)<textarea style={control} rows={3} maxLength={550} value={note} onChange={e=>setNote(e.target.value)}/></label>
   <button type="button" style={{...buttonStyles.primary,...control}} disabled={disabled||busy||note.trim().length<8} onClick={prepare}>Review native milestone completion</button></>}
  {cmd&&<div style={formStyle}><strong>Confirm exact native milestone completion</strong>
   {!sent?<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I independently reviewed the exact ready handoff and confirm this native work completion.</label>
    <button type="button" style={{...buttonStyles.primary,...control}} disabled={disabled||busy||!checked} onClick={()=>perform(true)}>Record exact native completion</button></>:
    <button type="button" style={{...buttonStyles.secondary,...control}} disabled={disabled||busy} onClick={()=>perform(false)}>Check original native completion receipt</button>}
    <button type="button" style={{...buttonStyles.secondary,...control}} disabled={busy} onClick={clear}>Close review</button></div>}
 </section>;
}
